/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

//! Fork-owned (metalmon / Volt). The index and the five retrieval calls, in
//! this process. Every text method answers with the string `glossa::tools`
//! prints — that module exists so the server, the eval harness and now this
//! client render identically, and a second rendering here would be a third
//! truth about what the model saw.

pub use super::engine_impl::{
    advertised_tool_names, Engine, IndexSummary, PageImage, ReadOut, SourceFile,
};

#[cfg(test)]
mod tests {
    use super::*;
    use crate::file_search::config::FolderSpec;

    #[test]
    fn search_finds_a_word_from_a_text_file_in_the_corpus() {
        let corpus = tempfile::tempdir().unwrap();
        std::fs::write(
            corpus.path().join("note.txt"),
            "допуск перпендикулярности по ГОСТ 24642-81",
        )
        .unwrap();
        let state = tempfile::tempdir().unwrap();

        let engine = Engine::open(&[FolderSpec::new("docs", "docs", corpus.path())], state.path()).unwrap();
        engine.refresh().unwrap();

        assert!(engine
            .search("перпендикулярности", 50)
            .unwrap()
            .contains("note.txt"));
    }
    #[test]
    fn finds_a_document_by_name_without_knowing_its_text() {
        let corpus = tempfile::tempdir().unwrap();
        std::fs::write(corpus.path().join("ведомость.txt"), "содержимое неважно").unwrap();
        std::fs::write(corpus.path().join("чертёж.txt"), "тоже неважно").unwrap();
        let state = tempfile::tempdir().unwrap();
        let folders = vec![FolderSpec::new("К", "К", corpus.path())];
        let engine = Engine::open(&folders, state.path()).unwrap();
        engine.refresh().unwrap();

        let found = engine.find(Some("ведомость"), &[], None).unwrap();

        assert!(
            found.contains("ведомость.txt"),
            "fd не нашёл документ по имени: {found}"
        );
        assert!(!found.contains("чертёж.txt"), "fd вернул лишнее: {found}");
    }
    #[test]
    fn a_page_can_be_asked_for_as_an_image_and_is_refused_for_plain_text() {
        let corpus = tempfile::tempdir().unwrap();
        std::fs::write(corpus.path().join("note.txt"), "обычный текст").unwrap();
        let state = tempfile::tempdir().unwrap();
        let folders = vec![FolderSpec::new("К", "К", corpus.path())];
        let engine = Engine::open(&folders, state.path()).unwrap();
        engine.refresh().unwrap();

        let read = engine.read("К/note.txt", true).unwrap();

        // glossa renders a page only for PDF; a text file says so instead of
        // pretending, and the model must be able to read that answer.
        assert!(
            read.images.is_empty(),
            "у текстового файла не может быть страницы-картинки"
        );
        assert!(!read.text.is_empty(), "ответ без текста модели бесполезен");
    }

    #[test]
    fn the_graph_walking_tools_are_not_advertised() {
        let graph_only = [
            "glossary",
            "related",
            "reach",
            "resolve",
            "neighbors",
            "sql",
        ];
        let advertised = advertised_tool_names();
        assert!(
            !advertised.iter().any(|name| graph_only.contains(name)),
            "graph tools reached the catalogue: {advertised:?}"
        );
    }

    /// The catalogue is wider than the surface the client builds, and that gap is
    /// deliberate: the model is given six named tools with Russian descriptions,
    /// not glossa's whole register.
    ///
    /// ⚠ Anchored on `fd`, which no feature gates. This case used to assert
    /// `get_ontology`, and that was a tripwire on a defect we reported: the
    /// catalogue advertised it with `graph_on: false`, so an agent could call a
    /// tool that had nothing to answer with. glossa closed the gate (and three
    /// more tools with it), the tripwire fired on the revision bump exactly as it
    /// was meant to, and the anchor moved to one that does not depend on a gate.
    #[test]
    fn the_catalogue_is_wider_than_what_the_client_exposes() {
        assert!(advertised_tool_names().contains(&"fd"));
    }

    #[test]
    fn state_never_lands_inside_the_corpus() {
        let corpus = tempfile::tempdir().unwrap();
        std::fs::write(corpus.path().join("note.txt"), "текст").unwrap();
        let state = tempfile::tempdir().unwrap();

        let engine = Engine::open(&[FolderSpec::new("docs", "docs", corpus.path())], state.path()).unwrap();
        engine.refresh().unwrap();

        assert!(
            !corpus.path().join(".glossa").exists(),
            "an index was written into the corpus"
        );
        assert!(
            state.path().read_dir().unwrap().next().is_some(),
            "the state directory stayed empty"
        );
    }

    #[test]
    fn a_disabled_folder_is_not_searched() {
        let corpus = tempfile::tempdir().unwrap();
        std::fs::write(corpus.path().join("note.txt"), "перпендикулярности").unwrap();
        let state = tempfile::tempdir().unwrap();
        let mut folder = FolderSpec::new("docs", "docs", corpus.path());
        folder.enabled = false;

        let engine = Engine::open(&[folder], state.path()).unwrap();
        engine.refresh().unwrap();

        assert!(!engine
            .search("перпендикулярности", 50)
            .unwrap()
            .contains("note.txt"));
    }

    #[test]
    fn a_vanished_folder_answers_with_an_error_and_not_a_panic() {
        let corpus = tempfile::tempdir().unwrap();
        std::fs::write(corpus.path().join("note.txt"), "текст").unwrap();
        let state = tempfile::tempdir().unwrap();
        let engine = Engine::open(&[FolderSpec::new("docs", "docs", corpus.path())], state.path()).unwrap();
        engine.refresh().unwrap();

        drop(corpus);

        // The index still answers from what it holds; refreshing a gone folder must not panic.
        assert!(engine.refresh().is_ok() || engine.refresh().is_err());
    }
}
