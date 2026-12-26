/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

//! Fork-owned (metalmon / Volt). The windowed process's side: start the worker,
//! ask it things, and make sure it dies when we do.
//!
//! ⚠ What is tested here and what is not. The channel is a pair of trait objects,
//! so every protocol behaviour — a dead worker, a reply out of order, the shutdown
//! on drop — is driven by in-memory pipes. Spawning the REAL child cannot be unit
//! tested: `current_exe()` under `cargo test` is the test binary, and re-invoking it
//! with the worker flag would re-enter the test harness. That the child actually
//! starts, and actually dies with its parent, is acceptance 8 of the spec.

use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;
use std::process::{Child, Command, Stdio};

use super::worker_wire::{decode, encode, Envelope, PassKind, Request, Response};

/// The argument that turns this binary into the indexing worker. Matched whole:
/// a path that merely begins with it is a file name, not a mode switch.
pub const WORKER_FLAG: &str = "--file-search-worker";

/// How long a worker is given to leave on its own before it is killed. Long enough
/// for a pass to notice the request, short enough not to hold the application open.
const SHUTDOWN_GRACE: std::time::Duration = std::time::Duration::from_millis(400);

/// Whether these arguments ask for worker mode.
pub fn is_worker_invocation(args: impl Iterator<Item = String>) -> bool {
    args.skip(1).any(|arg| arg == WORKER_FLAG)
}

/// The windowed process's end of the channel.
pub struct WorkerHandle {
    from_worker: BufReader<Box<dyn Read + Send>>,
    to_worker: Box<dyn Write + Send>,
    child: Option<Child>,
    next_id: u64,
}

impl WorkerHandle {
    /// Start the worker: this same binary, with the flag, talking over pipes.
    pub fn spawn(state_base: &Path) -> Result<WorkerHandle, String> {
        let exe = std::env::current_exe().map_err(|why| format!("no path to this binary: {why}"))?;
        let mut command = Command::new(exe);
        command
            .arg(WORKER_FLAG)
            .arg(state_base)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        // ⚠ `windows_subsystem = "windows"` is set only in release (`main.rs:6`), so a
        // debug build would flash a console window for every worker it starts.
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        let mut child = command.spawn().map_err(|why| format!("worker did not start: {why}"))?;
        // ⚠⚠ Первым делом, до первого запроса: `Drop` ниже не выполняется никогда
        // (`tao` завершает процесс `process::exit`), и только задание ОС уводит
        // рабочего за хозяином. См. `worker_job`.
        super::worker_job::adopt(&child);
        let stdout = child.stdout.take().ok_or("worker has no stdout")?;
        let stdin = child.stdin.take().ok_or("worker has no stdin")?;
        Ok(WorkerHandle {
            from_worker: BufReader::new(Box::new(stdout)),
            to_worker: Box::new(stdin),
            child: Some(child),
            next_id: 1,
        })
    }

    /// A handle over an arbitrary channel. The seam the protocol tests drive.
    pub fn over(from_worker: Box<dyn Read + Send>, to_worker: Box<dyn Write + Send>) -> WorkerHandle {
        WorkerHandle {
            from_worker: BufReader::new(from_worker),
            to_worker,
            child: None,
            next_id: 1,
        }
    }

    /// Ask, and read until the reply carrying this question's id.
    ///
    /// ⚠ End of input is an ANSWER — the worker died — and never a reason to keep
    /// waiting. A host that reads a closed pipe as "still thinking" leaves the tool
    /// call pending forever, which is indistinguishable from the host being broken.
    pub fn request(&mut self, body: Request) -> Result<Response, String> {
        let id = self.next_id;
        self.next_id += 1;
        self.to_worker
            .write_all(encode(&Envelope { id, body }).as_bytes())
            .and_then(|()| self.to_worker.flush())
            .map_err(|why| format!("worker did not take the request: {why}"))?;
        loop {
            let mut line = String::new();
            let read = self
                .from_worker
                .read_line(&mut line)
                .map_err(|why| format!("worker channel failed: {why}"))?;
            if read == 0 {
                return Err(String::from("worker stopped without answering"));
            }
            if line.trim().is_empty() {
                continue;
            }
            match decode::<Response>(&line) {
                // A reply to a question we already gave up on. Skipped, never handed
                // to this caller: a summary from an older pass reported here would be
                // a wrong number presented as a measurement.
                Ok(envelope) if envelope.id != id => continue,
                Ok(envelope) => return Ok(envelope.body),
                Err(why) => return Err(why.to_string()),
            }
        }
    }

    /// Test seam: pretend one id was already spent, so the next reply in the pipe
    /// belongs to an older question.
    #[cfg(test)]
    fn skip_one_id(&mut self) {
        self.next_id += 1;
    }
}

impl Drop for WorkerHandle {
    fn drop(&mut self) {
        // Ask first: a pass in flight releases glossa's index lock on its way out.
        // An abandoned worker keeps that lock and silently breaks the next launch.
        let _ = self
            .to_worker
            .write_all(encode(&Envelope { id: 0, body: Request::Shutdown }).as_bytes());
        let _ = self.to_worker.flush();
        if let Some(child) = self.child.as_mut() {
            // ⚠⚠ Give the shutdown a moment to be taken. Killing immediately after
            // writing it made the sentence above a lie: a pass in flight died under
            // glossa's index lock instead of releasing it, and the next launch then
            // found the lock held by nobody. Polled rather than blocking for ever,
            // because a worker that refuses to leave must not hold the app open.
            let deadline = std::time::Instant::now() + SHUTDOWN_GRACE;
            loop {
                match child.try_wait() {
                    Ok(Some(_)) => return,
                    Ok(None) if std::time::Instant::now() < deadline => {
                        std::thread::sleep(std::time::Duration::from_millis(20))
                    }
                    _ => break,
                }
            }
            // The kill is the fallback, not the plan.
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

/// The product's pass source: a worker process, restarted if it dies.
pub struct WorkerPassSource {
    state_base: std::path::PathBuf,
    handle: std::sync::Mutex<Option<WorkerHandle>>,
}

impl WorkerPassSource {
    pub fn new(state_base: std::path::PathBuf) -> Self {
        Self {
            state_base,
            handle: std::sync::Mutex::new(None),
        }
    }

    /// Ask, starting the worker if there is none and starting a NEW one if the old
    /// one has died. One retry, not a loop: a worker that cannot start twice in a
    /// row is a condition to report, not to hammer.
    fn ask(&self, body: Request) -> Result<Response, String> {
        let mut guard = self.handle.lock().unwrap();
        if guard.is_none() {
            *guard = Some(WorkerHandle::spawn(&self.state_base)?);
        }
        let first = guard.as_mut().expect("just started").request(body.clone());
        if first.is_ok() {
            return first;
        }
        // Dropping the dead handle is what releases glossa's index lock before the
        // replacement asks for it.
        *guard = None;
        *guard = Some(WorkerHandle::spawn(&self.state_base)?);
        guard.as_mut().expect("just restarted").request(body)
    }
}

impl super::state::PassSource for WorkerPassSource {
    fn set_roots(&self, roots: Vec<super::config::FolderSpec>) -> Result<(), String> {
        let wire = roots
            .into_iter()
            .filter(|folder| folder.enabled)
            .map(|folder| super::worker_wire::WireRoot {
                label: folder.label,
                path: folder.path.to_string_lossy().into_owned(),
            })
            .collect();
        // ⚠⚠ A `Failed` reply is a successful round trip and an UNSUCCESSFUL request.
        // Mapping the whole thing to `Ok(())` left the worker holding the old roots
        // while the host believed it had the new ones — the next pass would index the
        // wrong folders, silently. Found by review.
        match self.ask(Request::SetRoots(wire))? {
            Response::Failed(why) => Err(why),
            _ => Ok(()),
        }
    }

    fn freshen(&self, kind: PassKind) -> Result<Response, String> {
        self.ask(Request::Freshen(kind))
    }

    fn reindex(&self, path: Option<String>) -> Result<Response, String> {
        self.ask(Request::Reindex { path })
    }

    fn stop(&self) {
        // Dropping the handle is the shutdown: it asks, waits out the grace period and
        // only then kills, so a pass in flight releases glossa's index lock on its way
        // out instead of dying under it. `ask` starts a new worker next time it is
        // called, so nothing else has to know this happened.
        *self.handle.lock().unwrap() = None;
    }
}

#[cfg(test)]
mod tests {
    use std::io::Cursor;
    use std::sync::{Arc, Mutex};

    /// A writer the test can read back after the handle that owns it is gone.
    #[derive(Clone, Default)]
    pub struct SharedSink(Arc<Mutex<Vec<u8>>>);

    impl SharedSink {
        pub fn text(&self) -> String {
            String::from_utf8_lossy(&self.0.lock().unwrap()).into_owned()
        }
    }

    impl std::io::Write for SharedSink {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(buf);
            Ok(buf.len())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    use super::*;
    use crate::file_search::worker_wire::{encode, Envelope, PassSummary, Request, Response};

    /// Replies the fake worker will hand back, in order.
    fn replies(bodies: Vec<Envelope<Response>>) -> Cursor<Vec<u8>> {
        let text: String = bodies.iter().map(encode).collect();
        Cursor::new(text.into_bytes())
    }

    fn done(id: u64) -> Envelope<Response> {
        Envelope {
            id,
            body: Response::Done(PassSummary {
                documents: 1,
                did_work: true,
                unreadable: Some(Vec::new()),
                unreachable: Some(Vec::new()),
            }),
        }
    }

    #[test]
    fn the_flag_is_the_only_way_into_worker_mode() {
        assert!(is_worker_invocation(["volt.exe", WORKER_FLAG].iter().map(|a| a.to_string())));
        assert!(!is_worker_invocation(["volt.exe"].iter().map(|a| a.to_string())));
        // Not a prefix match: a file called `--file-search-worker.md` passed as an
        // argument must not put the application into worker mode.
        assert!(!is_worker_invocation(
            ["volt.exe", "--file-search-worker.md"].iter().map(|a| a.to_string())
        ));
    }

    #[test]
    fn a_request_gets_the_reply_that_carries_its_id() {
        let mut handle = WorkerHandle::over(Box::new(replies(vec![done(1)])), Box::new(Vec::new()));
        let answer = handle.request(Request::Freshen(PassKind::Serving)).expect("answered");
        assert!(matches!(answer, Response::Done(_)));
    }

    #[test]
    fn a_dead_worker_answers_the_caller_instead_of_hanging() {
        // ⚠⚠ The failure this pins. A worker that died mid-pass closes its pipe, and
        // a host that treats end-of-input as "still thinking" leaves the tool call
        // pending forever — the exact shape of silence this whole delivery is about.
        let mut handle = WorkerHandle::over(Box::new(replies(Vec::new())), Box::new(Vec::new()));
        let answer = handle.request(Request::Freshen(PassKind::Serving));
        assert!(answer.is_err(), "end of input is an answer, not a wait");
    }

    #[test]
    fn a_reply_for_an_older_request_is_skipped_not_returned() {
        // A pass that timed out on our side leaves its reply in the pipe. Handing it
        // to the NEXT caller would answer a question nobody asked — and for a summary
        // that is a wrong number reported as a measurement.
        let mut handle = WorkerHandle::over(Box::new(replies(vec![done(1), done(2)])), Box::new(Vec::new()));
        handle.skip_one_id();
        let answer = handle.request(Request::Freshen(PassKind::Serving)).expect("answered");
        assert!(matches!(answer, Response::Done(_)));
    }

    #[test]
    fn dropping_the_handle_asks_the_worker_to_stop() {
        // An abandoned worker holds glossa's index lock and silently breaks the next
        // launch. Asking first lets a pass in flight release it instead of dying under
        // it; the kill that follows is the fallback, not the plan.
        let written = SharedSink::default();
        {
            let mut handle = WorkerHandle::over(Box::new(replies(vec![done(1)])), Box::new(written.clone()));
            let _ = handle.request(Request::Freshen(PassKind::Serving));
        }
        let sent = written.text();
        assert!(sent.contains("shutdown"), "shutdown was asked for, sent: {sent}");
    }
}
