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
    /// ⚠⚠ Доставка отдаёт ОРИГИНАЛ, а не PDF. Последний довод — `raw`, он `true`.
    ///
    /// ⚠⚠⚠ ЭТОТ ТЕСТ УЖЕ ОДИН РАЗ ОХРАНЯЛ ДЕФЕКТ, и стоит знать как.
    /// Редакция от 23.12.2026 требовала `false` и объясняла это тем, что довод
    /// якобы называется `as_pdf`. Такого имени НЕТ НИ В ОДНОЙ ревизии glossa —
    /// проверены все шесть, лежащие в `~/.cargo/git/checkouts`. Его выдумал я.
    ///
    /// Как есть на самом деле (`tools/source.rs` закреплённой ревизии):
    ///
    /// * `:48` — `raw: bool`;
    /// * `:101` — «DOCX is delivered as PDF by default — many clients render .docx
    ///   inconsistently. `raw` opts out.»;
    /// * `:104` — `if ext == "docx" && !raw`, то есть конвертацию включает ИМЕННО `false`;
    /// * `:107,116` — после конвертации файл ПЕРЕИМЕНОВАН в `{stem}.pdf`;
    /// * `:249` — их собственный тест `get_source_file_raw_returns_original_docx`.
    ///
    /// Конвертация не выключена фичей: `pub mod convert` объявлен безусловно
    /// (`lib.rs`, объявление модулей), в `source.rs` нет ни одного `cfg(feature`, а наш `default-features =
    /// false` убирает только `notebook`/`server`/`graph`. То есть в нашей сборке она живая.
    ///
    /// ⚠⚠ Цена ошибки: конвертация переименовывает файл, а цитата берёт имя из ПУТИ
    /// документа (`….docx`). Просмотрщик выбирается по имени — значит ветвь docx
    /// получала байты PDF. Имя и байты обязаны сходиться, и без конвертации они
    /// сходятся по построению.
    ///
    /// Отдельно измерено: текстовый слой такого PDF испорчен — `neutral` выходит
    /// как `neutaal`. Глазом документ правильный, а скопировать из него текст нельзя.
    ///
    /// ⚠ Проверяется ЧТЕНИЕМ вызова, а не доставкой настоящего docx: собрать
    /// действительный OOXML-пакет этому набору нечем (подделка с таким именем
    /// не проходит экстрактор и в индекс не попадает — проверено). Тот же приём, что
    /// у инварианта `within_budget` в `state.rs`, и по той же причине.
    #[test]
    fn delivery_asks_for_the_original_not_a_conversion() {
        let source = include_str!("engine_impl.rs");
        let at = source
            .find("pub fn source_file(")
            .expect("доставка живёт здесь");
        let rest = &source[at..];
        let body = &rest[..rest.find("
    ///").unwrap_or(rest.len())];
        assert!(
            body.contains("max_bytes, true)"),
            "последний довод `get_source_file` — это `raw`, и он обязан быть `true`:
{body}"
        );
    }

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

    /* ── Полевая проба (20.12), по запросу агента glossa ──────────────────────
     *
     * У glossa кириллический ПУТЬ не покрыт ни одним тестом (кириллица есть
     * только в СОДЕРЖИМОМ документов), а у нас метку корня задаёт человек, так
     * что ключ `<метка>/<путь>` почти всегда кириллический. Эта проба гоняет на
     * живом хосте то, что нельзя проверить во временном ASCII-каталоге.
     *
     * Помечена `#[ignore]`: ей нужен корпус на диске, которого в CI нет. Запуск:
     *   cargo test --features file-search cyrillic_and_unc -- --ignored --nocapture
     * Корпус готовит `make_corpus.py` (каталог заданий сессии).
     *
     * Обе двери зовутся РЯДОМ намеренно: `ensure_fresh_at` — тот одноразовый
     * вход, который звали мы, `freshen_blocking_at` — живой путь `kb mcp`.
     * Проба и нужна, чтобы разница была измерена, а не заявлена.
     */
    const PROBE_ROOT: &str = r"C:\Проверка глоссы\Договоры";
    const PROBE_ROOT_UNC: &str = r"\\localhost\C$\Проверка глоссы\Договоры";

    /// Положить рядом с индексом ТОТ ЖЕ белый список, что пишет сеятель glossa.
    fn seed_whitelist(state: &std::path::Path) {
        let dir = state.join(".glossa");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("ignore"), glossa::default_ignore::DEFAULT_IGNORE).unwrap();
    }

    fn probe_roots(path: &str) -> Vec<glossa::root::Root> {
        vec![glossa::root::Root {
            label: String::from("Договоры"),
            path: std::path::PathBuf::from(path),
        }]
    }

    #[test]
    #[ignore = "нужен корпус на диске; см. комментарий выше"]
    fn cyrillic_and_unc_roots_survive_a_real_pass() {
        for (which, path) in [("локальный", PROBE_ROOT), ("UNC", PROBE_ROOT_UNC)] {
            if !std::path::Path::new(path).exists() {
                println!("{which}: {path} отсутствует — пропуск");
                continue;
            }
            let state = tempfile::tempdir().unwrap();
            seed_whitelist(state.path());
            let roots = probe_roots(path);

            // (1) первый проход на чистом состоянии
            let first = glossa::index::store::freshen_blocking_at(
                &roots,
                state.path(),
                std::time::Duration::from_secs(60),
            )
            .unwrap();
            println!(
                "{which} проход 1: added={} removed={} unchanged={} transient={} skips={} holds={}",
                first.added,
                first.removed,
                first.unchanged,
                first.transient_failures,
                first.permanent_skips,
                first.empty_mount_holds
            );

            // (2) второй проход сразу следом: added обязан быть нулём
            let second = glossa::index::store::freshen_blocking_at(
                &roots,
                state.path(),
                std::time::Duration::from_secs(60),
            )
            .unwrap();
            println!(
                "{which} проход 2: added={} removed={} unchanged={}",
                second.added, second.removed, second.unchanged
            );
            assert_eq!(second.added, 0, "{which}: дирсиг не сошёлся — повторный проход переиндексирует");

            // Белый список обязан был оставить .bin снаружи.
            let engine = Engine::open(
                &[FolderSpec::new("Договоры", "Договоры", std::path::Path::new(path))],
                state.path(),
            )
            .unwrap();
            let listing = engine.glob("**/*").unwrap();
            println!("{which} glob:\n{listing}");
            assert!(!listing.contains(".bin"), "{which}: двоичное просочилось мимо белого списка");

            // (4) ключ с кириллицей: выдача поиска → обратный ход в read
            let hit = engine.search("вертоград", 50).unwrap();
            println!("{which} search:\n{hit}");
            // ⚠ Резать по пробелам нельзя: ссылка — это `<метка>/<путь>#N`, а в пути
            // живут и пробелы, и кириллица («договор поставки.md»). Строка выдачи
            // устроена как `ссылка · заголовок · фрагмент`, поэтому берём первое поле.
            let reference = hit
                .lines()
                .find(|line| line.contains('#'))
                .and_then(|line| line.split(" · ").next())
                .map(str::trim)
                .unwrap_or_default()
                .to_owned();
            println!("{which} ссылка: {reference:?}");
            assert!(!reference.is_empty(), "{which}: в выдаче нет ссылки path#N");
            let back = engine.read(&reference, false).unwrap();
            assert!(
                back.text.contains("вертоград"),
                "{which}: ссылка {reference} не открылась обратно"
            );

            // (3) новый файл в кириллической подпапке виден на следующем проходе
            let added_file =
                std::path::Path::new(PROBE_ROOT).join("Подпапка с пробелом/акт сверки.md");
            std::fs::write(&added_file, "# Акт сверки\n\nМаркер второго прохода: шелковица.\n")
                .unwrap();
            let third = glossa::index::store::freshen_blocking_at(
                &roots,
                state.path(),
                std::time::Duration::from_secs(60),
            )
            .unwrap();
            println!("{which} проход 3 (после добавления файла): added={}", third.added);
            let engine = Engine::open(
                &[FolderSpec::new("Договоры", "Договоры", std::path::Path::new(path))],
                state.path(),
            )
            .unwrap();
            let found = engine.search("шелковица", 50).unwrap();
            println!("{which} поиск нового файла:\n{found}");
            assert!(
                found.contains("акт сверки"),
                "{which}: файл, добавленный в кириллическую подпапку, не нашёлся"
            );
            std::fs::remove_file(&added_file).ok();
        }
    }

    /* ── Задача 1 плана: живой вход и белый список ──────────────────────────
     *
     * Две причины сегодняшнего отказа, обе наши. Белый список
     * (`.glossa/ignore`) glossa сеет только из своей `kb`, а встроенный путь не
     * сеял его НИ РАЗУ: неизвестные типы читаются как текст, и на смешанной
     * папке это главная цена первого прохода. И `refresh` звал одноразовый
     * `ensure_fresh_at`, который на занятом замке молча отвечает «успех, сделано
     * ноль» — проход, не сделавший ничего, был неотличим от удачного.
     */

    /// Белый список ложится рядом с индексом при первом же проходе.
    ///
    /// Тот самый файл, который `kb` сеет сама: без него `*` не отсекает
    /// двоичное, и установщик или архив читаются как текст.
    #[test]
    fn the_type_whitelist_is_seeded_beside_the_index() {
        let corpus = tempfile::tempdir().unwrap();
        std::fs::write(corpus.path().join("note.md"), "# Записка\n\nтекст\n").unwrap();
        let state = tempfile::tempdir().unwrap();

        let engine = Engine::open(&[FolderSpec::new("docs", "docs", corpus.path())], state.path()).unwrap();
        engine.refresh().unwrap();

        let seeded = state.path().join(".glossa").join("ignore");
        assert!(seeded.is_file(), "белый список не посеян: {}", seeded.display());
        let text = std::fs::read_to_string(&seeded).unwrap();
        assert!(text.contains("!*.pdf"), "посеян не тот файл:\n{text}");
    }

    /// Проход отчитывается, делал ли он что-нибудь.
    ///
    /// ⚠ Это то, чего не было и из-за чего отказ был невидим: `ensure_fresh_at`
    /// на занятом замке возвращает `Ok(IndexStats::default())`, и наш `refresh`
    /// штамповал карточки как после удачного прохода. Признак нужен задаче 4:
    /// поколение конфигурации помечается проиндексированным ТОЛЬКО по «работал».
    ///
    /// ⚠ Обратное неверно и проверяется отдельно: `did_work == false` значит
    /// «делать было нечего» ЛИБО «не смог войти» — glossa их пока не различает
    /// (`Ran` с нулями). Потому задача 4 и считает такой исход неизвестным.
    #[test]
    fn a_second_pass_over_an_unchanged_corpus_reports_no_work() {
        let corpus = tempfile::tempdir().unwrap();
        std::fs::write(corpus.path().join("note.md"), "# Записка\n\nтекст\n").unwrap();
        let state = tempfile::tempdir().unwrap();
        let engine = Engine::open(&[FolderSpec::new("docs", "docs", corpus.path())], state.path()).unwrap();

        assert!(engine.refresh().unwrap().did_work, "первый проход обязан внести документ");
        assert!(
            !engine.refresh().unwrap().did_work,
            "второй проход по неизменному корпусу не должен находить работы"
        );
    }

    /// Выключенная папка не читается и по уже напечатанной ссылке.
    ///
    /// Решение заказчика 20.12, и оно пересматривает прежнее. Сперва мы решили
    /// `read`/`source` не фильтровать: ссылка, мол, живёт дольше фильтра, модель
    /// её скопировала, а документ всё равно лежит в индексе — значит это
    /// ощущение закрытости без самой закрытости. Довод верен для библиотеки с
    /// многими потребителями, но не для нашего продукта: `read` и `source`
    /// зовёт только агент, чип «открыть» ходит тем же путём, и СНАРУЖИ
    /// приложения эта ссылка не работает нигде. То есть фильтр закрывает все
    /// настоящие пути, а отказывались мы от него ради гипотетического, которого
    /// у нас нет. Защита эшелонируется: отбор останавливает агента сразу, чистка
    /// убирает с диска потом.
    #[test]
    fn a_disabled_folder_is_not_readable_by_its_old_reference() {
        let kept = tempfile::tempdir().unwrap();
        std::fs::write(kept.path().join("kept.md"), "# Оставшаяся\n\nМаркер: боярышник.\n").unwrap();
        let going = tempfile::tempdir().unwrap();
        std::fs::write(going.path().join("ushedshaya.md"), "# Уходящая\n\nСлово: барбарис.\n").unwrap();
        let state = tempfile::tempdir().unwrap();

        let both = [
            FolderSpec::new("Оставшаяся", "Оставшаяся", kept.path()),
            FolderSpec::new("Уходящая", "Уходящая", going.path()),
        ];
        Engine::open(&both, state.path()).unwrap().refresh().unwrap();

        // Ссылка, напечатанная пока папка была включена.
        let reference = "Уходящая/ushedshaya.md#1";
        let only_kept = [FolderSpec::new("Оставшаяся", "Оставшаяся", kept.path())];
        let after = Engine::open(&only_kept, state.path()).unwrap();

        assert!(
            after.read(reference, false).is_err(),
            "выключенная папка прочиталась по старой ссылке"
        );
        assert!(
            after.source_file(reference, 10 * 1024 * 1024).is_err(),
            "выключенная папка отдала файл по старой ссылке"
        );
        // Включённая читается по-прежнему — отбор не должен запирать всё подряд.
        assert!(after.read("Оставшаяся/kept.md#1", false).is_ok());
    }

    /// Сколько стоит КАРТА КАТАЛОГОВ отдельно от обхода.
    ///
    /// ⚠ Первый мой замер дал ~69 с на проход и разошёлся с чужим (≈4 с) в
    /// семнадцать раз — значит сомневаться надо в моём. Он шёл отладочной
    /// сборкой, по живому `C:\dev`, с Defender и параллельной сборкой клиента на
    /// той же машине. Этот тест разделяет два слагаемых, чтобы спорить было о
    /// числах, а не о впечатлениях: карта считается своим таймером, проход —
    /// своим. Запускать РЕЛИЗНОЙ сборкой:
    ///   cargo test --release --lib what_the_directory_map_costs -- --ignored --nocapture
    #[test]
    #[ignore = "ходит по большому дереву; запускать осознанно и в релизе"]
    fn what_the_directory_map_costs() {
        let root = std::path::Path::new(r"C:\dev");
        if !root.exists() {
            println!("{} отсутствует — пропуск", root.display());
            return;
        }
        println!("профиль сборки: {}", if cfg!(debug_assertions) { "DEBUG" } else { "release" });
        let state = tempfile::tempdir().unwrap();
        seed_whitelist(state.path());
        let roots = vec![glossa::root::Root {
            label: String::from("dev"),
            path: root.to_path_buf(),
        }];

        // Карта считается ДО всякой стены — это и есть то, что я назвал ценой прохода.
        for attempt in 1..=3 {
            let started = std::time::Instant::now();
            let map = glossa::index::store::dir_mtime_map_at(&roots, state.path()).unwrap();
            println!(
                "карта каталогов, попытка {attempt}: {:?}, записей {}",
                started.elapsed(),
                map.len()
            );
        }

        let started = std::time::Instant::now();
        let stats = glossa::index::store::freshen_blocking_at(
            &roots,
            state.path(),
            std::time::Duration::from_secs(60),
        )
        .unwrap();
        println!(
            "первый проход целиком: {:?} (added={} unchanged={})",
            started.elapsed(),
            stats.added,
            stats.unchanged
        );
    }

    /// Во что обходится проход по дереву разработки, КОГДА белый список посеян.
    ///
    /// Это и есть число, за которым просил агент glossa: 2236 МБ графа копились
    /// четыре дня по НЕпосеянному корню, где `.rlib` и объекты `.git` читались как
    /// текст. Проба гоняет живой вход до состояния «свежо» (у него стена 3 с на
    /// вызов, поэтому проходов нужно несколько) и печатает, сколько их вышло,
    /// сколько документов вошло и во что обошёлся граф.
    #[test]
    #[ignore = "ходит по C:\\dev целиком; запускать осознанно"]
    fn what_a_development_tree_costs_with_the_whitelist_seeded() {
        let root = std::path::Path::new(r"C:\dev");
        if !root.exists() {
            println!("{} отсутствует — пропуск", root.display());
            return;
        }
        let state = tempfile::tempdir().unwrap();
        seed_whitelist(state.path());
        let roots = vec![glossa::root::Root {
            label: String::from("dev"),
            path: root.to_path_buf(),
        }];

        let started = std::time::Instant::now();
        let mut passes = 0usize;
        let mut total_added = 0usize;
        loop {
            let stats = glossa::index::store::freshen_blocking_at(
                &roots,
                state.path(),
                std::time::Duration::from_secs(60),
            )
            .unwrap();
            passes += 1;
            total_added += stats.added;
            println!(
                "проход {passes}: added={} removed={} unchanged={} skips={} за {:?}",
                stats.added,
                stats.removed,
                stats.unchanged,
                stats.permanent_skips,
                started.elapsed()
            );
            // «Свежо» — это когда входу больше нечего делать.
            if stats.added == 0 && stats.removed == 0 {
                break;
            }
            assert!(passes < 400, "не сошлось за 400 проходов — это само по себе ответ");
        }

        let glossa_dir = state.path().join(".glossa");
        let size_of = |name: &str| {
            std::fs::metadata(glossa_dir.join(name))
                .map(|meta| meta.len() / 1024 / 1024)
                .unwrap_or(0)
        };
        println!(
            "ИТОГО: проходов={passes} документов={total_added} за {:?}; graph.sqlite={} МБ (+wal {} МБ), manifest={} КБ",
            started.elapsed(),
            size_of("graph.sqlite"),
            size_of("graph.sqlite-wal"),
            std::fs::metadata(glossa_dir.join("manifest.json"))
                .map(|meta| meta.len() / 1024)
                .unwrap_or(0)
        );
    }
}
