//! The server's half of the sync engine: what is new in a feed since a mark, asked once or told over a line that stays
//! open. The app says what its things are now, the engine gives them numbers and says who has to hear of what. The wire
//! is in the README of the repository, and `cases/` has it word for word.
//!
//! An app hands in its things (`App`), answers `GET /sync` with `ask` or `hold`, calls `ring` after whatever may have
//! changed one of them, and `close` when it stops.

mod mark;

pub use bytes::Bytes;
pub use mark::{Mark, Table, Whole};

use futures_util::stream::{Stream, unfold};
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::convert::Infallible;
use std::fmt;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;
use tokio::sync::{Mutex, watch};
use tokio::time::{Instant, sleep_until};

/// How often a line shows that it is there while there is nothing to tell.
pub const SIGN: Duration = Duration::from_secs(50);
/// The first sign comes soon: a proxy that holds small pieces back is found out by it.
pub const FIRST_SIGN: Duration = Duration::from_secs(1);

/// What an app has to say for itself.
pub trait App: Send + Sync + 'static {
    /// Everything in a feed as it is now; None if there is no such feed. It is asked one at a time and answers from what
    /// is at hand: whoever waits for something outside does that first and rings afterwards.
    fn values(&self, feed: &str) -> impl Future<Output = Result<Option<Vec<Item>>, String>> + Send;
}

/// A thing as it is now.
#[derive(Clone, Debug)]
pub struct Item {
    pub kind: String,
    pub id: String,
    pub version: Version,
    /// Who changed it last. Read only when the version is another than before.
    pub by: String,
    pub value: Value,
}

/// Compared only for "the same or not".
#[derive(Clone, Debug)]
pub enum Version {
    /// Counted by the app since it was started. A bare number would be given twice, so it goes out with the start.
    Number(i64),
    /// Given by whoever keeps the thing, such as a calendar server's tag.
    Tag(String),
}

/// Why there is no answer.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Refused {
    /// The question cannot be read.
    Unread(String),
    NoFeed(String),
    /// The app could not say what its things are.
    Failed(String),
}

impl fmt::Display for Refused {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Refused::Unread(why) => write!(f, "{why}"),
            Refused::NoFeed(name) => write!(f, "there is no feed {name:?}"),
            Refused::Failed(why) => write!(f, "{why}"),
        }
    }
}

impl std::error::Error for Refused {}

#[derive(Serialize)]
struct Answer {
    mark: String,
    news: Vec<News>,
}

#[derive(Serialize)]
struct News {
    feed: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    whole: Option<Whole>,
    things: Vec<Thing>,
}

#[derive(Serialize)]
struct Thing {
    kind: String,
    id: String,
    version: String,
    by: String,
    /// Milliseconds since it was found changed.
    ago: u64,
    value: Value,
}

/// What was asked for: feeds, each with the mark up to which it is known.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Asked {
    feeds: Vec<(String, Option<Mark>)>,
    hold: bool,
}

impl Asked {
    fn read(query: &str) -> Result<Asked, Refused> {
        let mut asked = Asked { feeds: Vec::new(), hold: false };
        for (key, value) in form_urlencoded::parse(query.as_bytes()) {
            match key.as_ref() {
                "feed" => {
                    let (name, mark) = value.split_once('@').map_or((&*value, None), |(name, mark)| (name, Some(mark)));
                    // One that cannot be read is one that is not known.
                    let mark = mark.map(|text| {
                        Mark::read(text).unwrap_or(Mark { table: String::new(), start: String::new(), number: 0 })
                    });
                    asked.feeds.push((name.to_string(), mark));
                }
                "hold" => asked.hold = true,
                other => return Err(Refused::Unread(format!("{other:?} cannot be asked for here"))),
            }
        }
        if asked.feeds.is_empty() {
            return Err(Refused::Unread("say what is asked for: feed=<name>".into()));
        }
        Ok(asked)
    }
}

/// Whether a question wants a line that stays open.
pub fn is_held(query: &str) -> bool {
    Asked::read(query).is_ok_and(|asked| asked.hold)
}

/// What is known of a thing that was told before.
struct Known {
    version: String,
    by: String,
    number: u64,
    at: Instant,
}

struct State {
    table: Table,
    /// By feed, kind and id.
    known: HashMap<(String, String, String), Known>,
}

pub struct Engine {
    /// Held while the app says what its things are, and never while something is sent.
    state: Mutex<State>,
    /// Rung whenever something may have changed; true once the server stops.
    bell: watch::Sender<bool>,
    held: Arc<AtomicUsize>,
}

impl Engine {
    pub fn new(table: Table) -> Engine {
        Engine {
            state: Mutex::new(State { table, known: HashMap::new() }),
            bell: watch::Sender::new(false),
            held: Arc::default(),
        }
    }

    /// `GET /sync`: what is new since the marks, or that nothing is.
    pub async fn ask(&self, app: &impl App, query: &str) -> Result<Vec<u8>, Refused> {
        let (_, answer) = self.look(app, &Asked::read(query)?.feeds).await?;
        write(&answer)
    }

    /// `GET /sync` with `hold`: what was missed at once, then each piece of news as it happens. `may` is asked before
    /// anything more is told, a sign of life too: when it says no, the line ends. `ended` hears once how it went.
    pub async fn hold<A: App>(
        self: &Arc<Self>,
        app: &Arc<A>,
        query: &str,
        may: impl Fn() -> bool + Send + 'static,
        ended: impl FnOnce(End) + Send + 'static,
    ) -> Result<impl Stream<Item = Result<Bytes, Infallible>> + Send + 'static, Refused> {
        // Before the first look: what changes after it is heard.
        let bell = self.bell.subscribe();
        let asked = Asked::read(query)?;
        let (mark, answer) = self.look(&**app, &asked.feeds).await?;
        let line = Line {
            engine: self.clone(),
            app: app.clone(),
            feeds: asked.feeds.into_iter().map(|(feed, _)| (feed, Some(mark.clone()))).collect(),
            first: Some(event(&answer)?),
            bell,
            may,
            sign_at: Instant::now() + FIRST_SIGN,
            watch: Watch::new(&self.held, ended),
        };
        Ok(unfold(line, |mut line| async move { line.next().await.map(|bytes| (Ok(bytes), line)) }))
    }

    /// Something may have changed, and it is written down where the app keeps it. Every line looks for itself.
    pub fn ring(&self) {
        self.bell.send_modify(|_| {});
    }

    /// The server stops: every line ends, and none is held any more.
    pub fn close(&self) {
        self.bell.send_replace(true);
    }

    /// How many lines are held now.
    pub fn held(&self) -> usize {
        self.held.load(Ordering::Relaxed)
    }

    /// Asks the app what its things are, numbers what is another than before, and gathers what is new since the marks.
    async fn look(&self, app: &impl App, feeds: &[(String, Option<Mark>)]) -> Result<(Mark, Answer), Refused> {
        let mut state = self.state.lock().await;
        let State { table, known } = &mut *state;
        // Judged before anything gets a new number.
        let since: Vec<_> = feeds.iter().map(|(_, mark)| table.since(mark.as_ref())).collect();
        let mut news = Vec::new();
        for ((feed, _), since) in feeds.iter().zip(since) {
            let items = app.values(feed).await.map_err(Refused::Failed)?;
            let items = items.ok_or_else(|| Refused::NoFeed(feed.clone()))?;
            let mut things = Vec::new();
            for Item { kind, id, version, by, value } in items {
                let version = match version {
                    Version::Number(number) => format!("{}.{number}", table.start()),
                    Version::Tag(tag) => tag,
                };
                let key = (feed.clone(), kind.clone(), id.clone());
                if known.get(&key).is_none_or(|known| known.version != version) {
                    table.number += 1;
                    known.insert(key.clone(), Known { version, by, number: table.number, at: Instant::now() });
                }
                let Known { version, by, number, at } = &known[&key];
                if since.map_or(true, |since| *number > since) {
                    let ago = at.elapsed().as_millis() as u64;
                    things.push(Thing { kind, id, version: version.clone(), by: by.clone(), ago, value });
                }
            }
            if since.is_err() || !things.is_empty() {
                news.push(News { feed: feed.clone(), whole: since.err(), things });
            }
        }
        let mark = table.mark();
        Ok((mark.clone(), Answer { mark: mark.to_string(), news }))
    }
}

fn write(answer: &Answer) -> Result<Vec<u8>, Refused> {
    serde_json::to_vec(answer).map_err(|e| Refused::Failed(e.to_string()))
}

fn event(answer: &Answer) -> Result<Bytes, Refused> {
    Ok([b"data: ", &*write(answer)?, b"\n\n"].concat().into())
}

/// Why a line has ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Why {
    /// Nobody reads it any more: the page has put it down, or it broke on the way.
    Left,
    /// `may` said no.
    Refused,
    /// The server stops.
    Closed,
    /// The app could not say what its things are.
    Failed,
}

/// What can be said of a line that has ended: enough to find out what a proxy on the way does to it.
#[derive(Clone, Copy, Debug)]
pub struct End {
    pub why: Why,
    pub held: Duration,
    /// How many pieces were handed over to be sent, signs of life among them.
    pub pieces: usize,
    /// How long before the end the last one was.
    pub quiet: Duration,
}

/// Counts a line for as long as it is there, and says so when it goes.
struct Watch<E: FnOnce(End)> {
    held: Arc<AtomicUsize>,
    since: Instant,
    last: Instant,
    pieces: usize,
    why: Why,
    ended: Option<E>,
}

impl<E: FnOnce(End)> Watch<E> {
    fn new(held: &Arc<AtomicUsize>, ended: E) -> Watch<E> {
        held.fetch_add(1, Ordering::Relaxed);
        let now = Instant::now();
        Watch { held: held.clone(), since: now, last: now, pieces: 0, why: Why::Left, ended: Some(ended) }
    }
}

impl<E: FnOnce(End)> Drop for Watch<E> {
    fn drop(&mut self) {
        self.held.fetch_sub(1, Ordering::Relaxed);
        if let Some(ended) = self.ended.take() {
            let (held, quiet) = (self.since.elapsed(), self.last.elapsed());
            ended(End { why: self.why, held, pieces: self.pieces, quiet });
        }
    }
}

struct Line<A, F, E: FnOnce(End)> {
    engine: Arc<Engine>,
    app: Arc<A>,
    feeds: Vec<(String, Option<Mark>)>,
    first: Option<Bytes>,
    bell: watch::Receiver<bool>,
    may: F,
    sign_at: Instant,
    watch: Watch<E>,
}

impl<A: App, F: Fn() -> bool, E: FnOnce(End)> Line<A, F, E> {
    /// The next piece to send; None at the end of the line.
    async fn next(&mut self) -> Option<Bytes> {
        let (piece, sign) = match self.first.take() {
            Some(first) => (Ok(first), FIRST_SIGN),
            None => (self.wait().await, SIGN),
        };
        let now = Instant::now();
        match piece {
            Ok(piece) => {
                (self.sign_at, self.watch.last) = (now + sign, now);
                self.watch.pieces += 1;
                Some(piece)
            }
            Err(why) => {
                self.watch.why = why;
                None
            }
        }
    }

    /// Until something has changed, or it is time for a sign of life.
    async fn wait(&mut self) -> Result<Bytes, Why> {
        loop {
            // Also if the server was stopping already when the line was taken.
            if *self.bell.borrow() {
                return Err(Why::Closed);
            }
            let is_rung = tokio::select! {
                rung = self.bell.changed() => rung.map(|()| true).map_err(|_| Why::Closed)?,
                () = sleep_until(self.sign_at) => false,
            };
            if *self.bell.borrow() {
                return Err(Why::Closed);
            }
            if !(self.may)() {
                return Err(Why::Refused);
            }
            if !is_rung {
                return Ok(Bytes::from_static(b":\n\n"));
            }
            let (mark, answer) = self.engine.look(&*self.app, &self.feeds).await.map_err(|_| Why::Failed)?;
            if !answer.news.is_empty() {
                for (_, known) in &mut self.feeds {
                    *known = Some(mark.clone());
                }
                return event(&answer).map_err(|_| Why::Failed);
            }
        }
    }
}
