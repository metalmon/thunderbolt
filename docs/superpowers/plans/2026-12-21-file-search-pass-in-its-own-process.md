# Проход индексации в своём процессе — план реализации

> **Для исполнителя:** ОБЯЗАТЕЛЬНЫЙ ПОДНАВЫК — `superpowers:executing-plans`.
> Шаги помечены `- [ ]` для отметок.

**Цель:** вынести индексирующий проход из процесса с окном в отдельный
дочерний процесс с пониженным приоритетом, не меняя поведения выдачи.

**Устройство:** наш же exe перезапускается с флагом рабочего режима; связь —
стандартный ввод-вывод дочернего процесса, по строке на сообщение. Рабочий
владеет `Freshener` и обеими работами glossa (свежесть перед выдачей с
бюджетом 3 с; сбор новой папки до сходимости). Процесс с окном остаётся
читателем индекса и ничего на диск не пишет.

**Среда:** Rust, `src-tauri`. Сборка и тесты — `cargo test` с
`RUSTUP_TOOLCHAIN=stable-x86_64-pc-windows-msvc`. Фронтовых тестов нет.

**Спека:** `docs/superpowers/specs/2026-12-21-file-search-as-a-thin-glossa-host-design.md`
(вторая редакция, `f6d19901b` на `fork/dev`).

## Общие ограничения

- **Понижение приоритета обязательно.** Без него вынос только переставляет
  борьбу за диск. Windows — `SetPriorityClass(PROCESS_MODE_BACKGROUND_BEGIN)`,
  `windows-sys` 0.61 уже в `src-tauri/Cargo.toml:114`, добавляется фича
  `Win32_System_Threading`. Linux — `setpriority(PRIO_PROCESS)` плюс
  `ioprio_set`/`IOPRIO_CLASS_IDLE`. macOS — `setiopolicy_np(IOPOL_THROTTLE)`.
- **Две работы, не одна** (`freshen.rs:84-91`): свежесть перед выдачей —
  бюджет `GLOSSA_FRESHEN_DEADLINE_MS` (3 с), ждёт вызов инструмента; первый
  сбор новой папки — `until_converged`, не ждёт никто. ⚠ «Без бюджета»
  через `None` НЕ выражается: `None` у поля — это как раз умолчание в 3 с.
- **Новых зависимостей не заводить.** Всё перечисленное уже в сборке.
- **Ветви:** `src-tauri/src/file_search/**` → `fork/file-search`;
  `src-tauri/src/main.rs` и `lib.rs` → `fork/hooks`. ⚠ Правки класть
  водопроводом, дерево не переключать.
- Сообщения коммитов — по-английски, целиком.

## На что смотреть ревью

Пять случаев, которые спека подразумевает, но ни один тест сам по себе не
ловит. Для каждого в плане заведён тест, он назван в своей задаче.

1. **Брошенный рабочий держит замок индекса** и молча ломает следующий
   запуск. Задача 5.
2. **Рабочий упал посреди прохода** — выдача обязана ответить, а не зависнуть
   и не промолчать. Задача 5.
3. **Первый запуск, индекса ещё нет:** ответ «ещё собираю», а не «ничего не
   нашлось» — для 4B это разные ответы. Задача 6.
4. **`.ignore` посеян из старого списка** процессом с окном раньше рабочего —
   тот же класс ошибки, из-за которого он не сеялся ни разу 20.12. Задача 4.
5. **Непонятная строка в канале** не должна валить рабочего и не должна
   оставлять зовущего без ответа. Задача 2.

---

## Раскладка файлов

| Файл | Ответственность |
|---|---|
| `src-tauri/src/file_search/worker_wire.rs` | СОЗДАТЬ. Формы сообщений и кадрирование. Ни ввода-вывода, ни процессов — чистый разбор и сборка. |
| `src-tauri/src/file_search/worker_priority.rs` | СОЗДАТЬ. Понижение приоритета текущего процесса, по платформе. |
| `src-tauri/src/file_search/worker_main.rs` | СОЗДАТЬ. Цикл рабочего: читает строки, владеет `Freshener`, выполняет обе работы. |
| `src-tauri/src/file_search/worker_host.rs` | СОЗДАТЬ. Сторона процесса с окном: запуск, жизненный цикл, запрос-ответ. |
| `src-tauri/src/file_search/engine_impl.rs` | ИЗМЕНИТЬ. `Engine::open` перестаёт сеять `.ignore`; `refresh` переезжает к рабочему. |
| `src-tauri/src/file_search/state.rs` | ИЗМЕНИТЬ. `refresh_now` зовёт рабочего; `query` просит освежиться с бюджетом; добавляется состояние «ещё собираю». |
| `src-tauri/src/main.rs` | ИЗМЕНИТЬ (шов). Ветвление по argv до запуска Tauri. |

---

### Задача 1. Формы сообщений и кадрирование

**Файлы:**
- Создать: `src-tauri/src/file_search/worker_wire.rs`
- Изменить: `src-tauri/src/file_search/mod.rs` (объявить модуль)

**Интерфейсы — отдаёт:**

```rust
pub enum Request { Freshen { budgeted: bool }, SetRoots(Vec<FolderSpec>), Shutdown }
pub enum Response { Ok(IndexSummary), Busy, Failed(String) }
pub struct Envelope<T> { pub id: u64, pub body: T }
pub fn encode<T: Serialize>(envelope: &Envelope<T>) -> String
pub fn decode<T: DeserializeOwned>(line: &str) -> Result<Envelope<T>, WireError>
pub enum WireError { Malformed(String), UnknownId }
```

Кадрирование — одна строка JSON на сообщение, разделитель `\n`. ⚠ `encode`
обязан гарантировать отсутствие `\n` внутри (serde_json его экранирует —
проверить тестом, а не предположить).

- [ ] **Шаг 1. Падающий тест**

```rust
#[test] fn an_encoded_envelope_is_one_line() // тело с переводом строки внутри → в выводе один \n, в конце
#[test] fn a_decoded_envelope_keeps_its_id()
#[test] fn a_malformed_line_is_an_error_not_a_panic() // "{", "", "не json"
#[test] fn an_unknown_variant_is_malformed_not_silence()
```

- [ ] **Шаг 2. Убедиться, что падает:** `cargo test --lib worker_wire` →
      «cannot find module».
- [ ] **Шаг 3. Реализовать** перечисленные типы и две функции.
- [ ] **Шаг 4. Зелёный:** `cargo test --lib worker_wire`.
- [ ] **Шаг 5. Коммит** водопроводом на `fork/file-search`.

---

### Задача 2. Цикл рабочего отвечает на всё, включая мусор

**Файлы:**
- Создать: `src-tauri/src/file_search/worker_main.rs`

**Интерфейсы — потребляет:** `worker_wire::{Request, Response, Envelope, decode, encode}`.

**Отдаёт:**

```rust
pub fn run_worker(input: impl BufRead, output: impl Write, state_base: &Path) -> anyhow::Result<()>
```

Параметры потоков — не `stdin`/`stdout` напрямую: ровно это и делает цикл
проверяемым трубой в тесте, без процессов.

- [ ] **Шаг 1. Падающий тест**

```rust
#[test] fn a_malformed_line_gets_an_error_reply_and_the_loop_lives()
// вход: "мусор\n" + корректный Shutdown → в выводе ДВА ответа, первый Failed
#[test] fn every_request_is_answered_with_its_own_id()
#[test] fn shutdown_ends_the_loop()
```

⚠ Первый тест — пункт 5 раздела «На что смотреть ревью»: непонятная строка
не валит рабочего и не оставляет зовущего без ответа.

- [ ] **Шаг 2. Убедиться, что падает.**
- [ ] **Шаг 3. Реализовать `run_worker`.** Неизвестный идентификатор ответа
      не бывает — отвечаем всегда тем же `id`, что пришёл; на нечитаемую
      строку `id` неизвестен, отвечаем `id: 0` и `Failed`.
- [ ] **Шаг 4. Зелёный.**
- [ ] **Шаг 5. Коммит.**

---

### Задача 3. Понижение приоритета, три платформы

**Файлы:**
- Создать: `src-tauri/src/file_search/worker_priority.rs`
- Изменить: `src-tauri/Cargo.toml:114` (добавить фичу `Win32_System_Threading`)

**Отдаёт:**

```rust
/// Понижает приоритет ТЕКУЩЕГО процесса. Отказ — не причина не работать:
/// лог и дальше, иначе индексация не пойдёт вовсе.
pub fn demote_this_process() -> Result<(), String>
```

- [ ] **Шаг 1. Падающий тест**

```rust
#[test] fn demotion_succeeds_or_says_why() // Ok либо Err с непустым текстом; паники нет
```

⚠ Проверить сам приоритет изнутри процесса переносимо нельзя — тест
удерживает контракт (не паникует, ошибку называет), а фактическое понижение
доказывается приёмкой 0 спеки: замер с обычным и с пониженным приоритетом.
Так и записать в тесте комментарием, чтобы следующий не счёл тест полным.

- [ ] **Шаг 2. Убедиться, что падает.**
- [ ] **Шаг 3. Реализовать** три ветви под `#[cfg(target_os = ...)]`.
      Windows — `SetPriorityClass(GetCurrentProcess(), PROCESS_MODE_BACKGROUND_BEGIN)`.
      Linux — `libc::setpriority` плюс `ioprio_set` через `libc::syscall`.
      macOS — `libc::setiopolicy_np`.
- [ ] **Шаг 4. Зелёный на своей платформе; `cargo check --target` для двух других.**
- [ ] **Шаг 5. Коммит.**

---

### Задача 4. Рабочий владеет проходом и посевом

**Файлы:**
- Изменить: `src-tauri/src/file_search/worker_main.rs`
- Изменить: `src-tauri/src/file_search/engine_impl.rs:93-120` (убрать посев из `open`)

**Интерфейсы — потребляет:** `glossa::index::Freshener`, `glossa::default_ignore::seed_if_absent`.

⚠⚠ **Посев переезжает к рабочему целиком.** Сейчас он в `Engine::open`
(`engine_impl.rs:103-111`), а `open` зовёт и процесс с окном — значит окно
посеет первым и из старого списка. После правки `Engine::open` НЕ сеет;
сеет рабочий, до первого прохода.

**Две работы:**

| вызов | бюджет | кто ждёт |
|---|---|---|
| `Request::Freshen { budgeted: true }` | умолчание glossa (3 с) | вызов инструмента |
| `Request::Freshen { budgeted: false }` | без бюджета | никто |

- [ ] **Шаг 1. Падающий тест**

```rust
#[test] fn the_worker_seeds_the_ignore_file_before_its_first_pass()
// временный корень без .ignore → после одного Freshen файл есть
#[test] fn opening_the_engine_does_not_seed()
// Engine::open на чистом state_base → .ignore НЕ появился
#[test] fn a_budgeted_freshen_keeps_the_window()
// два Freshen{budgeted:true} подряд → второй отвечает Busy либо нулевой статистикой
```

⚠ Второй тест — пункт 4 раздела «На что смотреть ревью».

- [ ] **Шаг 2. Убедиться, что падает.**
- [ ] **Шаг 3. Реализовать.** `Freshener` создаётся один раз на набор корней и
      живёт столько, сколько процесс; `SetRoots` пересоздаёт его.

      ⚠ **«Без бюджета» через `None` не выражается.**
      `with_discovery_budget` принимает `Duration` (`freshen.rs:116`), а `None`
      у поля — это как раз умолчание в 3 с. Значит:
      - `budgeted: true` — ничего не звать, умолчание и есть их бюджет;
      - `budgeted: false` — `until_converged()` (`freshen.rs:123`) плюс
        щедрый `with_discovery_budget`, то есть ровно тот одноразовый
        проход, который спека оставляет на смене папок.
- [ ] **Шаг 4. Зелёный.**
- [ ] **Шаг 5. Коммит.**

---

### Задача 5. Запуск, смерть вместе с родителем, падение

**Файлы:**
- Создать: `src-tauri/src/file_search/worker_host.rs`
- Изменить: `src-tauri/src/main.rs` (шов, ветка `fork/hooks`)

**Отдаёт:**

```rust
pub struct WorkerHandle { /* дочерний процесс + трубы */ }
impl WorkerHandle {
    pub fn spawn(state_base: &Path) -> Result<WorkerHandle, String>;
    pub fn request(&self, body: Request, timeout: Duration) -> Result<Response, String>;
}
pub const WORKER_FLAG: &str = "--file-search-worker";
```

Шов в `main.rs` — один импорт и одна ветка до `thunderbolt_lib::run()`:
если argv содержит `WORKER_FLAG`, запустить `run_worker` на настоящих
`stdin`/`stdout` и выйти.

⚠ `CREATE_NO_WINDOW` при запуске: `main.rs:6` ставит
`windows_subsystem = "windows"` только в выпуске, и отладочная сборка иначе
мигнёт консолью.

- [ ] **Шаг 1. Падающий тест**

```rust
#[test] fn the_worker_exits_when_its_parent_handle_drops()
// spawn → drop(handle) → процесс завершился; иначе он держит замок индекса
#[test] fn a_dead_worker_answers_the_caller_instead_of_hanging()
// убить дитя → request возвращает Err с текстом, не висит до таймаута
#[test] fn the_flag_is_the_only_way_into_worker_mode()
// argv без флага → run_worker не зовётся
```

⚠ Первые два — пункты 1 и 2 раздела «На что смотреть ревью».

- [ ] **Шаг 2. Убедиться, что падает.**
- [ ] **Шаг 3. Реализовать.** Смерть вместе с родителем — `kill_on_drop`
      плюс явный `Shutdown`; на Windows дополнительно Job Object, если
      `kill_on_drop` не покрывает аварийное завершение родителя.
- [ ] **Шаг 4. Зелёный.**
- [ ] **Шаг 5. Коммит** (две ветви: хост на `fork/file-search`, шов на `fork/hooks`).

---

### Задача 6. Одиннадцать команд и ответ «ещё собираю»

**Файлы:**
- Изменить: `src-tauri/src/file_search/state.rs:450` (`refresh_now`), `:531` (`query`)
- Изменить: `src-tauri/src/file_search/commands.rs`

**Судьба каждой команды, поимённо:**

| команда | было | стало |
|---|---|---|
| `file_search_add` (`:61`) | `state.refresh_now()` в `spawn_blocking` | `SetRoots` + `Freshen{budgeted:false}` рабочему, не ждём |
| `file_search_remove`, `file_search_set_enabled` | через `state.rs` | то же плюс `SetRoots` рабочему |
| `file_search_query` (`:96`) | движок напрямую | `Freshen{budgeted:true}` с ожиданием, затем движок на чтение |
| `file_search_read` (`:110`), `file_search_find` (`:136`), `file_search_source` (`:155`) | движок напрямую | без изменений: чтение по ссылке прохода не требует |
| остальные четыре (список папок, статус, переименование, выбор каталога) | без движка | без изменений |

- [ ] **Шаг 1. Падающий тест**

```rust
#[test] fn a_query_before_the_first_pass_says_it_is_still_collecting()
// пустой state_base, рабочий не успел → ответ содержит «ещё собираю», НЕ «ничего не нашлось»
#[test] fn a_read_does_not_ask_the_worker_to_freshen()
#[test] fn a_query_asks_for_a_budgeted_freshen_exactly_once()
```

⚠ Первый — пункт 3 раздела «На что смотреть ревью».

- [ ] **Шаг 2. Убедиться, что падает.**
- [ ] **Шаг 3. Реализовать.** Текст ответа — по-русски, как и прочие строки
      этого слоя (решение форка про 4B в контуре).
- [ ] **Шаг 4. Зелёный:** весь `cargo test --lib file_search`.
- [ ] **Шаг 5. Переписать `src-tauri/Cargo.toml:80`.** Там стоит «file search runs
      glossa IN this process — no second binary, no port». Первая треть этой
      поставкой перестаёт быть правдой, две другие остаются. Новая строка
      называет рабочий режим того же бинаря и сохраняет «без порта».
      ⚠ Иначе комментарий останется утверждать то, чего код уже не делает.
- [ ] **Шаг 6. `cargo check` в `src-tauri`, затем коммит.**

---

## Приёмка плана

После седьмой задачи — приёмка спеки целиком, прежде всего её пункт 0:
во время полного прохода по корпусу на несколько ГБ `render_html` обязан
укладываться в 4 секунды, и замер гоняется **с пониженным и с обычным**
приоритетом рабочего. Разница между двумя замерами и есть доказательство,
что понижение работает.
