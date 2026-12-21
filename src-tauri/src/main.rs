/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() -> std::process::ExitCode {
    // Fork seam: the same binary, started with a flag, is the indexing worker. One
    // branch and one call; everything it does lives in `file_search::worker_main`.
    // ⚠ `file_search` is `#[cfg(desktop)]` in `lib.rs`; the branch must carry the
    // same gate or the mobile builds stop compiling at this reference.
    #[cfg(desktop)]
    if thunderbolt_lib::file_search::worker_host::is_worker_invocation(std::env::args()) {
        return thunderbolt_lib::file_search::worker_main::worker_mode(std::env::args());
    }
    thunderbolt_lib::run();
    std::process::ExitCode::SUCCESS
}
