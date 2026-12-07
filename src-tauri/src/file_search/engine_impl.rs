/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

//! Implementation half of `engine.rs` (the tests live there). Split only so the
//! test module and the code it drives stay readable side by side.

use std::path::{Path, PathBuf};
use std::time::SystemTime;

use glossa::grep::GrepOpts;
use glossa::index::store::{ensure_fresh_at, DocIndex};
use glossa::root::Root;
use glossa::tools;
use glossa::tools::registry::{available_names, FeatureSet, Tier, ToolContext};
use glossa::trace::TraceLog;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;

use super::config::FolderSpec;

/// What one indexing pass did, as the settings card shows it.
#[derive(Debug, Clone)]
pub struct IndexSummary {
    pub documents: usize,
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
}

impl Engine {
    /// Open (or create) the index for the enabled folders. A disabled folder is
    /// not a root: it keeps its place in the list and its share of the index on
    /// disk, and simply stops being searched.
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
        let index = DocIndex::open_or_create_at(&roots, state_base)?;
        Ok(Engine {
            index,
            roots,
            state_base: state_base.to_path_buf(),
        })
    }

    /// Bring the index up to date with the disk. Cheap when nothing changed —
    /// glossa compares directory signatures before it reads a file.
    pub fn refresh(&self) -> anyhow::Result<IndexSummary> {
        let stats = ensure_fresh_at(&self.roots, &self.state_base)?;
        // The pass commits through its own writer; this handle's reader still sees
        // the segments it opened with. Without the reload a search right after an
        // index answers from the previous state — empty, on a first pass.
        self.index.reload()?;
        Ok(IndexSummary {
            documents: stats.added + stats.unchanged,
            unreadable: stats.errors.clone(),
            finished_at: SystemTime::now(),
        })
    }

    pub fn search(&self, query: &str, limit: usize) -> anyhow::Result<String> {
        let (out, _hits) = tools::search(
            &self.index,
            &self.glossa_dir(),
            query,
            limit,
            None,
            None,
            &TraceLog::disabled(),
            None,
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
            images: out
                .images
                .into_iter()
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
            ..GrepOpts::default()
        }
        .with_default_context();
        let out = tools::grep(
            &self.state_base,
            &self.index,
            pattern,
            &opts,
            &TraceLog::disabled(),
        );
        Ok(out.text)
    }

    pub fn glob(&self, pattern: &str) -> anyhow::Result<String> {
        Ok(tools::glob(&self.index, pattern, &TraceLog::disabled()).text)
    }

    /// The cited document itself. No graph is passed: this build advertises no
    /// graph tools, so a reference can only be a document path.
    pub fn source_file(&self, reference: &str, max_bytes: u64) -> anyhow::Result<SourceFile> {
        let out = tools::get_source_file(&self.index, None, reference, None, max_bytes, false);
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
        Ok(tools::fd(
            &self.index,
            &self.roots,
            &self.state_base,
            &flags,
            &TraceLog::disabled(),
        )
        .text)
    }

    /// How many documents of this label the index holds. One pass reports a
    /// single total for every root together, so a per-folder number has to be
    /// asked of the index — and the label is the first segment of every key.
    pub fn count_under(&self, label: &str) -> anyhow::Result<usize> {
        Ok(glossa::glob::glob_docs(&self.index, &format!("{label}/**"))?.len())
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
        },
    };
    let mut names: Vec<&'static str> = available_names(&ctx).into_iter().collect();
    names.sort_unstable();
    names
}
