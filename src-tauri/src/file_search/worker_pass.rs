/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

//! Fork-owned (metalmon / Volt). The worker's half that actually touches glossa.
//!
//! Kept apart from the loop so the loop can be tested with a pipe and nothing else,
//! and so the two jobs glossa distinguishes are expressed once, here, rather than
//! decided at each call site.

use std::path::PathBuf;
use std::time::{Duration, SystemTime};

use glossa::index::freshen::{Freshener, Outcome};
use glossa::root::Root;

use super::worker_main::{PassRunner, Reporter};
use super::worker_wire::{PassKind, PassSummary, Response, WireRoot};

/// How long to wait for a peer's index lock. Matches what the engine used.
const LOCK_WAIT: Duration = Duration::from_secs(15);

/// Runs glossa's passes on behalf of the loop.
pub struct GlossaRunner {
    state_base: PathBuf,
    roots: Vec<Root>,
    /// Очередь glossa — ОДНА на процесс, и в этом вся суть.
    ///
    /// ⚠⚠ Строится ЛЕНИВО, на первом приходе корней, и это не оптимизация.
    /// `Worker::spawn` берёт корни при построении, а проход по ПУСТОМУ набору
    /// читает каждый документ как «departed label» и удаляет его. Охраны
    /// `roots.is_empty()` в их пути прохода нет, они это подтвердили. Рабочий же
    /// получает корни отдельным запросом, уже после запуска.
    ///
    /// ⚠ `spawn`, а не `inline`: «a real worker thread, for a host that outlives
    /// one command» — наш рабочий именно такой. Очередь сериализует всё, что
    /// трогает индекс в этом процессе, так что двух захватчиков замка не бывает.
    queue: Option<std::sync::Arc<glossa::index::worker::Worker>>,
    /// Их служба свежести: расписание, доля нагрузки и цикл — всё их.
    ///
    /// ⚠⚠ Своего обслуживания у нас больше нет. Мы писали его 26.12 только потому,
    /// что их служба тогда была недостижима: корни у неё были зашиты без сеттера, а
    /// остановка не отменяла идущую работу. 0.5.15 сняла обе причины
    /// (`Freshness::set_roots`, `Worker::stop` с отменой прохода), и держать своё
    /// стало незачем — `interval_for` мы брали ровно потому, что остальное взять
    /// было нельзя.
    ///
    /// ⚠ Приёмника хода ей НЕ даём, и это не упущение. Её проход идёт сам по себе,
    /// без запроса, а окно читает трубу только пока ждёт ответа на свой — запись
    /// хода в этот момент осталась бы без читателя. См. `Reporter::close`.
    service: Option<std::sync::Arc<glossa::index::freshness::Freshness>>,
    /// Вотчер файловой системы. ⚠⚠ ДЕРЖИТСЯ, а не бросается: по их словам,
    /// «dropping it unregisters every watch». Брошенный компилируется и молчит.
    ///
    /// ⭐ Зачем он вообще, хотя проход и так сходится: интервал службы выводится из
    /// СТОИМОСТИ прохода — `cost × 49` при доле 2 %, с потолком в час. На корпусе в
    /// тысячу документов это 40–60 минут, и ровно столько правка файла «на месте»
    /// ждала бы следующего прохода. Заказчик это и заметил. Их формулировка точна:
    /// «correctness is the pass's job; the watcher buys latency».
    ///
    /// ⚠ Событие прохода НЕ запускает: оно лишь подтягивает ближайший, и не раньше
    /// порога, который держит долю нагрузки в пределах 25 % при любой частоте правок.
    watcher: Option<glossa::index::watch::RootWatcher>,
    /// ⚠ Long-lived on purpose: glossa's window lives in the instance (`last_ms`),
    /// so a freshener built per call has no window and every query would re-walk the
    /// tree. Rebuilt only when the root set changes, because `roots` is a field with
    /// no setter.
    serving: Option<Freshener>,
}

/// Сколько ждём замок ради ОДНОГО документа. Число не наше: столько ждёт
/// инструмент `index` самой glossa на том же месте (`mcp`, инструмент `index`).
const ONE_FILE_LOCK_WAIT: std::time::Duration = std::time::Duration::from_secs(3);

impl Drop for GlossaRunner {
    /// Остановить обслуживание прежде, чем процесс уйдёт.
    ///
    /// ⚠⚠ Брошенный проход держит `index.lock` и молча ломает следующий запуск —
    /// ради этого здесь всё и написано. С 0.5.15 `Worker::stop` отменяет ИДУЩИЙ
    /// проход на его же чекпойнтах (пакетные работы дорабатывают: у них чекпойнтов
    /// нет, и защищены они отсутствием параметра, а не меткой).
    ///
    /// ⚠ Без `join`, намеренно. Присоединяться не к чему: поток службы либо спит
    /// между проходами и не держит ничего, либо сидит в проходе, который мы только
    /// что отменили. А хозяин даёт нам на уход 400 мс и потом убивает — join,
    /// который в них не уложится, не спасёт, зато может их и съесть.
    fn drop(&mut self) {
        if let Some(service) = self.service.as_ref() {
            service
                .stop_flag()
                .store(true, std::sync::atomic::Ordering::Relaxed);
        }
        if let Some(queue) = self.queue.as_ref() {
            queue.stop();
        }
    }
}

impl GlossaRunner {
    pub fn new(state_base: PathBuf) -> Self {
        Self {
            state_base,
            roots: Vec::new(),
            queue: None,
            service: None,
            watcher: None,
            serving: None,
        }
    }

    /// Put glossa's type whitelist beside the index if it is not there.
    ///
    /// Per root, because `seed_if_absent` steps aside for a root carrying its own
    /// `.ignore` and never overwrites one — both rules are glossa's.
    fn seed_roots(&self) {
        if let Err(why) = std::fs::create_dir_all(&self.state_base) {
            tracing::warn!(target: "volt_file_search", why = %why, "state directory could not be created");
        }
        for root in &self.roots {
            glossa::default_ignore::seed_if_absent(&root.path, &self.state_base);
        }
    }

    /// Долгоживущий свежильщик выдачи — ОКНО живёт в нём.
    ///
    /// ⚠⚠ Именно поэтому проход выдачи не подаётся в очередь напрямую. Окно
    /// `min_rescan` есть только у `Freshener::due_now` (`freshen::Freshener::due_now`), а
    /// `Worker::submit` его не имеет: `run_pass` всегда обходит все корни, снимая
    /// времена правки каталогов. Голая подача означала бы, что КАЖДЫЙ поиск платит
    /// полный stat-обход шары.
    ///
    /// ⭐ Но свежильщик отдаёт работу ОЧЕРЕДИ (`with_worker`): окно проверяется до
    /// подачи, а трогает индекс одна и та же очередь, что и всё остальное.
    fn serving(&mut self) -> &Freshener {
        let roots = self.roots.clone();
        let state_base = self.state_base.clone();
        let queue = self.queue.clone();
        self.serving.get_or_insert_with(|| {
            let freshener = Freshener::new(roots, &state_base).with_lock_timeout(LOCK_WAIT);
            match queue {
                Some(queue) => freshener.with_worker(queue),
                None => freshener,
            }
        })
    }

    /// Исход работы, отданной очереди, в тех же терминах, что у прохода без неё.
    ///
    /// ⚠ `wait_for_completion`, а не `wait(срок)`: у первого срока нет вовсе, и
    /// только поэтому `Done::TimedOut` до нас не доходит. Он значит «перестал ждать
    /// ВЫЗЫВАЮЩИЙ», а работа при этом продолжается и допишет результат — сам автор
    /// зовёт это «a timeout ends the WAIT, not the WORK». Сложить его с `Contended`
    /// («ничего не прошло») было бы враньём противоположного знака, поэтому он
    /// отображается в отмену, как и у них.
    fn outcome_of(ticket: glossa::index::worker::Ticket) -> Outcome {
        use glossa::index::worker::Done;
        match ticket.wait_for_completion() {
            Done::Passed(stats) => Outcome::Ran(stats),
            Done::Contended => Outcome::Contended,
            Done::Cancelled | Done::TimedOut => Outcome::Cancelled,
            Done::Failed(why) => Outcome::Failed(why),
            // Работа прошла, но статистики у неё нет: для нас это проход, не
            // сдвинувший ничего.
            Done::Ran(_) => Outcome::Ran(glossa::index::store::IndexStats::default()),
        }
    }

    /// Корни, которые не открываются вовсе, — вопрос, на который обход ответить не
    /// может: он отдаёт по такому корню ноль файлов и ни одной ошибки.
    ///
    /// ⚠ НЕ зовётся с пути выдачи, и только с него. `read_dir` по мёртвой сетевой
    /// шаре висит до таймаута SMB, то есть десятки секунд, а выдача — это ожидающий
    /// вызов инструмента с тремя секундами на всё.
    ///
    /// ⚠⚠ Зовут двое: сбор — заодно, по дороге; `PassKind::Roots` — только за этим,
    /// без прохода вовсе. Первая редакция цепляла проверку к `!budgeted`, и из-за
    /// этого шара, отвалившаяся при ОТКРЫТОМ приложении, не замечалась вовсе:
    /// небюджетный проход заводят сдвиг поколения или перезапуск, которых может не
    /// быть часами. Решает `PassKind`, и склеить эти два факта он больше не даёт.
    fn unreachable_roots(&self) -> Vec<(String, String)> {
        glossa::root::unreadable_roots(&self.roots)
            .into_iter()
            .map(|(label, path, why)| {
                tracing::warn!(target: "volt_file_search", label = %label, path = %path.display(), why = %why, "root could not be opened");
                (label, why.to_string())
            })
            .collect()
    }

    /// Куда служба кладёт свой ход, чтобы его увидело окно.
    ///
    /// ⚠⚠ ФАЙЛ, а не труба, и это ядро решения. Приёмник, привязанный к запросу,
    /// писать не может: у прохода службы запроса нет, трубу между запросами никто не
    /// читает, и рабочий встал бы на записи, держа `index.lock`. Файл не ждёт
    /// читателя. Запрет из §5 замысла («службе приёмник не даём») был про ТРУБУ и
    /// остаётся в силе.
    fn service_pass_file(state_base: &PathBuf) -> PathBuf {
        state_base.join(".glossa").join("volt-service-pass.json")
    }

    /// Приёмник хода службы: пишет строку в файл, не чаще раза в полсекунды.
    ///
    /// ⚠⚠ Пишем ТОЛЬКО на `Indexing`, и это не экономия. Обход каталогов тикает по
    /// каталогу и у безработного прохода отрабатывает за сотню миллисекунд — рейка
    /// моргала бы при каждом проходе, которых теперь десятки в час. `Indexing` же
    /// случается ровно тогда, когда есть что индексировать, и только у него есть
    /// честный знаменатель. То же правило, по которому рейка рисует меру.
    ///
    /// ⚠ Отказ записи проглатывается: ход — не событие. Рабочий из-за него не должен
    /// ни падать, ни задерживать проход, который держит замок.
    fn service_progress_sink(state_base: PathBuf) -> glossa::index::progress::Sink {
        let last = std::sync::Arc::new(std::sync::Mutex::new(None::<std::time::Instant>));
        std::sync::Arc::new(move |p: glossa::index::progress::Progress| {
            if !matches!(p.phase, glossa::index::progress::Phase::Indexing) {
                return;
            }
            {
                let mut last = last.lock().unwrap_or_else(|e| e.into_inner());
                let now = std::time::Instant::now();
                if last.is_some_and(|was| now.duration_since(was) < Duration::from_millis(500)) {
                    return;
                }
                *last = Some(now);
            }
            let at_ms = SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|since| since.as_millis())
                .unwrap_or(0);
            let total = p.total.map(|t| t.to_string()).unwrap_or_else(|| String::from("null"));
            let line = format!(r#"{{"at_ms":{at_ms},"done":{},"total":{total}}}"#, p.done);
            let _ = std::fs::write(Self::service_pass_file(&state_base), line);
        })
    }

    /// Поднять вотчер и СКАЗАТЬ по каждой папке, следится ли она.
    ///
    /// ⚠⚠ Отчёт пишется в журнал, а не выводится: «эта папка не следится» — не беда,
    /// а устройство. Сетевые шары не следятся НАМЕРЕННО: уведомления по SMB и NFS
    /// доставляются ненадёжно, а частичная доставка хуже полного отсутствия, потому
    /// что выглядит работающей. Такие папки держит расписание, которое сходится само.
    ///
    /// ⚠ На Windows это покрывает и то написание шары, которое шарой не выглядит:
    /// подключённый сетевой диск (`Z:`) отвечает `DRIVE_REMOTE` и считается сетевым
    /// наравне с `\\server\share`. Решает это их `fs_detect`, до того как `notify`
    /// вообще спросят, — своей догадки тут быть не должно.
    ///
    /// ⚠ `warn` только для ЛОКАЛЬНОЙ папки, которой не хватило наблюдения: это
    /// единственный отказ, у которого есть лекарство (на Linux — `max_user_watches`).
    fn start_watching(
        roots: &[Root],
        state_base: &PathBuf,
        flag: glossa::index::freshness::EventFlag,
    ) -> glossa::index::watch::RootWatcher {
        let (watcher, reports) =
            glossa::index::watch::start(roots, state_base, flag, &glossa::fs_detect::SysFsDetector);
        for report in &reports {
            if report.watched {
                tracing::info!(target: "volt_file_search", root = %report.label, kind = ?report.kind, "folder is watched");
            } else if matches!(report.kind, glossa::fs_detect::FsKind::Local) {
                tracing::warn!(
                    target: "volt_file_search",
                    root = %report.label,
                    why = report.reason.as_deref().unwrap_or("unknown"),
                    "a LOCAL folder could not be watched; it keeps the scheduled pass"
                );
            } else {
                tracing::info!(
                    target: "volt_file_search",
                    root = %report.label,
                    kind = ?report.kind,
                    "folder is not watched by design; it keeps the scheduled pass"
                );
            }
        }
        watcher
    }

    /// Чем ответить на отказ пересборки: отклонением или поломкой.
    ///
    /// ⭐ Недоступная папка разбирается ТИПОМ, а не разбором текста, и это тот
    /// случай, молчать о котором хуже всего: отказ случается ровно при пересборке по
    /// отставшей схеме (`force: false`, то есть `wipe_in_prospect` зависит только от
    /// версии схемы), а пока схема отстала, выдача читает старые байты по новым
    /// правилам разбора.
    ///
    /// ⚠ Ищется ПО ЦЕПИ, а не только в верхнем слое: сегодня glossa отдаёт его
    /// голым, но один `.context()` у них по дороге — и поиск в верхнем слое начал бы
    /// молча отвечать «поломка». Отдельной функцией ровно затем, чтобы разбор можно
    /// было проверить, не подстраивая отставшую схему и мёртвую шару.
    fn sweep_refusal(why: &anyhow::Error) -> Response {
        let declined = why
            .chain()
            .find_map(|cause| cause.downcast_ref::<glossa::index::store::RebuildDeclined>());
        match declined {
            Some(declined) => {
                tracing::warn!(
                    target: "volt_file_search",
                    unreachable = declined.unreadable.join(", "),
                    total = declined.total,
                    "rebuild declined while roots are unreadable"
                );
                Response::Declined {
                    // ⚠ У них это поле зовётся `unreadable`, а у нас «недоступные»:
                    // словарь наш — «не прочиталось» мы держим для ФАЙЛОВ, а папка
                    // целиком не открывается. Перевод здесь, один раз.
                    unreachable: declined.unreadable.clone(),
                    total: declined.total,
                }
            }
            None => {
                tracing::error!(target: "volt_file_search", why = %why, "sweep FAILED");
                Response::Failed(why.to_string())
            }
        }
    }

    /// Приёмник хода для одного запроса: он пишет в трубу под его идентификатором
    /// и гаснет вместе с ним (`Reporter::close`).
    ///
    /// ⚠⚠ Доля считается ТОЛЬКО по `Indexing`, и обход её не показывает, хотя тики у
    /// него есть. `Scanning` на 10 из 10 — это 100 %, а следующая за ней `Indexing`
    /// на 1 из 100 — 1 %: рейка, которая пятится, врёт хуже пунктира. Поэтому фазам
    /// без честной доли знаменатель обнуляется ЗДЕСЬ, один раз на обе работы, а не
    /// повторяется правилом в окне и в интерфейсе — повторённое правило расходится.
    ///
    /// ⚠ Замыкание обязано быть `'static` (их `Sink` — это
    /// `Arc<dyn Fn(Progress) + Send + Sync>`), поэтому докладчик клонируется внутрь,
    /// а не одалживается.
    fn sink_of(report: &Reporter) -> glossa::index::progress::Sink {
        let reporting = report.clone();
        std::sync::Arc::new(move |p: glossa::index::progress::Progress| {
            let total = matches!(p.phase, glossa::index::progress::Phase::Indexing)
                .then_some(p.total)
                .flatten();
            reporting.tick(p.done, total);
        })
    }

    fn report(outcome: Outcome, started: SystemTime, budgeted: bool, unreachable: Option<Vec<(String, String)>>) -> Response {
        let elapsed_ms = started.elapsed().map(|d| d.as_millis()).unwrap_or_default();
        match outcome {
            Outcome::Ran(stats) => {
                tracing::info!(
                    target: "volt_file_search",
                    elapsed_ms,
                    budgeted,
                    added = stats.added,
                    removed = stats.removed,
                    unchanged = stats.unchanged,
                    unreadable = stats.errors.len(),
                    transient_failures = stats.transient_failures,
                    permanent_skips = stats.permanent_skips,
                    empty_mount_holds = stats.empty_mount_holds,
                    "pass finished"
                );
                // ⚠⚠ Коснулся ли проход вообще ХОТЬ ОДНОГО файла. По быстрому пути
                // дирсига он сравнивает подписи каталогов и уходит, не открыв ни
                // одного документа, — и тогда все три счётчика нули.
                let looked_at_files = stats.added + stats.removed + stats.unchanged > 0;
                Response::Done(PassSummary {
                    documents: stats.added + stats.unchanged,
                    // ⚠ NOT "the pass succeeded": glossa answers the same zeros for
                    // "already fresh" and "a peer held the lock". Usable to decide
                    // "there is more to do", never to record "the index is current".
                    did_work: stats.added + stats.removed > 0,
                    // ⚠⚠ `None` — «не собирали», и для прохода, не тронувшего ни
                    // одного файла, это единственный честный ответ: его пустой список
                    // ошибок — не утверждение о корпусе. Раньше сюда безусловно шло
                    // `Some(stats.errors)`, и ЛЮБОЙ безработный проход затирал список,
                    // собранный настоящим. А безработных теперь большинство: каждый
                    // поиск гонит проход свежести, и почти всякий раз менять нечего.
                    // Человек видел «всё прочиталось» через минуту после того, как ему
                    // назвали битый файл.
                    //
                    // ⭐ Тот же инвариант, что у сверки, и в третий раз в этой работе:
                    // различие «не знаю» и «знаю, что пусто» несёт ТИП, а не
                    // договорённость с читающим.
                    unreadable: looked_at_files.then(|| stats.errors.clone()),
                    unreachable,
                })
            }
            // ⚠⚠ On the SERVING path this is normal, not a failure: the window had
            // simply not elapsed. The engine used to `bail!` here, which was right for
            // a one-shot pass after a folder change and wrong for a query — the spec
            // says so, and this is where the two part ways.
            Outcome::Skipped => {
                // ⚠ `info`, not `debug`: the installed filter admits `info`, so a skipped pass
                // logged at `debug` left no trace at all — and "nothing happened and nothing
                // said so" is the exact shape this log exists to make impossible.
                tracing::info!(target: "volt_file_search", elapsed_ms, budgeted, "pass skipped by the window");
                Response::Busy
            }
            Outcome::Contended => {
                tracing::info!(target: "volt_file_search", elapsed_ms, budgeted, "a peer held the index lock");
                Response::Contended
            }
            // ⚠⚠ Состояния, которого в нашей сборке нет вовсе. Отмена доезжает до
            // их `Outcome` ровно от `Done::Cancelled`, то есть от остановки их
            // рабочего (`worker.rs::stop` заполняет отменой каждый ждущий слот), —
            // а рабочего мы этому `Freshener` не передаём и флага отмены не ставим.
            // ⚠ Их `Done::TimedOut` сюда НЕ ведёт, хотя одна их ветвь отображает и
            // его в отмену: `Freshness` ждёт через `wait_for_completion`, у
            // которого срока нет вообще, а `TimedOut` возвращает только `wait(within)`
            // на пути чтения. И значит он не «истекло ожидание чужого замка», как
            // можно прочитать по имени: работа при нём продолжается и допишет
            // результат — сам автор зовёт это «a timeout ends the WAIT, not the WORK».
            //
            // Ответа в протоколе у отмены поэтому нет, и выдумывать его нельзя:
            // `Busy` сказал бы «ничего не было должно», `Contended` — «индексирует
            // сосед», а здесь не записано НИЧЕГО и индекс может быть позади. Обе
            // формы соврали бы. Приедет — значит проход остановили, не спросив нас,
            // и это неисправность, а не чистое завершение: тревогу «проходы падают»
            // чистая остановка поднимать не имеет права, а эта обязана, потому что
            // её никто не заказывал. Когда рабочего мы им передадим, `Cancelled`
            // станет означать ровно «рабочий выключается» — вот тогда отказ здесь
            // меняется на тишину, и не раньше.
            Outcome::Cancelled => {
                tracing::error!(target: "volt_file_search", elapsed_ms, budgeted, "pass reported cancelled; nobody asked it to stop");
                Response::Failed(String::from("the pass stopped without being asked"))
            }
            Outcome::Failed(why) => {
                tracing::warn!(target: "volt_file_search", elapsed_ms, budgeted, why = %why, "pass failed");
                Response::Failed(why.to_string())
            }
        }
    }
}

impl PassRunner for GlossaRunner {
    fn set_roots(&mut self, roots: Vec<WireRoot>) -> Result<(), String> {
        let wanted: Vec<Root> = roots
            .into_iter()
            .map(|root| Root {
                label: root.label,
                path: PathBuf::from(root.path),
            })
            .collect();
        // ⚠⚠ Судим НАБОР их же функцией, а не каждую метку своей. `unusable_labels`
        // ловит четыре вещи, и две из них правилом на одну метку не поймать вовсе:
        // две папки под ОДНОЙ меткой (пишут одни ключи, выигрывает обошедшая
        // последней) и пустую метку рядом с именованной (ключ без префикса
        // неотличим от ключа, чья метка больше не разрешается). Первую из них у нас
        // нашла проверка безопасности — и нашла ПОСЛЕ отправки, потому что я
        // рассуждал про починку одной записи вместо операции над множеством.
        //
        // ⚠ Отказываем НАБОРОМ, не отбрасывая негодные: так же поступает их
        // `set_roots`, и прежний набор остаётся живым. Выбросить одну папку из пяти
        // значило бы искать по четырём, не сказав об этом.
        let unusable = glossa::root::unusable_labels(&wanted);
        if !unusable.is_empty() {
            let named = unusable
                .iter()
                .map(|(label, why)| format!("«{label}» {why}"))
                .collect::<Vec<_>>()
                .join("; ");
            tracing::error!(target: "volt_file_search", unusable = %named, "набор корней отвергнут");
            return Err(format!("набор папок не принят: {named}"));
        }
        self.roots = wanted;
        // ⚠ Первый набор СТРОИТ очередь, дальнейшие её только обновляют: пересборка
        // потеряла бы и очередь, и окно, и ничего взамен не дала бы.
        match self.service.as_ref() {
            // ⚠ ОДИН вызов, не два: их `Freshness::set_roots` сам пробрасывает набор
            // в очередь (`freshen::Freshness::set_roots`). Второй был бы лишней работой и лишним
            // местом, где можно рассинхронизировать два объекта.
            Some(service) => {
                if let Err(why) = service.set_roots(self.roots.clone()) {
                    tracing::error!(target: "volt_file_search", why = %why, "служба не приняла набор корней");
                    return Err(format!("набор папок не принят: {why}"));
                }
                // Подтянуть ближайший проход вместо ожидания интервала. ⚠ Не мгновенно:
                // действует не раньше `event_floor`.
                service.event_flag().raise();
                // ⚠⚠ Вотчер ПЕРЕСОЗДА�ётся: он зарегистрирован на прежние папки, и без
                // этого новая папка осталась бы без наблюдения, а убранная — под ним.
                // Прежний снимается тем, что его роняет присваивание.
                let flag = service.event_flag();
                self.watcher = Some(Self::start_watching(&self.roots, &self.state_base, flag));
            }
            None => {
                let queue = std::sync::Arc::new(glossa::index::worker::Worker::spawn(
                    self.roots.clone(),
                    self.state_base.clone(),
                ));
                // ⚠⚠ Крючок завершения гасит ход СРАЗУ, не дожидаясь, пока отметка
                // времени состарится. Он без аргументов (`Arc<dyn Fn()>`) и говорит
                // ровно одно — «что-то записалось», — но этого и довольно: признак
                // «идёт» снимается, а что именно сделано, окно узнаёт из манифеста.
                let finished = Self::service_pass_file(&self.state_base);
                queue.on_committed(std::sync::Arc::new(move || {
                    let _ = std::fs::remove_file(&finished);
                }));
                let service = std::sync::Arc::new(
                    glossa::index::freshness::Freshness::new(self.roots.clone(), &self.state_base)
                        // ⭐ Их умолчание, не наше число: ручка и появилась для
                        // встраивателя, который счёл проход навязчивым, — то есть для нас.
                        .with_duty_pct(glossa::index::freshness::DEFAULT_DUTY_PCT)
                        .with_worker(std::sync::Arc::clone(&queue))
                        .with_progress(Self::service_progress_sink(self.state_base.clone())),
                );
                let looping = std::sync::Arc::clone(&service);
                std::thread::spawn(move || {
                    let stop = looping.stop_flag();
                    looping.run(&stop);
                });
                self.watcher = Some(Self::start_watching(
                    &self.roots,
                    &self.state_base,
                    service.event_flag(),
                ));
                self.queue = Some(queue);
                self.service = Some(service);
            }
        }
        // ⚠⚠ The whitelist glossa's own `kb` seeds and the library path does not.
        // Without it `*` drops nothing and an installer sitting in the corpus is read
        // as text. Per root, because `seed_if_absent` steps aside for a root carrying
        // its own `.ignore` and never overwrites one — both rules are glossa's.
        self.seed_roots();
        // The window belongs to the old root set; a new one needs its own instance.
        self.serving = None;
        Ok(())
    }

    fn freshen(&mut self, kind: PassKind, report: &Reporter) -> Response {
        let budgeted = kind.budgeted();
        if self.roots.is_empty() {
            return Response::Failed(String::from("no roots set"));
        }
        // ⚠⚠ Раньше здесь шёл обслуживающий проход, и корни проверялись заодно с ним.
        // Проходы теперь ведёт их служба, а этот вопрос остался нашим — и он сам по
        // себе: ни обхода, ни замка, ни работы в очереди. Поэтому ответ собирается
        // ДО всего прочего и минует `report` — у работы, которой нет, нет ни
        // длительности, ни бюджета, и писать о ней в журнал нечего.
        if kind == PassKind::Roots {
            return Response::Done(PassSummary {
                documents: 0,
                did_work: false,
                unreadable: None,
                unreachable: Some(self.unreachable_roots()),
            });
        }
        // ⚠⚠ Seeded before EVERY pass, not only when the roots change. `seed_if_absent`
        // is an existence check, so this costs nothing when the file is there — and it
        // is the only placement that makes "no pass runs without the whitelist" true.
        // The host caches the root set to keep the freshener alive, so `set_roots` can
        // go a whole session without being called; delete the corpus in between and the
        // ignore file goes with it. That is this defect in its third costume: first it
        // was never seeded at all, then the reader could seed it from an older list,
        // now the seeding could simply stop happening. The invariant belongs here.
        self.seed_roots();
        let started = SystemTime::now();
        tracing::info!(
            target: "volt_file_search",
            roots = self.roots.len(),
            budgeted,
            "pass started"
        );
        // ⚠ До прохода, а не после: папка, которая не открылась, не оставит после
        // себя ни одной ошибки, по которой её можно было бы узнать задним числом.
        //
        // ⚠⚠ Спрашивается у ВИДА работы, а не у `!budgeted`. Раньше стояло
        // второе, и из-за этого шара, отвалившаяся при открытом приложении,
        // не замечалась вовсе: небюджетный проход заводят сдвиг поколения или
        // перезапуск, а их может не быть часами.
        let unreachable = kind.checks_roots().then(|| self.unreachable_roots());
        let outcome = if budgeted {
            self.serving().freshen(None)
        } else {
            // ⭐ Первый сбор идёт В ОЧЕРЕДЬ небюджетным проходом, и это стало
            // возможно только в 0.5.15: `Job::Pass { budget }` появился там же, где
            // починили зашитый бюджет — «`until_converged()` was honoured on the
            // no-worker branch and silently discarded on the worker one».
            //
            // ⚠ Без окна намеренно: папку только что добавили, и пропустить проход
            // «окно не истекло» значило бы заставить человека ждать следующего.
            match self.queue.as_ref() {
                Some(queue) => {
                    // ⭐ Ход первого сбора — ради этого приёмник и проведён сюда. Самая
                    // долгая работа из всех рисовала пунктир, пока куда более короткая
                    // сверка рисовала меру.
                    //
                    // ⚠⚠ Ставится на ОЧЕРЕДЬ, а не на работу: иначе никак — `submit`
                    // приёмника не принимает, его читает сам `run_pass`. Значит он
                    // переживёт этот запрос и достанется проходу их службы, у которого
                    // запроса нет. Это безопасно ровно одним: докладчик гаснет вместе
                    // со своим запросом, и протёкший приёмник становится пустышкой.
                    // Снять его здесь было бы нельзя — своего приёмника у них нет, а
                    // `None` стёр бы и тот, что поставит следующий запрос.
                    queue.with_progress(Self::sink_of(report));
                    Self::outcome_of(queue.submit(
                    glossa::index::worker::Job::Pass {
                        budget: glossa::index::store::DiscoveryBudget::Unbounded,
                    },
                        glossa::index::worker::Priority::Scheduled,
                    ))
                }
                None => return Response::Failed(String::from("no roots set")),
            }
        };
        Self::report(outcome, started, budgeted, unreachable)
    }

    /// Сверка по СОДЕРЖИМОМУ — единственное, что видит правку файла «на месте».
    ///
    /// ⚠⚠ Гард берётся ЗДЕСЬ, а зовётся `_locked`-вариант — так же, как делает сама
    /// glossa в `lazy_reindex_if_changed` (`mcp::lazy_reindex_if_changed`). Публичный `index_dir_at`
    /// берёт замок сам и при занятом возвращает НУЛИ (`store::index_dir_at`) — успех,
    /// неотличимый от «ничего не менялось», и ровно тот дефект, который glossa чинит у
    /// себя в своём инструменте. Держа гард, мы отвечаем `Contended` честно.
    fn reindex(&mut self, path: Option<String>, report: &Reporter) -> Response {
        // Ни один проход не идёт без белого списка — тот же инвариант, что и в `freshen`.
        self.seed_roots();
        let started = SystemTime::now();
        let roots = self.roots.clone();
        match path {
            None => {
                tracing::info!(target: "volt_file_search", roots = roots.len(), "sweep started");
                let Some(_guard) = glossa::index::lock::try_index_lock(&self.state_base) else {
                    return Response::Contended;
                };
                let sink = Self::sink_of(report);
                match glossa::index::store::index_dir_at_locked_with_progress(&roots, &self.state_base, false, Some(&sink)) {
                    Ok(stats) => {
                        tracing::info!(
                            target: "volt_file_search",
                            elapsed_ms = started.elapsed().map(|d| d.as_millis()).unwrap_or(0),
                            added = stats.added,
                            removed = stats.removed,
                            unchanged = stats.unchanged,
                            "sweep finished"
                        );
                        Response::Done(PassSummary {
                            documents: stats.unchanged + stats.added,
                            did_work: stats.added + stats.removed > 0,
                            // ⚠⚠ `None` — «не собирали», и затереть собранное обычным
                            // проходом этот ответ больше не может. Раньше здесь стоял
                            // `stats.errors`, а читать пустоту как «не знаю»
                            // обязывался комментарием вызывающий — и не читал: человек
                            // после сверки видел «всё прочиталось». Различие переехало
                            // в тип, потому что инвариант, прицепленный к читающему,
                            // в этой работе не удержался уже трижды.
                            //
                            // ⚠ Тот же комментарий утверждал, что сверка ошибок не
                            // собирает вовсе. Это неверно: собирает (`store::index_dir_at_locked`).
                            // Верно другое, и этого достаточно — её список покрывает
                            // только файлы, которых она КОСНУЛАСЬ, а инкрементальная
                            // сверка не трогает неизменившееся. Списком по корпусу он
                            // не является и подменять им хранимый нельзя.
                            //
                            // ⚠ ОТКРЫТО: ровно та же оговорка верна и для обычного
                            // прохода — он тоже отчитывается о том, чего коснулся.
                            // Значит хранимый список стоило бы не замещать, а сливать,
                            // но тогда запись о починенном файле не уходит никогда.
                            // Решать это здесь не с чем: нужен замер на корпусе с
                            // заведомо битым файлом.
                            unreadable: None,
                            // Корни сверка не проверяет.
                            unreachable: None,
                        })
                    }
                    Err(why) => Self::sweep_refusal(&why),
                }
            }
            Some(wanted) => self.reindex_one(&roots, &wanted),
        }
    }

}

impl GlossaRunner {
    /// Один документ. Ожидание замка ограничено тремя секундами — столько же, сколько
    /// ждёт собственный инструмент glossa на том же месте (`mcp`, инструмент `index`).
    fn reindex_one(&mut self, roots: &[glossa::root::Root], wanted: &str) -> Response {
        let index = match glossa::index::store::DocIndex::open_or_create_at(roots, &self.state_base) {
            Ok(index) => index,
            Err(why) => return Response::Failed(why.to_string()),
        };
        let Some(key) = index.canonical_document_path(wanted) else {
            return Response::Failed(format!("не документ базы: {wanted}"));
        };
        let deadline = std::time::Instant::now() + ONE_FILE_LOCK_WAIT;
        loop {
            if let Some(_guard) = glossa::index::lock::try_index_lock(&self.state_base) {
                return match glossa::index::store::index_one_file_locked_at(roots, &self.state_base, &key) {
                    Ok(_) => {
                        tracing::info!(target: "volt_file_search", document = %key, "one document reindexed");
                        Response::Done(PassSummary {
                            documents: 1,
                            did_work: true,
                            // Один документ ничего не знает ни про остальные файлы,
                            // ни про корни.
                            unreadable: None,
                            unreachable: None,
                        })
                    }
                    Err(why) => Response::Failed(why.to_string()),
                };
            }
            if std::time::Instant::now() >= deadline {
                return Response::Contended;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;
    use crate::file_search::worker_main::PassRunner;
    use crate::file_search::worker_wire::{Response, WireRoot};

    fn corpus(files: usize) -> tempfile::TempDir {
        let dir = tempfile::tempdir().expect("temp corpus");
        for n in 0..files {
            fs::write(dir.path().join(format!("заметка-{n}.md")), "# Заголовок\n\nТекст.\n").expect("write");
        }
        dir
    }

    fn roots_of(dir: &tempfile::TempDir) -> Vec<WireRoot> {
        vec![WireRoot {
            label: String::from("корпус"),
            path: dir.path().to_string_lossy().into_owned(),
        }]
    }

    /*
     * ⚠⚠ Эти два случая правилом на ОДНУ метку не поймать: они про НАБОР. Первый —
     * две папки под одной меткой — у нас нашла проверка безопасности, и нашла после
     * отправки, потому что я рассуждал про починку одной записи, а не про операцию
     * над множеством. Теперь набор судит их же `unusable_labels`, и у отказа есть
     * ответ в проводе.
     */
    #[test]
    fn two_roots_under_one_label_are_refused_as_a_set() {
        // Две папки под одной меткой пишут ОДНИ ключи: выигрывает обошедшая последней,
        // а документы другой молча заменяются.
        let state = tempfile::tempdir().expect("state");
        let one = tempfile::tempdir().expect("one");
        let two = tempfile::tempdir().expect("two");
        let mut runner = GlossaRunner::new(state.path().to_path_buf());

        let outcome = runner.set_roots(vec![
            WireRoot {
                label: String::from("Документы"),
                path: one.path().to_string_lossy().into_owned(),
            },
            WireRoot {
                label: String::from("Документы"),
                path: two.path().to_string_lossy().into_owned(),
            },
        ]);

        assert!(outcome.is_err(), "набор с одной меткой на двоих обязан быть отвергнут");
        assert!(runner.roots.is_empty(), "отвергнутый набор не должен был примениться");
    }

    #[test]
    fn a_label_that_is_not_one_segment_is_refused() {
        let state = tempfile::tempdir().expect("state");
        let dir = tempfile::tempdir().expect("dir");
        let mut runner = GlossaRunner::new(state.path().to_path_buf());

        let outcome = runner.set_roots(vec![WireRoot {
            label: String::from("team/docs"),
            path: dir.path().to_string_lossy().into_owned(),
        }]);

        assert!(outcome.is_err(), "вложенная метка не разрешается ни в один корень");
    }

    #[test]
    fn a_usable_set_is_taken() {
        // Обратная сторона: отказ обязан быть узким, иначе поиск просто перестанет
        // работать, и виноват будет сторож.
        let state = tempfile::tempdir().expect("state");
        let dir = corpus(1);
        let mut runner = GlossaRunner::new(state.path().to_path_buf());

        runner.set_roots(roots_of(&dir)).expect("годный набор принимается");

        assert_eq!(runner.roots.len(), 1);
    }

    #[test]
    fn the_worker_seeds_the_ignore_file() {
        // ⚠⚠ The seeding lives HERE and only here. It used to sit in `Engine::open`,
        // which the windowed process also calls — so the window could seed first, from
        // whatever list its build happened to carry. That is the same class of defect
        // that left `.ignore` unseeded for weeks: a step that belongs to one owner
        // placed where two callers can reach it.
        let dir = corpus(1);
        let state = tempfile::tempdir().expect("state");
        let mut runner = GlossaRunner::new(state.path().to_path_buf());
        runner.set_roots(roots_of(&dir)).expect("набор корней принят");
        assert!(
            state.path().join(".glossa").join("ignore").exists(),
            "the worker seeds before its first pass"
        );
    }

    #[test]
    fn opening_the_engine_does_not_seed() {
        let dir = corpus(1);
        let state = tempfile::tempdir().expect("state");
        let folders = vec![crate::file_search::config::FolderSpec {
            label: String::from("корпус"),
            name: String::from("корпус"),
            path: dir.path().to_path_buf(),
            enabled: true,
        }];
        crate::file_search::engine_impl::Engine::open(&folders, state.path()).expect("engine opens");
        assert!(
            !state.path().join(".glossa").join("ignore").exists(),
            "the reader must not seed: it would race the worker and could seed an older list"
        );
    }

    #[test]
    fn the_serving_freshener_outlives_one_call_and_dies_with_the_root_set() {
        // ⚠⚠ This replaces a test that asserted the second budgeted pass came back
        // `Busy`. That passed alone and failed in the full suite: glossa's window is
        // `min_rescan_ms` measured on the WALL CLOCK, so under load the two calls fell
        // more than two seconds apart and the second legitimately ran. A test whose
        // result depends on how busy the machine is proves nothing on the day it
        // matters — so what is pinned here is the property we actually own: the window
        // only works on a LIVING instance, so the serving freshener must survive a call
        // and must be dropped when the roots it was built around change.
        let dir = corpus(2);
        let state = tempfile::tempdir().expect("state");
        let mut runner = GlossaRunner::new(state.path().to_path_buf());
        runner.set_roots(roots_of(&dir)).expect("набор корней принят");
        assert!(runner.serving.is_none(), "nothing is built until a pass asks");
        let _ = runner.freshen(PassKind::Serving, &Reporter::discarding());
        assert!(runner.serving.is_some(), "the serving freshener is kept for the window");
        runner.set_roots(roots_of(&dir)).expect("набор корней принят");
        assert!(runner.serving.is_none(), "a new root set gets its own instance");
    }

    #[test]
    fn a_pass_reseeds_the_whitelist_after_the_corpus_is_deleted_under_it() {
        // ⚠⚠ Turning the last folder off deletes `.glossa`, taking the ignore file
        // with it. The host caches the root set to keep the freshener alive, so
        // `set_roots` may never be called again — and a pass with no whitelist reads
        // every file in the corpus as text. Seeding on each pass is what makes that
        // impossible rather than merely unlikely.
        let dir = corpus(1);
        let state = tempfile::tempdir().expect("state");
        let mut runner = GlossaRunner::new(state.path().to_path_buf());
        runner.set_roots(roots_of(&dir)).expect("набор корней принят");
        let ignore = state.path().join(".glossa").join("ignore");
        assert!(ignore.exists(), "seeded on the first root set");
        fs::remove_dir_all(state.path().join(".glossa")).expect("corpus deleted");
        let _ = runner.freshen(PassKind::Collecting, &Reporter::discarding());
        assert!(ignore.exists(), "a pass puts the whitelist back");
    }

    #[test]
    fn an_unbudgeted_pass_collects_the_whole_folder() {
        // The other job: nobody is waiting, so it runs to convergence instead of
        // handing the rest back after three seconds. A short budget here is what turns
        // a large folder into "indexing forever".
        let dir = corpus(3);
        let state = tempfile::tempdir().expect("state");
        let mut runner = GlossaRunner::new(state.path().to_path_buf());
        runner.set_roots(roots_of(&dir)).expect("набор корней принят");
        match runner.freshen(PassKind::Collecting, &Reporter::discarding()) {
            Response::Done(summary) => assert_eq!(summary.documents, 3),
            other => panic!("expected a finished pass, got {other:?}"),
        }
    }

    #[test]
    fn a_pass_that_touched_no_file_says_nothing_about_unreadable_ones() {
        // ⚠⚠ Пустой список ошибок у прохода, который НЕ ОТКРЫВАЛ файлов, — не
        // утверждение о корпусе. А такие проходы теперь большинство: каждый поиск
        // гонит проход свежести, тот уходит быстрым путём по подписи каталогов, и
        // раньше его `Some([])` затирал список, собранный настоящим проходом.
        // Человеку называли битый файл, а через минуту он видел «всё прочиталось».
        let nothing = glossa::index::store::IndexStats::default();

        let answer = GlossaRunner::report(Outcome::Ran(nothing), SystemTime::now(), true, None);

        match answer {
            Response::Done(summary) => assert!(
                summary.unreadable.is_none(),
                "проход, не тронувший файлов, обязан отвечать «не знаю»"
            ),
            other => panic!("ожидался готовый проход, пришло {other:?}"),
        }
    }

    #[test]
    fn a_pass_that_did_touch_files_reports_what_it_could_not_read() {
        // Обратная сторона: иначе список не появился бы никогда.
        let mut worked = glossa::index::store::IndexStats::default();
        worked.unchanged = 3;
        worked.errors = vec![(String::from("шара/битый.pdf"), String::from("InvalidData"))];

        let answer = GlossaRunner::report(Outcome::Ran(worked), SystemTime::now(), true, None);

        match answer {
            Response::Done(summary) => {
                let named = summary.unreadable.expect("проход смотрел файлы — обязан отчитаться");
                assert_eq!(named.len(), 1);
                assert_eq!(named[0].0, "шара/битый.pdf");
            }
            other => panic!("ожидался готовый проход, пришло {other:?}"),
        }
    }

    #[test]
    fn a_rebuild_declined_over_an_unreadable_folder_is_not_reported_as_a_breakage() {
        // ⚠⚠ «С индексом беда» и «подними шару» — разные дела для человека и разный
        // уровень в журнале. Отказ приезжает типом; проверяется РАЗБОР, потому что
        // подстраивать отставшую схему и мёртвую шару ради этого не нужно.
        let declined = anyhow::Error::new(glossa::index::store::RebuildDeclined {
            unreadable: vec![String::from("шара")],
            total: 3,
        });

        assert_eq!(
            GlossaRunner::sweep_refusal(&declined),
            Response::Declined {
                unreachable: vec![String::from("шара")],
                total: 3
            }
        );
    }

    #[test]
    fn a_refusal_found_under_a_context_layer_is_still_a_refusal() {
        // ⚠ Сегодня glossa отдаёт его голым. Один `.context()` у них по дороге — и
        // поиск в верхнем слое начал бы молча отвечать «поломка», а человек получил
        // бы абзац по-английски вместо имени папки.
        let wrapped = anyhow::Context::context(
            Err::<(), _>(anyhow::Error::new(glossa::index::store::RebuildDeclined {
                unreadable: vec![String::from("шара")],
                total: 1,
            })),
            "пересборка индекса",
        )
        .expect_err("это отказ");

        assert!(matches!(
            GlossaRunner::sweep_refusal(&wrapped),
            Response::Declined { .. }
        ));
    }

    #[test]
    fn any_other_failure_stays_a_failure() {
        let broken = anyhow::anyhow!("диск отвалился");
        assert!(matches!(
            GlossaRunner::sweep_refusal(&broken),
            Response::Failed(_)
        ));
    }

    #[test]
    fn the_watcher_sees_an_edit_that_moves_no_directory_entry() {
        // ⚠⚠ Ради этого он и заведён. Правка файла «на месте» не двигает ни одной
        // записи каталога, поэтому до вотчера она ждала СЛЕДУЮЩЕГО прохода службы, а
        // его интервал выводится из стоимости прохода: на тысяче документов это
        // 40–60 минут. Заказчик это и увидел на своём корпусе.
        //
        // ⚠ Не сон, а ожидание события со сроком: спящий тест зелен от быстрой машины.
        let dir = corpus(1);
        let state = tempfile::tempdir().expect("state");
        let roots = vec![Root {
            label: String::from("корпус"),
            path: dir.path().to_path_buf(),
        }];
        let flag = glossa::index::freshness::EventFlag::new();
        let _watcher = GlossaRunner::start_watching(&roots, &state.path().to_path_buf(), flag.clone());

        std::fs::write(dir.path().join("заметка-0.md"), "# Заголовок

Правка на месте.
").expect("edit");

        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        while !flag.is_raised() && std::time::Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(25));
        }
        assert!(flag.is_raised(), "вотчер не заметил правку за 10 с");
    }

    #[test]
    fn the_watcher_is_held_rather_than_dropped() {
        // ⚠⚠ Их слова: «dropping it unregisters every watch». Брошенный вотчер
        // компилируется, ничего не ломает и молча не работает — поэтому проверяется
        // не вызов, а ХРАНЕНИЕ.
        let dir = corpus(1);
        let state = tempfile::tempdir().expect("state");
        let mut runner = GlossaRunner::new(state.path().to_path_buf());

        runner
            .set_roots(vec![WireRoot {
                label: String::from("корпус"),
                path: dir.path().display().to_string(),
            }])
            .expect("набор принят");

        assert!(runner.watcher.is_some(), "вотчер обязан пережить вызов");
    }

    #[test]
    fn a_pass_without_roots_says_so_instead_of_pretending() {
        let state = tempfile::tempdir().expect("state");
        let mut runner = GlossaRunner::new(state.path().to_path_buf());
        assert!(matches!(runner.freshen(PassKind::Serving, &Reporter::discarding()), Response::Failed(_)));
    }

    /// Корень, которого нет, — то же для `read_dir`, что отвалившаяся шара.
    fn runner_over_a_missing_root() -> (tempfile::TempDir, GlossaRunner) {
        let state = tempfile::tempdir().expect("state");
        let mut runner = GlossaRunner::new(state.path().to_path_buf());
        runner
            .set_roots(vec![WireRoot {
                label: String::from("шара"),
                path: state.path().join("нет-такой-папки").display().to_string(),
            }])
            .expect("набор корней принят");
        (state, runner)
    }

    #[test]
    fn the_root_check_notices_a_root_that_has_gone_away() {
        // ⚠⚠ Ради этого вид работы и заведён. Проверка корней цеплялась к
        // `!budgeted`, то есть делалась только сбором, — а сбор заводят сдвиг
        // поколения или перезапуск. Шара, отвалившаяся при ОТКРЫТОМ приложении, не
        // замечалась поэтому вовсе. Теперь это отдельный вопрос, и прохода у него
        // нет: окно спрашивает его по своему кругу, а проходы ведёт их служба.
        let (_state, mut runner) = runner_over_a_missing_root();

        let unreachable = match runner.freshen(PassKind::Roots, &Reporter::discarding()) {
            Response::Done(summary) => summary.unreachable,
            other => panic!("expected an answer, got {other:?}"),
        };

        // ⚠⚠ И прохода при этом не было ВОВСЕ — наблюдаемо, а не на слово: бюджетный
        // проход строит долгоживущий свежильщик выдачи, и он остался непостроенным.
        // Без этой строки вопрос о корнях мог бы тихо вернуться к проходу, который
        // лёг бы поверх расписания их службы и удвоил stat-обход шары.
        assert!(runner.serving.is_none(), "вопрос о корнях прохода не заводит");
        let named = unreachable.expect("вопрос о корнях обязан их проверить");
        assert_eq!(named.len(), 1, "ровно один недоступный корень");
        assert_eq!(named[0].0, "шара", "назван меткой, а не путём");
        // Причину несём как есть, от ОС: «нет доступа» и «сети нет» — разные
        // вопросы к человеку. Проверяем только, что она не пустая.
        assert!(!named[0].1.is_empty(), "причина обязана приехать");
    }

    #[test]
    fn serving_does_not_pay_for_the_root_check() {
        // Обратная сторона: на пути выдачи проверки быть НЕ должно. `read_dir` по
        // мёртвой шаре висит до таймаута SMB, а здесь на весь ответ три секунды, и
        // ожидающий вызов инструмента не должен платить за диагностику.
        let (_state, mut runner) = runner_over_a_missing_root();

        match runner.freshen(PassKind::Serving, &Reporter::discarding()) {
            Response::Done(summary) => assert_eq!(summary.unreachable, None, "выдача корни не проверяет"),
            other => panic!("expected a finished pass, got {other:?}"),
        }
    }
}
