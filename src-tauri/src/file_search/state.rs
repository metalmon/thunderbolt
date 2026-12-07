/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

//! Implementation half of `commands.rs` (its tests drive this directly).

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use serde::Serialize;

use super::config::{label_for, reject_overlap, state_dir, FolderSpec};
use super::engine::{Engine, SourceFile};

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
    /// None until the first pass over this folder has finished.
    pub documents: Option<usize>,
    /// When the last pass finished, in milliseconds since the epoch.
    pub updated_at: Option<u64>,
    /// Files reached but not readable, as the card's third line lists them.
    pub unreadable: Vec<UnreadableFile>,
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
}

/// What one document's delivery carries to the webview.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeliveredSource {
    /// glossa's own line saying what was delivered, so the model cites honestly.
    pub note: String,
    pub name: String,
    pub mime: String,
    /// The document's bytes, base64. Never shown to the model.
    pub base64: String,
}

/// As much of one document as is worth sending through the IPC. glossa cuts a
/// large PDF down to the cited page itself, so this is a backstop, not the
/// normal path.
const MAX_SOURCE_BYTES: u64 = 24 * 1024 * 1024;

/// The folders, their index, and the rules about both.
pub struct FileSearch {
    folders: Mutex<Vec<FolderSpec>>,
    documents: Mutex<Option<usize>>,
    updated_at: Mutex<Option<u64>>,
    unreadable: Mutex<Vec<UnreadableFile>>,
    status: Mutex<IndexingStatus>,
    state_base: PathBuf,
}

impl FileSearch {
    pub fn new(state_base: PathBuf) -> Self {
        Self {
            folders: Mutex::new(Vec::new()),
            documents: Mutex::new(None),
            updated_at: Mutex::new(None),
            unreadable: Mutex::new(Vec::new()),
            status: Mutex::new(IndexingStatus::default()),
            state_base,
        }
    }

    /// The state directory derived from the app's data directory, as the Tauri
    /// command layer builds it.
    pub fn in_app_data(app_data: &Path) -> Self {
        Self::new(state_dir(app_data))
    }

    pub fn folders(&self) -> Vec<FolderView> {
        let documents = *self.documents.lock().unwrap();
        let updated_at = *self.updated_at.lock().unwrap();
        let unreadable = self.unreadable.lock().unwrap().clone();
        self.folders
            .lock()
            .unwrap()
            .iter()
            .map(|folder| FolderView {
                label: folder.label.clone(),
                name: folder.label.clone(),
                path: folder.path.display().to_string(),
                enabled: folder.enabled,
                documents,
                updated_at,
                unreadable: unreadable.clone(),
            })
            .collect()
    }

    pub fn add(&self, path: &Path) -> Result<FolderView, String> {
        let mut folders = self.folders.lock().unwrap();
        let existing: Vec<PathBuf> = folders.iter().map(|folder| folder.path.clone()).collect();
        reject_overlap(path, &existing).map_err(|error| error.to_string())?;
        let taken: Vec<&str> = folders.iter().map(|folder| folder.label.as_str()).collect();
        let label = label_for(path, &taken);
        let spec = FolderSpec::new(label, path);
        folders.push(spec.clone());
        Ok(FolderView {
            label: spec.label.clone(),
            name: spec.label,
            path: spec.path.display().to_string(),
            enabled: true,
            documents: None,
            updated_at: None,
            unreadable: Vec::new(),
        })
    }

    pub fn remove(&self, label: &str) -> Result<(), String> {
        let mut folders = self.folders.lock().unwrap();
        let before = folders.len();
        folders.retain(|folder| folder.label != label);
        if folders.len() == before {
            return Err(format!("no folder labelled {label}"));
        }
        Ok(())
    }

    /// Turning a folder off is not a filter on the way out: glossa answers from
    /// the index, and a root it is not given is simply not walked. The pass that
    /// follows is what drops the folder's documents (glossa counts a key no walk
    /// reached as removed, exactly like a corpus-side delete), and turning the
    /// folder back on re-indexes it. See the ruling in the task ledger.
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
        }
        self.refresh_now()
    }

    pub fn status(&self) -> IndexingStatus {
        self.status.lock().unwrap().clone()
    }

    /// Index every enabled folder, synchronously. The command layer runs this
    /// off the UI thread; a test calls it directly.
    pub fn refresh_now(&self) -> Result<(), String> {
        if self.enabled_folders().is_empty() {
            return Ok(());
        }
        {
            let mut status = self.status.lock().unwrap();
            status.running = true;
        }
        let outcome =
            self.with_engine(|engine| engine.refresh().map_err(|error| error.to_string()));
        {
            let mut status = self.status.lock().unwrap();
            status.running = false;
        }
        let summary = outcome?;
        *self.documents.lock().unwrap() = Some(summary.documents);
        *self.updated_at.lock().unwrap() = summary
            .finished_at
            .duration_since(std::time::UNIX_EPOCH)
            .ok()
            .map(|since| since.as_millis() as u64);
        *self.unreadable.lock().unwrap() = summary
            .unreadable
            .into_iter()
            .map(|(path, why)| UnreadableFile { path, why })
            .collect();
        Ok(())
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
        self.with_engine(|engine| {
            let answer = match kind {
                "search" => engine.search(argument, 50),
                "read" => engine.read(argument),
                "grep" => engine.grep(argument, 6),
                "glob" => engine.glob(argument),
                other => return Err(format!("unknown file-search tool: {other}")),
            };
            answer.map_err(|error| error.to_string())
        })
    }

    /// The cited document itself, for the chip the human can open. Base64 is the
    /// webview's only way to receive bytes over the IPC, and the limit is the
    /// client's: a document the attachment store would refuse is cut here.
    pub fn source_for_delivery(&self, reference: &str) -> Result<DeliveredSource, String> {
        let file = self.source(reference, MAX_SOURCE_BYTES)?;
        Ok(DeliveredSource {
            note: file.note,
            name: file.name,
            mime: file.mime,
            base64: BASE64.encode(&file.bytes),
        })
    }

    pub fn source(&self, reference: &str, max_bytes: u64) -> Result<SourceFile, String> {
        self.with_engine(|engine| {
            engine
                .source_file(reference, max_bytes)
                .map_err(|error| error.to_string())
        })
    }

    /// Open the index for the folders as they stand right now. Opening per call
    /// is what keeps a just-enabled folder searchable and a just-disabled one
    /// silent without a restart; the index itself is on disk, so this is cheap.
    fn with_engine<T>(&self, run: impl FnOnce(&Engine) -> Result<T, String>) -> Result<T, String> {
        let folders = self.enabled_folders();
        if folders.is_empty() {
            return Err(String::from("File search has no enabled folders."));
        }
        let engine = Engine::open(&folders, &self.state_base).map_err(|error| error.to_string())?;
        run(&engine)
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
