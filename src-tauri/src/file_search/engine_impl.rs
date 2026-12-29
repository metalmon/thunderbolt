/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

//! Implementation half of `engine.rs` (the tests live there). Split only so the
//! test module and the code it drives stay readable side by side.

use std::path::{Path, PathBuf};
use std::time::SystemTime;

use glossa::grep::GrepOpts;
use glossa::index::freshen::{Freshener, Outcome};
use glossa::index::store::DocIndex;
use glossa::root::Root;
use glossa::tools;
use glossa::tools::registry::{available_names, FeatureSet, Tier, ToolContext};
use glossa::trace::TraceLog;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;

use super::config::FolderSpec;

/// The most one rendered page may weigh before it is dropped rather than sent.
///
/// Dropped, not cut: half a PNG is not a smaller picture, it is a broken one. The text
/// of the chunk still goes, so the model keeps the answer and loses only the picture.
/// 4 MiB is generous for a page render and far below what blows a context window.
const MAX_PAGE_IMAGE_BYTES: u64 = 4 * 1024 * 1024;

/// How long a pass waits for ANOTHER process holding glossa's index lock before it
/// gives up and serves what the index already has.
///
/// Not a budget for the walk — that one is glossa's own and bounds discovery. This is
/// the wait for a peer: a second Volt window, or a `kb` run against the same state
/// directory. glossa's server passes 3 s here because an agent is waiting on it; our
/// passes run behind the settings page, so waiting a little longer is cheaper than
/// returning zeros the caller cannot tell from "nothing to do".
const LOCK_WAIT: std::time::Duration = std::time::Duration::from_secs(15);

/// What one indexing pass did, as the settings card shows it.
#[derive(Debug, Clone)]
pub struct IndexSummary {
    pub documents: usize,
    /// Whether this pass changed the index. See the note in `refresh`: `false` covers
    /// both "already fresh" and "another process held the lock", because glossa answers
    /// the same zeros for both.
    pub did_work: bool,
    /// Files reached but not readable, as `(path, why)` — the card's third line.
    pub unreadable: Vec<(String, String)>,
    pub finished_at: SystemTime,
}

/// One chunk as the agent reads it, with the page picture when asked for.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadOut {
    pub text: String,
    pub images: Vec<PageImage>,
}

/// A rendered page. Base64 because the webview is the only consumer.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageImage {
    pub mime: String,
    pub base64: String,
}

/// A cited document on its way to the user's attachment store.
#[derive(Debug, Clone)]
pub struct SourceFile {
    /// glossa's own line saying what was delivered, so the model cites honestly.
    pub note: String,
    pub name: String,
    /// Media type as glossa resolved it — the attachment store needs it to show
    /// the right chip and to open the file with the right application.
    pub mime: String,
    pub bytes: Vec<u8>,
}

/// The index over the folders the user named, and the five calls the agent makes.
pub struct Engine {
    index: DocIndex,
    roots: Vec<Root>,
    state_base: PathBuf,
    /// Labels of the folders this engine may answer from — the enabled ones. The index
    /// holds more: a folder switched off keeps its documents until a pass drops them,
    /// and a pass may be minutes away. See `label_filter`.
    labels: Vec<String>,
}

impl Engine {
    /// Open (or create) the index for the enabled folders. A disabled folder is not a
    /// root: it keeps its place in the list and its share of the index on disk.
    ///
    /// ⚠ Not being a root is NOT what stops it being searched — glossa answers out of the
    /// index, which still holds it. `self.labels` is what the retrieval calls filter by;
    /// see `label_filter`.
    pub fn open(folders: &[FolderSpec], state_base: &Path) -> anyhow::Result<Engine> {
        let roots: Vec<Root> = folders
            .iter()
            .filter(|folder| folder.enabled)
            .map(|folder| Root {
                label: folder.label.clone(),
                path: folder.path.clone(),
            })
            .collect();
        std::fs::create_dir_all(state_base)?;
        // ⚠⚠ The whitelist is NOT seeded here any more. This runs in the windowed
        // process too, which would let the reader seed first — from whatever list its
        // build carried — and the worker would then find a file already present and
        // step aside. Seeding belongs to the one owner of the pass: see
        // `worker_pass.rs::set_roots`.
        let index = DocIndex::open_or_create_at(&roots, state_base)?;
        let labels = roots.iter().map(|root| root.label.clone()).collect();
        Ok(Engine {
            index,
            roots,
            state_base: state_base.to_path_buf(),
            labels,
        })
    }

    /// Bring the index up to date with the disk. Cheap when nothing changed —
    /// glossa compares directory signatures before it reads a file.
    ///
    /// Fork: `freshen_blocking_at`, NOT `ensure_fresh_at`. The two are for different
    /// lives. `ensure_fresh_at` is the CLI's one-shot primitive: on a contended lock it
    /// returns `Ok(IndexStats::default())` — a success indistinguishable from "nothing
    /// changed" — and it reindexes every root in full. `freshen_blocking_at` is the live
    /// path glossa's own server runs: it waits for the lock up to a budget, reindexes only
    /// the directories whose signature moved, and bounds how much it DISCOVERS per call.
    ///
    /// This integration called the one-shot one for four days. Every change a person made
    /// started a pass that answered "done, nothing to do" while another pass held the
    /// lock, so the index stayed as it was and the cards were stamped as though it had not.
    ///
    /// ⚠ `until_converged`: no discovery budget. The budget exists so that a person
    /// waiting on a retrieval is not made to wait through a walk — it belongs to
    /// refreshing after an edit, not to a folder's first bulk index, where nobody waits
    /// and the card shows how much is in. Sharing one value between the two is what made
    /// a large folder index in three-second bites and look endless.
    ///
    /// ⚠ The `Freshener` is built per pass on purpose. Its `min_rescan_ms` window skips a
    /// call that comes too soon — right for the retrieval path, wrong here: a pass owed
    /// because the folder list just moved must not be skipped because another ran a
    /// second ago. A fresh one has never freshened, so it is always due.
    ///
    /// ⚠ `None` for the reader, and not for the server's reason. glossa swaps a caller's
    /// `DocIndex` after a commit because a long-lived reader cannot see it — tantivy's
    /// auto-reload rides a filesystem watcher that is dead on network folders. We hold no
    /// long-lived reader: `with_engine` opens the index for each call, so the next
    /// retrieval gets a fresh one by construction. The `reload` below covers the only
    /// window that is ours — this same call, where `count_per_folder` asks right after.
    pub fn refresh(&self) -> anyhow::Result<IndexSummary> {
        // ⚠⚠ The pass reports ITSELF, and it has to: glossa carries nine `warn!` events on
        // this path and not one `info!`, so a pass that is merely slow logs absolutely
        // nothing. A log that only speaks once something is already broken cannot answer
        // "what is it doing for the last forty minutes", which is the question that made
        // us want one. The target is spelled out so the installed filter matches it.
        // ⚠ TRANSITIONAL. Seeding belongs to the worker (`worker_pass.rs::set_roots`)
        // and was taken out of `open` because the READER calls that too. But until the
        // worker is the only thing that runs a pass, this function still is one — and a
        // pass with no whitelist indexes everything `*` would have dropped, on exactly
        // the fresh install that has no file yet. Remove with this function, not before.
        for root in &self.roots {
            glossa::default_ignore::seed_if_absent(&root.path, &self.state_base);
        }
        let started = SystemTime::now();
        tracing::info!(
            target: "volt_file_search",
            roots = self.roots.len(),
            labels = ?self.labels,
            "pass started"
        );
        let outcome = Freshener::new(self.roots.clone(), &self.state_base)
            .with_lock_timeout(LOCK_WAIT)
            .until_converged()
            .freshen(None);
        let elapsed_ms = started.elapsed().map(|d| d.as_millis()).unwrap_or_default();
        let stats = match outcome {
            Outcome::Ran(stats) => {
                // Everything glossa measured, including the three this summary used to
                // drop on the floor. `empty_mount_holds` is a share that went away:
                // without it a vanished network folder reads as an empty one.
                tracing::info!(
                    target: "volt_file_search",
                    elapsed_ms,
                    added = stats.added,
                    removed = stats.removed,
                    unchanged = stats.unchanged,
                    unreadable = stats.errors.len(),
                    transient_failures = stats.transient_failures,
                    permanent_skips = stats.permanent_skips,
                    empty_mount_holds = stats.empty_mount_holds,
                    "pass finished"
                );
                stats
            }
            // ⚠ Skipped is NOT «nothing to do» — it is «the window had not elapsed». A
            // caller that reads it as convergence records a generation the index has not
            // reached, and then nobody comes back for it. It cannot happen with a
            // per-pass Freshener, and is refused here so that it cannot start to.
            Outcome::Skipped => {
                tracing::warn!(target: "volt_file_search", elapsed_ms, "pass skipped by the window");
                anyhow::bail!("the freshen window swallowed a pass that was owed")
            }
            // Nothing walked, and the index may still be behind. Only the tests reach
            // this function now; the worker's runner is where the product decides.
            Outcome::Contended => {
                tracing::warn!(target: "volt_file_search", elapsed_ms, "a peer held the index lock");
                anyhow::bail!("another process is indexing")
            }
            // Той же природы, что и `Skipped` выше: состояние, которого на этом пути
            // быть не может. Отмена приходит только от остановки рабочего glossa, а
            // рабочего сюда не передаём и флага отмены не ставим — остановить этот
            // проход некому. Разбор целиком — у близнеца в `worker_pass.rs::report`.
            // Отказываем, а не молчим.
            Outcome::Cancelled => {
                tracing::error!(target: "volt_file_search", elapsed_ms, "pass reported cancelled; nobody asked it to stop");
                anyhow::bail!("the pass stopped without being asked")
            }
            Outcome::Failed(why) => {
                tracing::warn!(target: "volt_file_search", elapsed_ms, why = %why, "pass failed");
                anyhow::bail!("{why}")
            }
        };
        self.index.reload()?;
        Ok(IndexSummary {
            documents: stats.added + stats.unchanged,
            // ⚠ NOT the same as "the pass succeeded". False means the corpus was already
            // fresh OR another process held the lock — glossa returns the same zeros for
            // both, and distinguishing them is still open on its side. So a caller may use
            // this to decide "there is more to do", never to record "the index is current".
            did_work: stats.added + stats.removed > 0,
            unreadable: stats.errors.clone(),
            finished_at: SystemTime::now(),
        })
    }

    /// Кем обновлять попадание, чей документ успел измениться.
    ///
    /// ⚠⚠ Заглушки здесь не бывает, и это решение glossa: `Refresher` намеренно НЕ
    /// `Option`, потому что `None` «молча теряет защиту от устаревших попаданий»
    /// (`retrieve::rerank::Refresher`). Для нас это не формальность: корпус на сетевой шаре пишут
    /// другие люди, и выдача по документу, которого уже нет в том виде, — это цитата в пустоту.
    ///
    /// ⚠ `inline`, а не `spawn`: мы уже на блокирующем потоке (`spawn_blocking` в
    /// командах), и заводить себе чужие потоки незачем. Бюджет берём их же, а не
    /// выдумываем своё число.
    fn refresh_worker(&self) -> glossa::index::worker::Worker {
        glossa::index::worker::Worker::inline(self.roots.clone(), self.state_base.clone())
    }

    pub fn search(&self, query: &str, limit: usize) -> anyhow::Result<String> {
        let worker = self.refresh_worker();
        let refresher = glossa::retrieve::rerank::Refresher {
            worker: &worker,
            budget: glossa::index::worker::search_refresh_budget(),
        };
        let (out, _hits) = tools::search(
            &self.index,
            &self.glossa_dir(),
            query,
            limit,
            super::label_filter::enabled_labels_glob(&self.labels).as_deref(),
            None,
            &TraceLog::disabled(),
            None,
            &refresher,
        );
        Ok(out.text)
    }

    /// `reference` is the `path#n` token search and grep print; `tools::read`
    /// parses the anchor itself, which is why no ordinal is passed separately.
    /// A chunk by its `path#n` reference. With `page_image` the answer also
    /// carries the page as a picture — glossa renders it for PDF only and says
    /// so for anything else, which is an answer the model can act on. Ask for it
    /// only when the model can read images: the bytes are expensive and a model
    /// that cannot see them gains nothing.
    pub fn read(&self, reference: &str, page_image: bool) -> anyhow::Result<ReadOut> {
        let reference = &self.enabled_key_for(reference)?;
        let out = tools::read(
            &self.state_base,
            &self.index,
            None,
            reference,
            1,
            page_image,
            &TraceLog::disabled(),
        );
        Ok(ReadOut {
            text: out.text,
            // ⚠⚠ Bounded, and it was not. The text cap covered `text` only, while a
            // rendered page went to base64 with no limit and straight into the model's
            // next turn (`src/fork/file-search/tools.ts::handOverPages`). "A retrieval
            // tool never hands the model an unbounded blob" was true of one field out
            // of two — the claim was in the code before the code was.
            images: out
                .images
                .into_iter()
                .filter(|image| {
                    let within = image.bytes.len() as u64 <= MAX_PAGE_IMAGE_BYTES;
                    if !within {
                        tracing::warn!(
                            target: "volt_file_search",
                            bytes = image.bytes.len(),
                            limit = MAX_PAGE_IMAGE_BYTES,
                            "page image dropped: over the budget"
                        );
                    }
                    within
                })
                .map(|image| PageImage {
                    mime: image.mime,
                    base64: BASE64.encode(&image.bytes),
                })
                .collect(),
        })
    }

    pub fn grep(&self, pattern: &str, max_count: usize) -> anyhow::Result<String> {
        let opts = GrepOpts {
            max_count: Some(max_count),
            glob: super::label_filter::enabled_labels_glob(&self.labels),
            ..GrepOpts::default()
        }
        .with_default_context();
        let worker = self.refresh_worker();
        let refresher = glossa::retrieve::rerank::Refresher {
            worker: &worker,
            budget: glossa::index::worker::search_refresh_budget(),
        };
        let out = tools::grep(
            &self.state_base,
            &self.index,
            pattern,
            &opts,
            &TraceLog::disabled(),
            &refresher,
        );
        Ok(out.text)
    }

    pub fn glob(&self, pattern: &str) -> anyhow::Result<String> {
        let out = tools::glob(&self.index, pattern, &TraceLog::disabled()).text;
        Ok(super::label_filter::retain_enabled_lines(&out, &self.labels))
    }

    /// Весь разобранный текст одного документа — ТОЛЬКО тела кусков, подряд.
    ///
    /// ⚠⚠ Не через `tools::read`, и это главное в этой функции. Её читает ЧЕЛОВЕК,
    /// а ответ `read` написан для МОДЕЛИ и несёт её обвязку: заголовок
    /// `── {путь}#{n} ──`, подвал `‹ prev {путь}#1 · next {путь}#3 ›`, строку
    /// `note: #N is out of range`. Два из трёх печатают ПОЛНЫЙ ПУТЬ документа на
    /// диске — то, что в этом контуре наружу не показывают, — а поверх них
    /// `FileSearch::read` ставит ещё и оговорку «позови files_index» и обрезает
    /// хвост по бюджету модели. Вычищать это со стороны вебвью значило бы держать
    /// второй разбор чужого формата; взять тела кусков прямо из индекса — дешевле
    /// и точнее.
    ///
    /// ⚠ И это ВЕСЬ документ, а не кусок: `read` отдаёт один, а в панели человек
    /// ждёт документ. Куски нумерованы `1..n` подряд (`write_chunks` перенумеровывает
    /// их при каждой записи), пропуск посередине поэтому невозможен — но `continue`
    /// на нём честнее, чем остановка на полдороге.
    ///
    /// @returns пустую строку, когда документа в индексе нет или текста из него не
    ///   извлеклось. Выдумывать тут нечего, и вызывающий так и говорит.
    pub fn document_text(&self, reference: &str, max_bytes: usize) -> anyhow::Result<String> {
        // Затвор отключённой папки — тот же, что у чтения и у доставки. Якорь `#n`
        // снимается ПОСЛЕ него: ключ документа в индексе якоря не несёт, а сюда он
        // прийти может — соответствие хранит голый путь, но вызывающих у него трое.
        let key = self.enabled_key_for(reference)?;
        let path = match key.rfind('#') {
            Some(at) if at + 1 < key.len() && key[at + 1..].bytes().all(|d| d.is_ascii_digit()) => {
                &key[..at]
            }
            _ => key.as_str(),
        };
        let last = self.index.last_chunk_ord(path)?.unwrap_or(0);
        let mut text = String::new();
        for ord in 1..=last {
            let Some(chunk) = self.index.read_chunk_by_ord(path, ord)? else {
                continue;
            };
            // ⚠⚠ Предел соблюдается ДО добавления, а не после него. «Добавил и посмотрел,
            // не много ли» даёт на одном большом куске ЛЮБОЙ размер: первый же добавляется
            // ЦЕЛИКОМ, и бюджет узнаёт об этом последним. Здесь это не опрятность: текст
            // едет через IPC в вебвью.
            let remaining = max_bytes.saturating_sub(text.len());
            let separator = if text.is_empty() { "" } else { "\n\n" };
            if remaining <= separator.len() {
                break;
            }
            let room = remaining - separator.len();
            let body = chunk.body.trim_end();
            text.push_str(separator);
            if body.len() <= room {
                text.push_str(body);
                continue;
            }
            // ⚠ Назад до границы символа: срез посередине многобайтового — это паника,
            // то есть ровно то, что запрещено спекой «поиск никогда не роняет приложение».
            // Русская буква — два байта, то есть случай не краевой, а обычный.
            let mut cut = room;
            while cut > 0 && !body.is_char_boundary(cut) {
                cut -= 1;
            }
            text.push_str(&body[..cut]);
            break;
        }
        Ok(text)
    }

    /// The cited document itself. No graph is passed: this build advertises no
    /// graph tools, so a reference can only be a document path.
    pub fn source_file(&self, reference: &str, max_bytes: u64) -> anyhow::Result<SourceFile> {
        let reference = &self.enabled_key_for(reference)?;
        // ⚠⚠ ПОСЛЕДНИЙ ДОВОД — `raw`, И ОН `true`. Отдаём ОРИГИНАЛ.
        //
        // Прочитано в исходнике закреплённой ревизии (`tools::source` — поле `raw: bool`
        // и там же «DOCX is delivered as PDF by default… `raw` opts out», то есть
        // `if ext == "docx" && !raw`). Значит `false` — ЭТО И ЕСТЬ конвертация,
        // а оригинал даёт `true`.
        //
        // ⚠⚠ Это и роняло приложение. При конвертации glossa переименовывает файл
        // (`name = "{stem}.pdf"`), а цитата берёт имя из ПУТИ документа, то есть
        // `….docx`. Просмотрщик выбирается по имени — ветвь docx получала байты PDF
        // и распаковывала их как zip. Наблюдение заказчика 23.12.2026: «при открытии
        // docx приложение зависло».
        //
        // ⚠⚠⚠ История этой строки — урок. `1908e7170` поставил сюда `true` и был
        // ПРАВ. `60d3832ee` вернул `false`, назвав довод `as_pdf` — имени, которого
        // нет ни в одной ревизии glossa, — и прикрыл свою ошибку тестом. Дефект прожил
        // полдня и объяснил отказ на СВЕЖЕМ документе, который списывали на
        // залежавшуюся копию. Имя довода читать В ИСХОДНИКЕ, а не по памяти.
        //
        // Цена конвертации вдобавок измерена: текстовый слой такого PDF испорчен —
        // `neutral` выходит как `neutaal`. Глазом документ правильный; скопировать из него
        // текст, найти по нему или дать агенту перечитать — нельзя.
        //
        // ⚠ Имя и байты сходятся теперь ПО ПОСТРОЕНИЮ: без конвертации glossa не
        // переименовывает, значит `file.filename` это basename пути, из которого цитата
        // строит своё имя. Вернуть `false` сюда — значит снова их развести.
        let out = tools::get_source_file(&self.index, None, reference, None, max_bytes, true);
        let file = out.file.ok_or_else(|| anyhow::anyhow!("{}", out.text))?;
        Ok(SourceFile {
            note: out.text,
            name: file.filename,
            mime: file.mime,
            bytes: file.bytes,
        })
    }

    /// Find documents by NAME, extension or how recently they changed — the one
    /// retrieval that does not look inside a document. glossa calls it `fd`, and
    /// it answers the question `glob` cannot: "the file is called something like
    /// this". The result cap is the client's, as everywhere else.
    pub fn find(
        &self,
        pattern: Option<&str>,
        extensions: &[String],
        changed_within: Option<&str>,
    ) -> anyhow::Result<String> {
        let flags = glossa::fdq::Flags {
            pattern: pattern.map(str::to_owned),
            extensions: extensions.to_vec(),
            changed_within: changed_within.map(str::to_owned),
            max_results: Some(50),
            ..Default::default()
        };
        // `Flags::glob` is a MODE («read the pattern as a glob»), not a filter, and
        // `Flags::scope` is one prefix — neither can carry a set of labels. So the key
        // lines are filtered afterwards; `fd` ranks nothing, so nothing is lost.
        let out = tools::fd(
            &self.index,
            &self.roots,
            &self.state_base,
            &flags,
            &TraceLog::disabled(),
        )
        .text;
        Ok(super::label_filter::retain_enabled_lines(&out, &self.labels))
    }

    /// How many CHUNKS the index holds — one tantivy document per chunk, which is
    /// the unit glossa's cost scales with. Not the number of files: a single
    /// generated `parser.c` once produced 29 484 of these.
    #[cfg(test)]
    pub fn chunk_count(&self) -> usize {
        self.index.searcher().num_docs() as usize
    }

    /// How many documents of this label the index holds. One pass reports a
    /// single total for every root together, so a per-folder number has to be
    /// asked of the index — and the label is the first segment of every key.
    pub fn count_under(&self, label: &str) -> anyhow::Result<usize> {
        Ok(glossa::glob::glob_docs(&self.index, &format!("{label}/**"))?.len())
    }

    /// Resolve a reference and return it only if it lands in an enabled folder.
    ///
    /// ⚠⚠ The check is on the RESOLVED key, not on the string the model sent. Checking
    /// the argument alone leaves a normalisation differential: whatever our reading of a
    /// path differs from glossa's — a traversal segment, a separator, a case, a
    /// composition — decides in our favour while glossa resolves elsewhere. Two readers
    /// of one format is the same class of bug that already cost this file two rounds of
    /// review. `canonical_document_path` is glossa's own reader, so there is one.
    ///
    /// ⚠⚠ A miss answers with OUR error rather than falling through to glossa's. Its
    /// `read` prints a «did you mean …» hint on a miss, and that hint names documents
    /// from the whole index — including the folders that are switched off. Filtering the
    /// hint out of the answer is not an option either: a document's own body may hold a
    /// line with a slash in it, and a line filter would eat it.
    /// Ключ документа, ЕСЛИ на диске он разошёлся с тем, что записано в манифесте.
    ///
    /// ⚠⚠ То же сравнение, что делает `lazy_reindex_if_changed` у glossa, и по той же
    /// причине: между проходами документ на диске мог уйти вперёд манифеста. Сравнение
    /// ТОЛЬКО ЧИТАЕТ: замка не берёт, поэтому его может делать процесс с окном, а
    /// починку обязан делать рабочий.
    ///
    /// ⚠ Основание здесь было другое — будто проход правку «на месте» не видит вовсе.
    /// Оно устарело, но нужда в сравнении осталась и даже стала яснее: служба ходит с
    /// долей нагрузки 2 %, то есть до часа между проходами на большом корпусе, и
    /// прочитать документ старее диска можно в любую из этих минут.
    ///
    /// ⚠ `ponytail:` это пятнадцать строк поверх их публичного API, и они обещали
    /// вынести свою функцию в библиотечную половину (их R1). Как вынесут — всь этот
    /// метод заменяется на вызов `reindex_if_changed`. Держать слепую зону ради
    /// пятнадцати строк было неправильно: единственная нетривиальная часть их функции —
    /// ветвь заметок — у нас недостижима, `notebook` выключен.
    pub fn document_key_and_disk_sig(
        &self,
        reference: &str,
    ) -> Option<(String, glossa::index::manifest::FileSig)> {
        let key = self.enabled_key_for(reference).ok()?;
        let key = self.index.canonical_document_path(&key)?;
        let on_disk = glossa::index::store::file_sig(&self.index.doc_file(&key)).ok()?;
        Some((key, on_disk))
    }

    fn enabled_key_for(&self, reference: &str) -> anyhow::Result<String> {
        // ⚠ Only `#<digits>` counts as an anchor, and anything else is refused rather
        // than guessed at. Splitting on the last `#` and handing the remainder back for
        // glossa to re-parse is a second parser over one format — the shape that has
        // already cost this file three rounds of review.
        let (path, suffix) = match reference.rfind('#') {
            Some(at) if reference[at + 1..].chars().all(|digit| digit.is_ascii_digit())
                && at + 1 < reference.len() =>
            {
                (&reference[..at], &reference[at..])
            }
            Some(_) => anyhow::bail!("{reference} is not a document reference"),
            None => (reference, ""),
        };
        let canonical = self
            .index
            .canonical_document_path(path)
            .ok_or_else(|| anyhow::anyhow!("{reference} is not a document in the index"))?;
        if !super::label_filter::key_is_enabled(&canonical, &self.labels) {
            anyhow::bail!("{reference} is in a folder that is switched off");
        }
        Ok(format!("{canonical}{suffix}"))
    }

    fn glossa_dir(&self) -> PathBuf {
        self.state_base.join(".glossa")
    }
}

/// Which tools this build would advertise. Reader profile with the graph off:
/// the agent gets retrieval and nothing that writes or walks the graph.
pub fn advertised_tool_names() -> Vec<&'static str> {
    let ctx = ToolContext {
        profile: Tier::Reader,
        graph_on: false,
        verify_available: false,
        no_source_file: false,
        no_image: true,
        features: FeatureSet {
            notebook: false,
            constraint: false,
            // ⚠ We build glossa with `default-features = false`, and `graph` now rides
            // `default` — so the graph is absent from this binary and its tools must not
            // be advertised. Stating it rather than inheriting a default keeps the
            // catalogue honest if the flag ever changes sides.
            graph: false,
        },
    };
    let mut names: Vec<&'static str> = available_names(&ctx).into_iter().collect();
    names.sort_unstable();
    names
}
