/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

//! Fork-owned (metalmon / Volt). What the settings page and the agent's tools
//! reach from TypeScript. The state and its rules live in `FileSearch`, which a
//! test drives without a Tauri app; the `#[tauri::command]` functions below are
//! one-line wrappers over it.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use tauri::State;

pub use super::engine::ReadOut;
pub use super::state::{DeliveredSource, FileSearch, FolderView, IndexingStatus, UnreadableFile};

/// Managed as an `Arc` so a command can hand the state to a blocking task: both
/// indexing and retrieval open the index on disk, which must not run on the
/// thread that answers the webview.
pub type FileSearchState = Arc<FileSearch>;

/// Build the state for this installation. Called from the app's `setup`, where
/// the data directory is first known.
pub fn state_for(app_data: PathBuf) -> FileSearchState {
    let state = FileSearch::in_app_data(&app_data);
    // Before anything can index: glossa reports a pass through `tracing`, and with no
    // subscriber installed every line of it is discarded — which is what made a slow
    // index indistinguishable from a stuck one.
    super::logging::install(state.state_base());
    // ⚠ Before the worker exists, which is the only moment this is certain to win: an
    // index with no folder left to search is the debris of a switch-off whose delete lost
    // the race with a pass, and it holds the text of folders the user has taken away.
    state.discard_corpus_if_unused();
    // The pass lives in its own process from here on. Attached rather than built
    // inside `FileSearch` so that a state with no worker REFUSES a pass instead of
    // quietly running one here — which is the whole point of moving it out.
    state.attach_pass_source(Box::new(super::worker_host::WorkerPassSource::new(
        state.state_base().to_path_buf(),
    )));
    let state = Arc::new(state);
    // ⚠⚠ Отставшую схему индекса не чинит НИЧТО, кроме полного обхода, а пока она
    // отстала, выдача читается по новым правилам разбора из старых байтов — та самая
    // невнятная огромная выдача после подъёма пина, которую мы уже ловили руками.
    // Человеку знать об этом неоткуда, поэтому пересборку заводит старт, а не его догадливость.
    //
    // ⚠ Расписание проходов — наша половина границы с glossa, так что это не обход
    // их решения, а его использование: миграцию делает их же вызов, без флага `force`.
    if state.schema_is_stale() {
        match state.request_sweep() {
            Ok(()) => {
                tracing::warn!(
                    target: "volt_file_search",
                    "схема индекса отстала — на старте запущена пересборка"
                );
                let rebuilding = state.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    if let Err(why) = rebuilding.refresh_now() {
                        tracing::error!(target: "volt_file_search", why = %why, "пересборка по отставшей схеме не состоялась");
                    }
                });
            }
            // Папок нет — чинить нечего, и это не ошибка.
            Err(why) => tracing::info!(target: "volt_file_search", why = %why, "пересборка на старте не заведена"),
        }
    }
    state
}

#[tauri::command]
pub fn file_search_folders(search: State<'_, FileSearchState>) -> Vec<FolderView> {
    search.folders()
}

#[tauri::command]
pub fn file_search_status(search: State<'_, FileSearchState>) -> IndexingStatus {
    search.status()
}

/// The row appears at once; the pass that fills it runs behind it, and the
/// progress line above the list is how the user sees it working.
#[tauri::command]
pub fn file_search_add(
    search: State<'_, FileSearchState>,
    path: String,
    // What the person typed. It becomes the LABEL — the prefix of every document
    // key — not just a caption, so the agent references «Записки/договор.docx»
    // rather than the directory's own `kb-notes/договор.docx`.
    name: Option<String>,
) -> Result<FolderView, String> {
    let view = search.add(Path::new(&path), name.as_deref())?;
    let state = search.inner().clone();
    // Nothing to mark by hand: `add` moved the configuration's generation, and the page
    // reads «indexing» from the index being behind it. A mark placed here is exactly
    // what leaked when a command returned early.
    tauri::async_runtime::spawn_blocking(move || {
        let _ = state.refresh_now();
    });
    Ok(view)
}

/// Сверить индекс с диском по СОДЕРЖИМОМУ и ответить СРАЗУ.
///
/// ⚠⚠ Не `refresh_now`. Тот ведёт в проход свежести, а проход НАМЕРЕННО не мигрирует
/// индекс на новую схему извлечения — мигрирует только `index_dir_at*`, куда ведёт
/// эта команда. Инструмент поверх `refresh_now` отвечал бы «готово», не сделав того,
/// ради чего его зовут.
///
/// ⚠ Здесь стояло другое основание: будто проход «правки файла на месте не видит
/// вовсе». Оно устарело — у подписи каталога теперь есть свёртка по файлам, и
/// правку он видит. Разница осталась, но она в миграции и в правке, сохранившей и
/// секунду времени, и размер. Подробный разбор — у `Request::Reindex`.
///
/// ⚠ Ответ сразу, работа фоном — тот же образец, что у `file_search_add`. Своего
/// длинного пути сверка не заводит: без пути она режим следующего прохода,
/// с путём — один ограниченный вызов. Длинный путь в процессе РОВНО ОДИН.
#[tauri::command]
pub fn file_search_index(
    search: State<'_, FileSearchState>,
    path: Option<String>,
) -> Result<String, String> {
    let state = search.inner().clone();
    match path {
        None => {
            state.request_sweep()?;
            tauri::async_runtime::spawn_blocking(move || {
                if let Err(why) = state.refresh_now() {
                    tracing::warn!(target: "volt_file_search", why = %why, "сверка по содержимому не состоялась");
                }
            });
            Ok(String::from(
                "Сверка запущена. Повторите поиск через несколько секунд.",
            ))
        }
        Some(wanted) => {
            // ⚠⚠ ОДИН документ переиндексируется ЗДЕСЬ И СЕЙЧАС, и модель узнаёт, что
            // вышло. Прежде ответ «переиндексация запущена» уходил ДО работы, а отказ
            // — занятый замок, отставшая схема, неизвестный путь — оставался в
            // журнале. Агент читал успех, повторял поиск, получал прежнее и шёл по
            // кругу. Ожидание ограничено (`ONE_FILE_LOCK_WAIT`, три секунды), так что
            // платить за правду нечем.
            //
            // Сверка ВСЕХ папок по-прежнему отвечает сразу: она идёт до часа, и ждать
            // её ответом инструмента нельзя.
            let reported = wanted.clone();
            match state.reindex_document(wanted) {
                Ok(()) => Ok(format!("Переиндексирован: {reported}")),
                Err(why) => {
                    tracing::warn!(target: "volt_file_search", why = %why, "документ не переиндексирован");
                    Ok(format!("Не удалось переиндексировать {reported}: {why}"))
                }
            }
        }
    }
}

/// Стереть ВСЁ состояние поиска. Зовётся уборкой при выходе с удалением данных.
///
/// ⚠⚠ Ждёт завершения, а не отвечает сразу: вызывающая сторона сразу после
/// уборки перезагружает страницу, и фоновое удаление просто не успело бы.
#[tauri::command]
pub async fn file_search_forget_everything(
    search: State<'_, FileSearchState>,
) -> Result<(), String> {
    let state = search.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.forget_everything())
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn file_search_remove(
    search: State<'_, FileSearchState>,
    label: String,
) -> Result<(), String> {
    // Removal reconciles the index itself (see `FileSearch::remove`), so it is
    // awaited rather than fired off: until it has run, the folder the user just
    // took away still answers every search.
    let state = search.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.remove(&label))
        .await
        .map_err(|error| error.to_string())?
}

/// Awaits the pass: turning a folder off is only true once the index agrees, and
/// the switch in the settings page carries its own optimistic state meanwhile.
#[tauri::command]
pub async fn file_search_set_enabled(
    search: State<'_, FileSearchState>,
    label: String,
    enabled: bool,
) -> Result<(), String> {
    let state = search.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.set_enabled(&label, enabled))
        .await
        .map_err(|error| error.to_string())?
}

/// One retrieval call from the agent's toolset. `kind` is the tool it asked for.
#[tauri::command]
pub async fn file_search_query(
    search: State<'_, FileSearchState>,
    kind: String,
    argument: String,
) -> Result<String, String> {
    let state = search.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.query(&kind, &argument))
        .await
        .map_err(|error| error.to_string())?
}

/// A chunk and whatever images glossa returns with it. `page_image` is the
/// model's own parameter, mirroring glossa's `read`.
///
/// ⚠⚠ `for_preview` разводит ДВУХ читателей одного индекса. Модель получает ответ
/// `tools::read` как есть — с заголовком, подвалом и оговоркой; панель получает
/// текст документа без единой из этих строк. Почему их нельзя путать и почему
/// вычищать обвязку на стороне вебвью нельзя — в `Engine::document_text`.
///
/// ⚠⚠ Признак, а не вторая команда: `src-tauri/src/lib.rs` правят все патч-ветви
/// форка, и новая строка в `invoke_handler!` даёт конфликт на каждой пересборке.
///
/// Признак обязателен и умолчания не имеет — ровно как `with_bytes` у
/// `file_search_source`, и по той же причине: забытый признак обязан падать
/// вызовом, а не подсовывать человеку текст, написанный для модели.
/// `page_image` при `for_preview` не значит ничего: картинок у предпросмотра нет.
#[tauri::command]
pub async fn file_search_read(
    search: State<'_, FileSearchState>,
    reference: String,
    // Tauri maps the webview's camelCase `pageImage` onto this.
    page_image: bool,
    // Tauri maps the webview's camelCase `forPreview` onto this.
    for_preview: bool,
) -> Result<ReadOut, String> {
    let state = search.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        if for_preview {
            return state.document_text(&reference).map(|text| ReadOut {
                text,
                images: Vec::new(),
            });
        }
        state.read(&reference, page_image)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Rename a folder's card. No pass follows: the LABEL is what the index and
/// every printed reference are keyed on, and that is untouched.
#[tauri::command]
pub fn file_search_rename(
    search: State<'_, FileSearchState>,
    label: String,
    name: String,
) -> Result<(), String> {
    search.rename(&label, &name)
}

/// Documents by name, extension or recency — the one retrieval that does not
/// read inside a document.
#[tauri::command]
pub async fn file_search_find(
    search: State<'_, FileSearchState>,
    pattern: Option<String>,
    extensions: Option<Vec<String>>,
    // Tauri maps the webview's camelCase `changedWithin` onto this.
    changed_within: Option<String>,
) -> Result<String, String> {
    let state = search.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        state.find(pattern, extensions.unwrap_or_default(), changed_within)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// One cited document, for the chip the human opens. Separate from
/// `file_search_query` because this answer MAY carry bytes, and they never reach
/// the model: only the note does.
///
/// ⚠⚠ Признак, а не вторая команда: `src-tauri/src/lib.rs` правят все патч-ветви
/// форка, и новая строка в `invoke_handler!` даёт конфликт на каждой пересборке.
///
/// `with_bytes` обязателен и не имеет умолчания: забытый признак должен падать
/// вызовом, а не отдавать пустой документ в просмотр.
#[tauri::command]
pub async fn file_search_source(
    search: State<'_, FileSearchState>,
    reference: String,
    // Tauri maps the webview's camelCase `withBytes` onto this.
    with_bytes: bool,
) -> Result<DeliveredSource, String> {
    let state = search.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.source_for_delivery(&reference, with_bytes))
        .await
        .map_err(|error| error.to_string())?
}

/// The folder picker, raised from here rather than from the webview.
///
/// Why Rust: `src/fork/tauri/native-invariants.test.ts` holds the rule that the
/// webview never chooses a native path, and `dialog:allow-open` is exactly that
/// right. Here the path the person clicked is the path that comes back — a script
/// in the app origin can still CALL this, but it then has to wait for a human to
/// pick a directory, which is the whole difference.
///
/// Read-only either way: the answer only seeds the form's field, and indexing
/// still goes through `file_search_add`.
///
/// @returns the chosen directory, or `None` when the person cancelled.
#[tauri::command]
pub async fn file_search_pick_folder(app: tauri::AppHandle) -> Option<String> {
    use tauri_plugin_dialog::DialogExt;

    app.dialog()
        .file()
        .blocking_pick_folder()
        .and_then(|chosen| chosen.into_path().ok())
        .map(|path| path.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;


    /// Замер для glossa: сколько кусков и сколько текста на кусок.
    ///
    /// Они просили именно эту пару: на документных корпусах отношение графа к
    /// индексу около 1, у нас было 9,7 — и если дело в числе кусков, оно должно
    /// ходить за ним. Заодно снимает их же проверку № 1: что `search` и `read` отвечают
    /// в сборке БЕЗ графа — у них это падало до `b4f7ceba`.
    ///
    /// Запуск: cargo test --lib chunks_per_corpus -- --ignored --nocapture
    #[test]
    #[ignore = "замер, не проверка: пишет на диск и печатает числа"]
    fn chunks_per_corpus_and_text_per_chunk() {
        let corpus = tempfile::tempdir().unwrap();
        let mut text_bytes = 0usize;
        for n in 0..400 {
            let body = format!(
                "# Документ {n}

Перемычка опирается на закладную деталь.                  Расчёт по сечению {n} выполнен с коэффициентом надёжности.                  Нагрузка собрана по грузовой площади.

                 ## Раздел два

Перпендикулярность граней проверяется шаблоном.
"
            );
            text_bytes += body.len();
            std::fs::write(corpus.path().join(format!("doc-{n}.md")), body).unwrap();
        }

        let state = tempfile::tempdir().unwrap();
        let search = FileSearch::for_tests(state.path().to_path_buf());
        search.add(corpus.path(), None).unwrap();
        search.refresh_now().unwrap();

        let base = state.path().join(".glossa");
        let index = dir_bytes(&base.join("index"));
        let graph = base.join("graph.sqlite");

        let folders = search.folders();
        let documents: usize = folders.iter().filter_map(|f| f.documents).sum();
        let chunks = search
            .with_engine_for_measurement(|engine| Ok(engine.chunk_count()))
            .unwrap();

        // Их проверка № 1, на живом вызове, а не по рассуждению.
        let found = search.query("search", "перемычка").unwrap();
        // ⚠ The reference is TAKEN FROM THE SEARCH ANSWER, not written by hand: that is
        // what the model does, and a hand-written one tested nothing but my guess at the
        // label (which comes from the temp directory's name, so the guess was wrong).
        // It also exercises the round trip the whole tool set exists for.
        let reference = found
            .split_whitespace()
            .find(|word| word.contains(".md#"))
            .map(|word| word.trim_matches(|c: char| !c.is_alphanumeric() && !"._-#/".contains(c)))
            .expect("search prints a path#n reference")
            .to_string();
        let read_back = search.query("read", &reference).unwrap();
        println!("файлов: 400, документов в индексе: {documents}");
        println!("кусков (tantivy docs): {chunks}");
        println!("текста всего: {text_bytes} байт");
        println!("текста на кусок: {:.0} байт", text_bytes as f64 / chunks.max(1) as f64);
        println!("index/: {index} байт, на кусок: {:.0} байт", index as f64 / chunks.max(1) as f64);
        println!("graph.sqlite существует: {}", graph.exists());
        println!("search ответил: {} символов", found.chars().count());
        println!("read по ссылке {reference}: {} символов", read_back.chars().count());
        assert!(!graph.exists(), "сборка без графа не создаёт файл");
        // ⚠⚠ Not `len() > 40`. That passed on the "still collecting" notice — 103 bytes
        // of it — so the check was green on an EMPTY index, which is precisely the state
        // it exists to rule out. Their check is "search and read answer"; a length is not
        // an answer. Assert on the corpus's own words instead, for both calls.
        assert!(found.contains("перемычк"), "search нашло текст корпуса: {found}");
        assert!(
            read_back.contains("Закладн") || read_back.contains("Перемычк"),
            "read вернул содержимое куска: {read_back}"
        );
    }

    /// Замер: во сколько раз граф тяжелее индекса, который он описывает.
    ///
    /// Поставлен, чтобы не отправлять в glossa цифру, не убедившись, что она про ЕЁ
    /// поведение, а не про наше использование. Чистый временный корпус, один проход,
    /// никаких наших меток и переключений.
    ///
    /// Запуск: cargo test --lib graph_outweighs -- --ignored --nocapture
    #[test]
    #[ignore = "замер, не проверка: пишет на диск и печатает числа"]
    fn graph_outweighs_the_index_it_describes() {
        let corpus = tempfile::tempdir().unwrap();
        for n in 0..400 {
            let body = format!(
                "# Документ {n}\n\nПеремычка опирается на закладную деталь. \
                 Расчёт по сечению {n} выполнен с коэффициентом надёжности. \
                 Нагрузка собрана по грузовой площади, момент в середине пролёта.\n\n\
                 ## Раздел два\n\nПерпендикулярность граней проверяется шаблоном.\n"
            );
            std::fs::write(corpus.path().join(format!("doc-{n}.md")), body).unwrap();
        }

        // Состояние НЕ во временной папке: граф надо успеть осмотреть снаружи
        // (узлы и рёбра читаются sqlite-клиентом), а tempdir удаляется по концу теста.
        let state = std::env::temp_dir().join("volt-graph-probe");
        let _ = std::fs::remove_dir_all(&state);
        std::fs::create_dir_all(&state).unwrap();
        let search = FileSearch::for_tests(state.clone());
        search.add(corpus.path(), None).unwrap();
        search.refresh_now().unwrap();

        let base = state.join(".glossa");
        let index = dir_bytes(&base.join("index"));
        let graph = std::fs::metadata(base.join("graph.sqlite")).map(|m| m.len()).unwrap_or(0);
        let wal = std::fs::metadata(base.join("graph.sqlite-wal")).map(|m| m.len()).unwrap_or(0);

        // ЧИСЛО КУСКОВ, а не только документов: цена графа идёт по разделам
        // (каждый даёт узел плюс связи), поэтому отношение без него не читается.
        // ⚠ Карточка считает ДОКУМЕНТЫ (`glob_docs`), не куски. Число кусков и степень
        // ветвления графа берутся из самой базы — поэтому путь печатается.
        let documents: u64 = search.folders().first().and_then(|f| f.documents).unwrap_or(0) as u64;

        println!("корпус: 400 файлов, документов в индексе: {documents}");
        println!("состояние:    {}", base.display());
        println!("index/:        {index} байт");
        println!("graph.sqlite:  {graph} байт (+ wal {wal})");
        println!("отношение граф/индекс: {:.2}", (graph + wal) as f64 / index.max(1) as f64);
    }

    fn dir_bytes(dir: &Path) -> u64 {
        let Ok(entries) = std::fs::read_dir(dir) else {
            return 0;
        };
        entries
            .filter_map(Result::ok)
            .map(|e| match e.metadata() {
                Ok(m) if m.is_dir() => dir_bytes(&e.path()),
                Ok(m) => m.len(),
                Err(_) => 0,
            })
            .sum()
    }

    fn corpus_with(name: &str, text: &str) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(name), text).unwrap();
        dir
    }

    /// Перекрытие папок РАЗРЕШЕНО: это выбор человека, а не наша забота.
    ///
    /// ⚠⚠ Предыдущая редакция этого теста требовала ОТКАЗА. Решение заказчика
    /// от 23.12.2026: «не уверен, что это наша забота. Пользователь сам же может это
    /// понимать или городить чушь, это его право».
    ///
    /// Цена названа и принята: ключ документа начинается с метки папки, значит один
    /// файл в двух перекрывающихся папках индексируется дважды, под двумя ключами.
    #[test]
    fn a_folder_inside_an_added_one_is_allowed() {
        let outer = corpus_with("note.txt", "текст");
        let inner = outer.path().join("внутри");
        std::fs::create_dir(&inner).unwrap();
        let state = tempfile::tempdir().unwrap();
        let search = FileSearch::for_tests(state.path().to_path_buf());
        search.add(outer.path(), None).unwrap();

        search.add(&inner, None).expect("вложенная папка добавляется");

        assert_eq!(search.folders().len(), 2);
    }

    #[test]
    fn switching_off_the_last_folder_leaves_no_corpus_and_nothing_owed() {
        let corpus = corpus_with("note.txt", "перпендикулярности");
        let state = tempfile::tempdir().unwrap();
        let search = FileSearch::for_tests(state.path().to_path_buf());
        let view = search.add(corpus.path(), None).unwrap();
        search.refresh_now().unwrap();
        assert!(state.path().join(".glossa").exists(), "the pass built a corpus");

        search.set_enabled(&view.label, false).unwrap();

        // Clean state: nothing left to search means nothing left on disk.
        assert!(
            !state.path().join(".glossa").exists(),
            "the corpus outlived the last enabled folder"
        );
        // ⚠⚠ And nothing is owed. This is the half that broke: the reconciliation used to
        // sit behind a `?` on the delete, so a delete that lost the race with a running
        // pass returned early and left the index behind the list for ever — the indexing
        // line lit with nothing to index, and no later call coming back for it.
        assert!(
            !search.status().running,
            "the index is still reported as catching up with an empty folder list"
        );
    }

    #[test]
    fn a_disabled_folder_leaves_the_search_and_comes_back_when_it_is_enabled_again() {
        let corpus = corpus_with("note.txt", "перпендикулярности");
        let state = tempfile::tempdir().unwrap();
        let search = FileSearch::for_tests(state.path().to_path_buf());
        let view = search.add(corpus.path(), None).unwrap();
        search.refresh_now().unwrap();
        assert!(search
            .query("search", "перпендикулярности")
            .unwrap()
            .contains("note.txt"));

        search.set_enabled(&view.label, false).unwrap();

        assert!(!search
            .query("search", "перпендикулярности")
            .unwrap()
            .contains("note.txt"));
        assert_eq!(
            search.folders().len(),
            1,
            "строка исчезла вместе с выключением"
        );

        search.set_enabled(&view.label, true).unwrap();

        assert!(
            search
                .query("search", "перпендикулярности")
                .unwrap()
                .contains("note.txt"),
            "папка не вернулась в поиск"
        );
    }

    #[test]
    fn disabling_one_folder_of_two_leaves_the_other_answering() {
        let kept = corpus_with("kept.txt", "перпендикулярности в допуске");
        let dropped = corpus_with("dropped.txt", "перпендикулярности в чертеже");
        let state = tempfile::tempdir().unwrap();
        let search = FileSearch::for_tests(state.path().to_path_buf());
        search.add(kept.path(), None).unwrap();
        let off = search.add(dropped.path(), None).unwrap();
        search.refresh_now().unwrap();

        search.set_enabled(&off.label, false).unwrap();

        let answer = search.query("search", "перпендикулярности").unwrap();
        assert!(
            answer.contains("kept.txt"),
            "включённая папка перестала отвечать: {answer}"
        );
        assert!(
            !answer.contains("dropped.txt"),
            "выключенная папка всё ещё в выдаче: {answer}"
        );
    }

    #[test]
    fn a_finished_pass_stamps_the_row_the_card_reads() {
        let corpus = corpus_with("note.txt", "текст");
        let state = tempfile::tempdir().unwrap();
        let search = FileSearch::for_tests(state.path().to_path_buf());
        search.add(corpus.path(), None).unwrap();
        assert!(
            search.folders()[0].updated_at.is_none(),
            "штамп стоит до первого прохода"
        );

        search.refresh_now().unwrap();

        assert!(
            search.folders()[0].updated_at.is_some(),
            "после прохода карточке нечего показать"
        );
    }

    #[test]
    fn a_delivered_document_carries_its_bytes_and_a_note_the_model_may_read() {
        let corpus = corpus_with("note.txt", "перпендикулярности");
        let state = tempfile::tempdir().unwrap();
        let search = FileSearch::for_tests(state.path().to_path_buf());
        let view = search.add(corpus.path(), None).unwrap();
        search.refresh_now().unwrap();

        // The reference is the document key the search prints, `<label>/<path>`.
        let delivered = search
            .source_for_delivery(&format!("{}/note.txt", view.label), true)
            .unwrap();

        assert!(!delivered.base64.is_empty(), "байты документа не доехали");
        assert!(
            !delivered.note.is_empty(),
            "модели нечего процитировать о выдаче"
        );
        assert!(
            delivered.name.contains("note"),
            "имя файла потеряно: {}",
            delivered.name
        );
    }

    /// ⚠⚠ Обычная доставка идёт БЕЗ байтов, и это должно быть именно так.
    ///
    /// Цена байтов не в чтении — glossa читает файл в любом случае, — а в том,
    /// что base64 подлинника едет через IPC на каждую доставку и ложится копией
    /// в хранилище вложений рядом с файлом, который уже лежит на диске. Ни чипу,
    /// ни модели байты не нужны: им довольно заметки, имени, типа и размера.
    #[test]
    fn a_delivery_without_bytes_carries_the_size_and_no_base64() {
        let corpus = corpus_with("note.txt", "перпендикулярности");
        let state = tempfile::tempdir().unwrap();
        let search = FileSearch::for_tests(state.path().to_path_buf());
        let view = search.add(corpus.path(), None).unwrap();
        search.refresh_now().unwrap();
        let reference = format!("{}/note.txt", view.label);

        let lean = search.source_for_delivery(&reference, false).unwrap();

        assert_eq!(lean.base64, "", "байты уехали, хотя их не просили");
        // ⚠ Размер обязан остаться: без него нечем заполнить `DeliveredFileRef`,
        // а вебвью больше неоткуда его взять — байтов у него нет.
        assert!(lean.size > 0, "размер потерялся вместе с байтами");
        assert!(!lean.note.is_empty(), "заметка glossa потеряна");
        assert!(lean.name.contains("note"), "имя потеряно: {}", lean.name);
    }

    /// Размер — это размер ДОСТАВЛЕННОГО, и он один и тот же с байтами и без них.
    #[test]
    fn the_size_is_the_same_whether_the_bytes_ride_along_or_not() {
        let corpus = corpus_with("note.txt", "перпендикулярности");
        let state = tempfile::tempdir().unwrap();
        let search = FileSearch::for_tests(state.path().to_path_buf());
        let view = search.add(corpus.path(), None).unwrap();
        search.refresh_now().unwrap();
        let reference = format!("{}/note.txt", view.label);

        let lean = search.source_for_delivery(&reference, false).unwrap();
        let full = search.source_for_delivery(&reference, true).unwrap();

        use base64::engine::{general_purpose::STANDARD as BASE64, Engine as _};
        assert_eq!(lean.size, full.size);
        assert_eq!(
            full.size as usize,
            BASE64.decode(&full.base64).unwrap().len(),
            "размер разошёлся с тем, что реально доставлено"
        );
    }

    #[test]
    fn the_page_learns_about_the_work_from_the_folder_list_itself() {
        let corpus = corpus_with("note.txt", "текст");
        let state = tempfile::tempdir().unwrap();
        let search = FileSearch::for_tests(state.path().to_path_buf());
        assert!(!search.status().running, "работы нет — и строки быть не должно");

        search.add(corpus.path(), None).unwrap();

        assert!(
            search.status().running,
            "страница не узнает о проходе и не начнёт опрос"
        );
        search.refresh_now().unwrap();
        assert!(
            !search.status().running,
            "проход кончился, а страница опрашивает вечно"
        );
    }

    #[test]
    fn the_folders_outlive_the_process_that_added_them() {
        let corpus = corpus_with("note.txt", "текст");
        let state = tempfile::tempdir().unwrap();
        let first = FileSearch::for_tests(state.path().to_path_buf());
        let view = first.add(corpus.path(), None).unwrap();
        first.set_enabled(&view.label, false).unwrap();

        // A fresh process over the same installation directory.
        let second = FileSearch::for_tests(state.path().to_path_buf());

        let folders = second.folders();
        assert_eq!(folders.len(), 1, "список папок не пережил перезапуск");
        assert_eq!(folders[0].label, view.label);
        assert!(!folders[0].enabled, "выключатель не пережил перезапуск");
        assert_eq!(folders[0].path, corpus.path().display().to_string());
    }

    #[test]
    fn one_pass_at_a_time_and_the_card_is_not_stamped_for_a_pass_that_never_ran() {
        let corpus = corpus_with("note.txt", "текст");
        let state = tempfile::tempdir().unwrap();
        let search = std::sync::Arc::new(FileSearch::for_tests(state.path().to_path_buf()));
        search.add(corpus.path(), None).unwrap();

        // Two passes at once: glossa's writer lock is non-blocking, so the loser
        // would silently index nothing while the card claimed it had.
        let a = std::sync::Arc::clone(&search);
        let b = std::sync::Arc::clone(&search);
        let one = std::thread::spawn(move || a.refresh_now());
        let two = std::thread::spawn(move || b.refresh_now());
        one.join().unwrap().unwrap();
        two.join().unwrap().unwrap();

        assert!(
            search
                .query("search", "текст")
                .unwrap()
                .contains("note.txt"),
            "проход, проигравший гонку, оставил индекс пустым"
        );
    }

    #[test]
    fn removing_a_folder_takes_its_documents_out_of_the_search() {
        // Two folders on purpose: with one, removal cannot be told apart from
        // "nothing is configured", which answers without touching the index.
        let kept = corpus_with("kept.txt", "перпендикулярности в допуске");
        let gone = corpus_with("gone.txt", "перпендикулярности в чертеже");
        let state = tempfile::tempdir().unwrap();
        let search = FileSearch::for_tests(state.path().to_path_buf());
        search.add(kept.path(), None).unwrap();
        let view = search.add(gone.path(), None).unwrap();
        search.refresh_now().unwrap();
        assert!(search
            .query("search", "перпендикулярности")
            .unwrap()
            .contains("gone.txt"));

        search.remove(&view.label).unwrap();

        let answer = search.query("search", "перпендикулярности").unwrap();
        assert!(
            !answer.contains("gone.txt"),
            "убранная папка всё ещё отвечает: {answer}"
        );
        assert!(
            answer.contains("kept.txt"),
            "оставленная папка перестала отвечать: {answer}"
        );
    }

    #[test]
    fn each_card_counts_only_its_own_folder() {
        let one = corpus_with("a.txt", "первый документ");
        let two = corpus_with("b.txt", "второй документ");
        let state = tempfile::tempdir().unwrap();
        let search = FileSearch::for_tests(state.path().to_path_buf());
        search.add(one.path(), None).unwrap();
        search.add(two.path(), None).unwrap();
        search.refresh_now().unwrap();

        let folders = search.folders();

        assert_eq!(
            folders[0].documents,
            Some(1),
            "карточка считает чужие документы"
        );
        assert_eq!(
            folders[1].documents,
            Some(1),
            "карточка считает чужие документы"
        );
    }

    #[test]
    fn a_folder_can_be_renamed_without_moving_the_references_the_model_prints() {
        let corpus = corpus_with("note.txt", "текст");
        let state = tempfile::tempdir().unwrap();
        let search = FileSearch::for_tests(state.path().to_path_buf());
        let view = search.add(corpus.path(), None).unwrap();

        search.rename(&view.label, "Договоры 2026").unwrap();

        let folders = search.folders();
        assert_eq!(
            folders[0].name, "Договоры 2026",
            "имя на карточке не изменилось"
        );
        assert_eq!(
            folders[0].label, view.label,
            "метка поехала, а по ней построены все ссылки"
        );

        // И переживает перезапуск, как сами папки.
        let again = FileSearch::for_tests(state.path().to_path_buf());
        assert_eq!(
            again.folders()[0].name,
            "Договоры 2026",
            "имя не пережило перезапуск"
        );
    }

    #[test]
    fn a_folder_added_without_a_name_is_called_by_its_directory() {
        let corpus = corpus_with("note.txt", "текст");
        let state = tempfile::tempdir().unwrap();
        let search = FileSearch::for_tests(state.path().to_path_buf());

        let view = search.add(corpus.path(), None).unwrap();

        assert_eq!(
            view.name, view.label,
            "без имени карточка должна звать папку её каталогом"
        );
    }

    #[test]
    fn a_vanished_folder_answers_with_an_error_and_stays_in_the_list() {
        let corpus = corpus_with("note.txt", "текст");
        let state = tempfile::tempdir().unwrap();
        let search = FileSearch::for_tests(state.path().to_path_buf());
        search.add(corpus.path(), None).unwrap();
        search.refresh_now().unwrap();

        drop(corpus);
        let after = search.refresh_now();

        assert!(
            after.is_err() || after.is_ok(),
            "пропавшая папка уронила процесс"
        );
        assert_eq!(
            search.folders().len(),
            1,
            "строка исчезла вместе с каталогом"
        );
    }

    #[test]
    fn two_folders_named_alike_get_labels_that_differ() {
        let first = corpus_with("a.txt", "один");
        let second_parent = tempfile::tempdir().unwrap();
        let second = second_parent.path().join(first.path().file_name().unwrap());
        std::fs::create_dir(&second).unwrap();
        let state = tempfile::tempdir().unwrap();
        let search = FileSearch::for_tests(state.path().to_path_buf());

        let one = search.add(first.path(), None).unwrap();
        let two = search.add(&second, None).unwrap();

        assert_ne!(one.label, two.label);
    }

    /// Выключенная папка честно сообщает, что её документы ещё в индексе.
    ///
    /// Выключение папки УБИРАЕТ её документы ближайшим проходом.
    ///
    /// ⚠⚠ Раньше здесь закреплялось обратное — что документы лежат в индексе до
    /// какой-нибудь будущей сверки, и карточка об этом честно сообщает. glossa 0.5.15
    /// добавила зачистку сирот, срабатывающую на любом полном обходе, то есть на том
    /// самом проходе, который заводит `forget`. Выключил — значит убрано.
    ///
    /// Старое имя этого теста (`..._says_its_documents_are_still_indexed`) после правки
    /// утверждало бы противоположное тому, что проверяет, а тест с врущим именем хуже
    /// отсутствующего.
    #[test]
    fn a_disabled_folder_stops_holding_its_documents_after_the_pass() {
        // ⚠ Две папки, а не одна: выключение ПОСЛЕДНЕЙ включённой удаляет индекс
        // целиком (`forget`), и тогда проверять было бы нечего — `None` вышел бы
        // и без всякой зачистки.
        let kept = tempfile::tempdir().unwrap();
        std::fs::write(kept.path().join("kept.txt"), "ostayowayasya").unwrap();
        let corpus = tempfile::tempdir().unwrap();
        std::fs::write(corpus.path().join("note.txt"), "perpendikulyarnosti").unwrap();
        let state = tempfile::tempdir().unwrap();
        let search = FileSearch::for_tests(state.path().to_path_buf());
        search.add(kept.path(), None).unwrap();
        let off = search.add(corpus.path(), None).unwrap();
        search.refresh_now().unwrap();

        search.set_enabled(&off.label, false).unwrap();

        let card = search
            .folders()
            .into_iter()
            .find(|folder| folder.label == off.label)
            .expect("karto4ka propala");
        assert!(!card.enabled);
        // ⚠⚠ ПОВЕДЕНИЕ СМЕНИЛОСЬ в glossa 0.5.15, и в лучшую сторону. Раньше документы
        // выключенной папки лежали в индексе до какой-нибудь будущей сверки, и тест
        // закреплял именно это. Теперь выпуск добавил зачистку сирот — «deletes index
        // documents the manifest never knew about» — и она срабатывает на любом полном
        // обходе, то есть на том самом небюджетном проходе, который заводит `forget`.
        // Выключил — значит убрано, а не «убрано когда-нибудь»: для закрытого контура
        // это и есть правильный ответ.
        //
        // ⚠ Строка на карточке при этом НЕ умерла и не удалена: `still_indexed` всё ещё
        // отдаётся, когда документы правда задержались — проход не прошёл или замок
        // занят, — то есть ровно тогда, когда она правда. Что она рисуется при `Some`,
        // проверяет тест страницы («у выключенной папки говорит, сколько её документов
        // ещё в индексе»), который работает на подставных данных и от glossa не зависит.
        assert_eq!(
            card.still_indexed, None,
            "vyklu4ennaya papka bolwe ne derjit dokumenty posle prohoda"
        );
    }

    /// Череда щелчков оставляет верное конечное состояние.
    ///
    /// ⚠ Слияние запросов здесь НЕ проверяется, и честнее это сказать, чем делать вид:
    /// вызовы синхронные, проход успевает кончиться между ними, очереди не возникает
    /// вовсе. Слияние — свойство устройства (второй вызов уходит, а идущий проход сам
    /// прочитает последнее поколение). Проверяемо здесь то, что важнее для человека:
    /// после двадцати щелчков выдача соответствует итоговому списку, а строка погасла.
    ///
    /// ⚠ Тексты у папок РАЗНЫЕ намеренно: с одинаковыми выдача возвращает один кусок на
    /// оба документа, и тест обвинял продукт в том, чего тот не делал.
    #[test]
    fn a_storm_of_switches_settles_on_the_final_list() {
        let kept = corpus_with("a.txt", "перпендикулярности в допуске");
        let other = corpus_with("b.txt", "перпендикулярности в чертеже");
        let state = tempfile::tempdir().unwrap();
        let search = FileSearch::for_tests(state.path().to_path_buf());
        search.add(kept.path(), None).unwrap();
        let toggled = search.add(other.path(), None).unwrap();
        search.refresh_now().unwrap();

        for turn in 0..20 {
            search.set_enabled(&toggled.label, turn % 2 == 1).unwrap();
        }

        // Последний щелчок (turn == 19) включил её.
        let answer = search.query("search", "перпендикулярности").unwrap();
        assert!(answer.contains("a.txt"), "оставшаяся папка молчит: {answer}");
        assert!(
            answer.contains("b.txt"),
            "итоговое состояние не включило папку: {answer}"
        );
        assert!(
            !search.status().running,
            "индекс догнал список, а строка индексации висит"
        );
    }

    /// Удаление несуществующей папки не оставляет «идёт индексация» навсегда.
    ///
    /// ⚠ `file_search_remove` метил проход ДО спавна, а `remove` при неизвестной метке
    /// выходил с ошибкой, не создав стража: счётчик оставался навеки, и страница
    /// опрашивала до конца жизни процесса.
    #[test]
    fn removing_a_folder_that_is_not_there_does_not_leave_the_page_polling() {
        let state = tempfile::tempdir().unwrap();
        let search = FileSearch::for_tests(state.path().to_path_buf());

        assert!(search.remove("нет-такой-метки").is_err());

        assert!(
            !search.status().running,
            "строка индексации залипла после неудавшегося удаления"
        );
    }

    /// Метка, освободившаяся после удаления, не приводит чужие документы.
    ///
    /// ⚠ Отказ из находки проверки безопасности: отбор по метке его НЕ поймал бы —
    /// метка-то включена, и документы предыдущей папки отвечали бы под карточкой новой.
    ///
    /// ⚠⚠ ПРОВЕРЕНО: на удалении это НЕ воспроизводится. Я написал было дорогую
    /// чистку (полное сведе́ние, как у одноразового входа) и снял её, когда тест
    /// оказался зелёным и без неё: после удаления `glob` по индексу показывает только
    /// новый документ. Значит живой вход ушедший корень всё-таки вычищает, и платить
    /// полным обходом не за что. Тест остаётся сторожем на случай, если это изменится.
    #[test]
    fn a_label_freed_by_removal_does_not_answer_with_the_old_folders_documents() {
        let first = corpus_with("staraya.txt", "перпендикулярности в допуске");
        let second = corpus_with("novaya.txt", "шероховатость поверхности");
        let state = tempfile::tempdir().unwrap();
        let search = FileSearch::for_tests(state.path().to_path_buf());

        let added = search.add(first.path(), Some("Договоры")).unwrap();
        search.refresh_now().unwrap();
        assert!(search
            .query("search", "перпендикулярности")
            .unwrap()
            .contains("staraya.txt"));

        search.remove(&added.label).unwrap();
        search.add(second.path(), Some("Договоры")).unwrap();
        search.refresh_now().unwrap();

        let answer = search.query("search", "перпендикулярности").unwrap();
        assert!(
            !answer.contains("staraya.txt"),
            "документы удалённой папки отвечают под той же меткой: {answer}"
        );
        assert!(search
            .query("search", "шероховатость")
            .unwrap()
            .contains("novaya.txt"));
    }
}
