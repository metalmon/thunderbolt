/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

//! Fork-owned (metalmon / Volt). What the windowed process and the indexing
//! worker say to each other, and how one message is told from the next.
//!
//! No I/O and no processes live here on purpose: framing is the part that can be
//! wrong in a way nothing else notices — a message that silently swallows its
//! neighbour looks exactly like a worker that never answered.

use serde::{Deserialize, Serialize};

/// A root as the worker needs it. Deliberately not `FolderSpec`: the worker has no
/// use for the display name or the enabled flag — it is handed the roots that are
/// already enabled — and a wire shape that carries less cannot disagree with the
/// settings about what "enabled" meant at the time.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WireRoot {
    pub label: String,
    pub path: String,
}

/// Чего просят у рабочего по этому проводу: прохода — и какого — или одного лишь
/// вопроса о корнях. От вида зависят ДВА независимых решения, и раньше здесь стоял
/// один булев `budgeted`, который их склеивал.
///
/// ⚠⚠ Склейка стоила дыры, и дыру эту завёл тот же заход, что и проверку корней:
/// проверка цеплялась к `!budgeted` — мол, небюджетный проход и есть тот, которого
/// никто не ждёт. Но обслуживающего тика не ждёт никто ТОЖЕ, а проход он просит
/// бюджетный, и шара, отвалившаяся при открытом приложении, не замечалась вовсе:
/// небюджетный проход заводят сдвиг поколения или перезапуск, а их может не быть
/// часами. Перечисление сделано ровно затем, чтобы склеить два факта стало нельзя.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PassKind {
    /// Свежесть перед выдачей: ответа кто-то ЖДЁТ. Бюджет обхода их, три секунды.
    /// Корни не проверяются — `read_dir` по мёртвой шаре висит до таймаута SMB, а
    /// здесь на всё три секунды.
    Serving,
    /// Первый сбор папки: до схождения, без бюджета, не ждёт никто. Корни
    /// проверяются — именно здесь «папка недоступна» и выясняется впервые.
    Collecting,
    /// ⚠⚠ Прохода НЕТ ВОВСЕ: только вопрос «открываются ли папки». Один `read_dir`
    /// на корень — ни обхода, ни замка, ни очереди.
    ///
    /// ⭐ Единственное, что осталось от нашего обслуживания. Проходы свежести ведёт
    /// их служба в рабочем процессе, но корни она не проверяет, а шару, отвалившуюся
    /// при ОТКРЫТОМ приложении, не замечает больше никто: сбор заводят сдвиг
    /// поколения или перезапуск, а выдача проверять не может — `read_dir` по мёртвой
    /// шаре съел бы весь её трёхсекундный бюджет.
    Roots,
}

impl PassKind {
    /// Брать ли бюджет обхода glossa (три секунды) вместо схождения.
    ///
    /// ⚠ Окно читает это ещё и как «отступить, если проход уже идёт», и для
    /// [`PassKind::Roots`] верно именно второе: прохода у него нет, а ждать в
    /// очереди за часовым сбором ему незачем.
    pub fn budgeted(self) -> bool {
        !matches!(self, PassKind::Collecting)
    }

    /// Спрашивать ли попутно, открываются ли корни вообще.
    ///
    /// ⚠ «Попутно» — ключевое слово: у [`PassKind::Roots`] это вся работа, а здесь
    /// речь о проходе, который заодно ответит и на этот вопрос. Сегодня такой один
    /// — сбор; совпадение с `!budgeted()` поэтому случайное, и склеивать их обратно
    /// нельзя: ровно эта склейка и стоила дыры, описанной выше.
    pub fn checks_roots(self) -> bool {
        !matches!(self, PassKind::Serving)
    }
}

/// What the windowed process asks for.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", content = "data", rename_all = "snake_case")]
pub enum Request {
    /// One pass. Which of glossa's two jobs it is — and whether the roots are
    /// checked — both come from [`PassKind`]. Their distinction, their words
    /// — see `freshen`, разбор двух работ.
    Freshen(PassKind),
    /// Replace the root set. The worker rebuilds its `Freshener` around it.
    SetRoots(Vec<WireRoot>),
    /// Сверить индекс с диском ПО СОДЕРЖИМОМУ, а не по временам правки каталогов.
    ///
    /// ⚠⚠ Это другая работа, чем `Freshen`, а не её вариант. `path` — один названный
    /// документ; `None` — вся база.
    ///
    /// ⚠ Здесь стояло, что проход правку «на месте» НЕ ВИДИТ ВОВСЕ и потому сверка
    /// незаменима. Это устарело, и устарело молча: у подписи каталога теперь два поля
    /// — время самого каталога и СВЁРТКА ПО ФАЙЛАМ внутри него, та самая, которая, по
    /// их словам, «lets the signature see an in-place edit that moves no directory
    /// entry». Проход сходится сам.
    ///
    /// ⭐ Основание у сверки осталось, но другое, и его стоит знать точно. Подпись
    /// файла — это `mtime_secs` и `size`. Значит проход пропускает правку, которая
    /// сохранила И секунду времени, И размер: восстановление из копии с сохранением
    /// времён, правка скриптом в ту же секунду, замена байта на байт. А главное —
    /// проход НАМЕРЕННО не мигрирует индекс на новую схему извлечения
    /// (`store.rs`), и миграция живёт только здесь.
    Reindex { path: Option<String> },
    /// Leave the loop. The host also drops the child, but asking first lets a pass
    /// in flight release glossa's index lock instead of dying under it.
    Shutdown,
}

/// What one pass did, as the worker reports it. Mirrors `IndexSummary` minus
/// `finished_at`'s host-local meaning: the host stamps its own clock on arrival.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PassSummary {
    pub documents: usize,
    pub did_work: bool,
    /// Файлы, до которых проход дошёл и не смог прочитать, как `(путь, причина)`.
    ///
    /// ⚠⚠ `None` значит «не собирали», и это НЕ то же самое, что `Some(vec![])` —
    /// «собрали, и их нет». Различие было комментарием, обязывающим вызывающую
    /// сторону читать пустоту как «не знаю»; она этого не делала, и сверка стирала
    /// список, собранный обычным проходом, — человек видел «всё прочиталось».
    /// Инвариант цепляется к охраняемому значению, а не к тому, кто его читает:
    /// это ровно тот дефект, который в этой работе уже являлся трижды.
    pub unreadable: Option<Vec<(String, String)>>,
    /// Корни, которые не открылись ЦЕЛИКОМ, как `(метка, причина)`.
    ///
    /// ⚠⚠ Отдельно от `unreadable`, и это не педантизм: «три твоих файла не
    /// прочитались» и «папка недоступна вся» — разные ответы человеку, а обход
    /// второй случай назвать не может вовсе. По словам glossa, корень, который не
    /// открылся, отдаёт ноль файлов и НИ ОДНОЙ ошибки — намеренно, чтобы одна
    /// отвалившаяся шара не стоила индексу остальных трёх, — и первый сбор такой
    /// папки выглядит в точности как пустая папка: `added: 0`, успех.
    ///
    /// `None` — как и выше, «не собирали».
    pub unreachable: Option<Vec<(String, String)>>,
}

/// Ход прохода — столько, сколько честно известно, и ни буквой больше.
///
/// ⚠⚠ Фазы здесь НЕТ намеренно. Наружу она не выносится по решению о тексте (слово
/// одно и существительное — «Индексация»), а внутри она решает ровно одно: есть ли
/// знаменатель, который не соврёт. Это решение принимает рабочий, один раз, при
/// отправке — иначе правило «обход долей не показывает» пришлось бы повторять и в
/// окне, и в интерфейсе, а повторённое правило расходится.
///
/// ⚠ Почему обход доли не показывает, даже когда знаменатель у него есть: `Scanning`
/// на 10 из 10 — это 100 %, а следующая за ней `Indexing` на 1 из 100 — 1 %. Рейка,
/// которая пятится, врёт хуже пунктира.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct PassProgress {
    pub done: u64,
    /// `None` — знаменателя нет: либо его не существует (фиксация), либо показывать
    /// его долей нельзя (обход).
    pub total: Option<u64>,
}

/// Куда окно кладёт последний пришедший ход.
///
/// ⚠⚠ Живёт ОТДЕЛЬНО от мьютекса источника проходов, и это не стиль. Тот мьютекс
/// держится всё время сбора — до часа на большой папке, — так что чтение хода через
/// него превратило бы опрос состояния (раз в 700 мс) в команду, висящую час: страница
/// настроек умерла бы ровно во время индексации, то есть ровно тогда, когда её и
/// смотрят. Ячейка берётся у источника ОДИН раз, при подключении, и дальше читается
/// без него.
pub type ProgressCell = std::sync::Arc<std::sync::Mutex<Option<PassProgress>>>;

/// Строка, которую пишет рабочий.
///
/// ⚠⚠ Инвариант цикла — «каждая строка запроса получает РОВНО ОДИН ответ» — остался
/// прежним, и именно поэтому ход не стал ещё одним вариантом `Response`: читатель
/// `Response` обязан мочь считать, что их по одному на запрос. Здесь же сказано
/// точно: один `Reply` на запрос, а `Progress` перед ним — сколько угодно, включая ноль.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", content = "data", rename_all = "snake_case")]
pub enum FromWorker {
    Reply(Response),
    Progress(PassProgress),
}

/// What the worker answers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", content = "data", rename_all = "snake_case")]
pub enum Response {
    Done(PassSummary),
    /// The request was carried out and there is nothing to report — `SetRoots` and
    /// `Shutdown`. ⚠ Deliberately NOT a `Done` of zeros: that shape reads as "a pass
    /// ran and found nothing", and a reply whose shape says something false is the
    /// kind of lie nobody notices until it is quoted back as a measurement.
    Acknowledged,
    /// The window had not elapsed: nothing was walked and nothing was owed.
    Busy,
    /// Another process held glossa's index lock for the whole wait. ⚠ NOT the same as
    /// `Busy`: nothing was walked AND the index may still be behind. glossa could not
    /// tell these apart until `b4f7ceba` — it answered the same zeros for both — and
    /// collapsing them here would throw away the distinction the moment we gained it.
    /// A caller that must converge tries again; one that only serves ignores it,
    /// because the peer is doing the work.
    Contended,
    /// Пересборка ОТКЛОНЕНА, потому что часть папок не открывается, — и это не
    /// поломка. Пересборка начинается с пустого манифеста, поэтому документы
    /// недоступных папок выпали бы из индекса, и сравнить их было бы не с чем;
    /// glossa отказывается, и правильно делает.
    ///
    /// ⚠⚠ Отдельно от `Failed`, и различие тут не косметическое: «с индексом беда»
    /// и «подними шару» — разные дела для человека, и в журнале это разный уровень.
    /// Отказ у glossa типизирован (`store::RebuildDeclined`), но через очередь он
    /// доезжает уже строкой (`Done::Failed(format!("{e:#}"))`), поэтому сверку мы
    /// зовём напрямую — см. `GlossaRunner::reindex`.
    ///
    /// ⚠ Метки, и только они. Пути и текст ошибки ОС glossa сюда намеренно не
    /// кладёт: абсолютный путь корня с причиной отказа часто называет учётную
    /// запись или узел. Причину по каждой папке приносит опрос корней
    /// (`PassKind::Roots`), у которого она есть.
    Declined {
        /// Метки папок, которые не открылись.
        unreachable: Vec<String>,
        /// Сколько всего папок у корпуса — то самое «M» из «N из M».
        total: usize,
    },
    Failed(String),
}

/// One message with the id that pairs it to its answer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Envelope<T> {
    pub id: u64,
    pub body: T,
}

/// Why a line could not be read. There is deliberately no "unknown id" variant:
/// the worker answers with whatever id arrived, so an id it has never seen cannot
/// occur, and a variant nothing constructs is a lie about the protocol.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WireError {
    Malformed(String),
}

impl std::fmt::Display for WireError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            WireError::Malformed(why) => write!(f, "malformed message: {why}"),
        }
    }
}

/// The id a reply carries when the request's own id could not be read.
pub const UNREADABLE_ID: u64 = 0;

/// One message as one line, newline included.
pub fn encode<T: Serialize>(envelope: &Envelope<T>) -> String {
    // `to_string` never emits a raw newline — it escapes them inside strings — so the
    // one this appends is the only one. The test below holds that, because the day it
    // stops being true a message starts eating its neighbour and nothing says so.
    //
    // ⚠⚠ Both enums are ADJACENTLY tagged (`tag` + `content`). Internal tagging alone
    // cannot serialize a newtype variant holding a string or a sequence — `SetRoots`
    // and `Failed` are both — and serde reports that at RUNTIME, not at compile time.
    // The first cut of this file was internally tagged, every `SetRoots` failed to
    // encode, and the fallback went down with it because it was built the same way.
    let mut line = serde_json::to_string(envelope).unwrap_or_else(|why| {
        // Hand-built, not serialized: a fallback that can fail the same way is not a
        // fallback, and this path exists precisely because serialization just failed.
        let escaped = why.to_string().replace('\\', "\\\\").replace('"', "\\\"").replace('\n', " ");
        format!("{{\"id\":{UNREADABLE_ID},\"body\":{{\"kind\":\"failed\",\"data\":\"unencodable reply: {escaped}\"}}}}")
    });
    line.push('\n');
    line
}

/// One line back into a message.
pub fn decode<T: serde::de::DeserializeOwned>(line: &str) -> Result<Envelope<T>, WireError> {
    serde_json::from_str(line.trim_end_matches(['\n', '\r'])).map_err(|why| WireError::Malformed(why.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(body: Request) -> Envelope<Request> {
        Envelope { id: 7, body }
    }

    #[test]
    fn an_encoded_envelope_is_one_line() {
        // A payload carrying a newline is the whole point: if `encode` passed it
        // through, the receiver would read two messages and answer the wrong one.
        let line = encode(&request(Request::SetRoots(vec![WireRoot {
            label: String::from("первый\nвторой"),
            path: String::from("C:\\dev"),
        }])));
        assert_eq!(line.matches('\n').count(), 1);
        assert!(line.ends_with('\n'));
    }

    #[test]
    fn a_decoded_envelope_keeps_its_id() {
        let line = encode(&request(Request::Freshen(PassKind::Serving)));
        let back: Envelope<Request> = decode(&line).expect("round trip");
        assert_eq!(back.id, 7);
        assert_eq!(back.body, Request::Freshen(PassKind::Serving));
    }

    #[test]
    fn a_malformed_line_is_an_error_not_a_panic() {
        for line in ["{", "", "не json", "null"] {
            let read: Result<Envelope<Request>, _> = decode(line);
            assert!(matches!(read, Err(WireError::Malformed(_))), "line was {line:?}");
        }
    }

    #[test]
    fn an_unknown_variant_is_malformed_not_silence() {
        // A request shape we do not know must be refused rather than quietly
        // deserialized into the nearest neighbour.
        let read: Result<Envelope<Request>, _> = decode("{\"id\":1,\"body\":{\"kind\":\"demolish\"}}");
        assert!(matches!(read, Err(WireError::Malformed(_))));
    }

    #[test]
    fn a_response_round_trips_with_its_payload() {
        let line = encode(&Envelope {
            id: 3,
            body: Response::Done(PassSummary {
                documents: 12,
                did_work: true,
                unreadable: Some(vec![(String::from("C:\\x"), String::from("отказано"))]),
                unreachable: Some(vec![(String::from("шара"), String::from("сеть недоступна"))]),
            }),
        });
        let back: Envelope<Response> = decode(&line).expect("round trip");
        assert_eq!(back.id, 3);
        match back.body {
            Response::Done(summary) => {
                assert_eq!(summary.documents, 12);
                assert!(summary.did_work);
                assert_eq!(summary.unreadable.as_deref().map(<[_]>::len), Some(1));
                // ⭐ Разница «не собирали» и «собрали, пусто» обязана пережить провод:
                // если `None` поедет как `[]`, различие исчезнет ровно там, где его
                // никто не проверяет, — между двумя нашими процессами.
                assert_eq!(summary.unreachable.as_deref().map(<[_]>::len), Some(1));
            }
            other => panic!("expected Done, got {other:?}"),
        }
    }
}
