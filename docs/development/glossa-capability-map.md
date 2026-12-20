# Карта возможностей glossa

Составлена 20.12.2026 по клону на ревизии `235afca4`. Каждая строка —
прочитанный код с `file:line`, а не предположение.

**Зачем.** Интеграция поиска по файлам линкует glossa в наш бинарь. Трижды за
один день выяснялось, что у неё уже есть отлаженное решение там, где у нас
стоит своё. Эта карта — опора на будущее: **прежде чем писать своё, смотреть
сюда**.

⚠ Пути glossa — от `src/` её репозитория. Пути потребителя — от
`src-tauri/src/file_search/`. При подъёме пина строки могут съехать; сверять.

---

## ⚠⚠ У glossa два лица, и они разошлись — копировать серверное

Её собственный ответ на наш разбор (21.12). Освежение есть в обоих, но это
разные вещи:

| | MCP (`kb mcp`) | CLI (`kb search`) |
|---|---|---|
| вызов | `freshen_now` в семи инструментах: `search`, `read`, `get_source_file`, `glossary`, `related`, `neighbors`, `reach` | `ensure_fresh_at` (`main.rs:1799`), безусловно |
| что обходит | карту mtime каталогов, **O(каталогов)** | `walk_files` по каждому корню — stat каждого файла, **O(файлов)** |
| быстрый путь | дирсиг совпал → мгновенный возврат | нет |
| бюджет разведки | есть | нет |
| окно `min_rescan_ms` | есть, вызов внутри окна — чистый no-op | нет |
| переиндексация | точечная, только изменившиеся каталоги | полный проход |

⚠ Комментарий у `ensure_fresh` зовёт его «cheap... zero writes» — «дёшево»
там значит **без записей**, а не без обхода: предварительный проход честно
статит каждый файл. Дирсиг появился позже и заведён только в серверное лицо;
CLI остался на старом, комментарий не поправили. Это дрейф, и он виден по
самому комментарию — тот же класс, что их расхождение двух лиц по глубине
пула реранка.

Цена на нашем дереве, их оценкой: `C:\dev` путём CLI — четверть миллиона
stat-ов и полная переиндексация на любое изменение; путём MCP — карта
каталогов.

**Правило для нас: при любом вопросе «как у них» смотреть `mcp.rs`, а не
`main.rs`.**

## Что мы делаем сами, хотя у glossa это есть

| Обязанность | Наше | Их | Чем отличается |
|---|---|---|---|
| «Проход что-то изменил» | `did_work = added + removed > 0`, `engine_impl.rs:174` | `Outcome::corpus_changed()`, `index/freshen.rs:47` | Формула та же. Их метод даёт `false` и для `Skipped`/`Failed`; мы разбираем `Outcome` раньше и метод теряем |
| Переоткрытие читателя | `index.reload()`, `engine_impl.rs:167` | трейт `ReaderSwap`, `index/freshen.rs:62`; `GraphHandle::refresh_idx`, `graph/handle.rs:72` | ⚠ Их дока называет `reload()` «the old, fragile nudge-the-long-lived-reader path»; их сервер делает `refresh_idx` (`mcp.rs:577`). Наш довод «долгоживущего читателя нет» верен по существу |
| Держать индекс между вызовами | `Engine::open` на КАЖДОЕ извлечение, `state.rs:613` | `GraphHandle` за `ArcSwapOption`, «no per-call re-open», `graph/handle.rs:1-20`, `mcp.rs:328` | Платим открытие на каждый `search`/`read`/`grep`/`glob`/`fd` |
| Сужение `fd` по включённым папкам | отсев строк ПОСЛЕ ответа, `label_filter.rs:114` | `fdq::Flags::excludes`, `fdq/flags.rs:101` — по целому ключу и ДО обрезки по `max_results` | ⚠⚠ При `max_results: 50` выключенная папка съедает места в пятидесятке, и после отсева их остаётся меньше пятидесяти |
| Предел выдачи | литерал `50`, `state.rs:540` | `DEFAULT_SEARCH_LIMIT`, `retrieve/config.rs:17`; `search_limit_or_default`, `:191` | Значение то же, но переопределение (`GLOSSA_SEARCH_LIMIT`, `[retrieval].search_limit`) недостижимо |
| «Есть ли что удалять» | `corpus.exists()` по каталогу, `state.rs:363` | `DocIndex::exists(state_base)`, `index/store.rs:339` | Каталог существует и когда в нём только посеянный `ignore` |
| Подписчик `tracing` | свой, в файл, `logging.rs:70` | `logreload::install`, `logreload.rs:13` | ✅ Обоснованно: их пишет в stderr (`logreload.rs:16`), у оконной сборки консоли нет. ⚠ Но потерян механизм перечитывания уровня |
| Разбор якоря `path#N` | свой, `engine_impl.rs:318` | `parse_path_anchor` (приватна), `strip_section_anchor` (`pub(crate)`) | Вынужденно — их недоступны. ⚠ Правило разошлось: у них `Док#1a` это «путь без якоря», у нас ошибка |
| Предел отдаваемого файла | `MAX_SOURCE_BYTES`, `state.rs:146` | `DEFAULT_SOURCE_MAX_BYTES`, `tools/source.rs:10` | Число продублировано, а не взято |

## Что glossa даёт, а мы не берём вовсе

| Возможность | Где | Что теряем |
|---|---|---|
| ⚠⚠ Признак отказа инструмента | `ToolOut.error`, `tools/mod.rs:184` | Отброшен во всех пяти вызовах. Их дока: «Returned as content it reads exactly like an answer… a thin-but-confident result is the worst of the three outcomes». **Сломанное хранилище модель читает как обычный ответ** |
| ⚠⚠ Признак отказа отдачи файла | `SourceFileOut.error`, `tools/source.rs:38` | Схлопываем любое `file: None` в одну ошибку. Направляющие ответы («файл велик, назови страницу») неотличимы от «диска нет» |
| ⚠⚠ Диагностика прохода | `transient_failures`, `permanent_skips`, `empty_mount_holds`, `index/store.rs:1391-1402` | `empty_mount_holds` — это отвалившаяся сетевая шара. Их сервер снимает все три в датчики (`mcp.rs:538`) |
| Нечитаемый корень | `root::unreadable_roots`, `root.rs:42` | Намеренно через `read_dir`, а не `is_dir`, чтобы «a share mounted by another account» не выглядела пустой. Карточка скажет «0 документов» |
| Пригодность каталога состояния | `root::ensure_state_writable`, `root.rs:398` | Пробная запись вместо «confusing failure deep inside the index writer» |
| Корпус ≠ каталог состояния | `root::ensure_corpus_is_not_the_state_dir`, `root.rs:336` | У нас есть ТЕСТ, но нет проверки в работе: можно добавить `%APPDATA%\Volt` как папку поиска |
| Каталог состояния на сетевом диске | `fs_detect::state_dir_network_warning`, `fs_detect.rs:75` | Роуминговый AppData на SMB молча получает ненадёжные замки и WAL |
| Трасса извлечения | `TraceLog::to_dir`, `trace.rs:59` | Везде передаём `disabled()`. Разбирать «почему модель не нашла» нечем |
| Живая смена уровня логов | `logreload::{apply_from_file, spawn_poll}`, `logreload.rs:29,43` | Уровень из `<state>/.glossa/loglevel` по mtime — «the only reload trigger on Windows». ⚠ Работает только с ИХ подписчиком |
| События безопасности | `audit::security_event`, `audit.rs:26` | В закрытом контуре нет записи «какой инструмент по какому документу» |
| Противоциклическая обвязка | `tools::retrieval_progress`, `tools::recovery` | Модель, крутящая один запрос, не получает ни подсказки, ни признака плато |
| Схемы и описания инструментов | `registry::resolve_tools`, `tools/registry.rs:305`; `DESC_*`, `:14-34` | Берём только `available_names`, и только в тесте |
| Точечное удаление документов | `DocIndex::delete_path`, `index/store.rs:1620` | Выключенная папка ждёт прохода; немедленной уборки одной папки из нескольких нет |
| ⚠ Счёт документов по папкам | `fdq::snapshot`, `fdq/sources.rs:71` | Один вызов отдаёт ключ, вид, чанки, mtime, размер, `indexed`. Мы вместо этого зовём `count_under` на каждую папку, а `glob_docs` обходит КАЖДЫЙ чанк индекса — N полных обходов за проход |
| Бюджет обнаружения | `with_discovery_budget`, `index/freshen.rs:116` | Всегда `until_converged()`. Их дока: «One index, two jobs» — две работы, мы пользуемся одной половиной |
| ⚠⚠ Окно повторного обхода | `due_now`/`last_ms`/`min_rescan_ms` | Объявляем `Skipped` дефектом и обходим окно свежим экземпляром. Для прохода по требованию верно, но **у них тем же окном гасится горячий путь чтения (`mcp.rs:527`), а у нас гашения нет вовсе** |
| Файл конфигурации | весь `config.rs`; `ontology.toml`, `graph/ontology.rs:1005` | Не читаем и не создаём. Все корпусные ключи недостижимы даже вручную |
| Устаревшая схема индекса | `index_is_stale`, `index/store.rs:67` | Не проверяем. Чинит ли `open_or_create_at` сама — НЕ ПРОВЕРЕНО |
| Подсказка «вы имели в виду» | `tools::document_path_hints`, `tools/mod.rs:46` | ✅ Отвергнута обоснованно: называет документы всего индекса, включая выключенные папки, и отфильтровать построчно нельзя |

## Что мы берём правильно

`DocIndex::open_or_create_at` · `default_ignore::seed_if_absent` (цикл по корням
**верен**: функция уступает корню со своим `.ignore`) · `Freshener` с разбором
`Outcome` (выбор вместо `ensure_fresh_at` **верен** — тот на занятом замке
отдаёт молчаливые нули) · `tools::{search, read, grep, glob, fd,
get_source_file}` · `glob::{glob_docs, compile_glob}` · `root::Root` ·
`index::lock::try_index_lock` · `DocIndex::canonical_document_path` ·
`registry::{available_names, ToolContext}`

## Что наше по праву

Список папок, переживающий перезапуск (у glossa корни приходят из TOML
оператора или `--root`, сохранения пользовательского списка нет) · понятие
«папка выключена, но её документы ещё в индексе» и отбор по меткам (у `Root`
только `label` и `path`) · экранирование метки для глоба (**проверено**:
`compile_glob` нормализует `\` в `/` и выключает `backslash_escape`) · выбор и
уникальность метки (`parse_root_arg` только разбирает `LABEL=PATH`) · отказ
пересекающимся папкам · формы для IPC и base64 · слой команд Tauri и нативный
выбор каталога · подписчик с ротацией в файл.

⚠ Согласование «желаемое состояние ↔ индекс» (`generation`/`indexed`/
`pass_running`) формально наше — `Freshener` владеет временным окном, а не
версией списка корней, который у glossa задаётся при старте процесса. Но
значительная часть этой бухгалтерии существует потому, что освежения на выдаче
у нас нет.

## Переменные окружения и конфигурация, которых мы не касаемся

Мы не выставляем ни одной `GLOSSA_*` и не создаём `ontology.toml`.

| Ключ | Чем управляет | Где |
|---|---|---|
| `GLOSSA_MIN_RESCAN_MS` (2000) | окно, внутри которого повторный `freshen` — no-op | `index/store.rs:2198` |
| `GLOSSA_FRESHEN_DEADLINE_MS` (3000) | бюджет ОБНАРУЖЕНИЯ, если поле не задано | `index/freshen.rs:88` |
| `GLOSSA_READ_RETRIES` (3) / `_RETRY_BACKOFF_MS` (200) | повторы чтения при перемежающемся отказе — сетевые папки | `config.rs:207,209` |
| `GLOSSA_SEARCH_LIMIT` | глубина выдачи, когда вызов не назвал свою | `retrieve/config.rs:23` |
| `GLOSSA_RERANK_*` (9 ключей) | второй этап ранжирования поверх BM25 | `retrieve/config.rs:99-176` |
| `GLOSSA_RERANK_HTTP_*` (5) | тот же этап внешним HTTP-ранжировщиком | `retrieve/config.rs:48-60` |
| `GLOSSA_LOG_FORMAT` | `json`/`text` | `config.rs:106` |
| `GLOSSA_CONFIG`, `GLOSSA_STATE_DIR`, `GLOSSA_ROOTS` | декларативный TOML, каталог состояния, корни | `config.rs:155`, `root.rs` |
| `<state>/.glossa/loglevel` | живая смена уровня логов, файл а не переменная | `logreload.rs:29` |
| `<state>/.glossa/ontology.toml` | единственный корпусный файл конфигурации | `graph/ontology.rs:1005` |

Неприменимо при встроенной линковке: `GLOSSA_MCP_*`, `GLOSSA_TLS_*`,
`GLOSSA_VERIFY_*` (у нас `verify_available: false`), `GLOSSA_PPR_*` (граф
выключен).

## Не проверено

Тело `DocIndex::open_or_create_at` — рушит ли оно индекс устаревшей схемы само ·
точные строки `main.rs`, читающие `GLOSSA_NO_IMAGE`/`_VISION`/`_SOURCE_FILE` ·
где половина форка на TypeScript берёт схемы и описания инструментов ·
покрытие кириллических путей тестами самой glossa.
