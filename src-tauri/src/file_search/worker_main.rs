/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

//! Fork-owned (metalmon / Volt). The worker's loop: read a line, answer it, repeat.
//!
//! The pass itself is behind [`PassRunner`] so this loop can be driven by a pipe
//! in a test without glossa, a temporary corpus or a second process. What the loop
//! owes its caller is narrow and absolute: **every line gets exactly one answer**,
//! including a line it cannot read.

use std::io::{BufRead, Write};

use super::worker_wire::{decode, encode, Envelope, FromWorker, PassKind, PassProgress, Request, Response, WireRoot, UNREADABLE_ID};

/// What the loop delegates the actual indexing to. One trait method per job glossa
/// distinguishes, so the loop never has to decide which one a request meant.
pub trait PassRunner {
    /// Replace the root set. Rebuilding whatever state that needs is the runner's
    /// business, not the loop's.
    fn set_roots(&mut self, roots: Vec<WireRoot>);
    /// Run one pass. [`PassKind`] carries both of the decisions it implies.
    fn freshen(&mut self, kind: PassKind) -> Response;
    /// Сверить с диском по содержимому. `None` — вся база, иначе один документ.
    fn reindex(&mut self, path: Option<String>, report: &Reporter) -> Response;
}

/// Куда рабочий пишет ход и как часто.
///
/// ⚠⚠ Пишет САМ приёмник, без потока-докладчика. Запрет glossa на ввод-вывод в
/// приёмнике обоснован тем, что медленный приёмник дольше держит `index.lock`; сотня
/// байт в трубу, которую окно постоянно сливает (оно сидит в `request()` и ждёт
/// ответа на этот самый проход), — микросекунды. Заблокируется запись только при
/// неслушающем окне, но тогда через шаг так же встанет запись ответа, и поток ничего
/// не спас бы — зато принёс бы стоп-флаг, join и гонку «ход после ответа».
///
/// ⚠⚠ Разделяемый и `'static`, а не одолженный, и это требование ИХ типа:
/// `Sink = Arc<dyn Fn(Progress) + Send + Sync>`, то есть приёмник не может держать
/// ссылку на наш выход. Первая редакция замысла предполагала одолженного писателя и
/// этого не пережила.
///
/// ⚠ Писатель тот же, через который уходит ответ: иначе ход и ответ двух разных
/// писателей могли бы перемешаться в трубе посреди строки.
#[derive(Clone)]
pub struct Reporter {
    out: SharedOutput,
    id: u64,
    last: std::sync::Arc<std::sync::Mutex<Option<std::time::Instant>>>,
}

/// Выход рабочего. Делится между циклом и приёмником — см. [`Reporter`].
pub type SharedOutput = std::sync::Arc<std::sync::Mutex<Box<dyn Write + Send>>>;

/// Не чаще раза в это время. Интерфейс выбирает раз в 700 мс, так что чаще — работа
/// в пустоту: ход это ВЫБОРКА, а не поток.
const PROGRESS_EVERY: std::time::Duration = std::time::Duration::from_millis(500);

impl Reporter {
    /// Докладчик в никуда — для источника проходов БЕЗ трубы (он исполняет проход в
    /// потоке вызывающего, так что докладывать некому по построению).
    pub fn discarding() -> Self {
        Self::new(
            std::sync::Arc::new(std::sync::Mutex::new(Box::new(std::io::sink()) as Box<dyn Write + Send>)),
            0,
        )
    }

    fn new(out: SharedOutput, id: u64) -> Self {
        Self {
            out,
            id,
            last: std::sync::Arc::new(std::sync::Mutex::new(None)),
        }
    }

    /// Доложить ход, если с прошлого раза прошло достаточно.
    ///
    /// ⚠⚠ Отказ записи ПРОГЛАТЫВАЕТСЯ, и это не небрежность. В выпуске стоит
    /// `panic = "abort"`, поэтому `unwrap` на закрытой трубе убил бы рабочего под
    /// удержанным `index.lock` — то есть ровно та поломка, которую весь этот процесс
    /// и существует, чтобы не допустить. Ход не событие: не записался — проход
    /// дописывается, а судьбу соединения решит запись ответа, которая это уже умеет.
    pub fn tick(&self, done: u64, total: Option<u64>) {
        {
            let mut last = self.last.lock().unwrap_or_else(|e| e.into_inner());
            let now = std::time::Instant::now();
            if last.is_some_and(|was| now.duration_since(was) < PROGRESS_EVERY) {
                return;
            }
            *last = Some(now);
        }
        let line = encode(&Envelope {
            id: self.id,
            body: FromWorker::Progress(PassProgress { done, total }),
        });
        let mut out = self.out.lock().unwrap_or_else(|e| e.into_inner());
        let _ = out.write_all(line.as_bytes()).and_then(|()| out.flush());
    }
}

/// Read a line, answer it, repeat — until `Shutdown` or the input closes.
///
/// ⚠ Every branch answers. A request that cannot be read still gets a reply, under
/// [`UNREADABLE_ID`], because the only thing worse than a refusal is a caller
/// left waiting on a worker that is alive and well and simply said nothing.
pub fn run_worker(input: impl BufRead, output: SharedOutput, runner: &mut dyn PassRunner) -> anyhow::Result<()> {
    for line in input.lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        let (id, answer) = match decode::<Request>(&line) {
            // ⚠ Докладчик получает ТОТ ЖЕ выход и живёт один запрос: троттл имеет
            // смысл внутри прохода, а между проходами сбрасывать его не надо.
            Ok(Envelope { id, body }) => {
                let report = Reporter::new(std::sync::Arc::clone(&output), id);
                (id, handle(body, runner, &report))
            }
            Err(why) => (UNREADABLE_ID, Some(Response::Failed(why.to_string()))),
        };
        let stop = answer.is_none();
        let body = FromWorker::Reply(answer.unwrap_or(Response::Acknowledged));
        {
            let mut out = output.lock().unwrap_or_else(|e| e.into_inner());
            out.write_all(encode(&Envelope { id, body }).as_bytes())?;
            out.flush()?;
        }
        if stop {
            break;
        }
    }
    Ok(())
}

/// Worker mode, start to finish: the one function `main` calls after seeing the flag.
///
/// Glue by design — every piece it strings together is tested on its own, and the
/// string itself is proved by acceptance 8 of the spec (the child starts, and dies
/// with its parent). It never returns a failure to the caller because there is no
/// caller left to read one: the exit code is the whole report.
pub fn worker_mode(args: impl Iterator<Item = String>) -> std::process::ExitCode {
    // ⚠⚠ Demoted FIRST, before a single directory is walked. Doing it after the pass
    // starts would leave the heaviest part of the work running at normal priority,
    // which is exactly the thing this delivery exists to stop — and the measurement
    // would still look like it had been done.
    let state_base = match args.skip_while(|arg| arg != super::worker_host::WORKER_FLAG).nth(1) {
        Some(path) => std::path::PathBuf::from(path),
        None => {
            tracing::error!(target: "volt_file_search", "worker started with no state directory");
            return std::process::ExitCode::FAILURE;
        }
    };
    // ⚠⚠ Installed HERE, not inherited. The subscriber is set up in `state_for`,
    // which only the windowed process runs, and the child's stderr is `Stdio::null()`
    // — so without this every `pass finished`, every statistic and every warning the
    // worker emits goes nowhere. The observability of a forty-minute pass was the
    // reason the subscriber exists, and moving the pass out had removed it entirely.
    super::logging::install(&state_base);
    // ⚠ Demoted before a single directory is walked — after the log, so the warning
    // this may emit is actually recorded somewhere.
    if let Err(why) = super::worker_priority::demote_this_process() {
        tracing::warn!(target: "volt_file_search", why = %why, "worker runs at normal priority");
    }
    let mut runner = super::worker_pass::GlossaRunner::new(state_base);
    let input = std::io::BufReader::new(std::io::stdin());
    match run_worker(
        input,
        std::sync::Arc::new(std::sync::Mutex::new(Box::new(std::io::stdout()) as Box<dyn std::io::Write + Send>)),
        &mut runner,
    ) {
        Ok(()) => std::process::ExitCode::SUCCESS,
        // ⚠⚠ Закрытая труба — ЭТО НОРМАЛЬНЫЙ КОНЕЦ, а не сбой: значит окно ушло раньше,
        // чем мы успели ответить, и сообщать больше некому. На живом приложении это
        // писалось ERROR'ом сразу после успешной пересборки и читалось как поломка
        // (`os error 232`, «Идет закрытие канала»). Шум в журнале — то, из-за чего
        // пропускают настоящие ошибки.
        Err(why) if pipe_is_closed(&why) => {
            tracing::info!(target: "volt_file_search", "окно закрылось — рабочий выходит");
            std::process::ExitCode::SUCCESS
        }
        Err(why) => {
            tracing::error!(target: "volt_file_search", why = %why, "worker loop ended badly");
            std::process::ExitCode::FAILURE
        }
    }
}

/// Упала ли запись из-за того, что читателя больше нет.
///
/// `BrokenPipe` — портативный случай; Windows добавляет свой `ERROR_NO_DATA` (232),
/// который в `std::io::ErrorKind` не отображается и приходит как `Uncategorized`.
fn pipe_is_closed(why: &anyhow::Error) -> bool {
    const ERROR_NO_DATA: i32 = 232;
    why.chain()
        .filter_map(|cause| cause.downcast_ref::<std::io::Error>())
        .any(|io| io.kind() == std::io::ErrorKind::BrokenPipe || io.raw_os_error() == Some(ERROR_NO_DATA))
}

/// `None` means "answered, and the loop is over" — only `Shutdown` says that.
fn handle(request: Request, runner: &mut dyn PassRunner, report: &Reporter) -> Option<Response> {
    match request {
        Request::Freshen(kind) => Some(runner.freshen(kind)),
        Request::Reindex { path } => Some(runner.reindex(path, report)),
        Request::SetRoots(roots) => {
            runner.set_roots(roots);
            Some(Response::Acknowledged)
        }
        Request::Shutdown => None,
    }
}

#[cfg(test)]
mod tests {
    use std::io::Cursor;

    use super::*;
    use crate::file_search::worker_wire::{decode, encode, Envelope, PassSummary, Request, Response, WireRoot};

    /// A runner that records what it was asked and answers without touching a disk.
    #[derive(Default)]
    struct Spy {
        roots: Vec<WireRoot>,
        budgeted_calls: usize,
        unbudgeted_calls: usize,
        sweeps: Vec<Option<String>>,
    }

    impl PassRunner for Spy {
        fn set_roots(&mut self, roots: Vec<WireRoot>) {
            self.roots = roots;
        }

        fn freshen(&mut self, kind: PassKind) -> Response {
            if kind.budgeted() {
                self.budgeted_calls += 1;
            } else {
                self.unbudgeted_calls += 1;
            }
            Response::Done(PassSummary {
                documents: self.roots.len(),
                did_work: true,
                unreadable: Some(Vec::new()),
                unreachable: Some(Vec::new()),
            })
        }

        fn reindex(&mut self, path: Option<String>, _report: &Reporter) -> Response {
            self.sweeps.push(path);
            Response::Done(PassSummary {
                documents: self.roots.len(),
                did_work: true,
                // Сверка ни того, ни другого не собирает — как настоящая.
                unreadable: None,
                unreachable: None,
            })
        }
    }

    /// Писатель, из которого тест может прочесть написанное: `Box<dyn Write>` обратно
    /// в `Vec` не разбирается.
    struct Collecting(std::sync::Arc<std::sync::Mutex<Vec<u8>>>);

    impl Write for Collecting {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(buf);
            Ok(buf.len())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn a_burst_of_ticks_becomes_one_line() {
        // ⚠⚠ Тик зовут на каждый каталог и на каждый документ, а интерфейс выбирает
        // раз в 700 мс: без троттла в трубу ушла бы тысяча строк на то, что человек
        // увидел бы одной. Проверяется наблюдаемым — числом строк в трубе.
        //
        // ⚠ Это ЗАМЕНА теста «приёмник не блокирует», который был в первой редакции
        // замысла: тот нереализуем у нас и ложен у них — glossa зовёт приёмник
        // синхронно на потоке работы, так что спящий приёмник удлиняет проход по
        // построению, а не вопреки ему.
        let bytes = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let sink: SharedOutput = std::sync::Arc::new(std::sync::Mutex::new(Box::new(Collecting(
            std::sync::Arc::clone(&bytes),
        ))));
        let report = Reporter::new(sink, 1);

        for done in 0..100 {
            report.tick(done, Some(100));
        }

        let written = String::from_utf8(bytes.lock().unwrap().clone()).expect("utf-8");
        assert_eq!(written.lines().count(), 1, "сто тиков подряд — одна строка");
    }

    /// Всё, что рабочий написал: и ответы, и ход.
    fn drive_lines(lines: &[String]) -> (Vec<Envelope<FromWorker>>, Spy) {
        let input = Cursor::new(lines.concat().into_bytes());
        let bytes = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let sink: SharedOutput = std::sync::Arc::new(std::sync::Mutex::new(Box::new(Collecting(std::sync::Arc::clone(&bytes)))));
        let mut spy = Spy::default();
        run_worker(input, sink, &mut spy).expect("the loop leaves cleanly");
        let written = String::from_utf8(bytes.lock().unwrap().clone()).expect("utf-8");
        let all = written
            .lines()
            .map(|line| decode::<FromWorker>(line).expect("each line is readable"))
            .collect();
        (all, spy)
    }

    /// Только ответы — то, что проверяли все старые тесты.
    fn drive(lines: &[String]) -> (Vec<Envelope<Response>>, Spy) {
        let (all, spy) = drive_lines(lines);
        let answers = all
            .into_iter()
            .filter_map(|e| match e.body {
                FromWorker::Reply(body) => Some(Envelope { id: e.id, body }),
                FromWorker::Progress(_) => None,
            })
            .collect();
        (answers, spy)
    }

    fn line(id: u64, body: Request) -> String {
        encode(&Envelope { id, body })
    }

    #[test]
    fn a_malformed_line_gets_an_error_reply_and_the_loop_lives() {
        // The defect this pins: a line the worker cannot read must not end the loop
        // and must not leave its sender waiting. Silence here is indistinguishable
        // from a worker that died, and the caller has no way to tell.
        let (answers, _) = drive(&[String::from("мусор\n"), line(1, Request::Shutdown)]);
        assert_eq!(answers.len(), 2, "both lines answered");
        assert!(matches!(answers[0].body, Response::Failed(_)));
    }

    #[test]
    fn every_request_is_answered_with_its_own_id() {
        let (answers, _) = drive(&[
            line(11, Request::Freshen(PassKind::Serving)),
            line(22, Request::Freshen(PassKind::Collecting)),
            line(33, Request::Shutdown),
        ]);
        assert_eq!(answers.iter().map(|a| a.id).collect::<Vec<_>>(), vec![11, 22, 33]);
    }

    #[test]
    fn the_two_jobs_are_told_apart() {
        // glossa's own distinction (`freshen.rs:84-91`): freshness before serving is
        // budgeted because somebody waits; collecting a folder is not, because nobody
        // does. A loop that collapsed them would turn a large folder into "indexing
        // forever" or make a query wait for a whole corpus.
        let (_, spy) = drive(&[
            line(1, Request::Freshen(PassKind::Serving)),
            line(2, Request::Freshen(PassKind::Collecting)),
            line(3, Request::Shutdown),
        ]);
        assert_eq!(spy.budgeted_calls, 1);
        assert_eq!(spy.unbudgeted_calls, 1);
    }

    #[test]
    fn a_sweep_is_a_different_call_from_a_pass_and_carries_its_path() {
        // ⚠⚠ Смысл всего замысла: сверка по содержимому — НЕ вариант `Freshen`.
        // `Freshen` ходит за затвором дирсига, который правку файла «на месте» не видит
        // вовсе; если одно выродится в другое, инструмент станет отвечать «готово»,
        // не сделав ничего — первая антицель спеки.
        let (answers, spy) = drive(&[
            line(1, Request::Reindex { path: None }),
            line(2, Request::Reindex { path: Some(String::from("Записки/договор.docx")) }),
            line(3, Request::Shutdown),
        ]);
        // Три, а не два: `Shutdown` тоже отвечает — инвариант «каждая строка получает
        // ровно один ответ» держится и на нём. Первое утверждение этого теста ждало
        // двух и было неверным; поправлено утверждение, а не протокол.
        assert_eq!(answers.len(), 3, "каждая строка получает ответ, включая Shutdown");
        assert_eq!(spy.budgeted_calls, 0, "сверка не есть бюджетный проход");
        assert_eq!(spy.unbudgeted_calls, 0, "и не есть небюджетный — это третий вызов");
        assert_eq!(
            spy.sweeps,
            vec![None, Some(String::from("Записки/договор.docx"))],
            "путь доезжает до рабочего целиком, включая кириллицу"
        );
    }

    #[test]
    fn set_roots_reaches_the_runner() {
        let roots = vec![WireRoot {
            label: String::from("Разработка"),
            path: String::from("C:\\dev"),
        }];
        let (_, spy) = drive(&[line(1, Request::SetRoots(roots.clone())), line(2, Request::Shutdown)]);
        assert_eq!(spy.roots, roots);
    }

    #[test]
    fn shutdown_ends_the_loop() {
        // Anything after Shutdown must not be read: the host closes the pipe behind it.
        let (answers, spy) = drive(&[
            line(1, Request::Shutdown),
            line(2, Request::Freshen(PassKind::Serving)),
        ]);
        assert_eq!(answers.len(), 1);
        assert_eq!(spy.budgeted_calls, 0);
    }

    #[test]
    fn a_closed_input_ends_the_loop_without_an_error() {
        // The parent died without asking. Leaving cleanly is what releases glossa's
        // index lock; panicking here would strand it for the next launch.
        let (answers, _) = drive(&[]);
        assert!(answers.is_empty());
    }
}
