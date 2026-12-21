/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

//! Fork-owned (metalmon / Volt). Push this process to the back of the queue.
//!
//! ⚠⚠ This is the part that actually delivers the requirement, and it is easy to
//! mistake for decoration. Moving the pass into its own process does not stop it
//! competing for the disk — a child contends exactly as a thread did. What stops it
//! is being told it may wait: on Windows `PROCESS_MODE_BACKGROUND_BEGIN` throttles
//! processor, I/O and memory priority together, which is why it is preferred over a
//! bare `BELOW_NORMAL_PRIORITY_CLASS` that only touches the processor.
//!
//! The measured defect that started all this was a four-second budget missed while
//! an index pass hammered the disk. A worker at normal priority would miss it again.

/// Push the CURRENT process behind everything the person is looking at.
///
/// A refusal is reported, never fatal: an un-demoted worker still indexes, and
/// refusing to index because it could not be slowed down would trade a visible
/// problem for an invisible one.
pub fn demote_this_process() -> Result<(), String> {
    demote()
}

#[cfg(target_os = "windows")]
fn demote() -> Result<(), String> {
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, SetPriorityClass, PROCESS_MODE_BACKGROUND_BEGIN};

    // SAFETY: a pseudo-handle to our own process and a constant class; the call
    // touches nothing we own. `PROCESS_MODE_BACKGROUND_BEGIN` is refused when the
    // process is already in background mode, which is why the caller treats a
    // refusal as information rather than as a failure.
    let applied = unsafe { SetPriorityClass(GetCurrentProcess(), PROCESS_MODE_BACKGROUND_BEGIN) };
    if applied != 0 {
        return Ok(());
    }
    let failure = std::io::Error::last_os_error();
    // ERROR_PROCESS_MODE_ALREADY_BACKGROUND. Windows refuses to enter background mode
    // twice, and the refusal is indistinguishable from a real failure in the return
    // value alone — which is exactly what `demoting_twice_is_not_an_error` caught.
    // Already demoted IS demoted; reporting it as an error would make a retry after a
    // failed spawn look like the demotion had stopped working.
    if failure.raw_os_error() == Some(402) {
        return Ok(());
    }
    Err(format!(
        "SetPriorityClass(PROCESS_MODE_BACKGROUND_BEGIN) refused: {failure}"
    ))
}

#[cfg(target_os = "linux")]
fn demote() -> Result<(), String> {
    // Two separate knobs, and the second is the one that matters here: `setpriority`
    // only yields the processor, while an indexing pass is bound by the disk.
    // `ioprio_set` has no libc wrapper, hence the raw syscall.
    const IOPRIO_WHO_PROCESS: libc::c_int = 1;
    const IOPRIO_CLASS_IDLE: libc::c_int = 3;
    const IOPRIO_CLASS_SHIFT: libc::c_int = 13;

    // SAFETY: both calls address the calling process (`0`) with constants from the
    // kernel's own headers.
    let cpu = unsafe { libc::setpriority(libc::PRIO_PROCESS, 0, 10) };
    let io = unsafe {
        libc::syscall(
            libc::SYS_ioprio_set,
            IOPRIO_WHO_PROCESS,
            0,
            IOPRIO_CLASS_IDLE << IOPRIO_CLASS_SHIFT,
        )
    };
    if cpu != 0 || io != 0 {
        return Err(format!(
            "setpriority returned {cpu}, ioprio_set returned {io}: {}",
            std::io::Error::last_os_error()
        ));
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn demote() -> Result<(), String> {
    const IOPOL_SCOPE_PROCESS: libc::c_int = 0;
    const IOPOL_TYPE_DISK: libc::c_int = 0;
    const IOPOL_THROTTLE: libc::c_int = 3;

    // SAFETY: scope and type are constants; the call affects only this process.
    let applied = unsafe { libc::setiopolicy_np(IOPOL_TYPE_DISK, IOPOL_SCOPE_PROCESS, IOPOL_THROTTLE) };
    if applied != 0 {
        return Err(format!("setiopolicy_np refused: {}", std::io::Error::last_os_error()));
    }
    Ok(())
}

/// Undo {@link demote_this_process}. Exists for the tests: without it they leave the
/// TEST process in background mode, and the twenty-two tests that run real glossa
/// passes afterwards do so at idle disk priority — slower, and measured wrong.
#[cfg(test)]
fn restore_this_process() {
    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::System::Threading::{GetCurrentProcess, SetPriorityClass, PROCESS_MODE_BACKGROUND_END};
        // SAFETY: as in `demote`, our own process and a constant class.
        unsafe { SetPriorityClass(GetCurrentProcess(), PROCESS_MODE_BACKGROUND_END) };
    }
}

#[cfg(not(any(target_os = "windows", target_os = "linux", target_os = "macos")))]
fn demote() -> Result<(), String> {
    // Android and iOS do not host the worker at all; saying so beats a silent Ok.
    Err(String::from("no priority mechanism on this platform"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn demotion_succeeds_or_says_why() {
        // ⚠ This test holds the CONTRACT, not the effect: a process cannot portably
        // read back its own scheduling class, and on a CI box the call may legitimately
        // be refused. What it pins is that the call never panics and never fails
        // silently — a demotion that quietly did nothing is how "we moved the pass out
        // of process" becomes a sentence with no measurement behind it.
        //
        // The EFFECT is proved by acceptance 0 of the spec: `render_html` measured
        // during a full pass, once with the worker demoted and once without. The
        // difference between those two runs is the evidence; this test is not.
        let outcome = demote_this_process();
        restore_this_process();
        match outcome {
            Ok(()) => {}
            Err(why) => assert!(!why.trim().is_empty(), "a refusal must say why"),
        }
    }

    #[test]
    fn demoting_twice_is_not_an_error() {
        // The worker calls this once at start-up, but a retry after a failed spawn
        // must not turn into a second, different failure.
        let first = demote_this_process();
        let second = demote_this_process();
        restore_this_process();
        assert_eq!(first.is_ok(), second.is_ok());
    }
}
