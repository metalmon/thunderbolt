/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

//! Fork-owned (metalmon / Volt). Which folders a retrieval call may answer from.
//!
//! Turning a folder off has to mean something the moment it is switched, and the
//! index is the wrong place to express it: glossa answers from what it holds, and a
//! root it was simply not given is still in there until a pass drops it. Measured,
//! not assumed — `does_read_still_serve_a_disabled_folder` in `engine.rs` shows a
//! disabled folder answering `search`, `read` and `source`.
//!
//! The enabled set is expressed over the document key, which begins with the folder's
//! label (`<label>/<path>`), and it reaches the four selecting calls two ways, each
//! chosen for a reason:
//!
//! - `search` and `grep` take a real `glob`, which narrows BEFORE the answer is cut to
//!   the limit — so the recall of what is left is preserved;
//! - `glob` and `fd` get their key lines filtered afterwards. `fd`'s own field is
//!   `scope`, a single prefix that cannot express a set, and `glob`'s pattern is the
//!   agent's own — composing ours into it would change what the agent asked. Neither
//!   answer is ranked, so dropping lines costs nothing.
//!
//! `read` and `source` take no filter and deliberately keep none: the reference is
//! already printed, so a filter there would promise a closure it cannot keep — see the
//! spec's ruling.

/// Characters globset reads as syntax. A label is a human's folder name, so it can
/// hold any of them, and pasting it raw makes an ENABLED folder unfindable. The comma
/// is here because the many-label form is a brace list and an unescaped comma splits
/// it — «Иванов, Пётр» would otherwise become two labels that match nothing.
const GLOB_META: [char; 7] = ['*', '?', '[', ']', '{', '}', ','];

/// Escape one label for use inside a glob pattern.
///
/// ⚠ A backslash cannot do it, and not by preference: `glossa::glob::compile_glob`
/// builds with `backslash_escape(false)` AND replaces every `\` with `/` before
/// building, so `\{` would arrive as `/{` — a path separator plus a brace. The
/// portable way is a one-character class, which globset reads literally: `[{]` is a
/// brace, `[[]` is an open bracket, `[]]` is a close bracket (a `]` first in a class
/// is itself). The backslash is absent from the table above for the same reason, and
/// it cannot reach a label anyway: `flatten_separators` strips it.
fn escape(label: &str) -> String {
    let mut out = String::with_capacity(label.len());
    for ch in label.chars() {
        if GLOB_META.contains(&ch) {
            out.push('[');
            out.push(ch);
            out.push(']');
        } else {
            out.push(ch);
        }
    }
    out
}

/// The glob matching every document of the enabled folders, or `None` when there is
/// nothing to narrow to (no folder enabled — the caller refuses earlier) .
///
/// One label gives `Label/**`; several give `{A,B}/**`, with every label escaped —
/// including its commas, which would otherwise split the brace list.
pub fn enabled_labels_glob(labels: &[String]) -> Option<String> {
    match labels {
        [] => None,
        [only] => Some(format!("{}/**", escape(only))),
        many => {
            let joined = many
                .iter()
                .map(|label| escape(label))
                .collect::<Vec<_>>()
                .join(",");
            Some(format!("{{{joined}}}/**"))
        }
    }
}

/// Whether one document key belongs to one of the enabled folders.
///
/// Keys are `<label>/<path>`, so the test is the label plus a separator — never a bare
/// prefix, or «Акты» would claim «Акты сверки».
fn key_is_enabled(key: &str, labels: &[String]) -> bool {
    labels.iter().any(|label| {
        key.strip_prefix(label.as_str())
            .is_some_and(|rest| rest.starts_with('/') || rest.starts_with('\\'))
    })
}

/// Whether a `<label>/<path>#N` reference points into an enabled folder.
///
/// The anchor is cut at the LAST `#`, which is how glossa parses it: a path may hold
/// one, an anchor is always final.
///
/// ⚠ A reference with no label at all (`note.md#1`, from a single unlabelled root) is
/// refused here. Our folders always carry a label, so such a reference did not come
/// from this index — refusing it is the safe reading, not a limitation.
pub fn reference_is_enabled(reference: &str, labels: &[String]) -> bool {
    let key = match reference.rfind('#') {
        Some(at) => &reference[..at],
        None => reference,
    };
    key_is_enabled(key, labels)
}

/// Drop the lines naming a document of a folder that is not enabled.
///
/// For `glob` and `fd`, whose answer IS a list of keys and carries no ranking: `fd`'s
/// own narrowing field is `scope`, a single prefix, which cannot express a set, and
/// `glob`'s pattern is the agent's own — composing ours into it would change what the
/// agent asked. Lines that name no document (headers, the trailing summary) are kept:
/// they describe the answer rather than belong to a folder.
///
/// `search` and `grep` do NOT come through here — they take a real glob, which narrows
/// before the result is cut to the limit, so filtering there keeps the recall.
pub fn retain_enabled_lines(text: &str, labels: &[String]) -> String {
    let kept: Vec<&str> = text
        .lines()
        .filter(|line| {
            let key = line.split_whitespace().next().unwrap_or("");
            !key.contains('/') || key_is_enabled(key, labels)
        })
        .collect();
    kept.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_folder_narrows_to_its_own_label() {
        assert_eq!(
            enabled_labels_glob(&[String::from("Договоры")]).unwrap(),
            "Договоры/**"
        );
    }

    #[test]
    fn several_folders_become_a_brace_list() {
        let labels = vec![String::from("Договоры"), String::from("Акты")];
        assert_eq!(enabled_labels_glob(&labels).unwrap(), "{Договоры,Акты}/**");
    }

    #[test]
    fn nothing_enabled_narrows_to_nothing() {
        assert!(enabled_labels_glob(&[]).is_none());
    }

    /*
     * ⚠ The failure this guards is silent and backwards: the folder is ENABLED and
     * simply stops being found. `flatten_separators` (config.rs) strips only `/ \ :`
     * from a label, so braces and brackets reach the pattern as syntax.
     */
    #[test]
    fn a_label_holding_glob_syntax_still_matches_its_own_documents() {
        let pattern = enabled_labels_glob(&[String::from("Акты {черновик}")]).unwrap();
        let matcher = glossa::glob::compile_glob(&pattern).expect("шаблон обязан компилироваться");
        assert!(
            matcher.is_match("Акты {черновик}/смета.md"),
            "включённая папка перестала находиться: {pattern}"
        );
    }

    #[test]
    fn brackets_in_a_label_are_not_a_character_class() {
        let pattern = enabled_labels_glob(&[String::from("Договоры [2026]")]).unwrap();
        let matcher = glossa::glob::compile_glob(&pattern).unwrap();
        assert!(matcher.is_match("Договоры [2026]/акт.md"), "{pattern}");
        // Without escaping, `[2026]` is the class {2,0,6} and this would match.
        assert!(
            !matcher.is_match("Договоры 2/акт.md"),
            "класс символов сработал: {pattern}"
        );
    }

    /// A comma is ordinary in a folder name and is syntax in a brace list.
    #[test]
    fn a_comma_in_a_label_does_not_split_the_brace_list() {
        let labels = vec![String::from("Иванов, Пётр"), String::from("Акты")];
        let pattern = enabled_labels_glob(&labels).unwrap();
        let matcher = glossa::glob::compile_glob(&pattern).expect("шаблон обязан компилироваться");
        assert!(matcher.is_match("Иванов, Пётр/договор.md"), "{pattern}");
        assert!(matcher.is_match("Акты/смета.md"), "{pattern}");
        assert!(
            !matcher.is_match("Иванов/договор.md"),
            "запятая разорвала список: {pattern}"
        );
    }

    #[test]
    fn a_label_is_never_matched_as_a_prefix_of_another() {
        let pattern = enabled_labels_glob(&[String::from("Акты")]).unwrap();
        let matcher = glossa::glob::compile_glob(&pattern).unwrap();
        assert!(matcher.is_match("Акты/смета.md"));
        assert!(
            !matcher.is_match("Акты сверки/смета.md"),
            "соседняя папка попала в отбор"
        );
    }

    #[test]
    fn a_neighbours_key_is_not_mistaken_for_the_enabled_one() {
        let enabled = vec![String::from("Акты")];
        assert!(key_is_enabled("Акты/смета.md", &enabled));
        assert!(!key_is_enabled("Акты сверки/смета.md", &enabled));
        assert!(
            !key_is_enabled("Акты", &enabled),
            "сама метка документом не является"
        );
    }

    /// Вывод `glob`/`fd` — список ключей; строки без ключа описывают ответ.
    #[test]
    fn only_the_disabled_folders_lines_are_dropped() {
        let answer = "Договоры/акт.md  (1 chunks)
Уходящая/смета.md  (2 chunks)
itogo: 2 files";
        let kept = retain_enabled_lines(answer, &[String::from("Договоры")]);
        assert!(kept.contains("Договоры/акт.md"));
        assert!(
            !kept.contains("Уходящая/смета.md"),
            "выключенная папка осталась: {kept}"
        );
        assert!(
            kept.contains("itogo: 2 files"),
            "строка-итог не относится к папке: {kept}"
        );
    }

    #[test]
    fn nothing_is_dropped_when_every_folder_is_enabled() {
        let answer = "Договоры/акт.md  (1 chunks)
Акты/смета.md  (1 chunks)";
        let labels = vec![String::from("Договоры"), String::from("Акты")];
        assert_eq!(retain_enabled_lines(answer, &labels), answer);
    }
}
