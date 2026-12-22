/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

//! Fork-owned (metalmon / Volt). File search over folders the user named:
//! glossa linked into this binary. The pass runs in a worker process — the same
//! binary with `--file-search-worker` — so there is still no second binary and no
//! port, but the walking never competes with the window.

pub mod commands;
pub mod config;
pub mod engine;
mod label_filter;
pub mod logging;
pub(crate) mod engine_impl;
mod state;
pub mod worker_host;
pub mod worker_job;
pub mod worker_main;
pub mod worker_pass;
pub mod worker_priority;
pub mod worker_wire;
