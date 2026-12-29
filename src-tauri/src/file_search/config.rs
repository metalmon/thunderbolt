/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

//! Fork-owned (metalmon / Volt). Folders the user named for file search, and
//! where their index lives. No glossa here on purpose: labels, paths and the
//! state directory are decided before any index is opened, and they are the
//! part a test can pin without a corpus on disk.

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

/// Годится ли строка в метку по правилу glossa: один обычный путевой сегмент.
///
/// ⚠⚠ Их проверка (`root::ensure_label_is_unambiguous`) стоит ТОЛЬКО в `parse_root_arg`,
/// то есть на пути CLI. Мы строим `Root` литералом, так что до нас она не доезжает: в
/// библиотечных местах негодная метка даёт `continue` (`manifest.rs:230`) и
/// `debug_assert` (`store.rs:1462`), в выпуске пустой. Для встраивателя это не отказ, а
/// молчаливая переиндексация папки и ключи, не разрешающиеся ни в один корень.
/// Поэтому правило держим у себя. ⚠ Их `label_is_path_safe` — `pub(crate)`, спросить
/// нельзя даже при желании.
///
/// ⭐ Прогнано нашей же логикой против их правила: негодны РОВНО две строки — `..` и `.`
/// целиком. `team/docs` уже разбирается заменой разделителей, а `...`, `отчёт..2026` и
/// `..документы` законны, потому что остаются одним обычным сегментом.
pub(crate) fn label_is_usable(label: &str) -> bool {
    !label.is_empty()
        && !label.contains(['/', '\\', ':'])
        && Path::new(label).components().all(|c| matches!(c, Component::Normal(_)))
}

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
    // ⚠ Не только пустая: путь `..` отдаёт `file_name() == None`, запасной путь даёт
    // обратно `..`, и это негодная метка (см. `label_is_usable`).
    if label_is_usable(&base) {
        base
    } else {
        "folder".to_owned()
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
        // ⚠ `label_is_usable`, а не `!is_empty()`: человек, назвавший папку `..` или `.`,
        // даёт строку непустую, но негодную — она адресует каталог ВЫШЕ того, к которому
        // приклеена, а приклеивается метка и к корпусу, и к зеркалу заметок. То есть
        // решает, что будет записано, а не только что прочитано.
        .filter(|candidate| label_is_usable(candidate))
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::{Path, PathBuf};

    /*
     * ⚠⚠ glossa 0.5.15 требует от метки одного обычного путевого сегмента, но проверяет
     * это ТОЛЬКО в `parse_root_arg` — на пути CLI. Мы строим `Root` литералом, значит
     * негодная метка не отвергается, а молча переиндексирует папку, и её ключи не
     * разрешаются ни в один корень. Правило поэтому держим у себя, и вот ему тесты.
     */
    #[test]
    fn a_name_of_two_dots_does_not_become_the_label() {
        // `..` адресует каталог ВЫШЕ того, к которому метка приклеена, а приклеивается
        // она и к корпусу, и к зеркалу заметок — то есть решает, что будет ЗАПИСАНО.
        let label = label_for(Path::new(r"D:\Работа\Документы"), Some(".."), &[]);

        assert_ne!(label, "..");
        assert!(label_is_usable(&label), "запасная метка обязана быть годной: {label}");
    }

    #[test]
    fn a_name_of_one_dot_does_not_become_the_label() {
        let label = label_for(Path::new(r"D:\Работа\Документы"), Some("."), &[]);

        assert_ne!(label, ".");
        assert!(label_is_usable(&label));
    }

    #[test]
    fn dots_that_are_merely_part_of_a_name_are_left_alone() {
        // ⚠ Обратная сторона: правило обязано быть узким. Это законные сегменты, и
        // переименовывать их значило бы отбирать у человека имя ни за что.
        for name in ["...", "отчёт..2026", "..документы"] {
            let label = label_for(Path::new(r"D:\Работа\Документы"), Some(name), &[]);
            assert_eq!(label, name, "имя {name} законно и должно остаться");
        }
    }

    #[test]
    fn a_path_that_is_only_dots_still_yields_a_usable_label() {
        // `file_name()` у такого пути — `None`, и запасной путь отдавал обратно `..`.
        let label = label_for(Path::new(".."), None, &[]);

        assert!(label_is_usable(&label), "{label}");
    }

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
    /// Абсолютный путь к каталогу — в написании ТОЙ системы, где идёт тест.
    ///
    /// ⚠⚠ Четыре теста ниже были написаны путями Windows (`E:\glossa\kb-notes`) и на
    /// Linux падали: обратная косая там не разделитель, поэтому `file_name` отдаёт всю
    /// строку целиком, и метка выводилась не из имени каталога. Поймал это ПЕРВЫЙ ЖЕ
    /// прогон в CI 29.12.2026 — до него Rust-тесты гонялись только на машине
    /// разработчика, то есть ровно на Windows, и допущение держалось невидимым. Сборка
    /// у нас при этом и под Linux, и под Android.
    ///
    /// ⚠ Путь именно АБСОЛЮТНЫЙ, а не относительный: относительный прошёл бы везде, но
    /// проверял бы не то — в продукт путь приходит от системного выбора папки.
    fn dir(parts: &[&str]) -> PathBuf {
        let mut path = if cfg!(windows) {
            PathBuf::from(r"E:\")
        } else {
            PathBuf::from("/srv")
        };
        for part in parts {
            path.push(part);
        }
        path
    }

    #[test]
    fn a_name_with_separators_is_flattened() {
        assert_eq!(
            label_for(&dir(&["x"]), Some(r"Отдел/кадры\2026"), &[]),
            "Отдел кадры 2026"
        );
    }

    #[test]
    fn a_blank_name_falls_back_to_the_directory() {
        assert_eq!(
            label_for(&dir(&["glossa", "kb-notes"]), Some("   "), &[]),
            "kb-notes"
        );
    }

    #[test]
    fn a_taken_label_gets_a_suffix() {
        assert_eq!(
            label_for(&dir(&["Б", "Документы"]), None, &["Документы"]),
            "Документы 2"
        );
        assert_eq!(
            label_for(&dir(&["x"]), Some("Записки"), &["Записки"]),
            "Записки 2"
        );
    }

    #[test]
    fn state_dir_sits_next_to_the_installation() {
        // ⚠ Проверяется ИМЯ подкаталога, и это не придирка: сменить его — значит
        // осиротить каждый уже собранный индекс. Сам путь строится соединением, иначе
        // тест проверял бы разделитель своей системы, а не наше решение.
        let app_data = dir(&["Users", "u", "AppData", "Roaming", "Volt"]);
        assert_eq!(state_dir(&app_data), app_data.join("glossa"));
    }

}
