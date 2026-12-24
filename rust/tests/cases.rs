// The messages of `cases/`, which the page's half reads as well, and what a line does that no message shows.

use engine::{App, Bytes, End, Engine, Item, Refused, Table, Version, Why, is_held};
use futures_util::{Stream, StreamExt, pin_mut};
use serde::Deserialize;
use serde_json::{Value, json};
use std::convert::Infallible;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::time::{advance, timeout};

/// An app with one feed, which is whatever the test says.
#[derive(Default)]
struct Toy(Mutex<Vec<Value>>);

impl Toy {
    fn is(&self, items: &[Value]) {
        *self.0.lock().unwrap() = items.to_vec();
    }

    fn list(number: i64) -> Value {
        json!({ "kind": "list", "id": "list", "number": number, "by": "owner", "value": number })
    }
}

impl App for Toy {
    async fn values(&self, feed: &str) -> Result<Option<Vec<Item>>, String> {
        if feed != "list" {
            return Ok(None);
        }
        let text = |item: &Value, key: &str| item[key].as_str().unwrap().to_string();
        let items = self.0.lock().unwrap().clone();
        // Reading takes its time, and what it has read may be old by then.
        tokio::task::yield_now().await;
        if items.is_empty() {
            return Err("the disk is gone".into());
        }
        let item = |item: Value| Item {
            kind: text(&item, "kind"),
            id: text(&item, "id"),
            version: item["number"].as_i64().map_or_else(|| Version::Tag(text(&item, "tag")), Version::Number),
            by: text(&item, "by"),
            value: item["value"].clone(),
        };
        Ok(Some(items.into_iter().map(item).collect()))
    }
}

#[derive(Deserialize)]
struct Kept {
    name: String,
    starts: Vec<String>,
    number: u64,
}

#[derive(Deserialize)]
struct Case {
    name: String,
    table: Kept,
    /// What the feed was, one after the other; it still is the last.
    was: Vec<Vec<Value>>,
    #[serde(default)]
    after: u64,
    query: String,
    #[serde(default)]
    answer: Value,
    #[serde(default)]
    line: Vec<Step>,
}

#[derive(Deserialize)]
struct Step {
    #[serde(default)]
    after: u64,
    is: Option<Vec<Value>>,
    told: Value,
}

async fn stage(case: &Case) -> (Arc<Engine>, Arc<Toy>) {
    let Kept { name, starts, number } = &case.table;
    let engine = Engine::new(Table { name: name.clone(), starts: starts.clone(), number: *number });
    let toy = Toy::default();
    for items in &case.was {
        toy.is(items);
        engine.ask(&toy, "feed=list").await.unwrap();
    }
    advance(Duration::from_millis(case.after)).await;
    (Arc::new(engine), Arc::new(toy))
}

/// What comes next on a line: the message, or `:` for a sign of life.
fn read(piece: Option<Result<Bytes, Infallible>>) -> Value {
    let piece = piece.expect("the line goes on").unwrap();
    let text = std::str::from_utf8(&piece).unwrap().strip_suffix("\n\n").expect("a whole piece");
    assert!(!text.contains('\n'), "a message is one line: {text}");
    text.strip_prefix("data: ").map_or_else(|| json!(text), |text| serde_json::from_str(text).unwrap())
}

#[tokio::test(start_paused = true)]
async fn a_question_is_answered_as_the_cases_say() {
    let cases: Vec<Case> = serde_json::from_str(include_str!("../../cases/ask.json")).unwrap();
    assert!(cases.len() > 5);
    for case in cases {
        let (engine, toy) = stage(&case).await;
        assert!(!is_held(&case.query));
        let answer = engine.ask(&*toy, &case.query).await.unwrap();
        assert_eq!(serde_json::from_slice::<Value>(&answer).unwrap(), case.answer, "{}", case.name);
    }
}

#[tokio::test(start_paused = true)]
async fn a_line_tells_what_the_cases_say_and_when() {
    let cases: Vec<Case> = serde_json::from_str(include_str!("../../cases/hold.json")).unwrap();
    assert!(cases.len() > 2);
    for case in cases {
        let (engine, toy) = stage(&case).await;
        assert!(is_held(&case.query));
        let line = engine.hold(&toy, &case.query, || true, drop).await.unwrap();
        pin_mut!(line);
        for step in &case.line {
            if step.after > 0 {
                let early = Duration::from_millis(step.after - 1);
                assert!(timeout(early, line.next()).await.is_err(), "{}: nothing before its time", case.name);
            }
            if let Some(items) = &step.is {
                toy.is(items);
                engine.ring();
            }
            assert_eq!(read(line.next().await), step.told, "{}", case.name);
        }
    }
}

fn one(number: i64) -> (Arc<Engine>, Arc<Toy>) {
    let toy = Toy::default();
    toy.is(&[Toy::list(number)]);
    (Arc::new(Engine::new(Table::new())), Arc::new(toy))
}

async fn is_quiet(line: &mut (impl Stream<Item = Result<Bytes, Infallible>> + Unpin)) -> bool {
    timeout(Duration::from_millis(900), line.next()).await.is_err()
}

#[tokio::test(start_paused = true)]
async fn a_bell_without_a_change_tells_nothing_and_several_changes_are_told_once() {
    let (engine, toy) = one(1);
    let mut line = Box::pin(engine.hold(&toy, "feed=list&hold", || true, drop).await.unwrap());
    assert_eq!(read(line.next().await)["news"][0]["things"][0]["value"], 1);
    engine.ring();
    assert!(is_quiet(&mut line).await);
    for number in 2..6 {
        toy.is(&[Toy::list(number)]);
        engine.ring();
    }
    assert_eq!(read(line.next().await)["news"][0]["things"][0]["value"], 5);
    assert!(is_quiet(&mut line).await);
    engine.ring();
    assert!(is_quiet(&mut line).await, "that was told");
}

#[tokio::test(start_paused = true)]
async fn what_changes_while_a_line_is_taken_is_not_missed() {
    let (engine, toy) = one(1);
    let changes = |number| {
        toy.is(&[Toy::list(number)]);
        engine.ring();
    };
    // While it is looked for the first message what there is, and when nobody has read that one yet.
    let (line, ()) = tokio::join!(engine.hold(&toy, "feed=list&hold", || true, drop), async { changes(2) });
    let mut line = Box::pin(line.unwrap());
    assert_eq!(read(line.next().await)["news"][0]["things"][0]["value"], 1);
    assert_eq!(read(line.next().await)["news"][0]["things"][0]["value"], 2);
    let mut line = Box::pin(engine.hold(&toy, "feed=list&hold", || true, drop).await.unwrap());
    changes(3);
    assert_eq!(read(line.next().await)["news"][0]["things"][0]["value"], 2);
    assert_eq!(read(line.next().await)["news"][0]["things"][0]["value"], 3);
}

#[tokio::test(start_paused = true)]
async fn every_line_hears_of_it_whoever_looks_first() {
    let (engine, toy) = one(1);
    let mut lines = Vec::new();
    for _ in 0..3 {
        lines.push(Box::pin(engine.hold(&toy, "feed=list&hold", || true, drop).await.unwrap()));
    }
    assert_eq!(engine.held(), 3);
    toy.is(&[Toy::list(2)]);
    engine.ask(&*toy, "feed=list").await.unwrap();
    engine.ring();
    for line in &mut lines {
        let (first, then) = (read(line.next().await), read(line.next().await));
        assert_ne!(first["mark"], then["mark"]);
        assert_eq!(then["news"][0]["things"][0]["value"], 2);
    }
    lines.pop();
    assert_eq!(engine.held(), 2);
    drop(lines);
    assert_eq!(engine.held(), 0, "nobody holds what was let go");
}

#[tokio::test(start_paused = true)]
async fn whoever_may_not_any_more_is_told_nothing_more() {
    for is_rung in [true, false] {
        let (engine, toy) = one(1);
        let may = Arc::new(AtomicBool::new(true));
        let asked = may.clone();
        let mut line =
            Box::pin(engine.hold(&toy, "feed=list&hold", move || asked.load(Ordering::Relaxed), drop).await.unwrap());
        line.next().await.unwrap().unwrap();
        may.store(false, Ordering::Relaxed);
        toy.is(&[Toy::list(2)]);
        if is_rung {
            engine.ring();
        }
        assert!(line.next().await.is_none(), "neither news nor a sign");
    }
}

#[tokio::test(start_paused = true)]
async fn a_server_that_stops_lets_every_line_go() {
    let (engine, toy) = one(1);
    let mut line = Box::pin(engine.hold(&toy, "feed=list&hold", || true, drop).await.unwrap());
    line.next().await.unwrap().unwrap();
    engine.close();
    assert!(line.next().await.is_none());
    // Whoever comes while it stops learns what there is, and is let go too.
    let mut late = Box::pin(engine.hold(&toy, "feed=list&hold", || true, drop).await.unwrap());
    assert!(late.next().await.is_some());
    assert!(late.next().await.is_none());
}

#[tokio::test(start_paused = true)]
async fn what_cannot_be_answered_is_refused_and_a_line_that_cannot_go_on_ends() {
    let (engine, toy) = one(1);
    for query in ["", "hold", "feed=list&within=2", "feed=list&hold&since=3"] {
        assert!(matches!(engine.ask(&*toy, query).await, Err(Refused::Unread(_))), "{query:?}");
    }
    let refused = engine.ask(&*toy, "feed=events.work").await.unwrap_err();
    assert_eq!(
        (refused.clone(), refused.to_string().as_str()),
        (Refused::NoFeed("events.work".into()), "there is no feed \"events.work\"")
    );
    assert!(engine.hold(&toy, "feed=other&hold", || true, drop).await.is_err());
    // As it is written by a program that escapes what it need not.
    engine.ask(&*toy, "feed=list%40k3fa-9x2m-1").await.unwrap();

    let mut line = Box::pin(engine.hold(&toy, "feed=list&hold", || true, drop).await.unwrap());
    line.next().await.unwrap().unwrap();
    toy.is(&[]);
    engine.ring();
    assert!(line.next().await.is_none());
    assert_eq!(engine.ask(&*toy, "feed=list").await, Err(Refused::Failed("the disk is gone".into())));
}

#[tokio::test(start_paused = true)]
async fn when_a_line_ends_it_is_said_how_long_it_was_held_and_why() {
    for why in [Why::Left, Why::Refused, Why::Closed, Why::Failed] {
        let (engine, toy) = one(1);
        let (may, said) = (Arc::new(AtomicBool::new(true)), Arc::new(Mutex::new(Vec::<End>::new())));
        let (asked, say) = (may.clone(), said.clone());
        let may_it = move || asked.load(Ordering::Relaxed);
        let ended = move |end| say.lock().unwrap().push(end);
        let mut line = Box::pin(engine.hold(&toy, "feed=list&hold", may_it, ended).await.unwrap());
        // The first message, and two signs of life.
        for _ in 0..3 {
            line.next().await.unwrap().unwrap();
        }
        advance(Duration::from_secs(7)).await;
        match why {
            Why::Left => {}
            Why::Refused => may.store(false, Ordering::Relaxed),
            Why::Closed => engine.close(),
            Why::Failed => toy.is(&[]),
        }
        if why != Why::Left {
            engine.ring();
            assert!(line.next().await.is_none());
        }
        drop(line);
        let said = said.lock().unwrap();
        assert_eq!(said.len(), 1, "once");
        let End { why: is, held, pieces, quiet } = said[0];
        assert_eq!((is, held.as_secs(), pieces, quiet.as_secs()), (why, 58, 3, 7));
    }
}
