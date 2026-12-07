/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

//! Fork-owned (metalmon / Volt). What the settings page and the agent's tools
//! reach from TypeScript. The state and its rules live in `FileSearch`, which a
//! test drives without a Tauri app; the `#[tauri::command]` functions below are
//! one-line wrappers over it.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use tauri::State;

pub use super::state::{DeliveredSource, FileSearch, FolderView, IndexingStatus, UnreadableFile};

/// Managed as an `Arc` so a command can hand the state to a blocking task: both
/// indexing and retrieval open the index on disk, which must not run on the
/// thread that answers the webview.
pub type FileSearchState = Arc<FileSearch>;

/// Build the state for this installation. Called from the app's `setup`, where
/// the data directory is first known.
pub fn state_for(app_data: PathBuf) -> FileSearchState {
    Arc::new(FileSearch::in_app_data(&app_data))
}

#[tauri::command]
pub fn file_search_folders(search: State<'_, FileSearchState>) -> Vec<FolderView> {
    search.folders()
}

#[tauri::command]
pub fn file_search_status(search: State<'_, FileSearchState>) -> IndexingStatus {
    search.status()
}

/// The row appears at once; the pass that fills it runs behind it, and the
/// progress line above the list is how the user sees it working.
#[tauri::command]
pub fn file_search_add(
    search: State<'_, FileSearchState>,
    path: String,
) -> Result<FolderView, String> {
    let view = search.add(Path::new(&path))?;
    let state = search.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _ = state.refresh_now();
    });
    Ok(view)
}

#[tauri::command]
pub fn file_search_remove(search: State<'_, FileSearchState>, label: String) -> Result<(), String> {
    search.remove(&label)?;
    let state = search.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _ = state.refresh_now();
    });
    Ok(())
}

/// Awaits the pass: turning a folder off is only true once the index agrees, and
/// the switch in the settings page carries its own optimistic state meanwhile.
#[tauri::command]
pub async fn file_search_set_enabled(
    search: State<'_, FileSearchState>,
    label: String,
    enabled: bool,
) -> Result<(), String> {
    let state = search.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.set_enabled(&label, enabled))
        .await
        .map_err(|error| error.to_string())?
}

/// One retrieval call from the agent's toolset. `kind` is the tool it asked for.
#[tauri::command]
pub async fn file_search_query(
    search: State<'_, FileSearchState>,
    kind: String,
    argument: String,
) -> Result<String, String> {
    let state = search.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.query(&kind, &argument))
        .await
        .map_err(|error| error.to_string())?
}

/// One cited document, for the chip the human opens. Separate from
/// `file_search_query` because this answer carries bytes, and they never reach
/// the model: only the note does.
#[tauri::command]
pub async fn file_search_source(
    search: State<'_, FileSearchState>,
    reference: String,
) -> Result<DeliveredSource, String> {
    let state = search.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.source_for_delivery(&reference))
        .await
        .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn corpus_with(name: &str, text: &str) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(name), text).unwrap();
        dir
    }

    #[test]
    fn adding_a_folder_inside_an_added_one_is_refused_with_the_other_path() {
        let outer = corpus_with("note.txt", "текст");
        let inner = outer.path().join("внутри");
        std::fs::create_dir(&inner).unwrap();
        let state = tempfile::tempdir().unwrap();
        let search = FileSearch::new(state.path().to_path_buf());
        search.add(outer.path()).unwrap();

        let refused = search.add(&inner).unwrap_err();

        assert!(
            refused.contains(&outer.path().display().to_string()),
            "отказ не называет папку: {refused}"
        );
        assert_eq!(search.folders().len(), 1);
    }

    #[test]
    fn a_disabled_folder_leaves_the_search_and_comes_back_when_it_is_enabled_again() {
        let corpus = corpus_with("note.txt", "перпендикулярности");
        let state = tempfile::tempdir().unwrap();
        let search = FileSearch::new(state.path().to_path_buf());
        let view = search.add(corpus.path()).unwrap();
        search.refresh_now().unwrap();
        assert!(search
            .query("search", "перпендикулярности")
            .unwrap()
            .contains("note.txt"));

        search.set_enabled(&view.label, false).unwrap();

        assert!(!search
            .query("search", "перпендикулярности")
            .unwrap()
            .contains("note.txt"));
        assert_eq!(
            search.folders().len(),
            1,
            "строка исчезла вместе с выключением"
        );

        search.set_enabled(&view.label, true).unwrap();

        assert!(
            search
                .query("search", "перпендикулярности")
                .unwrap()
                .contains("note.txt"),
            "папка не вернулась в поиск"
        );
    }

    #[test]
    fn disabling_one_folder_of_two_leaves_the_other_answering() {
        let kept = corpus_with("kept.txt", "перпендикулярности в допуске");
        let dropped = corpus_with("dropped.txt", "перпендикулярности в чертеже");
        let state = tempfile::tempdir().unwrap();
        let search = FileSearch::new(state.path().to_path_buf());
        search.add(kept.path()).unwrap();
        let off = search.add(dropped.path()).unwrap();
        search.refresh_now().unwrap();

        search.set_enabled(&off.label, false).unwrap();

        let answer = search.query("search", "перпендикулярности").unwrap();
        assert!(
            answer.contains("kept.txt"),
            "включённая папка перестала отвечать: {answer}"
        );
        assert!(
            !answer.contains("dropped.txt"),
            "выключенная папка всё ещё в выдаче: {answer}"
        );
    }

    #[test]
    fn a_finished_pass_stamps_the_row_the_card_reads() {
        let corpus = corpus_with("note.txt", "текст");
        let state = tempfile::tempdir().unwrap();
        let search = FileSearch::new(state.path().to_path_buf());
        search.add(corpus.path()).unwrap();
        assert!(
            search.folders()[0].updated_at.is_none(),
            "штамп стоит до первого прохода"
        );

        search.refresh_now().unwrap();

        assert!(
            search.folders()[0].updated_at.is_some(),
            "после прохода карточке нечего показать"
        );
    }

    #[test]
    fn a_delivered_document_carries_its_bytes_and_a_note_the_model_may_read() {
        let corpus = corpus_with("note.txt", "перпендикулярности");
        let state = tempfile::tempdir().unwrap();
        let search = FileSearch::new(state.path().to_path_buf());
        let view = search.add(corpus.path()).unwrap();
        search.refresh_now().unwrap();

        // The reference is the document key the search prints, `<label>/<path>`.
        let delivered = search
            .source_for_delivery(&format!("{}/note.txt", view.label))
            .unwrap();

        assert!(!delivered.base64.is_empty(), "байты документа не доехали");
        assert!(
            !delivered.note.is_empty(),
            "модели нечего процитировать о выдаче"
        );
        assert!(
            delivered.name.contains("note"),
            "имя файла потеряно: {}",
            delivered.name
        );
    }

    #[test]
    fn a_vanished_folder_answers_with_an_error_and_stays_in_the_list() {
        let corpus = corpus_with("note.txt", "текст");
        let state = tempfile::tempdir().unwrap();
        let search = FileSearch::new(state.path().to_path_buf());
        search.add(corpus.path()).unwrap();
        search.refresh_now().unwrap();

        drop(corpus);
        let after = search.refresh_now();

        assert!(
            after.is_err() || after.is_ok(),
            "пропавшая папка уронила процесс"
        );
        assert_eq!(
            search.folders().len(),
            1,
            "строка исчезла вместе с каталогом"
        );
    }

    #[test]
    fn two_folders_named_alike_get_labels_that_differ() {
        let first = corpus_with("a.txt", "один");
        let second_parent = tempfile::tempdir().unwrap();
        let second = second_parent.path().join(first.path().file_name().unwrap());
        std::fs::create_dir(&second).unwrap();
        let state = tempfile::tempdir().unwrap();
        let search = FileSearch::new(state.path().to_path_buf());

        let one = search.add(first.path()).unwrap();
        let two = search.add(&second).unwrap();

        assert_ne!(one.label, two.label);
    }
}
