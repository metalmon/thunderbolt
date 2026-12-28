/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

//! Fork-owned (metalmon / Volt). Where glossa's own log goes.
//!
//! glossa reports a pass through `tracing`, and it reports exactly what a person
//! waiting on a long index needs: a root that walked zero files when it used to
//! hold documents (an unmounted share), a transient read failure that will be
//! retried, a permanent one that will not, a root it refused to rebuild from.
//! Linked into this binary with no subscriber installed, every one of those lines
//! is discarded — which is how an index that is merely slow became
//! indistinguishable from one that is stuck.
//!
//! ⚠ glossa ships its own installer (`glossa::logreload::install`) and it writes to
//! **stderr**, which is right for its server and useless here: a Windows GUI build
//! has no console attached, so stderr goes nowhere. This installs the same
//! `tracing_subscriber` glossa itself uses, with a rolling file as the writer.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use tracing_appender::rolling::{RollingFileAppender, Rotation};
use tracing_subscriber::{filter::EnvFilter, prelude::*, Registry};

/// How many days of log to keep. ⚠ Rotation, not truncation: a log deleted the
/// moment it grows is deleted exactly when it has the most to say, and the run
/// that filled it is the run someone wants to read.
const KEPT_LOG_FILES: usize = 5;

/// Base name of the rolling file; `tracing-appender` appends the date.
const LOG_PREFIX: &str = "file-search";
const LOG_SUFFIX: &str = "log";

/// What is recorded unless `VOLT_FILE_SEARCH_LOG` says otherwise. `info` for
/// glossa and for our own pass bookkeeping; everything else at `warn`, except the one crate that floods.
/// ⚠⚠ `pdf_oxide` is named and silenced OUTRIGHT; everyone else keeps `warn`. On a
/// corpus with PDFs it emits a warning per malformed object, and a real log came back
/// 80 lines of "Dictionary used where Stream expected" around ONE line of ours — a log
/// that answers "what is the index doing" cannot be 98 % somebody else's parser.
///
/// ⚠⚠ `off`, not `error`, and the difference was measured on a PRODUCTION log, not
/// reasoned about. `error` silenced the flood that existed when this was written and
/// let the next one straight through: `pdf_oxide::document: Both methods failed.
/// Standard: Invalid PDF: Catalog missing /Pages entry, Scan: …` is logged at ERROR,
/// and on a customer's corpus it was the majority of every screen. The rule had aged
/// out of its own justification.
///
/// Nothing actionable is lost, and that is why `off` is honest here rather than lazy:
/// the line carries NO path — `log::error!("Both methods failed. Standard: {}, Scan:
/// {}", e, scan_err)` in `document.rs` — so it cannot tell anyone WHICH document is
/// broken. The same file reaches us twice over with its identity attached: glossa logs
/// it as `permanent read failure … path=…`, and it arrives structurally in
/// `IndexStats::errors`, which we carry to the folder's card.
///
/// ⚠ The first cut of this fix dropped the catch-all to `error` instead, which was
/// lazier and wrong: that silences `tantivy` too — dirty index, held lock, segment
/// trouble — and a tantivy-class warning is exactly what announced the stale-schema
/// index that started this. Silence the crate that floods, not every crate that speaks.
///
/// glossa and our own target stay at `info`, so the pass reports itself and glossa's
/// own warnings arrive — including the schema-version one.
const DEFAULT_FILTER: &str = "glossa=info,volt_file_search=info,pdf_oxide=off,warn";

/// Set once the subscriber is installed, so a caller can tell the user where to look.
static LOG_DIR: OnceLock<PathBuf> = OnceLock::new();

/// The directory glossa's log is written into, once `install` has run.
pub fn dir() -> Option<&'static Path> {
    LOG_DIR.get().map(PathBuf::as_path)
}

/// The rolling writer itself, apart from the global subscriber so the rotation
/// settings can be exercised by a test: installing a subscriber is a once-per-process
/// act, and a test that depends on winning that race proves nothing on the second run.
fn appender(dir: &Path) -> Option<RollingFileAppender> {
    RollingFileAppender::builder()
        .rotation(Rotation::DAILY)
        .filename_prefix(LOG_PREFIX)
        .filename_suffix(LOG_SUFFIX)
        .max_log_files(KEPT_LOG_FILES)
        .build(dir)
        .ok()
}

/// Install the subscriber that records glossa's pass into `<state_base>/logs/`.
///
/// Best-effort: a second install is refused by `tracing` itself, and a log that
/// cannot be opened leaves the app working without one rather than failing to start.
///
/// ⚠ Deliberately the blocking appender, not `tracing_appender::non_blocking`: the
/// non-blocking writer hands lines to a worker thread and **stops logging when its
/// guard is dropped**, which in a Tauri setup is the easiest way to end up with an
/// empty log and no sign of why. A pass writes few enough lines that the write cost
/// does not matter, and indexing already runs off the thread that answers the webview.
pub fn install(state_base: &Path) {
    let dir = state_base.join("logs");
    if std::fs::create_dir_all(&dir).is_err() {
        return;
    }
    let Some(appender) = appender(&dir) else {
        return;
    };
    let filter = std::env::var("VOLT_FILE_SEARCH_LOG")
        .ok()
        .and_then(|value| EnvFilter::try_new(value).ok())
        .unwrap_or_else(|| EnvFilter::new(DEFAULT_FILTER));
    // No ANSI: the reader is a text file, and escape codes in it are noise a person
    // has to look past.
    //
    // ⚠⚠ Время здесь UTC — умолчание `tracing_subscriber`, и менять его на местное
    // БЕЗ ОГОВОРКИ нельзя. glossa свои метки сделала местными со смещением (28.12), и
    // соблазн сделать так же очевиден: читает журнал человек, живущий в своём часовом
    // поясе. Но `time` отказывается определять местное смещение в многопоточном
    // процессе, поэтому таймер, считающий его НА КАЖДОЕ СОБЫТИЕ, начнёт печатать
    // пустую метку с того мгновения, как поднимется первый наш поток — а их тут
    // хватает: рабочий, опрос корней, стартовый сбор. Лекарство их же: прочитать
    // смещение ОДИН раз, здесь, до любого `spawn`, и отдать таймеру готовое
    // (`OffsetTime::new(offset, Rfc3339)`). Пока этого нет — пусть будет честный UTC.
    let layer = tracing_subscriber::fmt::layer().with_ansi(false).with_writer(appender);
    if Registry::default().with(filter).with(layer).try_init().is_ok() {
        let _ = LOG_DIR.set(dir);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    /// Куда пишет подписчик в тесте — общий буфер, который можно прочитать.
    #[derive(Clone, Default)]
    struct Collected(std::sync::Arc<std::sync::Mutex<Vec<u8>>>);

    impl Write for Collected {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(buf);
            Ok(buf.len())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for Collected {
        type Writer = Collected;

        fn make_writer(&'a self) -> Self::Writer {
            self.clone()
        }
    }

    /*
     * ⚠⚠ Проверяется ПОВЕДЕНИЕ фильтра, а не его текст. Дефект, из-за которого этот
     * тест появился, был именно разошедшимся утверждением: константа говорила
     * «pdf_oxide заглушен», а стояло `pdf_oxide=error`, и ошибки проходили. На
     * производственном журнале заказчика они составили большинство каждого экрана.
     * Сравнение строки с ожидаемой строкой этого не поймало бы — оно поймало бы
     * только опечатку.
     */
    #[test]
    fn the_default_filter_drops_pdf_oxide_entirely_and_keeps_ours() {
        let collected = Collected::default();
        let subscriber = Registry::default()
            .with(EnvFilter::new(DEFAULT_FILTER))
            .with(
                tracing_subscriber::fmt::layer()
                    .with_ansi(false)
                    .with_writer(collected.clone()),
            );

        tracing::subscriber::with_default(subscriber, || {
            // ⚠ ERROR, а не WARN: прошлый фильтр глушил только то, что ниже.
            tracing::error!(target: "pdf_oxide", "Both methods failed. Standard: Invalid PDF");
            tracing::warn!(target: "glossa", "permanent read failure; skipping");
            tracing::info!(target: "volt_file_search", "pass started");
        });

        let written = String::from_utf8(collected.0.lock().unwrap().clone()).expect("utf-8");
        assert!(
            !written.contains("Both methods failed"),
            "строка pdf_oxide доехала до журнала: {written}"
        );
        assert!(
            written.contains("permanent read failure"),
            "предупреждение glossa обязано остаться: {written}"
        );
        assert!(
            written.contains("pass started"),
            "наша собственная строка обязана остаться: {written}"
        );
    }

    #[test]
    fn the_appender_writes_a_dated_file_under_the_directory_it_is_given() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = appender(dir.path()).expect("the appender builds");
        writeln!(writer, "a line glossa would have written").unwrap();
        writer.flush().unwrap();

        let written: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .filter_map(Result::ok)
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(written.len(), 1, "one file per day, got {written:?}");
        let name = &written[0];
        assert!(name.starts_with(LOG_PREFIX), "named for the feature: {name}");
        assert!(name.ends_with(LOG_SUFFIX), "ends in the suffix: {name}");
        let text = std::fs::read_to_string(dir.path().join(name)).unwrap();
        assert!(text.contains("a line glossa would have written"), "the line reached the file");
    }

    #[test]
    fn install_creates_the_log_directory_next_to_the_index() {
        let base = tempfile::tempdir().unwrap();
        install(base.path());
        // The subscriber is global and another test may hold it, so the directory —
        // which `install` makes before touching anything global — is what is asserted.
        assert!(base.path().join("logs").is_dir(), "the log directory is made");
    }
}
