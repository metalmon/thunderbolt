/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

//! Fork-owned (metalmon / Volt). Folders the user named for file search, and
//! where their index lives. No glossa here on purpose: labels, paths and the
//! state directory are decided before any index is opened, and they are the
//! part a test can pin without a corpus on disk.

use std::fmt;
use std::path::{Component, Path, PathBuf};

/// One folder the user named for file search, as glossa's `--root LABEL=PATH`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FolderSpec {
    /// Stable key and the prefix of every document reference. Never changes:
    /// the model prints it, and a renamed label would move every reference.
    pub label: String,
    /// What the person calls this folder. Theirs to edit; starts as what they
    /// typed when adding it, which is also where the label came from.
    pub name: String,
    pub path: PathBuf,
    pub enabled: bool,
}

impl FolderSpec {
    /// `name` is what the person typed; the label is derived from it and may
    /// differ (separators flattened, a suffix added when the label is taken).
    /// They start out equal whenever neither of those applied.
    pub fn new(
        label: impl Into<String>,
        name: impl Into<String>,
        path: impl Into<PathBuf>,
    ) -> Self {
        Self {
            label: label.into(),
            name: name.into(),
            path: path.into(),
            enabled: true,
        }
    }
}

/// Adding this folder would index the same file twice, under two labels.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OverlapError {
    /// The folder already on the list that the new one overlaps.
    pub existing: PathBuf,
}

impl fmt::Display for OverlapError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "overlaps the folder already added: {}",
            self.existing.display()
        )
    }
}

impl std::error::Error for OverlapError {}

/// A label is one key segment, so a separator inside it would invent a level of
/// nesting that does not exist. Flattened rather than rejected: the person is
/// naming a folder, not writing a path, and refusing their name over a slash
/// would be a dialog about nothing.
fn flatten_separators(name: &str) -> String {
    name.replace(['/', '\\', ':'], " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// The directory's own name, for when the person gave none.
fn basename_of(path: &Path) -> String {
    let base = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| flatten_separators(&path.to_string_lossy()));
    if base.is_empty() {
        "folder".to_owned()
    } else {
        base
    }
}

/// The label a folder takes: the name the person gave it, or the directory's own
/// name when they gave none.
///
/// ⚠ The label is not decoration. It prefixes every document key
/// (`<label>/<relpath>` — glossa's `--root LABEL=PATH`), and that key is what a
/// search result references and what the agent prints back to the person. A
/// folder they call «Записки» sitting in `kb-notes` was referenced as
/// `kb-notes/...` until the name reached this function: the directory's name is
/// an accident of the filesystem, theirs is the one they recognise.
///
/// ⚠⚠ It is also fixed at creation. glossa's own docs warn that switching a
/// corpus between label forms "changes every document's key ... which breaks any
/// reasoning-layer grounding built under the old key form", so renaming a folder
/// later moves the NAME only. That is why the two are separate fields.
pub fn label_for(path: &Path, name: Option<&str>, taken: &[&str]) -> String {
    let base = name
        .map(flatten_separators)
        .filter(|candidate| !candidate.is_empty())
        .unwrap_or_else(|| basename_of(path));
    if !taken.iter().any(|label| label == &base) {
        return base;
    }
    (2..)
        .map(|n| format!("{base} {n}"))
        .find(|candidate| !taken.iter().any(|label| label == candidate))
        .expect("an unused suffix always exists")
}

/// user's folders. glossa takes it as `--state-dir`.
pub fn state_dir(app_data: &Path) -> PathBuf {
    app_data.join("glossa")
}

/// Refuse a folder that contains, or sits inside, one already added — the same
/// file would otherwise be indexed twice under two labels, and every search
/// would answer it twice.
pub fn reject_overlap(new: &Path, existing: &[PathBuf]) -> Result<(), OverlapError> {
    let candidate = comparable(new);
    for other in existing {
        let known = comparable(other);
        if candidate.starts_with(&known) || known.starts_with(&candidate) {
            return Err(OverlapError {
                existing: other.clone(),
            });
        }
    }
    Ok(())
}

/// Path components for comparison: resolved when the path exists (so a junction
/// or a `..` cannot smuggle an overlap past the check), as written when it does
/// not — a folder the user names may legitimately not be mounted yet. Case is
/// dropped because Windows treats these paths as the same folder.
fn comparable(path: &Path) -> Vec<String> {
    let resolved = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    resolved
        .components()
        .filter_map(|part| match part {
            Component::Prefix(prefix) => Some(prefix.as_os_str().to_string_lossy().to_lowercase()),
            Component::Normal(name) => Some(name.to_string_lossy().to_lowercase()),
            Component::RootDir => Some(String::from("/")),
            _ => None,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::{Path, PathBuf};

    #[test]
    fn label_comes_from_the_directory_name_when_none_was_given() {
        assert_eq!(
            label_for(Path::new(r"D:\Работа\Документы"), None, &[]),
            "Документы"
        );
    }

    /// ⚠ The whole point of taking a name at all. The label PREFIXES every
    /// document key (`<label>/<relpath>`), so the name the person typed is what
    /// the agent prints in a reference — not the directory's own name, which may
    /// be `kb-notes` under a folder they call «Записки».
    #[test]
    fn a_given_name_becomes_the_label() {
        assert_eq!(
            label_for(Path::new(r"E:\glossa\kb-notes"), Some("Записки"), &[]),
            "Записки"
        );
    }

    /// A key is `label/relpath`, so a separator inside the label would invent a
    /// level of nesting that does not exist.
    #[test]
    fn a_name_with_separators_is_flattened() {
        assert_eq!(
            label_for(Path::new(r"E:\x"), Some(r"Отдел/кадры\2026"), &[]),
            "Отдел кадры 2026"
        );
    }

    #[test]
    fn a_blank_name_falls_back_to_the_directory() {
        assert_eq!(
            label_for(Path::new(r"E:\glossa\kb-notes"), Some("   "), &[]),
            "kb-notes"
        );
    }

    #[test]
    fn a_taken_label_gets_a_suffix() {
        assert_eq!(
            label_for(Path::new(r"E:\Б\Документы"), None, &["Документы"]),
            "Документы 2"
        );
        assert_eq!(
            label_for(Path::new(r"E:\x"), Some("Записки"), &["Записки"]),
            "Записки 2"
        );
    }

    #[test]
    fn state_dir_sits_next_to_the_installation() {
        assert_eq!(
            state_dir(Path::new(r"C:\Users\u\AppData\Roaming\Volt")),
            PathBuf::from(r"C:\Users\u\AppData\Roaming\Volt\glossa")
        );
    }

    #[test]
    fn a_folder_inside_an_added_one_is_refused() {
        assert!(reject_overlap(
            Path::new(r"D:\Работа\Документы\2026"),
            &[PathBuf::from(r"D:\Работа\Документы")]
        )
        .is_err());
    }

    #[test]
    fn a_folder_containing_an_added_one_is_refused() {
        assert!(reject_overlap(
            Path::new(r"D:\Работа"),
            &[PathBuf::from(r"D:\Работа\Документы")]
        )
        .is_err());
    }

    #[test]
    fn siblings_are_allowed() {
        assert!(reject_overlap(Path::new(r"D:\Прочее"), &[PathBuf::from(r"D:\Работа")]).is_ok());
    }
}
