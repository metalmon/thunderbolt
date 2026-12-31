/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

//! Implementation half of `commands.rs` (its tests drive this directly).

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use serde::Serialize;

use super::config::{label_for, state_dir, FolderSpec};
use super::engine::{Engine, ReadOut, SourceFile};

/// Where the folder list lives between runs, beside the index it describes.
fn folders_file(state_base: &Path) -> PathBuf {
    state_base.join("folders.json")
}

/// Как часто спрашивать, открываются ли папки.
///
/// ⚠ Доли календарного времени у этого цикла нет, и это не упущение: `PassKind::Roots`
/// — один `read_dir` на корень, без обхода. Считать проценты от стоимости нечего, а
/// `interval_for` со своим `DUTY_PCT` ушли вместе с проходом, который они мерили.
const ROOT_CHECK_EVERY: Duration = Duration::from_secs(60);

/// Сколько отметка хода службы считается живой.
///
/// ⚠ Больше, чем шаг записи (полсекунды), и с запасом: один большой PDF молчит
/// дольше. Меньше — рейка моргала бы на каждом долгом документе.
const SERVICE_PASS_FRESH: Duration = Duration::from_secs(20);


/// The folders this installation was told to search. A list that did not
/// survive a restart would be worse than merely empty: the next pass's roots
/// would exclude the folders already indexed, and glossa drops the documents of
/// every root no walk reached — so the whole corpus would be thrown away and
/// re-extracted the first time the user added a folder again.
fn load_folders(state_base: &Path) -> Vec<FolderSpec> {
    let Ok(text) = std::fs::read_to_string(folders_file(state_base)) else {
        return Vec::new();
    };
    let Ok(stored) = serde_json::from_str::<Vec<StoredFolder>>(&text) else {
        return Vec::new();
    };
    // ⚠⚠ Сперва собираем ВСЕ годные метки, и только потом чиним негодные. Плохая
    // запись может стоять ПЕРЕД той, с чьей меткой её починка столкнётся, так что
    // «занятые по ходу дела» этого случая не ловят.
    //
    // Цена столкновения — не косметика: метка это и префикс ключа документа, и то,
    // по чему идёт отбор включённых папок. Две папки с одной меткой означают, что
    // документы ВЫКЛЮЧЕННОЙ достижимы через метку включённой, то есть выключатель
    // пробит. Нашла это проверка безопасности на уже отправленном коммите.
    let mut taken: Vec<String> = stored
        .iter()
        .filter(|folder| super::config::label_is_usable(&folder.label))
        .map(|folder| folder.label.clone())
        .collect();
    stored
        .into_iter()
        .map(|folder| FolderSpec {
            // A list written before names existed calls each folder by its label.
            name: folder.name.clone().unwrap_or_else(|| folder.label.clone()),
            // ⚠ Негодная метка чинится ПРИ ЗАГРУЗКЕ, а не только при добавлении: список
            // мог быть записан до того, как правило появилось. Таких строк ровно две —
            // `..` и `.` (см. `config::label_is_usable`), — и обе адресуют каталог выше
            // того, к которому приклеены, то есть решают, что БУДЕТ ЗАПИСАНО.
            //
            // ⚠ Смена метки означает, что документы этой папки станут сиротами и
            // соберутся заново. Для этих двух строк это и есть правильный исход: ключи
            // с такой меткой не разрешались ни в один корень и так.
            label: if super::config::label_is_usable(&folder.label) {
                folder.label
            } else {
                tracing::warn!(
                    target: "volt_file_search",
                    label = %folder.label,
                    "сохранённая метка папки не годится в сегмент пути — папка будет собрана заново"
                );
                let taken_now: Vec<&str> = taken.iter().map(String::as_str).collect();
                let fixed = label_for(&folder.path, None, &taken_now);
                taken.push(fixed.clone());
                fixed
            },
            path: folder.path,
            enabled: folder.enabled,
        })
        .collect()
}

/// Written on every change. A failure here does not refuse the change the user
/// just made: it costs them the list at the next start, and this run already
/// holds the folders in memory.
fn save_folders(state_base: &Path, folders: &[FolderSpec]) {
    let stored: Vec<StoredFolder> = folders
        .iter()
        .map(|folder| StoredFolder {
            label: folder.label.clone(),
            name: Some(folder.name.clone()),
            path: folder.path.clone(),
            enabled: folder.enabled,
        })
        .collect();
    let Ok(text) = serde_json::to_string_pretty(&stored) else {
        return;
    };
    let _ = std::fs::create_dir_all(state_base);
    let _ = std::fs::write(folders_file(state_base), text);
}

#[derive(serde::Serialize, serde::Deserialize)]
struct StoredFolder {
    label: String,
    #[serde(default)]
    name: Option<String>,
    path: PathBuf,
    enabled: bool,
}

/// Whether a document key or an unreadable file's path came from this folder.
/// Keys are `<label>/<relative path>`, so the label plus a separator is the test.
fn belongs_to(path: &str, label: &str) -> bool {
    path.strip_prefix(label)
        .is_some_and(|rest| rest.starts_with('/') || rest.starts_with('\\'))
}

/// One folder as the settings page shows it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderView {
    /// Stable key; also the prefix of every document reference from this folder.
    pub label: String,
    /// What the human reads at the top of the row. Starts as the label.
    pub name: String,
    pub path: String,
    pub enabled: bool,
    /// None until the first pass over this folder has finished. A disabled folder has
    /// none: it is not searched, so there is no number to report for it.
    pub documents: Option<usize>,
    /// For a DISABLED folder: how many of its documents the index still holds.
    ///
    /// Switching a folder off silences retrieval at once, but the extracted text stays
    /// beside the installation until a pass drops it, and a pass can be minutes away.
    /// Saying only «выключена» would read as «it is gone from here», which is not true
    /// yet — and inside a closed perimeter that difference is the whole question. None
    /// for an enabled folder, and None once the index no longer holds anything of it.
    pub still_indexed: Option<usize>,
    /// When the last pass finished, in milliseconds since the epoch.
    pub updated_at: Option<u64>,
    /// Files reached but not readable, as the card's third line lists them.
    pub unreadable: Vec<UnreadableFile>,
    /// Почему папка не открылась ЦЕЛИКОМ, или `None` — открывается.
    ///
    /// ⚠⚠ Отдельно от `unreadable`, потому что это другой ответ человеку. Список
    /// нечитаемых файлов говорит «вот эти не прочлись, остальное в индексе»;
    /// недоступная папка значит, что в индексе нет НИЧЕГО, и до этой правки такая
    /// папка показывала «0 документов» — то есть выглядела как пустая. Своей
    /// ошибки обход по ней не оставляет: по словам glossa, нечитаемый корень
    /// отдаёт ноль файлов и ни одной ошибки, намеренно.
    pub unreachable: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnreadableFile {
    pub path: String,
    pub why: String,
}

/// One indexing pass, for the single line above the list. The pass is one
/// process over every folder, so there is one of these, not one per folder —
/// and it carries no count: glossa's pass is a single blocking call with no
/// progress callback, so a determinate bar would be inventing numbers.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexingStatus {
    pub running: bool,
    /// Ход идущего прохода, если он вообще докладывается.
    ///
    /// ⚠ `None` при `running` — НЕ «ничего не происходит», а «меры пока нет»:
    /// обход каталогов до взятия замка не присылает ни одного тика, и на сетевой
    /// шаре это минуты. Рисуется пунктиром, а не пустотой.
    pub progress: Option<super::worker_wire::PassProgress>,
    /// Папки, из-за которых НЕ СОСТОЯЛАСЬ пересборка индекса, — ИМЕНАМИ, как их видит
    /// человек. Пусто — не отказывали.
    ///
    /// ⚠⚠ Это другая беда, чем «папка не открывается», хотя причина у них общая.
    /// Строка списка говорит про ОДНУ папку, и человек прочитает «одна выпала,
    /// остальные в порядке». А отказ пересборки оставляет на старой схеме ВЕСЬ индекс:
    /// выдача читает старые байты по новым правилам разбора, то есть ответы по
    /// исправным папкам тоже ненадёжны. Этого строка сказать не может.
    ///
    /// ⚠ Имя у типа шире буквального смысла: он про индексирование вообще, а не про
    /// идущий проход. Отдельной команды Tauri это поле не заводит намеренно —
    /// `lib.rs` правят все патч-ветви, и новая команда там стоит конфликта на каждой
    /// пересборке.
    pub blocked_by: Vec<String>,
}

/// What one document's delivery carries to the webview.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeliveredSource {
    /// glossa's own line saying what was delivered, so the model cites honestly.
    pub note: String,
    pub name: String,
    pub mime: String,
    /// Сколько весит документ. Нужен записи о доставке и чипу, и он честен даже
    /// когда байтов в ответе нет: glossa прочитала файл целиком в любом случае.
    pub size: u64,
    /// The document's bytes, base64. Never shown to the model. Пусто, когда
    /// доставку попросили без байтов.
    pub base64: String,
}

impl DeliveredSource {
    /// Прочитанный документ в том виде, в каком его получает вебвью.
    ///
    /// ⚠ `with_bytes = false` НЕ экономит чтение с диска: glossa читает файл
    /// целиком в любом случае (`tools::get_source_file` → `fs::read`), обойти это
    /// нельзя и не нужно. Экономятся base64 через IPC и запись копии подлинника
    /// в хранилище вложений — то есть дубликат файла, который уже лежит на диске.
    /// Искать тут оптимизацию ЧТЕНИЯ незачем, её здесь нет и не предполагалось.
    pub fn from_file(file: SourceFile, with_bytes: bool) -> Self {
        Self {
            note: file.note,
            name: file.name,
            mime: file.mime,
            size: file.bytes.len() as u64,
            base64: if with_bytes {
                BASE64.encode(&file.bytes)
            } else {
                String::new()
            },
        }
    }
}

/// As much of one document as the attachment store will take. It must not
/// exceed `maxOutboundBlobBytes` in `src/fork/zeroclaw/outbound-resource-blob.ts`
/// (fork/additive, 10 MiB): the store refuses a larger blob WITHOUT throwing, so
/// a bigger cap here only buys a base64 payload over the IPC that is then
/// dropped, while the model reports the document as delivered. glossa cuts a
/// large PDF down to the cited page, so this is a backstop, not the normal path.
const MAX_SOURCE_BYTES: u64 = 10 * 1024 * 1024;

/// Потолок текстового предпросмотра. Не бюджет модели (`MAX_ANSWER_BYTES`) — его
/// читает человек, и обрезать документ по мерке контекстного окна тут незачем.
///
/// Взят с запасом: текст офисного документа на сотню страниц — это сотни килобайт,
/// так что для всего, ради чего предпросмотр заводился, потолок недостижим. Он стоит
/// против тома в тысячу страниц, чей текст пошёл бы через IPC целиком.
/// ponytail: режется молча, по границе куска. Если такой документ встретится —
/// добавить строку «показано начало» и кнопку, а не поднимать потолок.
const MAX_PREVIEW_TEXT_BYTES: usize = 4 * 1024 * 1024;

/// How long deleting the corpus waits for glossa's index lock before going ahead without
/// it. Long enough to outlast a pass that is finishing, short enough that the switch the
/// person just moved does not appear frozen.
/// Что видит модель, когда документ правили, а перечитать его сейчас не вышло.
///
/// ⚠ Формулировка — ФАКТ О РЕДАКЦИИ, а не ошибка: слабая модель примет
/// ошибку за отказ и начнёт перечитывать по кругу. Здесь же сказано, что делать.
const EDITED_NOTICE: &str =
    "⚠ Документ правили после индексации — ниже прежняя редакция. Позови files_index с этим путём и перечитай.";

const CORPUS_LOCK_WAIT: std::time::Duration = std::time::Duration::from_secs(10);

/// Where a pass comes from. Implemented by the worker process in the product and by
/// a fake in tests.
///
/// ⚠⚠ This is a seam, not ceremony. `WorkerHandle::spawn` re-invokes
/// `current_exe()`, and under `cargo test` that is the TEST binary — a test that
/// started a real worker would run the whole suite again, and that one again. It also
/// gives the honest production answer when the worker could not start: a pass is
/// REFUSED in words, never quietly run in this process, which would undo the whole
/// point of moving it out.
pub trait PassSource: Send + Sync {
    fn set_roots(&self, roots: Vec<FolderSpec>) -> Result<(), String>;
    fn freshen(&self, kind: crate::file_search::worker_wire::PassKind)
        -> Result<crate::file_search::worker_wire::Response, String>;
    /// Сверить индекс с диском по СОДЕРЖИМОМУ. `None` — вся база, иначе один документ.
    fn reindex(&self, path: Option<String>) -> Result<crate::file_search::worker_wire::Response, String>;
    /// Ячейка, в которую источник кладёт последний ход.
    ///
    /// ⚠⚠ Берётся ОДИН раз, при подключении, и дальше читается без источника. Читать
    /// ход ЧЕРЕЗ источник нельзя: его мьютекс держится всё время сбора — до часа на
    /// большой папке, — и опрос состояния раз в 700 мс превратился бы в команду, висящую
    /// час: страница настроек умерла бы ровно во время индексации.
    fn progress_cell(&self) -> crate::file_search::worker_wire::ProgressCell;
    /// Leave, releasing glossa's index lock. Called before the corpus is deleted, which
    /// is the one operation that cannot share the directory with a pass. Restarting is
    /// the implementation's business — the next `freshen` expects to work.
    fn stop(&self);
}

/// The most text one retrieval may hand the model.
///
/// ⚠⚠ The limits were locked in Rust by COUNT — 50 hits, 6 grep matches — and not by
/// SIZE, which is not a limit at all: one hit whose stored location fails to parse can
/// be a whole file, and fifty of those are tens of megabytes. That happened. A corpus
/// indexed under an older schema returned hits that decoded to empty labels, the answer
/// blew the model's window on a single call, compaction fired at 3 % and the
/// conversation wedged — then the application hung reopening the thread that held it.
///
/// A retrieval tool must never hand the model an unbounded blob, whatever the layer
/// below it does. 64 KiB is far above any honest answer: glossa's fifty hits run to
/// tens of kilobytes.
const MAX_ANSWER_BYTES: usize = 64 * 1024;

/// Cut `answer` to [`MAX_ANSWER_BYTES`] on a character boundary, saying so.
///
/// Saying so matters as much as the cut: a silently truncated answer teaches the model
/// the corpus ends there, and it would go on to reason about a document it never saw
/// the end of.
fn within_budget(answer: String) -> String {
    if answer.len() <= MAX_ANSWER_BYTES {
        return answer;
    }
    let mut cut = MAX_ANSWER_BYTES;
    while cut > 0 && !answer.is_char_boundary(cut) {
        cut -= 1;
    }
    // ⚠⚠ Back up to a LINE boundary as well. Every hit ends in a `path#n` reference
    // the model is expected to call `files_read` with; cutting one in half hands it a
    // reference that looks real and resolves to nothing. A character boundary keeps the
    // text valid UTF-8 and says nothing about whether it still means anything.
    if let Some(line_end) = answer[..cut].rfind('\n') {
        cut = line_end;
    }
    format!(
        "{}

[Ответ обрезан на {MAX_ANSWER_BYTES} байтах из {}. Сузьте запрос или откройте нужный документ по ссылке.]",
        &answer[..cut],
        answer.len()
    )
}

/// What a retrieval says while the first pass is still walking the tree.
///
/// ⚠ Not "nothing found". For a 4B model in the perimeter those are different
/// answers: one ends the search, the other is a reason to come back. An index that
/// has never finished a pass answering "nothing found" teaches the model the corpus
/// is empty.
const STILL_COLLECTING: &str = "Индекс ещё собирается — поиск по этим папкам будет готов позже.";

/// The folders, their index, and the rules about both.
pub struct FileSearch {
    folders: Mutex<Vec<FolderSpec>>,
    /// Documents per folder label, as the last pass left the index.
    /// Сколько документов у каждой папки, и ПРИ КАКОМ состоянии индекса сосчитано.
    ///
    /// ⚠⚠ Штамп обязателен. Раньше это была голая карта, и записывал её ровно один
    /// вызов — наш проход. Пока проходы вело окно, этого хватало. Теперь их ведёт
    /// служба glossa в чужом процессе, и число замирало до тех пор, пока окно не
    /// сходит само: человек добавлял файлы, вотчер их индексировал, а карточка
    /// показывала прежнее N. Штамп — это (время правки, длина) манифеста, то есть
    /// единственный доступный окну признак «индекс менялся».
    documents: Mutex<(Option<(std::time::SystemTime, u64)>, HashMap<String, usize>)>,
    updated_at: Mutex<Option<u64>>,
    unreadable: Mutex<Vec<UnreadableFile>>,
    /// Метка папки → почему она не открылась. Пустой — всё открывается.
    unreachable: Mutex<HashMap<String, String>>,
    /// Откуда читается ход идущего прохода. Взята у источника при подключении.
    progress: Mutex<Option<super::worker_wire::ProgressCell>>,
    /// Метки папок, из-за которых не состоялась пересборка индекса. `None` — не
    /// отказывали, либо отказ снят удавшейся пересборкой.
    ///
    /// ⚠⚠ Это СОСТОЯНИЕ, а не событие, и живёт оно здесь именно поэтому. Пересборку
    /// по отставшей схеме заводит старт приложения и бросает в фон; человек открывает
    /// настройки через час, когда событие давно прошло. Хранить его «до первого
    /// читателя» было бы тем же, что не хранить.
    ///
    /// ⚠⚠ Снимает ТОЛЬКО удавшаяся пересборка всей базы. Ни удаление названной папки,
    /// ни её выключение отказа не снимают: следующий повтор увидит, что метки среди
    /// недоступных больше нет, заведёт сверку, та пройдёт — и снимет. Путь снятия
    /// ОДИН, и он у охраняемого значения. Условие, записанное словами тому, кто
    /// значение читает, в этой работе не удержалось уже трижды.
    rebuild_declined: Mutex<Option<Vec<String>>>,
    /// The folder list is a DESIRED state and this is its version: every change
    /// bumps it. A pass reconciles the index towards the latest one.
    ///
    /// ⚠ This replaces a count of queued passes and a mutex held across one. That
    /// shape — «a switch starts a pass» — is what produced the queue on the mutex, a
    /// toggle that awaited an unrelated pass, and a counter that leaked: the remove
    /// command marked a pass before spawning, and an unknown label returned early
    /// without ever clearing the mark, so the page polled for the life of the process.
    generation: Mutex<u64>,
    /// The generation the index is known to match. Advanced ONLY by a pass that
    /// reported nothing left to do — never by one that merely ran, and never by the
    /// zeros glossa returns when another process holds the lock.
    indexed: Mutex<u64>,
    /// Whether a pass of ours is running right now. In-process only: glossa's own
    /// lock is what keeps two PROCESSES apart.
    pass_running: Mutex<bool>,
    /// None until the host attaches one. A pass is refused rather than run here.
    pass_source: Mutex<Option<Box<dyn PassSource>>>,
    /// Следующий проход — сверка по содержимому, а не по временам правки каталогов.
    ///
    /// ⚠⚠ ОДНО поле вместо своего длинного пути, и это ядро решения. Своё фоновое
    /// задание под сверку держало бы `pass_source` часами, а `refresh_now` берёт тот же
    /// мьютекс БЛОКИРУЮЩИМ — то есть смена папки встала бы на всю длину сверки. Тот
    /// же класс дефекта являлся трижды, поэтому длинный путь здесь РОВНО ОДИН.
    sweep_requested: Mutex<bool>,
    /// Разобранный манифест и штамп файла, с которого он прочитан. См. `recorded_sig`.
    manifest_cache: Mutex<Option<((std::time::SystemTime, u64), glossa::index::manifest::Manifest)>>,
    /// The root set the worker last acknowledged. ⚠⚠ Resending an unchanged set is
    /// not free: the worker drops its long-lived `Freshener` to rebuild around the
    /// new roots, and the window (`last_ms`) lives in that instance — so a resend
    /// before every query means no query ever has a window, and every search re-walks
    /// the whole tree. Found by review; the direct test of the freshener was green
    /// because it never sent roots between passes, which the product always did.
    pushed_roots: Mutex<Option<Vec<FolderSpec>>>,
    state_base: PathBuf,
}

impl FileSearch {
    pub fn new(state_base: PathBuf) -> Self {
        Self {
            folders: Mutex::new(load_folders(&state_base)),
            documents: Mutex::new((None, HashMap::new())),
            updated_at: Mutex::new(None),
            unreadable: Mutex::new(Vec::new()),
            unreachable: Mutex::new(HashMap::new()),
            progress: Mutex::new(None),
            rebuild_declined: Mutex::new(None),
            generation: Mutex::new(0),
            indexed: Mutex::new(0),
            pass_running: Mutex::new(false),
            pass_source: Mutex::new(None),
            sweep_requested: Mutex::new(false),
            manifest_cache: Mutex::new(None),
            pushed_roots: Mutex::new(None),
            state_base,
        }
    }

    /// The state directory derived from the app's data directory, as the Tauri
    /// command layer builds it.
    pub fn in_app_data(app_data: &Path) -> Self {
        Self::new(state_dir(app_data))
    }

    /// Where this installation keeps its index, its folder list and its log.
    pub fn state_base(&self) -> &Path {
        &self.state_base
    }

    pub fn folders(&self) -> Vec<FolderView> {
        let documents = self.documents_now();
        // ⚠⚠ МАНИФЕСТ ПЕРВЫМ, и порядок здесь — весь смысл поля. «Обновлено» значит
        // «когда изменился индекс», а это факт ДИСКА: манифест пишет тот, кто работу
        // сделал, кем бы он ни был.
        //
        // Раньше первым стояло значение в памяти — «наш проход завершился в этом
        // запуске». Пока проходы вело окно, разница не проявлялась. Теперь их ведёт
        // служба glossa в рабочем процессе, в память окна она не попадает ничем, —
        // и раз поставленное значение побеждало манифест НАВСЕГДА. Человек правил
        // файл, вотчер срабатывал, служба переписывала манифест, а карточка
        // показывала время, когда окно ходило в последний раз. Нашёл заказчик:
        // «вотчер поднялся, но я не вижу в панели, что обновилось» — манифест на
        // диске был свежее карточки на четыре часа.
        //
        // ⚠ Значение в памяти остаётся ЗАПАСНЫМ, а не выбрасывается: проход, который
        // ничего не изменил, манифест не переписывает, и на корпусе, где ещё нечего
        // менять, оно единственное, что у нас есть.
        let updated_at = self
            .manifest_written_at()
            .or_else(|| *self.updated_at.lock().unwrap());
        let unreadable = self.unreadable.lock().unwrap().clone();
        let unreachable = self.unreachable.lock().unwrap().clone();
        self.folders
            .lock()
            .unwrap()
            .iter()
            .map(|folder| FolderView {
                label: folder.label.clone(),
                name: folder.name.clone(),
                path: folder.path.display().to_string(),
                enabled: folder.enabled,
                // Per folder, not per corpus: one shared number had every card
                // claiming all the documents and listing the others' bad files.
                documents: folder
                    .enabled
                    .then(|| documents.get(&folder.label).copied())
                    .flatten(),
                still_indexed: (!folder.enabled)
                    .then(|| documents.get(&folder.label).copied())
                    .flatten()
                    .filter(|held| *held > 0),
                updated_at,
                unreadable: unreadable
                    .iter()
                    .filter(|file| belongs_to(&file.path, &folder.label))
                    .cloned()
                    .collect(),
                // ⚠ Только у включённой: выключенную папку никто не обходит, и
                // «недоступна» про неё — утверждение, которого мы не проверяли.
                unreachable: folder
                    .enabled
                    .then(|| unreachable.get(&folder.label).cloned())
                    .flatten(),
            })
            .collect()
    }

    pub fn add(&self, path: &Path, name: Option<&str>) -> Result<FolderView, String> {
        let mut folders = self.folders.lock().unwrap();
        // ⚠ Перекрытие папок НЕ запрещается, и это решение заказчика от 23.12.2026:
        // «пользователь сам может это понимать или городить чушь, это его право».
        //
        // Цена перекрытия известна и принята: ключ документа начинается с метки папки,
        // значит один файл в двух перекрывающихся папках — два разных документа: два попадания
        // в выдаче на один текст и двойной размер индекса.
        //
        // ⚠⚠ Прежний запрет считал по ВСЕМ папкам, включая выключенные, то есть те, что
        // не индексируются вовсе. Добавить подпапку выключенного диска было нельзя — именно
        // это заказчик и наблюдал, причём отказ был по-английски.
        //
        // ⚠ Следствие, рассмотренное и принятое: выключатель работает по МЕТКЕ
        // (`label_filter::key_is_enabled`), а не по пути. Значит файлы выключенной папки
        // продолжают находиться через ВКЛЮЧЁННУЮ папку, которая их накрывает.
        // Решение заказчика 23.12.2026: это не дырка, а понятное поведение — включив
        // внешнюю папку, человек включил и всё, что внутри неё. Предупреждение на
        // карточке и фильтрация поддерева рассмотрены и отклонены.
        let taken: Vec<&str> = folders.iter().map(|folder| folder.label.as_str()).collect();
        let label = label_for(path, name, &taken);
        // The name shown is what they typed; the label may differ from it, and
        // only the label is frozen. Falling back to the label keeps the old
        // behaviour for a folder added without a name.
        let shown = name
            .map(str::trim)
            .filter(|typed| !typed.is_empty())
            .unwrap_or(&label)
            .to_owned();
        let spec = FolderSpec::new(label, shown, path);
        folders.push(spec.clone());
        save_folders(&self.state_base, &folders);
        drop(folders);
        self.bump_generation();
        Ok(FolderView {
            label: spec.label.clone(),
            name: spec.name,
            path: spec.path.display().to_string(),
            enabled: true,
            documents: None,
            // A folder that has just been added is enabled and has never been indexed,
            // so there is nothing of it in the index to still hold.
            still_indexed: None,
            updated_at: None,
            unreadable: Vec::new(),
            // ⚠ Папку только что добавили, обойти её ещё не пробовали — значит
            // сказать про доступность нечего. `None` здесь «не знаем», а не
            // «доступна»: доступность выяснит первый сбор.
            unreachable: None,
        })
    }

    /// Drop a folder and the share of the index that came from it. The pass is
    /// part of removing it, not an afterthought: until it has run, every
    /// retrieval still answers out of a folder the user just took away.
    pub fn remove(&self, label: &str) -> Result<(), String> {
        {
            let mut folders = self.folders.lock().unwrap();
            let before = folders.len();
            folders.retain(|folder| folder.label != label);
            if folders.len() == before {
                return Err(format!("no folder labelled {label}"));
            }
            save_folders(&self.state_base, &folders);
        }
        self.bump_generation();
        self.documents.lock().unwrap().1.remove(label);
        let outcome = self.forget();
        // ⚠ Removal WAITS for the index to agree. A plain `refresh_now` returns early
        // when another pass is running — right for a toggle, wrong here: a person who
        // said «remove» is told it is done, and the acceptance for this feature is that
        // the documents are then found by no tool. Rare and slow beats quick and untrue.
        self.wait_until_caught_up();
        outcome
    }

    /// Turning a folder off IS a filter on the way out — the opposite of what this
    /// comment used to say, and the old reading is why the switch did not switch.
    ///
    /// ⚠⚠ Measured on a live host: with the folder dropped from the root list, `search`,
    /// `read` and `source` all kept answering out of the index. It only ever looked
    /// otherwise because the one-shot entry point reindexed every root in full, and a
    /// key no walk reached counts as removed — the same full reindex that produced the
    /// endless indexing. The live entry point is scoped and does not do that.
    ///
    /// So: `label_filter` silences retrieval the moment the switch moves, and the pass
    /// that follows drops the documents when it gets to them. Turning the folder back on
    /// before that costs nothing — the documents are still there.
    pub fn set_enabled(&self, label: &str, enabled: bool) -> Result<(), String> {
        {
            let mut folders = self.folders.lock().unwrap();
            let folder = folders
                .iter_mut()
                .find(|folder| folder.label == label)
                .ok_or_else(|| format!("no folder labelled {label}"))?;
            if folder.enabled == enabled {
                return Ok(());
            }
            folder.enabled = enabled;
            save_folders(&self.state_base, &folders);
        }
        self.bump_generation();
        if enabled {
            return self.refresh_now();
        }
        // ⚠ The count is NOT dropped here any more. It is what the card's second line
        // reports — the documents this folder still has in the index — and removing it
        // was what let «выключена» read as «её тут больше нет».
        self.forget()
    }

    /// Reconcile the index with the folders as they now stand. A pass over the
    /// remaining roots is what drops a folder's documents — glossa counts a key
    /// no walk reached as removed — and with nothing left to walk there is no
    /// pass to run, so the index is deleted outright rather than left holding
    /// the extracted text of folders the user has taken away.
    fn forget(&self) -> Result<(), String> {
        if !self.enabled_folders().is_empty() {
            return self.refresh_now();
        }
        // ⚠ The worker goes BEFORE the delete, and unconditionally — not inside it. With
        // no folders left there is nothing for it to do, so an installation that is back
        // to how it shipped runs no second process either. Leaving the stop to
        // `delete_corpus` missed the case that has no corpus to delete: a folder added
        // and switched off again before its first pass ever finished left a worker
        // running for the rest of the session with an empty root set.
        // ⚠⚠ УБОРКА НЕ ОТКАЗ ПОЛЬЗОВАТЕЛЮ. Список папок уже сохранён, а выдача
        // замолчала через `label_filter` в тот же миг — то есть то, что просили, сделано.
        // Осталось удалить извлечённый текст, и если им сейчас занят рабочий — это повод
        // записать в журнал и собрать на старте (`discard_corpus_if_unused`), а не сообщать
        // человеку об ошибке.
        //
        // ⚠ И это БЫЛА ошибка, найденная заказчиком на живом приложении:
        // отказ долетал до `setEnabled`, тот не делал `reload()`, и переключатель
        // возвращался обратно — при том что нативная сторона переключение УЖЕ СОХРАНИЛА.
        // Приходилось кликать дважды. Одно измерение в руках против двух моих ревью.
        if self.stop_pass_source() {
            if let Err(why) = self.delete_corpus() {
                tracing::warn!(target: "volt_file_search", why = %why, "индекс остался — будет удалён при следующем запуске");
            }
        } else {
            tracing::info!(target: "volt_file_search", "идёт проход — индекс будет удалён при следующем запуске");
        }
        self.documents.lock().unwrap().1.clear();
        *self.updated_at.lock().unwrap() = None;
        self.unreadable.lock().unwrap().clear();
        self.unreachable.lock().unwrap().clear();
        // ⚠⚠ Recorded whether or not the delete succeeded, and this ordering is the
        // whole repair. It used to sit behind a `?` on the delete, so a delete that lost
        // the race with a running pass returned early and left the index BEHIND the list
        // for ever: the indexing line stayed lit with nothing to index, and no later call
        // came back for it, because `forget` is reached only from `remove` and the switch.
        *self.indexed.lock().unwrap() = *self.generation.lock().unwrap();
        Ok(())
    }

    /// Delete the corpus, returning this installation to the state a fresh install is in.
    ///
    /// ⚠ Serialized through glossa's own `index.lock` — the cross-process advisory lock
    /// its `index_dir` takes for exactly this hazard, in its own words: "one process is
    /// removing the directory another is opening", which on Windows is `Access is denied`.
    /// Deleting without it raced the pass this very call had just made obsolete, and that
    /// race is what left a 600 MB corpus on disk with no folder left to search it.
    ///
    /// The wait is bounded: a person is waiting on the switch, and a corpus that outlives
    /// one attempt is retried by the next one rather than holding the UI.
    fn delete_corpus(&self) -> Result<(), String> {
        let corpus = self.state_base.join(".glossa");
        if !corpus.exists() {
            return Ok(());
        }
        // ⚠⚠ REFUSED without the lock, where it used to delete anyway.
        //
        // That was defensible while the pass ran in this process: `pass_running` already
        // kept our own two apart, so the lock only guarded against a second application
        // instance, and waiting forever for one was worse than a stale corpus. Moving the
        // pass into its own process ended that. The worker holds this lock for a MINUTE
        // on a first collection, and deleting under it does exactly what glossa's own
        // comment warns of — "one process is removing the directory another is opening".
        //
        // Measured: a 59-second pass that added 3509 documents, two tantivy merges
        // cancelled mid-flight on files that had vanished, and the next pass dead on a
        // missing `.term`. From the outside that is indexing that never finishes.
        //
        // Leaving it is not for ever any more either: the generation is not advanced, so
        // the next pass or toggle comes back for it.
        // The holder our own worker could be is already gone: `forget` stops it before
        // calling this, which is the only reason a ten-second wait is enough. Anyone
        // still holding it is a SECOND application instance, and that one is not ours to
        // evict.
        let Some(_guard) = self.take_index_lock() else {
            return Err(String::from("индекс занят другим процессом"));
        };
        std::fs::remove_dir_all(&corpus).map_err(|error| error.to_string())
    }

    /// glossa's index lock, waited for up to `CORPUS_LOCK_WAIT`. `None` when the wait ran
    /// out, and the caller must then NOT delete: the holder is the worker process, mid-pass.
    fn take_index_lock(&self) -> Option<glossa::index::lock::IndexLockGuard> {
        let deadline = std::time::Instant::now() + CORPUS_LOCK_WAIT;
        loop {
            if let Some(guard) = glossa::index::lock::try_index_lock(&self.state_base) {
                return Some(guard);
            }
            if std::time::Instant::now() >= deadline {
                return None;
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
    }

    /// Give the folder the name the person wants on its card. The LABEL is not
    /// touched: it prefixes every `путь#номер` the model prints, so renaming it
    /// would invalidate every reference already in the conversation.
    pub fn rename(&self, label: &str, name: &str) -> Result<(), String> {
        let mut folders = self.folders.lock().unwrap();
        let folder = folders
            .iter_mut()
            .find(|folder| folder.label == label)
            .ok_or_else(|| format!("no folder labelled {label}"))?;
        let name = name.trim();
        if name.is_empty() {
            return Err(String::from("a folder needs a name"));
        }
        folder.name = name.to_owned();
        save_folders(&self.state_base, &folders);
        Ok(())
    }

    pub fn status(&self) -> IndexingStatus {
        let service_pass = self.service_pass_progress();
        IndexingStatus {
            // ⚠ The line goes out when the INDEX has caught up, not merely when a pass
            // has run. Under the discovery budget one pass over a large folder leaves
            // work behind, so «a pass for this generation happened» would blank the
            // line over an unfinished index — silently, which is worse than the endless
            // indexing it replaced.
            //
            // ⚠⚠ ПЛЮС идущий проход. `pass_running` — единственный признак, который
            // действительно значит «сейчас собирают», и он существовал, но наружу не
            // отдавался вовсе. Из-за этого СТАРТОВЫЙ проход шёл при погашенной строке:
            // счётчики на старте равны, собирать при этом может час, а человек видит
            // тишину. Страница настроек вдобавок опрашивает состояние только пока
            // `running`, то есть именно стартовый проход она и не дожидалась.
            // ⚠⚠ ТРЕТЬЕ слагаемое, и без него рейки не было вовсе в самом частом
            // случае. Первые два — признаки ЭТОГО процесса, а проходы ведёт служба
            // glossa в рабочем: человек правил файл, вотчер будил службу, та
            // переиндексировала триста страниц — и всё это время раздел показывал
            // покой, а потом число просто прыгало.
            running: *self.pass_running.lock().unwrap()
                || *self.generation.lock().unwrap() != *self.indexed.lock().unwrap()
                || service_pass.is_some(),
            // ⚠⚠ Ход ДОПОЛНЯЕТ «идёт», а не заменяет его. Тиков может не быть вовсе,
            // хотя работа идёт: обход каталогов до взятия замка не докладывает ничего
            // (`store::index_dir_at_locked_with_progress`), а на шаре это минуты. Поэтому старший признак —
            // `running`, и рейка при нём обязана быть, пусть пунктирной; ход только
            // наполняет её, когда мера появилась.
            // ⚠ Ход НАШЕГО прохода старше: он идёт по запросу, которого кто-то
            // ждёт. Ход службы — запасной, и он же единственный, когда своего прохода
            // нет.
            progress: self
                .progress
                .lock()
                .unwrap()
                .as_ref()
                .and_then(|cell| *cell.lock().unwrap_or_else(|e| e.into_inner()))
                .or(service_pass),
            blocked_by: self.names_of_blockers(),
        }
    }

    /// Ход прохода, который ведёт СЛУЖБА в рабочем процессе, если он идёт.
    ///
    /// ⚠⚠ Файл, а не признак в памяти: работу делает чужой процесс, и сюда он не
    /// присылает ничего. Признак занятости у их очереди приватен, поэтому рабочий
    /// кладёт ход на диск рядом с манифестом, а мы читаем.
    ///
    /// ⚠ Отметка времени ОБЯЗАТЕЛЬНА. Файл гасит крючок завершения, но тот
    /// срабатывает лишь на проходе, который что-то записал; проход, брошенный на
    /// падении рабочего, оставил бы файл навсегда — и рейку вместе с ним. Отметка
    /// старше `SERVICE_PASS_FRESH` читается как «уже не идёт».
    ///
    /// ⚠ Разбор руками, без serde: три числа, и заводить ради них тип с выводом
    /// значило бы объявить этот файл частью договора. Он не договор, а подсказка:
    /// непрочитанный — просто нет рейки.
    fn service_pass_progress(&self) -> Option<super::worker_wire::PassProgress> {
        let raw = std::fs::read_to_string(self.state_base.join(".glossa").join("volt-service-pass.json")).ok()?;
        let number = |key: &str| -> Option<u64> {
            let at = raw.find(key)? + key.len();
            raw[at..]
                .trim_start_matches([':', ' ', '"'])
                .split([',', '}', '"'])
                .next()?
                .trim()
                .parse()
                .ok()
        };
        let at_ms = number("\"at_ms\"")?;
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .ok()?
            .as_millis() as u64;
        if now_ms.saturating_sub(at_ms) > SERVICE_PASS_FRESH.as_millis() as u64 {
            return None;
        }
        Some(super::worker_wire::PassProgress {
            done: number("\"done\"")?,
            total: number("\"total\""),
        })
    }

    /// Имена папок, из-за которых отказала пересборка.
    ///
    /// ⚠ glossa отдаёт МЕТКИ, а человек видит ИМЯ, которое сам папке и дал. Перевод
    /// делается здесь, один раз.
    ///
    /// ⚠ Метка, которой в списке больше нет, выпадает молча: папку удалили, и называть
    /// её человеку незачем. Отказ при этом остаётся в силе — снимет его только
    /// удавшаяся пересборка, и она же уберёт отсюда последнее имя.
    fn names_of_blockers(&self) -> Vec<String> {
        let Some(blockers) = self.rebuild_declined.lock().unwrap().clone() else {
            return Vec::new();
        };
        let folders = self.folders.lock().unwrap();
        blockers
            .iter()
            .filter_map(|label| folders.iter().find(|folder| &folder.label == label))
            .map(|folder| folder.name.clone())
            .collect()
    }

    /// Record that the folders changed. The page reads «indexing» from this alone,
    /// so it is true the instant the switch moves — no mark to place by hand, and
    /// none to forget.
    fn bump_generation(&self) {
        *self.generation.lock().unwrap() += 1;
    }

    /// Block until the index matches the folder list.
    ///
    /// Polling rather than a condvar: this is reached by `remove` alone, which a person
    /// performs by hand, so the simplest thing that is correct wins over the fastest.
    /// ⚠ Bounded, and it returns whether or not the index caught up. A person is
    /// waiting on this: a removal that blocks the settings page for half a minute is
    /// its own defect, and the reconciliation continues behind it either way. Five
    /// seconds is the budget — enough to cover a pass another thread was already
    /// finishing, not enough to look frozen.
    fn wait_until_caught_up(&self) {
        for _ in 0..100 {
            if *self.generation.lock().unwrap() == *self.indexed.lock().unwrap() {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
    }

    /// How many passes wait behind the running one. Zero or one, never more: a storm
    /// of switches moves the target rather than queueing work.
    pub fn queued_passes(&self) -> usize {
        let behind = *self.generation.lock().unwrap() != *self.indexed.lock().unwrap();
        usize::from(behind && *self.pass_running.lock().unwrap())
    }

    /// Index every enabled folder, synchronously. The command layer runs this
    /// off the UI thread; a test calls it directly.
    /// A state whose passes run IN THIS PROCESS, for tests only.
    ///
    /// ⚠⚠ The suite that drives this file predates the worker and proves real
    /// things about real passes — a folder switched off leaving the search, a storm of
    /// switches settling, a label freed by removal. Those are worth keeping exactly as
    /// they are, so they get a source that does the same work through the same seam
    /// rather than a mock that would prove the mock. The product never builds one: a
    /// windowed process that can fall back to indexing itself is the defect this
    /// delivery removes.
    #[cfg(test)]
    pub fn for_tests(state_base: PathBuf) -> Self {
        let search = Self::new(state_base);
        search.attach_pass_source(Box::new(LocalPassSource::new(search.state_base.clone())));
        search
    }

    /// Hand this state its worker. Called once at start-up; tests attach a fake.
    ///
    /// ⚠⚠ With no folders configured this attaches the source and tells it NOTHING,
    /// which is what keeps the worker process from existing at all. The source spawns
    /// lazily on its first message, so a start-up `set_roots` — even of an empty list —
    /// starts a second process on every launch of an installation whose owner has never
    /// opened file search, to hold an index that does not exist. The first folder added
    /// sends the roots through `push_roots_if_changed` and the worker starts then.
    pub fn attach_pass_source(&self, source: Box<dyn PassSource>) {
        let roots = self.enabled_folders();
        if !roots.is_empty() {
            if let Err(why) = source.set_roots(roots.clone()) {
                tracing::warn!(target: "volt_file_search", why = %why, "worker did not take the root set");
            }
        }
        *self.pushed_roots.lock().unwrap() = Some(roots);
        // ⚠⚠ Ячейка хода берётся ЗДЕСЬ, один раз — до того, как источник уедет под
        // свой мьютекс. Спросить её у него позже значило бы ждать весь идущий проход.
        *self.progress.lock().unwrap() = Some(source.progress_cell());
        *self.pass_source.lock().unwrap() = Some(source);
    }

    /// Ask the worker to leave, so the index directory is nobody's. `false` when a pass
    /// was in flight and it is therefore still there.
    ///
    /// ⚠⚠ `try_lock`, for the same reason the serving path uses it: `ask_for_pass` holds
    /// this mutex for the WHOLE of a collecting pass, which runs to convergence — an hour
    /// on a large folder. Waiting here would freeze the folder switch for exactly that
    /// long, which from the outside is the application hanging on a click. The honest
    /// answer is to report that the worker stayed: the corpus then survives this attempt,
    /// `delete_corpus` refuses rather than deleting under it, and the next start-up
    /// collects the debris (`discard_corpus_if_unused`).
    fn stop_pass_source(&self) -> bool {
        let Ok(guard) = self.pass_source.try_lock() else {
            return false;
        };
        if let Some(source) = guard.as_ref() {
            source.stop();
        }
        // The worker held the roots; a restarted one must be told again.
        *self.pushed_roots.lock().unwrap() = None;
        true
    }

    /// Delete a corpus no folder is left to search. Called at start-up, before the worker
    /// exists.
    ///
    /// ⚠ This is the other half of `forget`'s refusal to fail. `forget` advances the
    /// generation whether or not the delete succeeded — it must, or a lost race leaves the
    /// indexing line lit for ever with nothing to index — so a delete that loses to a pass
    /// in flight leaves the extracted text of folders the user has TAKEN AWAY on disk, and
    /// nothing comes back for it: `forget` is reached only from `remove` and the switch.
    /// Start-up is where it is collected, and the only moment the delete is certain to
    /// win: no worker has been started yet, so nobody holds the index lock.
    pub fn discard_corpus_if_unused(&self) {
        if !self.enabled_folders().is_empty() || !self.state_base.join(".glossa").exists() {
            return;
        }
        if let Err(why) = self.forget() {
            tracing::warn!(target: "volt_file_search", why = %why, "an unused index could not be deleted");
        } else {
            tracing::info!(target: "volt_file_search", "deleted an index no folder was left to search");
        }
    }

    /// Ask the worker for one pass.
    ///
    /// `Ok(None)` means **no pass happened** — the worker was busy, or glossa's window
    /// swallowed it. ⚠⚠ That is NOT a finished pass with nothing to do, and the
    /// difference is the whole of the caller's job: stamping it as finished declares an
    /// empty index current, lifts the "still collecting" answer, and hands the model
    /// "nothing found" for a corpus nobody has walked yet.
    ///
    /// ⚠ With no worker this REFUSES. Falling back to a pass in this process would
    /// quietly reinstate the thing the delivery removed, on exactly the machines where
    /// the worker failed to start.
    fn ask_for_pass(&self, kind: super::worker_wire::PassKind) -> Result<Option<super::worker_wire::PassSummary>, String> {
        let outcome = self.ask_for_pass_holding_the_source(kind);
        self.collect_debris();
        outcome
    }

    fn ask_for_sweep(&self, path: Option<String>) -> Result<super::worker_wire::PassSummary, String> {
        let outcome = self.ask_for_sweep_holding_the_source(path);
        self.collect_debris();
        outcome
    }

    /// Убрать извлечённый текст, если искать уже нечего, а удалить раньше мешал замок.
    ///
    /// ⚠⚠ Зовётся из КАЖДОГО места, где отпускается `pass_source`, а не из одного
    /// вызывающего. Первая правка стояла только в `refresh_now`, и ревью показало
    /// дыру: мьютекс держит ещё и бюджетный проход выдачи, и однодокументная
    /// переиндексация с пути чтения — и столкновение с ними оставляло текст убранных
    /// папок до конца сеанса.
    ///
    /// ⚠ Это ПЯТЫЙ раз в этой поставке, когда инвариант оказался привязан к
    /// вызывающему, а не к охраняемому (см. тот же упрёк у `within_budget`).
    /// Дёшево: первая же проверка внутри — «есть включённые папки?», и при обычной
    /// работе она же и последняя.
    fn collect_debris(&self) {
        self.discard_corpus_if_unused();
    }

    fn ask_for_pass_holding_the_source(
        &self,
        kind: super::worker_wire::PassKind,
    ) -> Result<Option<super::worker_wire::PassSummary>, String> {
        let budgeted = kind.budgeted();
        // ⚠⚠ Serving never QUEUES behind a pass. The collecting job runs to
        // convergence — an hour on a large folder — and the worker's loop is strictly
        // sequential, so a request sent now would sit unread in the pipe for all of it.
        // Waiting on this mutex would therefore block a tool call for an hour and
        // bypass the three-second serving budget by waiting OUTSIDE it: the defect this
        // delivery exists to remove, rebuilt one level up. A pass in flight means serve
        // what the index already has.
        let guard = if budgeted {
            match self.pass_source.try_lock() {
                Ok(guard) => guard,
                Err(_) => return Ok(None),
            }
        } else {
            self.pass_source.lock().unwrap()
        };
        let source = guard.as_ref().ok_or("the indexing worker is not running")?;
        self.push_roots_if_changed(source.as_ref())?;
        match source.freshen(kind)? {
            super::worker_wire::Response::Done(summary) => Ok(Some(summary)),
            super::worker_wire::Response::Busy => Ok(None),
            // ⚠ A peer holds the lock, so nothing was walked and the index may still
            // be behind. Serving ignores that — the peer is doing the work and the
            // answer we can give is the one we have. Collecting must NOT: reporting it
            // as a finished pass would record a generation nobody reached.
            super::worker_wire::Response::Contended if budgeted => Ok(None),
            super::worker_wire::Response::Contended => Err(String::from("another process is indexing")),
            super::worker_wire::Response::Acknowledged => Err(String::from("worker acknowledged instead of passing")),
            // ⚠ Проход пересборкой не является и отклонён быть не может. Вариант
            // назван поимённо, а не собран в `_`: появись у рабочего новый ответ,
            // пусть компилятор спросит про него здесь, а не отдаст молча «отказ».
            super::worker_wire::Response::Declined { .. } => {
                Err(String::from("worker declined a pass as if it were a rebuild"))
            }
            super::worker_wire::Response::Failed(why) => Err(why),
        }
    }

    /// Отстала ли версия схемы индекса от той, что умеет нынешняя glossa.
    ///
    /// ⚠⚠ Словами самой glossa (`store::index_is_stale`), отставший индекс «silently keeps
    /// serving old bytes under the new schema's decoding rules» — и это ровно та
    /// невнятная огромная выдача, которую мы уже видели после подъёма пина.
    /// Мигрирует его ТОЛЬКО `index_dir_at_locked`; штатный проход свежести — нет, и
    /// прямо об этом пишет (`store::index_dir_at_locked`).
    pub fn schema_is_stale(&self) -> bool {
        glossa::index::store::index_is_stale(&glossa::index::manifest::Manifest::load(&self.state_base))
    }

    /// Стереть ВСЁ состояние поиска — папки, индекс, белый список, журнал.
    ///
    /// ⚠⚠ Зовётся при выходе с удалением данных. Уборка приложения чистит
    /// хранилище ВЕБВЬЮ (OPFS и IndexedDB), а этот каталог лежит на диске и
    /// пишется отсюда — туда не ходил ни один шаг. Без этой команды на машине
    /// оставался извлечённый текст ВСЕХ документов того, кто вышел, и список
    /// его папок. В контуре, где за одной машиной работают разные люди, это и есть
    /// тот случай, ради которого кнопка существует.
    ///
    /// ⚠ Рабочий гасится ДО удаления, через `forget`: сносить каталог под живым
    /// проходом — это отменённые слияния tantivy и мёртвый проход на пропавшем `.term`,
    /// уже наблюдавшиеся 21.12.
    pub fn forget_everything(&self) -> Result<(), String> {
        // ⚠⚠ ОТКАЗЫ — ПЕРВЫМИ, до любого изменения. Первая редакция чистила список
        // папок и повышала поколение ВПЕРЁД, а отказывала после — то есть
        // неудавшееся удаление всё равно теряло список и зажигало строку
        // «Индексирую папки…». Отказ обязан не менять ничего.
        //
        // ⚠⚠ И ЗДЕСЬ ОТКАЗ — ЭТО ОТКАЗ, в этом вся разница с выключением папки.
        // Там действие человека — «выключить» — удаётся сразу, а уборка откладывается;
        // здесь действие и ЕСТЬ уборка, и молчаливое «готово» оставит чужой текст на диске.
        //
        // ⚠ Сносить каталог под идущим проходом НЕЛЬЗЯ — это отменённые слияния
        // tantivy и мёртвый проход на пропавшем `.term`. Первая редакция этого метода
        // игнорировала исход `forget` и делала ровно это; поймано ревью безопасности,
        // а не тестом: поддельный рабочий никогда не занят. Ждать проход тоже нельзя:
        // сбор идёт до часа, а человек стоит над выходом. Значит третий исход:
        // сказать словами, что сейчас нельзя.
        if !self.stop_pass_source() {
            return Err(String::from(
                "идёт индексация — данные поиска не удалены, повторите после её окончания",
            ));
        }
        if self.state_base.exists() {
            // Замок glossa — второй затвор и единственный, что защищает от ВТОРОЙ
            // установки, пишущей в тот же каталог.
            let Some(_guard) = self.take_index_lock() else {
                return Err(String::from(
                    "индекс занят другим процессом — данные поиска не удалены",
                ));
            };
            // Список папок уходит ВМЕСТЕ с каталогом, отдельной записи не нужно:
            // сохранённый после удаления `folders.json` воссоздал бы каталог, а
            // приёмка требует его полного отсутствия.
            std::fs::remove_dir_all(&self.state_base).map_err(|error| error.to_string())?;
        }
        self.folders.lock().unwrap().clear();
        // ⚠ И карту, и штамп: каталог состояния только что снесён, так что прежний
        // штамп ни к чему не относится, а «манифеста нет» означало бы «отдай, что
        // помнишь» — то есть числа стёртого корпуса.
        *self.documents.lock().unwrap() = (None, HashMap::new());
        self.mark_erased();
        Ok(())
    }

    /// Стёртое состояние — это СОГЛАСНОЕ состояние, а не отставшее.
    ///
    /// ⚠⚠ Счётчики описывают СОГЛАСИЕ индекса со списком папок, и строка
    /// «Индексирую папки…» читается из них одних (`status`). После удаления список
    /// пуст, индекса нет — они согласны идеально. Одно лишь повышение поколения
    /// оставляло `indexed` позади НАВСЕГДА: догнать его некому, потому что сверка при
    /// пустом списке запускается только со старта процесса, а при выходе
    /// перезапускается вебвью, не процесс. Отсюда вечная строка над пустым списком —
    /// наблюдение заказчика 22.12.2026.
    ///
    /// Поколение всё равно повышается: список действительно изменился, и тот, кто
    /// сравнивает поколения, должен это заметить.
    fn mark_erased(&self) {
        let mut generation = self.generation.lock().unwrap();
        *generation += 1;
        *self.indexed.lock().unwrap() = *generation;
    }

    /// Взвести сверку ВСЕЙ базы. Сама сверка пойдёт следующим проходом.
    ///
    /// ⚠ `pass_running` читается ЗДЕСЬ, а не в `refresh_now`: тот при идущем проходе
    /// возвращает `Ok(())`, то есть УСПЕХ — и просьба человека была бы съедена молча.
    /// Это первая антицель спеки, и поэтому здесь отказ словами.
    pub fn request_sweep(&self) -> Result<(), String> {
        if self.enabled_folders().is_empty() {
            return Err(String::from("папки для поиска не добавлены"));
        }
        if *self.pass_running.lock().unwrap() {
            return Err(String::from("индексация уже идёт — повторите позже"));
        }
        *self.sweep_requested.lock().unwrap() = true;
        Ok(())
    }

    /// Переиндексировать ОДИН документ. Зовётся на фоновом потоке.
    ///
    /// ⚠⚠ При ОТСТАВШЕЙ схеме отказывает: `index_one_file_locked_at` схему НЕ
    /// мигрирует, так что починить им отставший индекс невозможно — единственный
    /// мигрирующий путь это `index_dir_at_locked` (словами glossa у `store::index_is_stale`).
    /// Без этого отказа агент долбил бы по одному файлу по кругу, а индекс
    /// оставался бы отставшим.
    pub fn reindex_document(&self, path: String) -> Result<(), String> {
        if self.schema_is_stale() {
            return Err(String::from(
                "индексу нужна пересборка — вызовите сверку без указания файла",
            ));
        }
        self.ask_for_sweep(Some(path)).map(|_| ())
    }

    /// Попросить сверку по СОДЕРЖИМОМУ. `None` — вся база, иначе один документ.
    ///
    /// ⚠ В отличие от `ask_for_pass` здесь НЕТ исхода «прохода не было, и это нормально»:
    /// сверку просит человек или агент, и молчаливое «ничего не сделал» здесь — та самая
    /// первая антицель спеки: ответить «готово», не сделав ничего. Поэтому занятый замок —
    /// ЭТО ОШИБКА словами, а не пустой успех.
    fn ask_for_sweep_holding_the_source(&self, path: Option<String>) -> Result<super::worker_wire::PassSummary, String> {
        // ⚠⚠ `try_lock`, и это не предосторожность. Этот метод зовётся С ПУТИ ЧТЕНИЯ, а
        // `ask_for_pass(false)` держит этот мьютекс ВЕСЬ проход сбора — до часа на большой
        // папке. Блокирующий `lock()` подвесил бы вызов инструмента ровно на столько же:
        // тот самый класс дефекта, который в этой работе встретился трижды, и я написал
        // его здесь в четвёртый раз. Занято — честный отказ, а выше он станет оговоркой.
        let Ok(guard) = self.pass_source.try_lock() else {
            return Err(String::from("идёт проход — повторите позже"));
        };
        let source = guard.as_ref().ok_or("индексирующий рабочий не запущен")?;
        self.push_roots_if_changed(source.as_ref())?;
        // Пересборка ВСЕЙ базы — только она ставит и снимает признак отказа. Один
        // названный документ пересборкой не является и о состоянии индекса не говорит
        // ничего.
        let whole_base = path.is_none();
        match source.reindex(path)? {
            super::worker_wire::Response::Done(summary) => {
                if whole_base {
                    *self.rebuild_declined.lock().unwrap() = None;
                }
                Ok(summary)
            }
            super::worker_wire::Response::Contended => {
                Err(String::from("индекс занят другим процессом — повторите позже"))
            }
            super::worker_wire::Response::Busy => Err(String::from("рабочий занят — повторите позже")),
            super::worker_wire::Response::Acknowledged => {
                Err(String::from("worker acknowledged instead of sweeping"))
            }
            // ⚠ Просьба о сверке остаётся взведённой: её возвращает на место
            // `run_one_pass` по любому отказу, и для этого она нужнее всего. Шара
            // поднимется — следующий проход пересборку доделает, а до тех пор
            // карточка папки говорит, почему она не открывается.
            super::worker_wire::Response::Declined { unreachable, total } => {
                let named = unreachable.join(", ");
                // ⚠ Признак ставится ДО возврата отказа: вызывающий получает `Err` и
                // обязан его как-то обработать, а состояние должно пережить обработку.
                *self.rebuild_declined.lock().unwrap() = Some(unreachable);
                Err(format!(
                    "пересборка отклонена: не открывается папок — {} из {} ({named})",
                    named.split(", ").count(),
                    total
                ))
            }
            super::worker_wire::Response::Failed(why) => Err(why),
        }
    }

    /// Send the root set only when it differs from the one the worker holds.
    fn push_roots_if_changed(&self, source: &dyn PassSource) -> Result<(), String> {
        let wanted = self.enabled_folders();
        let mut pushed = self.pushed_roots.lock().unwrap();
        if pushed.as_ref() == Some(&wanted) {
            return Ok(());
        }
        source.set_roots(wanted.clone())?;
        *pushed = Some(wanted);
        Ok(())
    }

    pub fn refresh_now(&self) -> Result<(), String> {
        // One pass at a time in this process, and the SECOND caller does not queue: it
        // leaves, because the running pass will read the latest generation when it is
        // done. A storm of switches therefore moves the target rather than piling up
        // work. glossa's own lock is what keeps two PROCESSES apart.
        {
            let mut running = self.pass_running.lock().unwrap();
            if *running {
                return Ok(());
            }
            *running = true;
        }
        let outcome = self.reconcile_until_caught_up();
        *self.pass_running.lock().unwrap() = false;
        // ⚠ The same gap once more, in the window between the loop ending and the flag
        // clearing: a bump landing there was turned away by the flag and then found
        // nobody running. One more turn closes it, and it costs a dirsig check when
        // there is nothing to do.
        if outcome.is_ok() && *self.generation.lock().unwrap() != *self.indexed.lock().unwrap() {
            return self.refresh_now();
        }
        // ⚠⚠ Второй подход к отложенной уборке, и он сужает окно с «до следующего
        // запуска» до «как только кончился проход, который мешал». Выключение последней
        // папки не отказывает человеку, когда рабочий занят (см. `forget`), но текст
        // убранных папок остаётся на диске — а это ИЗВЛЕЧЁННОЕ СОДЕРЖИМОЕ документов,
        // которые у приложения забрали. Здесь проход уже закончился, значит замок
        // свободен и `stop_pass_source` теперь сработает.
        //
        // ⚠ Само по себе это НЕ лишнее рядом со стартовой уборкой: сеанс может длиться
        // сутками, и ждать перезапуска ради удаления чужого текста — не то поведение,
        // которое можно объяснить владельцу корпуса. Найдено ревью безопасности.
        // ⚠⚠ И ЗДЕСЬ ТОЖЕ, а не «вместо». Держатели мьютекса убирают за собой при его
        // отпускании (`collect_debris`), но когда включённых папок не осталось,
        // `reconcile_until_caught_up` выходит рано и НИ ОДИН держатель не запускается —
        // то есть убирать было бы некому. Попытка заменить одно другим уронила
        // собственный тест на этом же месте через пять минут после того, как ревью
        // предложило «привязать к отпусканию, а не к вызывающему». Верно и то и другое:
        // привязано к УСЛОВИЮ, а условие проверяется на каждом правдоподобном конце.
        self.discard_corpus_if_unused();
        outcome
    }

    /// Run passes until the index matches the folder list, or until one reports it did
    /// nothing. Returns the first error a pass produced.
    ///
    /// ⚠ The generation is recorded ONLY when a pass says there was no work left. A
    /// pass that merely ran may have stopped on the discovery budget with more to do,
    /// and glossa answers the same zeros when another process holds the lock — so
    /// «a pass happened» must never be read as «the index is current». Erring towards
    /// one pass too many is cheap; erring towards a silent «done» is what broke this.
    fn reconcile_until_caught_up(&self) -> Result<(), String> {
        loop {
            let target = *self.generation.lock().unwrap();
            if self.enabled_folders().is_empty() {
                // Nothing to walk: `forget` has already dealt with the index.
                *self.indexed.lock().unwrap() = target;
                return Ok(());
            }
            let did_work = self.run_one_pass()?;
            if !did_work {
                // ⚠⚠ Record the target this turn aimed at, then check whether the list
                // moved WHILE the pass ran. Returning here unconditionally loses that
                // bump: whoever made it had already been turned away by the running
                // flag, so nobody would come back for it — the index would sit behind
                // the list with the indexing line lit and no pass ever starting. That
                // is the endless indexing this whole change exists to remove, rebuilt
                // one level up. Found by review, not by me.
                *self.indexed.lock().unwrap() = target;
                if *self.generation.lock().unwrap() == target {
                    return Ok(());
                }
                continue;
            }
            // Something moved; if the list moved too, the next turn targets the newer
            // generation instead of recording a stale one.
        }
    }

    /// Сбор при запуске: проход, а если он не удался — ещё несколько попыток.
    ///
    /// ⚠⚠ Прежде здесь был один проход, и его исход выбрасывался (`let _ =`). А
    /// единственная частая причина неудачи — чужой замок: рабочий-сирота от прошлого
    /// запуска. Проход падал, `updated_at` оставался пустым, и повторять было некому:
    /// стартовый проход бывает один. Отсюда «индекс ещё собирается» до следующего
    /// перезапуска, а при живучем сироте — навсегда. Задание ОС (`worker_job`) сирот
    /// убирает, но полагаться на один шанс всё равно нельзя: замок могла взять и
    /// вторая копия приложения.
    ///
    /// ⚠ Попыток ЧЕТЫРЕ, с растущей паузой, и каждая неудача пишется. Вечный молчаливый
    /// повтор — антицель спеки: он превращает громкую поломку в тихую.
    pub fn collect_at_startup(self: &Arc<Self>) {
        const ATTEMPTS: u32 = 4;
        let mut pause = std::time::Duration::from_secs(5);
        for attempt in 1..=ATTEMPTS {
            let Err(why) = self.refresh_now() else {
                break;
            };
            if attempt == ATTEMPTS {
                tracing::warn!(
                    target: "volt_file_search",
                    attempts = ATTEMPTS,
                    why = %why,
                    "стартовый сбор не удался; поиск ответит, когда папку тронут или приложение перезапустят"
                );
                break;
            }
            tracing::warn!(
                target: "volt_file_search",
                attempt,
                retry_in_secs = pause.as_secs(),
                why = %why,
                "стартовый сбор не удался, повторю"
            );
            std::thread::sleep(pause);
            pause *= 3;
        }
        // ⚠ И после провала всех попыток тоже: догнать индекс — забота их службы в
        // рабочем процессе, а наблюдать за корнями надо и тогда, когда стартовый сбор
        // не состоялся. Самая частая причина его отказа — замок, который ещё держит
        // рабочий прошлого запуска, и он отпустится сам.
        self.watch_roots();
    }

    /// Спрашивать, открываются ли папки вообще.
    ///
    /// ⚠⚠ Всё, что осталось от нашего обслуживания. Проходы свежести ведёт теперь
    /// `Freshness::run` в рабочем процессе — её расписание, её доля нагрузки, её
    /// очередь. Но корни она не проверяет, а шару, отвалившуюся при ОТКРЫТОМ
    /// приложении, не замечает больше никто: сбор заводят сдвиг поколения или
    /// перезапуск, а выдача проверять не может — `read_dir` по мёртвой шаре съел бы
    /// весь её трёхсекундный бюджет. Удалить этот цикл заодно со своим обслуживанием
    /// значило бы вернуть «недоступная папка выглядит как пустая» — дефект, который
    /// эта же поставка и закрыла.
    ///
    /// ⭐ Прохода здесь нет: `PassKind::Roots` отвечает одним `read_dir` на корень, не
    /// трогая ни замка, ни очереди. Поэтому цикл дешёвый и поэтому он ровный.
    fn watch_roots(self: &Arc<Self>) {
        let state = Arc::clone(self);
        std::thread::spawn(move || loop {
            std::thread::sleep(ROOT_CHECK_EVERY);
            state.watch_tick();
        });
    }

    /// Один круг наблюдения. Тело вынесено из потока, чтобы его можно было ПРОВЕРИТЬ:
    /// поток спит минуту, и охранять в нём нечего.
    ///
    /// ⚠ Первая редакция держала всё это внутри `loop`, и тест звал внутренние методы
    /// по отдельности — то есть охранял кирпичи, а не проводку. Проверка мутацией это
    /// и показала: вызов можно было убрать из цикла, и ни один тест не падал.
    fn watch_tick(&self) {
        // Ответа нет — оставляем прежний. Самая частая причина молчания здесь:
        // проход уже идёт, а вставать за ним в очередь нельзя — сбор идёт до
        // схождения, то есть до часа.
        if let Some(unreachable) = self.roots_that_do_not_open() {
            let blockers_are_back = self.blockers_are_back(&unreachable);
            *self.unreachable.lock().unwrap() = unreachable;
            if blockers_are_back {
                self.request_sweep_after_access_returned();
            }
        }
        // ⚠⚠ Доводим ЛЮБУЮ взведённую сверку, чьей бы она ни была. Повод её взвести
        // есть у троих: человек нажал «сверить», старт нашёл отставшую схему, отказ
        // вернул просьбу на место. А довести её было некому: все семь вызовов
        // `refresh_now` ручные, ни одного по таймеру. Чаще всего она гибла на
        // `Contended` — замок держал НАШ ЖЕ рабочий, его служба, — и инструмент уже
        // успел ответить «Сверка запущена». Этот цикл — единственный таймер в
        // процессе, и теперь обещание выполняется им.
        self.finish_any_requested_sweep();
    }

    /// Вернулись ли папки, из-за которых отказала пересборка.
    ///
    /// ⚠ «Ни одной из названных среди недоступных» — а не «все открылись»: папку могли
    /// за это время удалить или выключить, и тогда её вообще нет в наборе корней.
    /// Спрашивать надо о препятствии, а не о папке.
    fn blockers_are_back(&self, unreachable: &HashMap<String, String>) -> bool {
        match self.rebuild_declined.lock().unwrap().as_ref() {
            Some(blockers) => blockers.iter().all(|label| !unreachable.contains_key(label)),
            None => false,
        }
    }

    /// Повторить пересборку, не дожидаясь человека.
    ///
    /// ⚠⚠ Без этого «верните доступ» было бы ложью о последствии. Пересборку по
    /// отставшей схеме заводит СТАРТ приложения, а `refresh_now` зовут ровно три места
    /// и ни одного по таймеру: старт, добавление папки, ручная сверка. Служба свежести
    /// тут не помогает — она ведёт проходы, а пересборка другая работа. То есть человек
    /// поднял бы шару, а индекс остался бы отставшим до перезапуска, молча отдавая
    /// старые байты по новым правилам разбора.
    ///
    /// ⚠ Идёт ПРЯМО В ЭТОМ потоке, а не в своём: так не бывает двух перекрывающихся
    /// пересборок. Цена — список недоступных папок стоит неподвижно, пока идёт
    /// пересборка, а она на большом корпусе до часа. Своим потоком цена была бы хуже:
    /// вторая пересборка поверх идущей.
    fn request_sweep_after_access_returned(&self) {
        match self.request_sweep() {
            Ok(()) => tracing::info!(target: "volt_file_search", "папки открылись — пересборка взведена"),
            Err(why) => tracing::debug!(target: "volt_file_search", why = %why, "повтор пересборки не заведён"),
        }
    }

    /// Довести взведённую сверку, если она есть.
    ///
    /// ⚠ Просьба ЧИТАЕТСЯ, а не снимается: снимает её сам проход, и только пройдя.
    /// Отказ вернёт её на место, и следующий круг попробует снова — так она и
    /// переживает занятый замок, который и был самой частой причиной её гибели.
    ///
    /// ⚠ Идёт В ЭТОМ потоке: сверка на большом корпусе до часа, и второй её
    /// экземпляр поверх идущего был бы хуже, чем сдвинутый на круг опрос корней.
    fn finish_any_requested_sweep(&self) {
        if !*self.sweep_requested.lock().unwrap() {
            return;
        }
        tracing::info!(target: "volt_file_search", "довожу взведённую сверку");
        if let Err(why) = self.refresh_now() {
            // ⚠ Не `warn`: занятый замок здесь — самый обычный исход, а не беда.
            // Просьба осталась взведённой, и следующий круг повторит.
            tracing::debug!(target: "volt_file_search", why = %why, "сверка не прошла, попробую снова");
        }
    }

    /// Какие папки не открываются, как `(метка, причина)`; `None` — спросить не вышло.
    fn roots_that_do_not_open(&self) -> Option<HashMap<String, String>> {
        match self.ask_for_pass(super::worker_wire::PassKind::Roots) {
            // ⚠ `None` в ответе значит «не собирали», и для этого вида работы это
            // невозможно: собрать корни — вся его работа. Отказ прочитается как отказ.
            Ok(Some(summary)) => summary.unreachable.map(|roots| roots.into_iter().collect()),
            Ok(None) => None,
            Err(why) => {
                tracing::debug!(target: "volt_file_search", why = %why, "корни не опрошены");
                None
            }
        }
    }

    /// One pass, reporting whether it changed anything.
    fn run_one_pass(&self) -> Result<bool, String> {
        // ⚠⚠ The pass no longer happens here. It is asked of the worker, which runs it
        // in its own process at a lowered priority; this process stays a reader. The
        // job asked for is the UNBUDGETED one — a folder change has nobody waiting on
        // it, and a three-second budget would hand most of a large folder back.
        // Если просили сверку — этот проход идёт по СОДЕРЖИМОМУ. Просьба одноразовая:
        // гасится ЗДЕСЬ, до вызова, иначе отказ рабочего оставил бы её взведённой навсегда
        // и каждый последующий проход стал бы полным обходом.
        let sweeping = std::mem::take(&mut *self.sweep_requested.lock().unwrap());
        let summary = if sweeping {
            // ⚠⚠ Просьба возвращается на место, если спросить не вышло. Гасить её до
            // вызова обязательно — иначе отказ рабочего оставил бы сверку взведённой
            // навсегда, и каждый следующий проход стал бы полным обходом. Но просто
            // потерять её тоже нельзя: человек уже услышал «сверка запущена», а
            // причиной отказа бывает занятый на секунду замок. Один отказ не должен
            // стоить просьбы.
            match self.ask_for_sweep(None) {
                Ok(summary) => summary,
                Err(why) => {
                    *self.sweep_requested.lock().unwrap() = true;
                    return Err(why);
                }
            }
        } else {
            let Some(summary) = self.ask_for_pass(super::worker_wire::PassKind::Collecting)? else {
                // ⚠⚠ No pass happened. Returning "nothing to do" here would make
                // `reconcile_until_caught_up` record a generation the index never reached,
                // and nobody would come back for it — an empty index reported as current.
                // An error leaves the generation behind and says so.
                return Err(String::from("the indexing worker did not take the pass"));
            };
            summary
        };
        let did_work = summary.did_work;
        // ⚠ Штамп сбрасывается, а не карта записывается: пересчёт сделает
        // `documents_now` при ближайшем чтении, и сделает его ОДНИМ путём — тем же,
        // которым подхватывается работа службы. Два пути сюда уже приводили к тому,
        // что один из них отставал молча.
        self.documents.lock().unwrap().0 = None;
        *self.updated_at.lock().unwrap() = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .ok()
            .map(|since| since.as_millis() as u64);
        // ⚠⚠ Только когда проход их СОБИРАЛ. `None` значит «не знаю», и замещать им
        // уже собранное нельзя: сверка приходит сюда тем же путём, своих нечитаемых
        // не перечисляет, и раньше её ответ стирал список обычного прохода —
        // человек видел «всё прочиталось». Условие стоит у охраняемого значения, а
        // не в словах у того, кто сюда пишет.
        if let Some(unreadable) = summary.unreadable {
            *self.unreadable.lock().unwrap() = unreadable
                .into_iter()
                .map(|(path, why)| UnreadableFile { path, why })
                .collect();
        }
        if let Some(unreachable) = summary.unreachable {
            *self.unreachable.lock().unwrap() = unreachable.into_iter().collect();
        }
        Ok(did_work)
    }

    /// The engine, for a measurement probe. Tests only.
    #[cfg(test)]
    pub fn with_engine_for_measurement<T>(&self, run: impl FnOnce(&Engine) -> Result<T, String>) -> Result<T, String> {
        self.with_engine(run)
    }

    /// One retrieval call. `kind` is the tool name the client asked for; the
    /// limits are the client's, not the model's, and arrive already applied.
    pub fn query(&self, kind: &str, argument: &str) -> Result<String, String> {
        // A retrieval tool always answers the model in text. The client only
        // advertises these tools once a folder is configured, so this sentence is
        // for the window where the last one was just turned off.
        if self.enabled_folders().is_empty() {
            return Ok(String::from("File search has no enabled folders."));
        }
        // ⚠⚠ Before anything is read: an index that holds nothing must not answer
        // "nothing found". Checked ahead of the worker so the answer costs nothing on
        // the one path where there is certainly nothing to find.
        //
        // ⚠⚠ The question is asked of the MANIFEST, not of `updated_at`. That field
        // means "a pass finished in THIS process", and it is reset at every launch
        // while the index on disk is not — so a ready index answered "still
        // collecting" on every start, and forever whenever the one boot pass failed.
        // See `index_has_documents`.
        if !self.index_has_documents() {
            return Ok(String::from(STILL_COLLECTING));
        }
        // Freshness before serving, with THEIR budget: somebody is waiting on this
        // answer, so the pass may hand the rest to the next one. A refusal is not
        // fatal — a slightly stale answer beats no answer — but it is recorded.
        match self.ask_for_pass(super::worker_wire::PassKind::Serving) {
            // No pass: the worker is mid-collection, or the window has not elapsed.
            // Both are normal and both mean "answer from what is there".
            Ok(None) | Ok(Some(_)) => {}
            Err(why) => {
                tracing::warn!(target: "volt_file_search", why = %why, "serving from the index without a fresh pass")
            }
        }
        self.with_engine(|engine| {
            let answer = match kind {
                "search" => engine.search(argument, 50),
                "read" => engine.read(argument, false).map(|out| out.text),
                "grep" => engine.grep(argument, 6),
                "glob" => engine.glob(argument),
                other => return Err(format!("unknown file-search tool: {other}")),
            };
            answer.map(within_budget).map_err(|error| error.to_string())
        })
    }

    /// The cited document itself. Base64 is the webview's only way to receive
    /// bytes over the IPC, and the limit is the client's: a document the
    /// attachment store would refuse is cut here.
    ///
    /// ⚠ `with_bytes = false` — обычный путь доставки: чипу и модели байты не
    /// нужны вовсе, им довольно заметки, имени, типа и размера. Байты просит
    /// только просмотр и «Скачать», и просит их тогда, когда человек нажал.
    pub fn source_for_delivery(
        &self,
        reference: &str,
        with_bytes: bool,
    ) -> Result<DeliveredSource, String> {
        let file = self.source(reference, MAX_SOURCE_BYTES)?;
        Ok(DeliveredSource::from_file(file, with_bytes))
    }

    /// Find documents by name, extension or recency. Separate from `query`
    /// because it takes three optional knobs rather than one string.
    pub fn find(
        &self,
        pattern: Option<String>,
        extensions: Vec<String>,
        changed_within: Option<String>,
    ) -> Result<String, String> {
        if self.enabled_folders().is_empty() {
            return Ok(String::from("File search has no enabled folders."));
        }
        self.with_engine(|engine| {
            engine
                .find(pattern.as_deref(), &extensions, changed_within.as_deref())
                .map(within_budget)
                .map_err(|error| error.to_string())
        })
    }

    /// A chunk, with the images glossa returns for it.
    ///
    /// `page_image` is the model's own call, exactly as glossa's `read` describes
    /// it to the agent: ask for the page as a picture when a PDF table is hard to
    /// read as text. ⚠ It is NOT a property of the model that is answering. Forcing
    /// it on whenever the model could read pictures made every `.docx` read fail —
    /// glossa renders a page for PDFs only — and took the chunk's text down with
    /// it, leaving the agent to work around its own reading tool.
    /// ⚠⚠ Перед ответом — сверка подписи, точно как у glossa перед её `read`
    /// (`mcp`, сверка подписи перед `read`). Читаем мы ТЕМ ЖЕ `tools::read`, что и она; разница была
    /// ровно в этой одной строке перед ним — и именно она решает, отдаст ли чтение
    /// прошлую редакцию молча.
    ///
    /// Три исхода, и молчаливого старого среди них НЕТ:
    /// не менялся — отвечаем как раньше, рабочего не трогая; менялся и рабочий
    /// свободен — починили и отдали свежее; менялся и рабочий занят — прежний текст
    /// с оговоркой ПЕРВОЙ СТРОКОЙ.
    ///
    /// ⚠ Оговорка именно впереди, а не в хвосте: `within_budget` дописывает свою
    /// строку ПОСЛЕ обрезки, так что на большом документе хвост срезало бы.
    ///
    /// ⚠ `try_lock` внутри `ask_for_sweep` здесь обязателен: блокирующее ожидание
    /// повесило бы вызов инструмента на всю длину идущего сбора — час на большой папке.
    pub fn read(&self, reference: &str, page_image: bool) -> Result<ReadOut, String> {
        let caveat = self.freshen_one_document(reference);
        let out = self.read_from_index(reference, page_image)?;
        Ok(match caveat {
            Some(line) => ReadOut {
                text: within_budget(format!("{line}

{}", out.text)),
                ..out
            },
            None => out,
        })
    }

    /// Текст документа для ПАНЕЛИ: то, по чему документ и нашёлся, без обвязки,
    /// написанной для модели. Чем это отличается от `read` — в
    /// `Engine::document_text`.
    ///
    /// Свежесть берётся тем же швом, что и у чтения: документ, правленный после
    /// индексации, перечитывается, прежде чем его текст уйдёт в панель. Оговорка при
    /// этом ОТБРАСЫВАЕТСЯ — она адресована модели («позови files_index»), а человеку
    /// в предпросмотре сказать ею нечего: рядом с ним стоит «Скачать», которое всегда
    /// отдаёт подлинник с диска.
    pub fn document_text(&self, reference: &str) -> Result<String, String> {
        let _ = self.freshen_one_document(reference);
        self.with_engine(|engine| {
            engine
                .document_text(reference, MAX_PREVIEW_TEXT_BYTES)
                .map_err(|error| error.to_string())
        })
    }

    /// Подпись документа, как её запомнил манифест, ЧЕРЕЗ КЕШ.
    ///
    /// ⚠⚠ Кеш здесь не украшение. `Manifest::load` читает и разбирает ВЕСЬ файл в
    /// `BTreeMap` — на трёх с половиной тысячах документов это около полумегабайта и
    /// столько же размещений ключей, и без кеша это платит КАЖДОЕ чтение, включая
    /// чтение неправленного документа. Я выпустил так и поправил тем же днём.
    ///
    /// Сбрасывается по СОБСТВЕННЫМ времени правки и размеру `manifest.json` — один
    /// `metadata()` вместо разбора. Это безопасно: писатель один (рабочий),
    /// `Manifest::save` публикует атомарно переименованием, а коммит индекса идёт ДО записи
    /// манифеста, так что кеш не может оказаться свежее индекса. У glossa такой же кеш есть
    /// в серверном лице, с тестом `baseline_sig_caches_until_manifest_mtime_moves`.
    fn recorded_sig(&self, key: &str) -> Option<glossa::index::manifest::FileSig> {
        self.with_manifest(|manifest| manifest.files.get(key).copied())
            .flatten()
    }

    /// Прочитать манифест через кеш. `None` — манифеста нет или он нечитаем.
    fn with_manifest<T>(&self, read: impl FnOnce(&glossa::index::manifest::Manifest) -> T) -> Option<T> {
        let file = self.state_base.join(".glossa").join("manifest.json");
        let stamp = std::fs::metadata(&file)
            .and_then(|meta| Ok((meta.modified()?, meta.len())))
            .ok()?;
        let mut cached = self.manifest_cache.lock().unwrap();
        if cached.as_ref().map(|(seen, _)| *seen) != Some(stamp) {
            *cached = Some((stamp, glossa::index::manifest::Manifest::load(&self.state_base)));
        }
        cached.as_ref().map(|(_, manifest)| read(manifest))
    }

    /// Когда индекс последний раз писали — по СОБСТВЕННОЙ записи манифеста.
    ///
    /// ⚠ Не время правки файла: манифест сам проставляет `written_at` при
    /// сохранении, и это запись о событии, а не о файле. Секунды у него,
    /// миллисекунды у нас — отсюда умножение.
    fn manifest_written_at(&self) -> Option<u64> {
        self.with_manifest(|manifest| manifest.written_at)
            .filter(|written| *written > 0)
            .map(|written| written * 1000)
    }

    /// Есть ли в индексе хоть что-нибудь — факт ДИСКА, а не этого запуска.
    ///
    /// ⚠⚠ Раньше на этот вопрос отвечал `updated_at`, то есть «проход завершился
    /// В ЭТОМ запуске процесса». Он обнуляется при каждом старте, а индекс — нет.
    /// Поэтому свежезапущенное приложение с полностью готовым индексом отвечало
    /// человеку «документов: считаю…, обновлено: никогда», а модели — «индекс ещё
    /// собирается», и это держалось до конца стартового прохода. Если же тот
    /// падал (например, замок держал рабочий-сирота), то навсегда.
    ///
    /// Манифест переживает перезапуск, потому что он и есть запись о том, что
    /// проиндексировано. Читается через тот же кеш, что и подписи документов.
    pub fn index_has_documents(&self) -> bool {
        self.with_manifest(|manifest| !manifest.files.is_empty())
            .unwrap_or(false)
    }

    /// Если документ разошёлся с индексом — попросить рабочего его перечитать.
    /// Возвращает строку оговорки, когда починить не вышло.
    fn freshen_one_document(&self, reference: &str) -> Option<String> {
        let (key, on_disk) = self
            .with_engine(|engine| Ok(engine.document_key_and_disk_sig(reference)))
            .ok()
            .flatten()?;
        // `None` — документа в манифесте нет вовсе: чинить нечего, его и не читали.
        if self.recorded_sig(&key)? == on_disk {
            return None;
        }
        let stale = key;
        match self.ask_for_sweep(Some(stale)) {
            Ok(_) => None,
            Err(why) => {
                tracing::info!(target: "volt_file_search", why = %why, "правленный документ отдан прежней редакцией");
                Some(String::from(EDITED_NOTICE))
            }
        }
    }

    fn read_from_index(&self, reference: &str, page_image: bool) -> Result<ReadOut, String> {
        self.with_engine(|engine| {
            engine
                .read(reference, page_image)
                // ⚠⚠ The cap belongs on EVERY path that hands the model text, not on the
                // one that happened to be fixed first. It went onto `query` alone, and
                // review found `read` and `find` walking straight past it — the fourth
                // time in this delivery that an invariant was attached to a caller
                // instead of to the thing it guards. One chunk can be a whole file.
                .map(|out| ReadOut {
                    text: within_budget(out.text),
                    ..out
                })
                .map_err(|error| error.to_string())
        })
    }

    pub fn source(&self, reference: &str, max_bytes: u64) -> Result<SourceFile, String> {
        self.with_engine(|engine| {
            engine
                .source_file(reference, max_bytes)
                .map_err(|error| error.to_string())
        })
    }

    /// Open the index for the folders as they stand right now. Opening per call is what
    /// makes a just-enabled folder searchable without a restart, and what hands the
    /// engine the current enabled set, which is where the filter comes from.
    ///
    /// ⚠ It is NOT what silences a just-disabled one — this comment claimed that, and it
    /// was measured false: the index keeps the folder's documents and glossa answers out
    /// of the index. `label_filter` is what silences it. The index itself is on disk, so
    /// opening per call is cheap either way.
    fn with_engine<T>(&self, run: impl FnOnce(&Engine) -> Result<T, String>) -> Result<T, String> {
        let folders = self.enabled_folders();
        if folders.is_empty() {
            return Err(String::from("File search has no enabled folders."));
        }
        let engine = Engine::open(&folders, &self.state_base).map_err(|error| error.to_string())?;
        run(&engine)
    }

    /// Число документов, пересчитанное, если индекс с прошлого раза менялся.
    ///
    /// ⚠⚠ Признак изменения — штамп манифеста, и другого у окна нет: работу делает
    /// служба в чужом процессе, она не шлёт сюда ничего. Пересчёт стоит открытия
    /// индекса, поэтому он происходит ровно тогда, когда есть что пересчитывать;
    /// в покое это один `stat`.
    ///
    /// ⚠ Манифеста нет вовсе — отдаём, что помним: так на свежем корпусе, где
    /// проход ещё не дописал первую версию.
    fn documents_now(&self) -> HashMap<String, usize> {
        let stamp = std::fs::metadata(self.state_base.join(".glossa").join("manifest.json"))
            .and_then(|meta| Ok((meta.modified()?, meta.len())))
            .ok();
        let mut cached = self.documents.lock().unwrap();
        if stamp.is_some() && cached.0 != stamp {
            let counted = self.count_per_folder();
            *cached = (stamp, counted);
        }
        cached.1.clone()
    }

    /// How many documents each enabled folder has in the index, asked of the
    /// index itself: one pass reports a single total for every root together.
    ///
    /// ⚠ ONE engine for the whole map. `with_engine` opens the index, so calling
    /// it per folder opened the same index once per folder — work that grows with
    /// the number of folders for an answer that does not.
    ///
    /// ⚠ Every folder is counted, enabled or not. A disabled one used to be left out
    /// on the grounds that switching it off drops its documents — which was only ever
    /// true as a side effect of the full reindex the one-shot entry point performed, and
    /// is not true now: the text stays until a pass reaches it. The card reports that as
    /// `still_indexed`, so the number has to be taken.
    fn count_per_folder(&self) -> HashMap<String, usize> {
        let folders = self.folders.lock().unwrap().clone();
        if folders.is_empty() {
            return HashMap::new();
        }
        // The engine is opened over the ENABLED roots — `count_under` globs the index by
        // key prefix, which no root list restricts, so a disabled folder is countable
        // through it. With nothing enabled there is no engine, and no index either:
        // `forget` deletes it outright, so an empty map is the honest answer.
        self.with_engine(|engine| {
            Ok(folders
                .iter()
                .map(|folder| {
                    let found = engine.count_under(&folder.label).unwrap_or(0);
                    (folder.label.clone(), found)
                })
                .collect())
        })
        // ⚠ Неудача ОТКРЫТИЯ индекса — не «ноль документов»: пустая карта оставляет
        // карточки в состоянии «считаю…» навсегда, хотя проход завершился, и человек
        // не узнаёт ни числа, ни причины. Молчаливый отказ прямо запрещён спекой.
        .unwrap_or_else(|why| {
            tracing::warn!(target: "volt_file_search", why = %why, "документы не сосчитаны");
            HashMap::new()
        })
    }

    fn enabled_folders(&self) -> Vec<FolderSpec> {
        self.folders
            .lock()
            .unwrap()
            .iter()
            .filter(|folder| folder.enabled)
            .cloned()
            .collect()
    }
}

#[cfg(test)]
mod worker_routing_tests {
    use std::sync::{Arc, Mutex};

    use super::*;
    use crate::file_search::worker_wire::{PassSummary, Response};

    /// A pass source that answers without a process. ⚠⚠ The reason this seam exists
    /// at all: `WorkerHandle::spawn` re-invokes `current_exe()`, which under
    /// `cargo test` is the TEST binary — a test that span a real worker would run the
    /// whole suite again, and that one again, until the machine gave out.
    #[derive(Clone, Default)]
    struct FakeWorker {
        budgeted: Arc<Mutex<usize>>,
        collecting: Arc<Mutex<usize>>,
        /// Сколько раз спросили ОДНИ корни, без прохода.
        root_checks: Arc<Mutex<usize>>,
        root_pushes: Arc<Mutex<usize>>,
        stops: Arc<Mutex<usize>>,
        sweeps: Arc<Mutex<usize>>,
        last_sweep_path: Arc<Mutex<Option<String>>>,
        documents: usize,
        /// Ячейка хода — тест кладёт в неё сам, как это делает провод.
        progress: super::super::worker_wire::ProgressCell,
        /// Что ОБЫЧНЫЙ проход отчитается собравшим.
        ///
        /// ⚠ Ставится тестом ПОСЛЕ добавления папки: путь нечитаемого обязан
        /// начинаться с её метки, иначе `belongs_to` его отсеет и тест позеленеет
        /// ни от чего. Поэтому поле за мьютексом, а не значением в конструкторе.
        unreadable: Arc<Mutex<Vec<(String, String)>>>,
        unreachable: Arc<Mutex<Vec<(String, String)>>>,
        /// Чем ответить на сверку ВСЕЙ базы: `Some((метки, всего))` — отказом.
        decline: Arc<Mutex<Option<(Vec<String>, usize)>>>,
    }

    impl PassSource for FakeWorker {
        fn set_roots(&self, _roots: Vec<FolderSpec>) -> Result<(), String> {
            *self.root_pushes.lock().unwrap() += 1;
            Ok(())
        }

        fn freshen(&self, kind: super::super::worker_wire::PassKind) -> Result<Response, String> {
            // Как у настоящего рабочего: у этого вида прохода нет вовсе, и считать
            // его бюджетным значило бы спрятать ровно то, что тесты ниже проверяют.
            if kind == super::super::worker_wire::PassKind::Roots {
                *self.root_checks.lock().unwrap() += 1;
                return Ok(Response::Done(PassSummary {
                    documents: 0,
                    did_work: false,
                    unreadable: None,
                    unreachable: Some(self.unreachable.lock().unwrap().clone()),
                }));
            }
            if kind.budgeted() {
                *self.budgeted.lock().unwrap() += 1;
            } else {
                *self.collecting.lock().unwrap() += 1;
            }
            Ok(Response::Done(PassSummary {
                documents: self.documents,
                did_work: false,
                unreadable: Some(self.unreadable.lock().unwrap().clone()),
                unreachable: Some(self.unreachable.lock().unwrap().clone()),
            }))
        }

        fn reindex(&self, path: Option<String>) -> Result<Response, String> {
            *self.sweeps.lock().unwrap() += 1;
            let whole_base = path.is_none();
            *self.last_sweep_path.lock().unwrap() = path;
            if whole_base {
                if let Some((unreachable, total)) = self.decline.lock().unwrap().clone() {
                    return Ok(Response::Declined { unreachable, total });
                }
            }
            Ok(Response::Done(PassSummary {
                documents: self.documents,
                did_work: true,
                unreadable: None,
                unreachable: None,
            }))
        }

        fn progress_cell(&self) -> super::super::worker_wire::ProgressCell {
            super::super::worker_wire::ProgressCell::clone(&self.progress)
        }

        fn stop(&self) {
            *self.stops.lock().unwrap() += 1;
        }
    }

    /// Папка с меткой, и уже отданным проходом итогом. Два теста ниже отличаются
    /// только тем, ЧТО проход отчитался собравшим.
    fn folder_after_a_pass(
        state: &tempfile::TempDir,
        dir: &tempfile::TempDir,
        fake: &FakeWorker,
        fill: impl FnOnce(&FakeWorker, &str),
    ) -> FileSearch {
        let search = FileSearch::new(state.path().to_path_buf());
        search.attach_pass_source(Box::new(fake.clone()));
        let folder = search.add(dir.path(), None).expect("folder added");
        fill(fake, &folder.label);
        // ⚠⚠ `run_one_pass`, а НЕ `refresh_now`: второй гонит цикл до схождения, и
        // проход, идущий следом за сверкой, заполнял список заново — тест был зелен
        // и со снятым предохранителем. Здесь проверяется, что делает ОДИН ответ, и
        // ровно поэтому применить его надо один раз.
        search.run_one_pass().expect("pass");
        search
    }

    /// Список папок, записанный как есть, чтобы проверить ЧТЕНИЕ, а не запись.
    fn write_folders(state: &tempfile::TempDir, json: &str) {
        std::fs::write(folders_file(state.path()), json).expect("folders.json");
    }

    /*
     * ⚠⚠ Метка — это и префикс ключа документа, и то, по чему идёт отбор включённых
     * папок. Две папки с одной меткой означают, что документы ВЫКЛЮЧЕННОЙ достижимы
     * через метку включённой: выключатель пробит. Первая редакция починки звала
     * `label_for(.., &[])` — с пустым списком занятых, — и столкновение было
     * достижимо. Нашла это проверка безопасности на уже отправленном коммите.
     */
    #[test]
    fn a_repaired_label_does_not_collide_with_a_good_one_that_comes_after_it() {
        // ⚠ Плохая запись стоит ПЕРВОЙ: «занятые по ходу дела» этот случай не ловят,
        // потому что годная метка, с которой она столкнётся, ещё не встретилась.
        let state = tempfile::tempdir().expect("state");
        write_folders(
            &state,
            r#"[
                {"label": "..", "path": "C:\\odin\\Документы", "enabled": false},
                {"label": "Документы", "path": "C:\\dva\\Документы", "enabled": true}
            ]"#,
        );

        let folders = load_folders(state.path());

        assert_eq!(folders.len(), 2);
        assert_ne!(
            folders[0].label, folders[1].label,
            "починенная метка столкнулась с чужой — выключатель пробит"
        );
        assert!(super::super::config::label_is_usable(&folders[0].label));
    }

    #[test]
    fn two_repaired_labels_with_the_same_basename_stay_apart() {
        let state = tempfile::tempdir().expect("state");
        write_folders(
            &state,
            r#"[
                {"label": "..", "path": "C:\\odin\\Отчёты", "enabled": true},
                {"label": ".", "path": "C:\\dva\\Отчёты", "enabled": true}
            ]"#,
        );

        let folders = load_folders(state.path());

        assert_eq!(folders.len(), 2);
        assert_ne!(folders[0].label, folders[1].label, "две починки дали одну метку");
        for folder in &folders {
            assert!(super::super::config::label_is_usable(&folder.label), "{}", folder.label);
        }
    }




    #[test]
    fn checking_the_roots_asks_for_no_pass_at_all() {
        // ⚠⚠ Вопрос о корнях и отделился затем, чтобы перестать платить проходом за
        // ответ на него. Наше обслуживание ушло, проходы ведёт их служба со своей
        // долей нагрузки — проход, добавленный здесь, лёг бы поверх её расписания, и
        // обход шары пошёл бы чаще, чем они отмерили.
        let state = tempfile::tempdir().expect("state");
        let dir = corpus();
        let fake = FakeWorker::default();
        let search = FileSearch::new(state.path().to_path_buf());
        search.attach_pass_source(Box::new(fake.clone()));
        let folder = search.add(dir.path(), None).expect("folder added");
        *fake.unreachable.lock().unwrap() = vec![(folder.label.clone(), String::from("Отказано в доступе"))];

        let answer = search.roots_that_do_not_open().expect("корни опрошены");

        assert_eq!(answer.get(&folder.label).map(String::as_str), Some("Отказано в доступе"));
        assert_eq!(*fake.root_checks.lock().unwrap(), 1, "спрошены корни");
        assert_eq!(*fake.budgeted.lock().unwrap(), 0, "и ни одного бюджетного прохода");
        assert_eq!(*fake.collecting.lock().unwrap(), 0, "и ни одного сбора");
        assert_eq!(*fake.sweeps.lock().unwrap(), 0, "и не сверка");
    }

    #[test]
    fn a_root_check_steps_aside_rather_than_waiting_for_a_pass_in_flight() {
        // ⚠⚠ Опрос обязан уйти, а не встать в очередь на мьютексе источника. Очередь
        // на этом самом мьютексе — дефект, который в этой поставке уже являлся: сбор
        // идёт до схождения, то есть до часа, и ждущий его цикл простоял бы всё это
        // время, а ответ всё равно устарел бы к своему приходу.
        let state = tempfile::tempdir().expect("state");
        let dir = corpus();
        let fake = FakeWorker::default();
        let search = FileSearch::new(state.path().to_path_buf());
        search.attach_pass_source(Box::new(fake.clone()));
        search.add(dir.path(), None).expect("folder added");

        let held = search.pass_source.lock().unwrap();
        let answer = search.roots_that_do_not_open();
        drop(held);

        // Наблюдаемое, а не «не упало»: рабочего не спросили, и вызов всё-таки вернулся.
        assert!(answer.is_none(), "ответа нет — прежний остаётся на месте");
        assert_eq!(*fake.root_checks.lock().unwrap(), 0, "рабочего не спросили");
    }

    /// Папка добавлена, сверка всей базы отклонена названной папкой.
    fn after_a_declined_rebuild(state: &tempfile::TempDir, dir: &tempfile::TempDir, fake: &FakeWorker) -> Arc<FileSearch> {
        let search = Arc::new(FileSearch::new(state.path().to_path_buf()));
        search.attach_pass_source(Box::new(fake.clone()));
        let folder = search.add(dir.path(), None).expect("folder added");
        *fake.decline.lock().unwrap() = Some((vec![folder.label.clone()], 1));
        search.request_sweep().expect("сверка заведена");
        assert!(search.run_one_pass().is_err(), "отклонённая пересборка — это отказ");
        search
    }

    #[test]
    fn a_declined_rebuild_remembers_which_folders_blocked_it() {
        // ⚠⚠ Это СОСТОЯНИЕ, а не событие: пересборку заводит старт приложения и бросает
        // в фон, а человек открывает настройки через час. Не запомнив, мы не смогли бы
        // ни сказать ему, ни повторить.
        let state = tempfile::tempdir().expect("state");
        let dir = corpus();
        let fake = FakeWorker::default();

        let search = after_a_declined_rebuild(&state, &dir, &fake);

        let blocked = search.rebuild_declined.lock().unwrap().clone().expect("отказ записан");
        assert_eq!(blocked.len(), 1, "названа ровно одна папка");
        assert_eq!(blocked[0], search.folders()[0].label, "и это та самая");
    }

    #[test]
    fn only_a_finished_rebuild_of_the_whole_base_clears_the_block() {
        // ⚠⚠ Путь снятия ОДИН и стоит у охраняемого значения. Один названный документ
        // пересборкой не является и о состоянии индекса не говорит ничего — сняв отказ
        // по нему, мы бы молча объявили индекс здоровым.
        let state = tempfile::tempdir().expect("state");
        let dir = corpus();
        let fake = FakeWorker::default();
        let search = after_a_declined_rebuild(&state, &dir, &fake);

        search.ask_for_sweep(Some(String::from("один-документ"))).expect("один документ");
        assert!(
            search.rebuild_declined.lock().unwrap().is_some(),
            "один документ отказа не снимает"
        );

        *fake.decline.lock().unwrap() = None;
        search.ask_for_sweep(None).expect("пересборка прошла");

        assert!(search.rebuild_declined.lock().unwrap().is_none(), "прошедшая пересборка снимает");
    }

    #[test]
    fn the_rebuild_waits_for_the_named_folders_to_open_again() {
        // ⚠⚠ Без повтора «верните доступ» было бы ложью о последствии: `refresh_now`
        // зовут три места и ни одного по таймеру, так что индекс остался бы отставшим
        // до перезапуска. Проверяется РЕШЕНИЕ повторять, а не сам проход: гонять
        // пересборку в тесте значило бы мерить подделку.
        let state = tempfile::tempdir().expect("state");
        let dir = corpus();
        let fake = FakeWorker::default();
        let search = after_a_declined_rebuild(&state, &dir, &fake);
        let blocked = search.folders()[0].label.clone();

        let still_down: HashMap<String, String> =
            [(blocked.clone(), String::from("Отказано в доступе"))].into_iter().collect();
        assert!(!search.blockers_are_back(&still_down), "пока лежит — не повторяем");

        assert!(search.blockers_are_back(&HashMap::new()), "открылась — повторяем");
    }

    #[test]
    fn a_folder_that_never_failed_does_not_trigger_a_retry() {
        // Обратная сторона: без отказа повторять нечего, и пустой список недоступных
        // не должен читаться как «препятствия ушли».
        let state = tempfile::tempdir().expect("state");
        let dir = corpus();
        let search = FileSearch::new(state.path().to_path_buf());
        search.attach_pass_source(Box::new(FakeWorker::default()));
        search.add(dir.path(), None).expect("folder added");

        assert!(!search.blockers_are_back(&HashMap::new()), "отказа не было — повторять нечего");
    }

    #[test]
    fn updated_comes_from_the_manifest_even_when_our_own_pass_is_newer() {
        // ⚠⚠ «Обновлено» значит «когда изменился индекс», а это факт ДИСКА: манифест
        // пишет тот, кто работу сделал. Раньше первым стояло значение в памяти —
        // «наш проход завершился», — и, раз поставленное, оно побеждало манифест
        // навсегда. Пока проходы вело окно, разницы не было. Теперь их ведёт служба
        // glossa в рабочем процессе, в память окна она не попадает ничем: человек
        // правил файл, вотчер срабатывал, манифест переписывался, а карточка
        // показывала время последнего похода ОКНА. Нашёл заказчик.
        let state = tempfile::tempdir().expect("state");
        let dir = corpus();
        let search = FileSearch::new(state.path().to_path_buf());
        search.attach_pass_source(Box::new(FakeWorker::default()));
        search.add(dir.path(), None).expect("folder added");

        // Проход окна ставит отметку «сейчас».
        search.run_one_pass().expect("pass");
        let ours = search.folders()[0].updated_at.expect("наш проход отметился");

        // А манифест на диске говорит про ДРУГОЕ, заведомо более раннее время.
        const WRITTEN_AT_SECS: u64 = 1_700_000_000;
        let glossa_dir = state.path().join(".glossa");
        std::fs::create_dir_all(&glossa_dir).expect("mkdir");
        std::fs::write(
            glossa_dir.join("manifest.json"),
            format!(r#"{{"files":{{}},"written_at":{WRITTEN_AT_SECS}}}"#),
        )
        .expect("manifest");

        let shown = search.folders()[0].updated_at.expect("карточка называет время");

        assert_eq!(
            shown,
            WRITTEN_AT_SECS * 1000,
            "карточка обязана брать время у манифеста, а не у своего прохода"
        );
        assert_ne!(shown, ours, "иначе проверка ничего не значит");
    }

    /// Положить манифест с заданным содержимым и вернуть папку с посчитанным числом.
    fn with_manifest_saying(state: &tempfile::TempDir, written_at: u64) {
        let dir = state.path().join(".glossa");
        std::fs::create_dir_all(&dir).expect("mkdir");
        std::fs::write(
            dir.join("manifest.json"),
            format!(r#"{{"files":{{}},"written_at":{written_at}}}"#),
        )
        .expect("manifest");
    }

    #[test]
    fn the_document_count_follows_the_index_not_our_own_pass() {
        // ⚠⚠ Считал это ровно один вызов — наш проход. Пока проходы вело окно, этого
        // хватало. Теперь их ведёт служба glossa в чужом процессе: человек правил
        // корпус, вотчер его индексировал, а карточка показывала прежнее число, пока
        // окно не сходит само. Признак «индекс менялся» у окна ровно один — штамп
        // манифеста, и теперь число идёт за ним.
        let state = tempfile::tempdir().expect("state");
        let dir = corpus();
        let search = FileSearch::new(state.path().to_path_buf());
        search.attach_pass_source(Box::new(FakeWorker::default()));
        let folder = search.add(dir.path(), None).expect("folder added");
        with_manifest_saying(&state, 1_700_000_000);

        // Заведомо чужое число, как будто его сосчитал прошлый проход.
        *search.documents.lock().unwrap() = (
            std::fs::metadata(state.path().join(".glossa").join("manifest.json"))
                .and_then(|meta| Ok((meta.modified()?, meta.len())))
                .ok(),
            [(folder.label.clone(), 42usize)].into_iter().collect(),
        );
        assert_eq!(
            search.folders()[0].documents,
            Some(42),
            "без изменений индекса число берётся из кеша, иначе проверка ниже ничего не значит"
        );

        // Индекс изменился — манифест переписан кем-то ДРУГИМ.
        with_manifest_saying(&state, 1_700_000_777);

        assert_ne!(
            search.folders()[0].documents,
            Some(42),
            "манифест сменился — число обязано быть пересчитано, а не взято из памяти"
        );
    }

    /// Положить ход службы с заданным возрастом.
    fn service_pass_written(state: &tempfile::TempDir, age: Duration, done: u64, total: &str) {
        let dir = state.path().join(".glossa");
        std::fs::create_dir_all(&dir).expect("mkdir");
        let at_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as u64
            - age.as_millis() as u64;
        std::fs::write(
            dir.join("volt-service-pass.json"),
            format!(r#"{{"at_ms":{at_ms},"done":{done},"total":{total}}}"#),
        )
        .expect("ход службы");
    }

    #[test]
    fn a_pass_of_the_service_lights_the_rail_too() {
        // ⚠⚠ Рейки не было вовсе в самом частом случае: признаки «идёт» — оба
        // внутрипроцессные, а проходы ведёт служба в ЧУЖОМ процессе. Человек правил
        // файл, вотчер будил службу, та переиндексировала триста страниц, и всё это
        // время раздел показывал покой, после чего число просто прыгало.
        let state = tempfile::tempdir().expect("state");
        let search = FileSearch::new(state.path().to_path_buf());
        assert!(!search.status().running, "в покое рейки быть не должно");

        service_pass_written(&state, Duration::from_millis(0), 7, "42");

        let status = search.status();
        assert!(status.running, "проход службы обязан зажигать рейку");
        let progress = status.progress.expect("и приносить ход");
        assert_eq!((progress.done, progress.total), (7, Some(42)));
    }

    #[test]
    fn a_stale_mark_is_not_a_running_pass() {
        // ⚠⚠ Файл гасит крючок завершения, но тот срабатывает только на проходе,
        // который что-то ЗАПИСАЛ. Проход, брошенный на падении рабочего, оставил бы
        // файл навсегда — и вечную рейку вместе с ним. Возраст отметки это закрывает.
        let state = tempfile::tempdir().expect("state");
        let search = FileSearch::new(state.path().to_path_buf());

        service_pass_written(&state, SERVICE_PASS_FRESH + Duration::from_secs(5), 7, "42");

        assert!(!search.status().running, "просроченная отметка — не идущий проход");
    }

    #[test]
    fn a_requested_sweep_survives_a_busy_lock_and_is_finished_later() {
        // ⚠⚠ Инструмент отвечает «Сверка запущена» СРАЗУ, а работа идёт фоном. Самым
        // частым её исходом был `Contended` — замок держал наш же рабочий, его
        // служба, — и просьба возвращалась на место, где её никто не подбирал: все
        // семь вызовов `refresh_now` ручные. Человек получал обещание и тишину.
        let state = tempfile::tempdir().expect("state");
        let dir = corpus();
        let fake = FakeWorker::default();
        let search = FileSearch::new(state.path().to_path_buf());
        search.attach_pass_source(Box::new(fake.clone()));
        search.add(dir.path(), None).expect("folder added");
        search.request_sweep().expect("сверка взведена");

        // ⚠ Через ТИК наблюдения, а не прямым вызовом: иначе охранялась бы функция,
        // а не то, что цикл её зовёт. Проверка мутацией поймала ровно это.
        search.watch_tick();

        assert_eq!(*fake.sweeps.lock().unwrap(), 1, "взведённая сверка доведена");
        assert!(
            !*search.sweep_requested.lock().unwrap(),
            "и снята, раз прошла"
        );
    }

    #[test]
    fn nothing_requested_means_nothing_is_driven() {
        // Обратная сторона: цикл опроса корней не должен гонять сверку просто так —
        // она до часа на большом корпусе.
        let state = tempfile::tempdir().expect("state");
        let dir = corpus();
        let fake = FakeWorker::default();
        let search = FileSearch::new(state.path().to_path_buf());
        search.attach_pass_source(Box::new(fake.clone()));
        search.add(dir.path(), None).expect("folder added");

        search.watch_tick();

        assert_eq!(*fake.sweeps.lock().unwrap(), 0, "без просьбы сверки не бывает");
    }

    #[test]
    fn a_sweep_does_not_erase_the_unreadable_files_a_pass_collected() {
        // ⚠⚠ Сверка своих нечитаемых не перечисляет, и её пустой список ЗАТИРАЛ тот,
        // что собрал обычный проход: человек нажимал «сверить» и получал «всё
        // прочиталось». Обязанность читать пустоту как «не знаю» была записана
        // комментарием у того, кто ПИШЕТ ответ, и не соблюдалась тем, кто его читает.
        // Теперь различие несёт тип, и этот тест — про то, что оно доезжает.
        let state = tempfile::tempdir().expect("state");
        let dir = corpus();
        let fake = FakeWorker::default();
        let search = folder_after_a_pass(&state, &dir, &fake, |fake, label| {
            *fake.unreadable.lock().unwrap() =
                vec![(format!("{label}/битый.docx"), String::from("отказано в доступе"))];
        });
        assert_eq!(search.folders()[0].unreadable.len(), 1, "проход собрал нечитаемый файл");

        search.request_sweep().expect("sweep requested");
        search.run_one_pass().expect("sweep");

        // ⚠⚠ Без этой проверки тест зелен и БЕЗ предохранителя — он просто не
        // доходит до сверки. Снятие предохранителя показало ровно это: утверждение
        // про «не стёрлось» ничего не стоит, пока не доказано, что стирать было чему.
        assert_eq!(*fake.sweeps.lock().unwrap(), 1, "сверка обязана была состояться");
        assert_eq!(
            search.folders()[0].unreadable.len(),
            1,
            "сверка нечитаемых не собирает и не имеет права стирать собранное проходом"
        );
    }

    #[test]
    fn an_unreachable_folder_is_named_rather_than_shown_empty() {
        // ⚠⚠ Корень, который не открылся, отдаёт ноль файлов и НИ ОДНОЙ ошибки —
        // решение glossa, чтобы одна отвалившаяся шара не стоила индексу остальных
        // трёх. Из-за этого первый сбор недоступной папки выглядит в точности как
        // пустая папка: «0 документов», успех, и ни слова о причине.
        let state = tempfile::tempdir().expect("state");
        let dir = corpus();
        let fake = FakeWorker::default();
        let search = folder_after_a_pass(&state, &dir, &fake, |fake, label| {
            *fake.unreachable.lock().unwrap() =
                vec![(label.to_owned(), String::from("сеть недоступна"))];
        });

        assert_eq!(
            search.folders()[0].unreachable.as_deref(),
            Some("сеть недоступна"),
            "папка, которую не открыли, обязана назвать причину"
        );
    }

    #[test]
    fn a_folder_that_opens_says_nothing_about_being_unreachable() {
        // Обратная сторона: признак не должен появляться сам по себе — иначе он
        // станет вечной жалобой на исправной папке.
        let state = tempfile::tempdir().expect("state");
        let dir = corpus();
        let fake = FakeWorker::default();
        let search = folder_after_a_pass(&state, &dir, &fake, |_, _| {});

        assert_eq!(search.folders()[0].unreachable, None);
    }

    fn corpus() -> tempfile::TempDir {
        let dir = tempfile::tempdir().expect("corpus");
        std::fs::write(dir.path().join("заметка.md"), "# Текст\n").expect("write");
        dir
    }

    #[test]
    fn a_query_before_the_first_pass_says_it_is_still_collecting() {
        // ⚠⚠ For a 4B model in the perimeter "nothing found" and "still collecting"
        // are different answers: the first ends the search, the second is a reason to
        // ask again later. An empty index that answers the first teaches the model the
        // corpus is empty.
        let state = tempfile::tempdir().expect("state");
        let dir = corpus();
        let search = FileSearch::new(state.path().to_path_buf());
        search.attach_pass_source(Box::new(FakeWorker::default()));
        search.add(dir.path(), None).expect("folder added");
        let answer = search.query("search", "текст").expect("answered");
        assert!(
            answer.contains("собира"),
            "expected a still-collecting notice, got: {answer}"
        );
    }

    #[test]
    fn a_query_asks_for_a_budgeted_pass_and_a_folder_change_asks_for_the_other_one() {
        // The two jobs must not be confused at the call site: a query that asked for
        // the collecting job would wait for the whole corpus, and a folder change that
        // asked for the budgeted one would hand most of a large folder back.
        let state = tempfile::tempdir().expect("state");
        let dir = corpus();
        let fake = FakeWorker::default();
        let search = FileSearch::new(state.path().to_path_buf());
        search.attach_pass_source(Box::new(fake.clone()));
        search.add(dir.path(), None).expect("folder added");
        // ⚠ `add` only moves the desired state; the pass is `refresh_now`, which the
        // command layer calls on a blocking thread. The first cut of this test assumed
        // `add` indexed, which is the shape of the queue-on-a-mutex defect this file
        // was rewritten to remove — the assumption was wrong, not the code.
        search.refresh_now().expect("the collecting pass runs");
        assert_eq!(*fake.collecting.lock().unwrap(), 1, "adding a folder collects");
        indexed_manifest(state.path());
        let _ = search.query("search", "текст");
        assert_eq!(*fake.budgeted.lock().unwrap(), 1, "a query freshens with their budget");
    }

    #[test]
    fn a_fresh_start_over_a_ready_index_answers_at_once() {
        // ⚠⚠ Ровно то, что видел заказчик: приложение перезапущено, индекс на диске
        // готов, а поиск отвечает «ещё собираю», карточка — «обновлено: никогда».
        // Признак жил в памяти процесса (`updated_at`) и обнулялся при старте, тогда
        // как индекс — нет. Спрашивать надо у манифеста: он и есть запись о том, что
        // проиндексировано, и он перезапуск переживает.
        let state = tempfile::tempdir().expect("state");
        let dir = corpus();
        indexed_manifest(state.path());

        // Новый `FileSearch` — это и есть новый запуск процесса.
        let search = FileSearch::new(state.path().to_path_buf());
        search.attach_pass_source(Box::new(FakeWorker::default()));
        search.add(dir.path(), None).expect("folder added");

        // ⚠⚠ Спрашивается САМ ЗАТВОР, а не метод рядом с ним. Первая редакция этого
        // теста проверяла `index_has_documents()` — и оставалась зелёной с прежним
        // затвором по `updated_at`, то есть закрепляла не то. Третий такой случай за
        // сутки: проверять надо то, что видит человек, а не то, что удобно позвать.
        assert_ne!(
            search.query("search", "текст").expect("ответ"),
            STILL_COLLECTING,
            "готовый индекс обязан отвечать сразу, без единого прохода в этом запуске"
        );
        assert!(
            search.folders()[0].updated_at.is_some(),
            "«обновлено» берётся у манифеста, а не у прохода этого запуска"
        );
    }

    #[test]
    fn an_empty_index_still_says_it_is_collecting() {
        // Обратная половина: отказ обязан остаться там, где он правдив.
        let state = tempfile::tempdir().expect("state");
        let dir = corpus();
        let search = FileSearch::new(state.path().to_path_buf());
        search.attach_pass_source(Box::new(FakeWorker::default()));
        search.add(dir.path(), None).expect("folder added");

        assert!(!search.index_has_documents(), "индекса нет — и сказать надо именно это");
        assert_eq!(
            search.query("search", "текст").expect("ответ"),
            STILL_COLLECTING
        );
    }

    /// Манифест с одним документом: «в индексе что-то есть».
    ///
    /// ⚠ Годность индекса спрашивается у МАНИФЕСТА, а не у `updated_at`: тот значит
    /// «проход завершился в этом запуске» и обнуляется при старте, отчего готовый
    /// индекс отвечал «ещё собираю». Поддельный рабочий манифеста не пишет, поэтому
    /// тест кладёт его сам.
    fn indexed_manifest(state_base: &std::path::Path) {
        let mut manifest = glossa::index::manifest::Manifest::default();
        manifest.files.insert(
            String::from("label/doc.md"),
            glossa::index::manifest::FileSig { mtime_secs: 1, size: 1 },
        );
        std::fs::create_dir_all(state_base.join(".glossa")).expect("corpus directory");
        manifest.save(state_base).expect("manifest written");
    }

    #[test]
    fn a_retrieval_answer_is_cut_to_a_budget_and_says_so() {
        // ⚠⚠ The failure this pins actually happened: a corpus indexed under an older
        // schema returned hits whose stored locations would not parse, the answer was
        // enormous, it blew the model's window in one call, compaction fired at 3 % and
        // the application then hung REOPENING the thread that held it. Counting hits is
        // not a limit when one hit can be a whole file.
        let huge = "я".repeat(MAX_ANSWER_BYTES);
        let cut = within_budget(huge.clone());
        assert!(cut.len() < huge.len() + 200, "the answer is bounded");
        assert!(cut.contains("Ответ обрезан"), "and it says it was cut");
        // Cut on a character boundary: Cyrillic is two bytes, so a byte cut would split one.
        assert!(cut.is_char_boundary(0) && std::str::from_utf8(cut.as_bytes()).is_ok());
    }

    #[test]
    fn every_model_facing_path_is_capped_not_just_the_first_one_fixed() {
        // ⚠⚠ What failed here was PLACEMENT, not cutting: the cap went onto `query`
        // while `read` and `find` handed the model text straight past it — the fourth
        // time in this delivery an invariant was attached to a caller instead of to the
        // thing it guards. `read` and `find` need a real index holding an oversized
        // chunk to drive, which this suite cannot build, so the placement is read.
        //
        // ⚠ The first version of this test was VACUOUS: it took a fixed 2400-character
        // window from each function, and `find` is short enough that its window spilled
        // into `read` — so deleting the cap from `find` still passed. Each body now ends
        // where the next one begins, and removing any single cap was watched to fail.
        let source = include_str!("state.rs");
        let body_of = |needle: &str| -> &str {
            let at = source.find(needle).unwrap_or_else(|| panic!("{needle} exists"));
            let rest = &source[at + needle.len()..];
            let end = rest.find("
    pub fn ").unwrap_or(rest.len());
            &rest[..end]
        };
        for name in ["fn query(", "pub fn read(", "pub fn find("] {
            assert!(
                body_of(name).contains("within_budget"),
                "{name} hands the model text and must be capped"
            );
        }
    }

    #[test]
    fn an_answer_within_the_budget_is_untouched() {
        let small = String::from("нашлось три документа");
        assert_eq!(within_budget(small.clone()), small);
    }

    #[test]
    fn an_unchanged_root_set_is_not_pushed_again() {
        // ⚠⚠ Found by review, and it defeated the central mechanism. Every pass used
        // to resend the roots, and `GlossaRunner::set_roots` drops the long-lived
        // freshener — so every query rebuilt it, every rebuild lost the window
        // (`last_ms`), and every query re-walked the whole tree. The thing the window
        // exists to prevent, performed once per search.
        let state = tempfile::tempdir().expect("state");
        let dir = corpus();
        let fake = FakeWorker::default();
        let search = FileSearch::new(state.path().to_path_buf());
        search.attach_pass_source(Box::new(fake.clone()));
        search.add(dir.path(), None).expect("folder added");
        search.refresh_now().expect("first pass");
        let after_first = *fake.root_pushes.lock().unwrap();
        indexed_manifest(state.path());
        let _ = search.query("search", "текст");
        let _ = search.query("search", "текст");
        assert_eq!(
            *fake.root_pushes.lock().unwrap(),
            after_first,
            "queries must not resend an unchanged root set"
        );
    }

    #[test]
    fn a_query_during_a_pass_serves_the_index_instead_of_queueing_behind_it() {
        // ⚠⚠ The collecting job can run for an hour. A query that waited for the
        // pass-source lock would block the tool call for exactly that long — and the
        // three-second serving budget, the whole reason the budgeted job exists, would
        // be bypassed by waiting outside it. Holding the lock here is what a pass in
        // flight looks like from the serving path.
        let state = tempfile::tempdir().expect("state");
        let dir = corpus();
        let search = FileSearch::new(state.path().to_path_buf());
        search.attach_pass_source(Box::new(FakeWorker::default()));
        search.add(dir.path(), None).expect("folder added");
        indexed_manifest(state.path());
        // ⚠⚠ Run the query on another thread with a deadline. A regression here does
        // not FAIL, it HANGS — which is how this test was written the first time, and
        // it wedged the whole suite until the process was killed by hand. A test that
        // can only be read by looking at the process list is worse than none.
        let search = std::sync::Arc::new(search);
        let held = search.pass_source.lock().unwrap();
        let (tell, hear) = std::sync::mpsc::channel();
        let asking = std::sync::Arc::clone(&search);
        std::thread::spawn(move || {
            let _ = tell.send(asking.query("search", "текст").is_ok());
        });
        let answered = hear.recv_timeout(std::time::Duration::from_secs(10));
        drop(held);
        assert_eq!(
            answered.ok(),
            Some(true),
            "a query must not queue behind a pass — it timed out or refused"
        );
    }

    #[test]
    fn with_no_worker_a_pass_is_refused_in_words_rather_than_run_here() {
        // No source attached is what a failed spawn looks like. Running the pass in
        // this process instead would quietly undo the whole delivery.
        let state = tempfile::tempdir().expect("state");
        let dir = corpus();
        let search = FileSearch::new(state.path().to_path_buf());
        search.add(dir.path(), None).expect("the folder is still recorded");
        let outcome = search.refresh_now();
        assert!(outcome.is_err(), "a pass with no worker is refused, got {outcome:?}");
    }

    #[test]
    fn reading_an_edited_document_answers_the_new_text_without_any_tool_call() {
        // ⚠⚠ Центральный тест всей работы, и он на НАСТОЯЩЕЙ glossa (`for_tests`),
        // потому что подделка доказала бы подделку: весь вопрос в том, видит ли
        // манифест правку «на месте».
        //
        // ⚠ Размер меняется намеренно: `FileSig` — это СЕКУНДЫ плюс размер, так
        // что правка в ту же секунду БЕЗ изменения размера не ловится никак — это
        // признанный потолок, а не недосмотр этого теста.
        let state = tempfile::tempdir().expect("state");
        let dir = tempfile::tempdir().expect("corpus");
        let file = dir.path().join("договор.md");
        std::fs::write(&file, "# Договор

Первая редакция.
").expect("write");
        let search = FileSearch::for_tests(state.path().to_path_buf());
        let folder = search.add(dir.path(), None).expect("folder added");
        search.refresh_now().expect("first pass");

        let reference = format!("{}/договор.md", folder.label);
        let before = search.read(&reference, false).expect("read before");
        assert!(before.text.contains("Первая"), "исходный текст читается: {}", before.text);

        // Правка НА МЕСТЕ: время правки КАТАЛОГА не двигается, значит затвор
        // свежести glossa этого не увидит ни при каком числе проходов.
        std::fs::write(&file, "# Договор

Вторая редакция, и она длиннее первой.
").expect("rewrite");

        let after = search.read(&reference, false).expect("read after");
        assert!(
            after.text.contains("Вторая"),
            "чтение обязано отдать НОВЫЙ текст без всякого files_index, получилось: {}",
            after.text
        );
        assert!(
            !after.text.contains("прежняя редакция"),
            "и при свободном рабочем оговорки быть НЕ ДОЛЖНО: {}",
            after.text
        );
    }

    #[test]
    fn an_edited_document_read_while_the_worker_is_busy_says_so_first_line() {
        // ⚠⚠ Вторая половина, и без неё первая ничего не доказывает: ревью нашло,
        // что формулировка «свежий текст ЛИБО оговорка» зеленела бы на реализации,
        // у которой шов ВСЕГДА уходит в оговорку и цель не выполняется ни разу.
        let state = tempfile::tempdir().expect("state");
        let dir = tempfile::tempdir().expect("corpus");
        let file = dir.path().join("договор.md");
        std::fs::write(&file, "# Договор

Первая.
").expect("write");
        let search = FileSearch::for_tests(state.path().to_path_buf());
        let folder = search.add(dir.path(), None).expect("folder added");
        search.refresh_now().expect("first pass");
        std::fs::write(&file, "# Договор

Вторая, и длиннее.
").expect("rewrite");

        let reference = format!("{}/договор.md", folder.label);
        // Идущий проход со стороны чтения выглядит именно так — мьютекс занят.
        let held = search.pass_source.lock().unwrap();
        let answer = search.read(&reference, false).expect("чтение обязано ОТВЕТИТЬ, а не зависнуть");
        drop(held);

        assert!(
            answer.text.starts_with("⚠ Документ правили"),
            "оговорка стоит ПЕРВОЙ строкой, иначе её срежет обрезкой: {}",
            answer.text
        );
        assert!(
            answer.text.contains("Первая"),
            "и прежний текст всё равно отдан — отказ отвечать был бы целью наизнанку: {}",
            answer.text
        );
    }

    /// Корпус из одного документа в нескольких разделах — то есть в нескольких
    /// кусках. Именно множественность и отличает «текст документа» от «куска».
    fn multi_section_corpus() -> tempfile::TempDir {
        let dir = tempfile::tempdir().expect("corpus");
        std::fs::write(
            dir.path().join("протокол.md"),
            "# Начало

Первый раздел протокола.

# Середина

Второй раздел протокола.

# Конец

Третий раздел протокола.
",
        )
        .expect("write");
        dir
    }

    /// Приёмка 13 замысла, половина Rust: панель показывает ТЕКСТ, а не ответ,
    /// написанный для модели.
    ///
    /// ⚠⚠ Тест краснеет, если `document_text` переложить на `read` — хоть
    /// напрямую, хоть «почистив» его ответ не до конца. Проверено снятием
    /// предохранителя: с телом `self.read(reference, false).map(|out| out.text)`
    /// падает первое же утверждение, на заголовке `──`.
    #[test]
    fn the_panels_text_carries_not_one_line_written_for_the_model() {
        let state = tempfile::tempdir().expect("state");
        let dir = multi_section_corpus();
        let search = FileSearch::for_tests(state.path().to_path_buf());
        let folder = search.add(dir.path(), None).expect("folder added");
        search.refresh_now().expect("first pass");
        let reference = format!("{}/протокол.md", folder.label);

        // Сперва — чем ответ МОДЕЛИ отличается. Без этого утверждения следующее
        // ничего не доказывает: оно зеленело бы и на индексе, который обвязки не
        // печатает вовсе.
        let for_the_model = search.read(&reference, false).expect("read").text;
        assert!(
            for_the_model.contains("──") && for_the_model.contains(&reference),
            "ответ модели несёт заголовок с ПОЛНЫМ путём — ради этого всё и затевалось: {for_the_model}"
        );

        let for_the_panel = search.document_text(&reference).expect("document text");
        assert!(
            !for_the_panel.contains("──"),
            "заголовок куска в панель не попадает: {for_the_panel}"
        );
        assert!(
            !for_the_panel.contains('‹') && !for_the_panel.contains('›'),
            "подвал «prev/next» в панель не попадает: {for_the_panel}"
        );
        assert!(
            !for_the_panel.contains(&reference) && !for_the_panel.contains(&folder.label),
            "путь документа человеку не показывают: {for_the_panel}"
        );
    }

    /// Вторая половина приёмки 13: это ВЕСЬ документ, а не один кусок.
    ///
    /// ⚠ Проверено снятием предохранителя: с `for ord in 1..=1` падает на третьем
    /// разделе. Без этого утверждения реализация «отдать первый кусок» прошла бы.
    #[test]
    fn the_panels_text_is_the_whole_document_not_one_chunk() {
        let state = tempfile::tempdir().expect("state");
        let dir = multi_section_corpus();
        let search = FileSearch::for_tests(state.path().to_path_buf());
        let folder = search.add(dir.path(), None).expect("folder added");
        search.refresh_now().expect("first pass");

        let text = search
            .document_text(&format!("{}/протокол.md", folder.label))
            .expect("document text");

        for section in ["Первый раздел", "Второй раздел", "Третий раздел"] {
            assert!(text.contains(section), "«{section}» обязан быть в тексте документа: {text}");
        }
    }

    /// Предел соблюдается НА ОДНОМ БОЛЬШОМ КУСКЕ, а не только между кусками.
    ///
    /// ⚠⚠ Первая редакция проверяла бюджет ПОСЛЕ добавления, то есть первый же кусок
    /// уезжал в вебвью целиком, какого бы размера ни был. Нашло ревю́ безопасности.
    ///
    /// Заодно закрепляет границу символа: корпус русский, буква в два байта, и срез
    /// посередине был бы паникой — то есть падением приложения, а не уродливым хвостом.
    #[test]
    fn the_panels_text_never_exceeds_its_budget() {
        let state = tempfile::tempdir().expect("state");
        let dir = multi_section_corpus();
        let search = FileSearch::for_tests(state.path().to_path_buf());
        let folder = search.add(dir.path(), None).expect("folder added");
        search.refresh_now().expect("first pass");
        let reference = format!("{}/протокол.md", folder.label);

        for budget in [1usize, 7, 40, 41] {
            let text = search
                .with_engine(|engine| {
                    engine
                        .document_text(&reference, budget)
                        .map_err(|error| error.to_string())
                })
                .expect("document text");
            assert!(
                text.len() <= budget,
                "бюджет {budget} байт, а отдано {}: {text}",
                text.len()
            );
        }
    }

    /// Приёмка 14, половина Rust: текста неизвестного документа не выдумывается.
    ///
    /// ⚠ Отказ, а не пустая строка: пустая строка неотличима от «документ есть,
    /// текста в нём нет», и панель сказала бы человеку не то.
    #[test]
    fn the_panel_is_refused_text_for_a_document_the_index_does_not_have() {
        let state = tempfile::tempdir().expect("state");
        let dir = multi_section_corpus();
        let search = FileSearch::for_tests(state.path().to_path_buf());
        search.add(dir.path(), None).expect("folder added");
        search.refresh_now().expect("first pass");

        let outcome = search.document_text("чужая-папка/которой-нет.doc");

        assert!(
            outcome.is_err(),
            "документа в индексе нет — так и сказать, а не отдать пустоту: {outcome:?}"
        );
    }

    #[test]
    fn an_installation_with_no_folders_never_speaks_to_the_worker() {
        // ⚠⚠ The spawn is LAZY — the source starts its process on the first message it
        // is given — so a start-up `set_roots`, even of an empty list, is what decides
        // whether an installation whose owner has never opened file search runs a second
        // process for the life of every session, holding an index that does not exist.
        let state = tempfile::tempdir().expect("state");
        let fake = FakeWorker::default();
        let search = FileSearch::new(state.path().to_path_buf());
        search.attach_pass_source(Box::new(fake.clone()));
        assert_eq!(
            *fake.root_pushes.lock().unwrap(),
            0,
            "a fresh install must not start a worker"
        );
    }

    #[test]
    fn the_first_folder_is_what_starts_it() {
        // The other half of the rule above: the gate must not be a mute.
        let state = tempfile::tempdir().expect("state");
        let dir = corpus();
        let fake = FakeWorker::default();
        let search = FileSearch::new(state.path().to_path_buf());
        search.attach_pass_source(Box::new(fake.clone()));
        search.add(dir.path(), None).expect("folder added");
        search.refresh_now().expect("the first folder collects");
        assert_eq!(
            *fake.root_pushes.lock().unwrap(),
            1,
            "the first folder sends the roots, which is what spawns the worker"
        );
    }

    #[test]
    fn disabling_the_last_folder_stops_the_worker_before_deleting_the_index() {
        // ⚠⚠ Ordering, not tidiness. The worker holds glossa's `index.lock` for a
        // MINUTE during a first collection; deleting the directory under it cancelled
        // two tantivy merges mid-flight and left the next pass dead on a missing
        // `.term` — which from the outside is indexing that never finishes. Asking our
        // own holder to leave is the only thing that makes the delete safe, and it is
        // cheaper than waiting the lock out.
        let state = tempfile::tempdir().expect("state");
        let dir = corpus();
        let fake = FakeWorker::default();
        let search = FileSearch::new(state.path().to_path_buf());
        search.attach_pass_source(Box::new(fake.clone()));
        let folder = search.add(dir.path(), None).expect("folder added");
        search.refresh_now().expect("the first pass runs");
        // A corpus directory is what makes the delete reachable; the fake runs no glossa.
        std::fs::create_dir_all(state.path().join(".glossa")).expect("corpus directory");
        search
            .set_enabled(&folder.label, false)
            .expect("the last folder is switched off");
        assert_eq!(*fake.stops.lock().unwrap(), 1, "the worker is told to leave");
        assert!(
            !state.path().join(".glossa").exists(),
            "and the index is deleted once it has"
        );
        assert_eq!(
            *search.indexed.lock().unwrap(),
            *search.generation.lock().unwrap(),
            "with nothing left to index the state is caught up, not perpetually behind"
        );
    }

    #[test]
    fn switching_the_last_folder_off_during_a_pass_does_not_wait_for_the_pass() {
        // ⚠⚠ Found by review, and it is the hang this whole delivery exists to remove,
        // rebuilt one level up: `ask_for_pass` holds the pass-source mutex for the WHOLE
        // of a collecting pass — an hour on a large folder — so a `stop` that waited for
        // it would freeze the folder switch for exactly that long. From the outside that
        // is the application hanging on a click. A pass in flight means the index stays
        // for now; start-up collects it.
        let state = tempfile::tempdir().expect("state");
        let dir = corpus();
        let search = FileSearch::new(state.path().to_path_buf());
        search.attach_pass_source(Box::new(FakeWorker::default()));
        let folder = search.add(dir.path(), None).expect("folder added");
        std::fs::create_dir_all(state.path().join(".glossa")).expect("corpus directory");
        // ⚠ On a thread with a deadline: a regression here HANGS rather than failing,
        // and a wedged suite has to be read off the process list.
        let search = std::sync::Arc::new(search);
        let held = search.pass_source.lock().unwrap();
        let (tell, hear) = std::sync::mpsc::channel();
        let switching = std::sync::Arc::clone(&search);
        std::thread::spawn(move || {
            let _ = tell.send(switching.set_enabled(&folder.label, false));
        });
        let answered = hear.recv_timeout(std::time::Duration::from_secs(10));
        drop(held);
        let outcome = answered.expect("the switch must not wait for the pass — it timed out");
        // ⚠⚠ Первая редакция этого теста требовала здесь ОТКАЗА, и закрепляла
        // дефект: отказ долетал до `setEnabled`, тот не делал `reload()`, и переключатель
        // отскакивал обратно — при том что список папок уже сохранён. Заказчик
        // увидел это как «надо кликать дважды». Уборка не есть отказ действию.
        assert!(
            outcome.is_ok(),
            "переключение УДАЛОСЬ: список сохранён, выдача замолчала фильтром меток, получилось {outcome:?}"
        );
        assert!(
            state.path().join(".glossa").exists(),
            "deleting under a running pass is what broke the index in the first place"
        );
    }

    #[test]
    fn a_deferred_delete_happens_when_the_blocking_pass_ends_not_at_the_next_start_up() {
        // ⚠⚠ Найдено ревью безопасности. Выключение последней папки больше не
        // отказывает человеку, когда рабочий занят, — но ИЗВЛЕЧЁННЫЙ ТЕКСТ убранных
        // папок при этом остаётся на диске. Ждать перезапуска нельзя: сеанс может
        // длиться сутками. Окно закрывается тем, что мешавший проход, заканчиваясь,
        // сам убирает за собой.
        let state = tempfile::tempdir().expect("state");
        let dir = corpus();
        let fake = FakeWorker::default();
        let search = FileSearch::new(state.path().to_path_buf());
        search.attach_pass_source(Box::new(fake.clone()));
        let folder = search.add(dir.path(), None).expect("folder added");
        search.refresh_now().expect("the first pass runs");
        std::fs::create_dir_all(state.path().join(".glossa")).expect("corpus directory");

        // Идущий проход со стороны переключателя выглядит именно так.
        let search = std::sync::Arc::new(search);
        let held = search.pass_source.lock().unwrap();
        let (tell, hear) = std::sync::mpsc::channel();
        let switching = std::sync::Arc::clone(&search);
        let label = folder.label.clone();
        std::thread::spawn(move || {
            let _ = tell.send(switching.set_enabled(&label, false));
        });
        let switched = hear
            .recv_timeout(std::time::Duration::from_secs(10))
            .expect("переключение не ждёт прохода");
        assert!(switched.is_ok(), "и удаётся, а не отказывает: {switched:?}");
        assert!(
            state.path().join(".glossa").exists(),
            "пока проход идёт, удалять под ним нельзя — это сломало индекс в прошлый раз"
        );

        // Проход кончился — и сам убирает за собой, не дожидаясь перезапуска.
        drop(held);
        search.refresh_now().expect("завершение прохода");
        assert!(
            !state.path().join(".glossa").exists(),
            "извлечённый текст убранных папок обязан уйти сразу после прохода"
        );
    }

    #[test]
    fn forgetting_everything_leaves_no_trace_on_disk_and_no_worker() {
        // ⚠⚠ Это приватность, а не удобство. «Удалить все данные» при выходе
        // чистит хранилище вебвью, а извлечённый текст чужих документов лежит на
        // диске, в каталоге, куда ни один шаг уборки не ходил.
        let state = tempfile::tempdir().expect("state");
        let dir = corpus();
        let fake = FakeWorker::default();
        let search = FileSearch::new(state.path().to_path_buf());
        search.attach_pass_source(Box::new(fake.clone()));
        search.add(dir.path(), None).expect("folder added");
        search.refresh_now().expect("the first pass runs");
        std::fs::create_dir_all(state.path().join(".glossa")).expect("corpus directory");

        search.forget_everything().expect("состояние стёрто");

        assert!(
            !state.path().exists(),
            "каталог состояния обязан исчезнуть целиком — и индекс, и список папок"
        );
        assert_eq!(
            *fake.stops.lock().unwrap(),
            1,
            "рабочего гасят ДО удаления, иначе он останется держать снесённый каталог"
        );
        assert!(search.folders().is_empty(), "список папок пуст");
        // ⚠⚠ Стёртое состояние — СОГЛАСНОЕ, а не отставшее. Повышение поколения без
        // подтягивания `indexed` оставляло строку «Индексирую папки…» гореть над
        // ПУСТЫМ списком до перезапуска процесса: догнать поколение некому, сверка
        // при пустом списке идёт только со старта, а при выходе перезагружается
        // вебвью, а не процесс. Наблюдение заказчика 22.12.2026.
        assert!(
            !search.status().running,
            "после удаления индексировать нечего: строка обязана погаснуть"
        );
    }

    #[test]
    fn a_refused_erasure_changes_nothing_at_all() {
        // ⚠ Первая редакция чистила список папок и повышала поколение ВПЕРЁД отказов,
        // так что НЕУДАВШЕЕСЯ удаление всё равно теряло список и зажигало строку
        // «Индексирую папки…». Идущий проход изображается удержанным мьютексом —
        // поддельный рабочий никогда не занят, как показал тест ниже.
        let state = tempfile::tempdir().expect("state");
        let dir = corpus();
        let search = FileSearch::new(state.path().to_path_buf());
        search.attach_pass_source(Box::new(FakeWorker::default()));
        search.add(dir.path(), None).expect("folder added");

        let search = std::sync::Arc::new(search);
        let held = search.pass_source.lock().unwrap();
        let (tell, hear) = std::sync::mpsc::channel();
        let erasing = std::sync::Arc::clone(&search);
        std::thread::spawn(move || {
            let _ = tell.send(erasing.forget_everything());
        });
        let refused = hear
            .recv_timeout(std::time::Duration::from_secs(10))
            .expect("удаление не ждёт проход и не виснет");
        drop(held);

        assert!(refused.is_err(), "идущий проход обязан дать отказ словами");
        assert_eq!(search.folders().len(), 1, "отказ не трогает список папок");
        assert!(
            state.path().exists(),
            "отказ не трогает каталог состояния: удаления не было"
        );
    }

    #[test]
    fn forgetting_everything_during_a_pass_refuses_instead_of_deleting_under_it() {
        // ⚠⚠ Найдено ревью безопасности, и это был заново внесённый вчерашний
        // дефект: первая редакция `forget_everything` игнорировала исход `forget`
        // и сносила каталог ПОД ЖИВЫМ рабочим. Соседний тест этого не ловил,
        // потому что поддельный рабочий никогда не занят — идущий проход надо
        // изобразить занятым мьютексом.
        //
        // Ждать нельзя (сбор идёт до часа), сносить нельзя — значит отказ словами.
        // И именно отказ, а не тихое «готово»: здесь действие человека И ЕСТЬ уборка.
        let state = tempfile::tempdir().expect("state");
        let dir = corpus();
        let search = FileSearch::new(state.path().to_path_buf());
        search.attach_pass_source(Box::new(FakeWorker::default()));
        search.add(dir.path(), None).expect("folder added");
        std::fs::create_dir_all(state.path().join(".glossa")).expect("corpus directory");

        let search = std::sync::Arc::new(search);
        let held = search.pass_source.lock().unwrap();
        let (tell, hear) = std::sync::mpsc::channel();
        let erasing = std::sync::Arc::clone(&search);
        std::thread::spawn(move || {
            let _ = tell.send(erasing.forget_everything());
        });
        let outcome = hear
            .recv_timeout(std::time::Duration::from_secs(10))
            .expect("удаление не ждёт проход и не виснет");
        drop(held);

        assert!(
            outcome.is_err_and(|why| why.contains("индексация")),
            "обязан отказать словами, чтобы человек знал: данные НЕ удалены"
        );
        assert!(
            state.path().join(".glossa").exists(),
            "и НЕ сносить каталог под идущим проходом — это ломало индекс 21.12"
        );
    }

    #[test]
    fn start_up_deletes_an_index_no_folder_is_left_to_search() {
        // The other half of the test above, and of `forget`'s refusal to fail: the
        // generation is advanced whether or not the delete won, so nothing else ever
        // comes back for the debris — `forget` is reached only from `remove` and the
        // switch. Start-up is where it is collected, and the one moment the delete is
        // certain to win: no worker has been started yet.
        let state = tempfile::tempdir().expect("state");
        std::fs::create_dir_all(state.path().join(".glossa")).expect("corpus directory");
        let search = FileSearch::new(state.path().to_path_buf());
        search.discard_corpus_if_unused();
        assert!(
            !state.path().join(".glossa").exists(),
            "an index with no folder left to search is deleted at start-up"
        );
    }

    #[test]
    fn start_up_keeps_an_index_that_still_has_folders() {
        // Proving the sweep above is a sweep and not a wipe.
        let state = tempfile::tempdir().expect("state");
        let dir = corpus();
        let search = FileSearch::new(state.path().to_path_buf());
        search.add(dir.path(), None).expect("folder added");
        std::fs::create_dir_all(state.path().join(".glossa")).expect("corpus directory");
        search.discard_corpus_if_unused();
        assert!(
            state.path().join(".glossa").exists(),
            "an index whose folders are still configured must survive start-up"
        );
    }
}

/// Runs glossa in the calling process. Tests only — see `FileSearch::for_tests`.
#[cfg(test)]
struct LocalPassSource {
    runner: Mutex<super::worker_pass::GlossaRunner>,
}

#[cfg(test)]
impl LocalPassSource {
    fn new(state_base: PathBuf) -> Self {
        Self {
            runner: Mutex::new(super::worker_pass::GlossaRunner::new(state_base)),
        }
    }
}

#[cfg(test)]
impl PassSource for LocalPassSource {
    fn set_roots(&self, roots: Vec<FolderSpec>) -> Result<(), String> {
        use super::worker_main::PassRunner as _;
        self.runner.lock().unwrap().set_roots(
            roots
                .into_iter()
                .map(|folder| super::worker_wire::WireRoot {
                    label: folder.label,
                    path: folder.path.to_string_lossy().into_owned(),
                })
                .collect(),
        )
    }

    fn freshen(&self, kind: super::worker_wire::PassKind) -> Result<super::worker_wire::Response, String> {
        use super::worker_main::PassRunner as _;
        // В никуда: этот источник исполняет проход в потоке вызывающего, трубы у
        // него нет и докладывать по построению некому.
        Ok(self
            .runner
            .lock()
            .unwrap()
            .freshen(kind, &super::worker_main::Reporter::discarding()))
    }

    /// Nothing to stop: this one runs in the caller's thread, so by the time anyone can
    /// ask, the pass is already over.
    fn reindex(&self, path: Option<String>) -> Result<crate::file_search::worker_wire::Response, String> {
        use super::worker_main::PassRunner as _;
        // ⚠ Внутрипроцессному источнику ход вести некуда: трубы нет, а проход идёт в
        // потоке вызывающего — пока он вернётся, спрашивать уже нечего.
        Ok(self
            .runner
            .lock()
            .unwrap()
            .reindex(path, &super::worker_main::Reporter::discarding()))
    }

    fn progress_cell(&self) -> crate::file_search::worker_wire::ProgressCell {
        crate::file_search::worker_wire::ProgressCell::default()
    }

    fn stop(&self) {}
}
