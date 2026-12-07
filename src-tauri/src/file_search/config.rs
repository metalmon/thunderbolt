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
    /// What the person calls this folder. Theirs to edit; starts as the label.
    pub name: String,
    pub path: PathBuf,
    pub enabled: bool,
}

impl FolderSpec {
    pub fn new(label: impl Into<String>, path: impl Into<PathBuf>) -> Self {
        let label = label.into();
        Self {
            name: label.clone(),
            label,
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

/// The label a folder takes, from its own directory name. The label is not
/// decoration: it prefixes every document key (`<label>/<relpath>`) and is what
/// the agent prints in a reference, so two folders may never share one.
pub fn label_for(path: &Path, taken: &[&str]) -> String {
    let base = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| {
            path.to_string_lossy()
                .replace([':', '\\', '/'], "")
                .trim()
                .to_owned()
        });
    let base = if base.is_empty() {
        "folder".to_owned()
    } else {
        base
    };
    if !taken.iter().any(|name| name == &base) {
        return base;
    }
    (2..)
        .map(|n| format!("{base} {n}"))
        .find(|candidate| !taken.iter().any(|name| name == candidate))
        .unwrap_or(base)
}

/// Where the index lives: one directory per installation, never inside the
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
    fn label_comes_from_the_directory_name() {
        assert_eq!(
            label_for(Path::new(r"D:\Работа\Документы"), &[]),
            "Документы"
        );
    }

    #[test]
    fn a_taken_label_gets_a_suffix() {
        assert_eq!(
            label_for(Path::new(r"E:\Б\Документы"), &["Документы"]),
            "Документы 2"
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
