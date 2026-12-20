/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

//! Fork-owned (metalmon / Volt). Which folders a retrieval call may answer from.
//!
//! Turning a folder off has to mean something the moment it is switched, and the
//! index is the wrong place to express it: glossa answers from what it holds, and a
//! root it was simply not given is still in there until a pass drops it. Measured, not
//! assumed: on a live host a disabled folder kept answering `search`, `read` AND
//! `source`, while a comment in `state.rs` claimed the opposite. What is left of that
//! measurement is `a_disabled_folder_is_not_readable_by_its_old_reference`, which now
//! asserts the behaviour instead of reporting it.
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
//! `read` and `source` take no filter of glossa's own, so they are refused here instead
//! (`reference_is_enabled`). That reverses a first decision not to guard them, taken on
//! the grounds that a printed reference outlives any filter — true for a library with
//! many consumers, false for this product, where both calls are reached only by the
//! agent and by our own chip. The guard is the shallow half of the defence: the
//! extracted text stays on disk until a pass drops it, and only removing the folder
//! promises that.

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
pub fn key_is_enabled(key: &str, labels: &[String]) -> bool {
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
    // ⚠⚠ The reference is a TOOL ARGUMENT — the model composes it, so it is not ours to
    // trust. `Оставшаяся/../Уходящая/документ.md` begins with an enabled label and then
    // resolves, inside glossa, into a folder that is switched off. A traversal segment or
    // a backslash is refused outright rather than normalised: glossa does its own
    // normalisation, and two normalisers that disagree is the whole class of bug.
    if key.contains('\\') {
        return false;
    }
    if key
        .split('/')
        .any(|segment| segment == ".." || segment == ".")
    {
        return false;
    }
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
        .filter(|line| match line.split_once('/') {
            // The label candidate is everything up to the FIRST separator — spaces and
            // all. ⚠⚠ Never the first whitespace-separated token: a folder label
            // routinely holds a space («Акты сверки»), and tokenising turned the key
            // `Акты сверки/смета.md` into `Акты`, which carries no `/`, was therefore
            // read as "not a document line", and was therefore KEPT. A disabled folder
            // whose name held a space was not filtered at all. Found by review, after
            // the same space had already broken a reference parser earlier that day.
            Some((head, _)) => labels.iter().any(|label| label == head),
            // No separator: a header or the trailing summary, which describes the answer
            // rather than belonging to a folder.
            None => true,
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

    /*
     * ⚠⚠ Найдено проверкой безопасности, и дважды за день одной и той же граблей:
     * метка папки сплошь и рядом содержит ПРОБЕЛ. Разбор по первому токену давал
     * для ключа «Акты сверки/смета.md» токен «Акты» — без `/`, то есть строка
     * считалась не документом и ОСТАВАЛАСЬ. Выключенная папка с пробелом в имени
     * не отсеивалась вовсе.
     */
    #[test]
    fn a_disabled_label_with_a_space_is_still_dropped() {
        let answer = "Акты сверки/смета.md  (1 chunks)
Договоры/акт.md  (1 chunks)";
        let kept = retain_enabled_lines(answer, &[String::from("Договоры")]);
        assert!(kept.contains("Договоры/акт.md"));
        assert!(
            !kept.contains("Акты сверки/смета.md"),
            "выключенная папка с пробелом осталась: {kept}"
        );
    }

    /*
     * ⚠⚠ Ссылку присылает МОДЕЛЬ. Обход через `..` проходил проверку метки
     * (строка начинается с включённой), а glossa резолвила её в выключенную папку.
     */
    #[test]
    fn a_reference_climbing_out_of_an_enabled_folder_is_refused() {
        let enabled = vec![String::from("Оставшаяся")];
        assert!(reference_is_enabled("Оставшаяся/документ.md#1", &enabled));
        assert!(
            !reference_is_enabled("Оставшаяся/../Уходящая/документ.md#1", &enabled),
            "обход через .. прошёл затвор"
        );
        assert!(
            !reference_is_enabled(r"Оставшаяся/..\Уходящая/документ.md#1", &enabled),
            "обход через обратный слэш прошёл затвор"
        );
    }
}
