# The sync engine

What several devices of one app need so that a thing done on one is on the others at once: code that an app takes in, not a service. It has two halves that share messages and no work, and an app takes both from one commit of this repository.

| Folder | What it is |
| --- | --- |
| `rust/` | The server's half, the crate `engine`: marks and versions, what is new since a mark, and the line that tells it. No web framework and no database |
| `web/` | The page's half, TypeScript as it is, without a build or a dependency: asking, reading a line, and holding one for as long as the page is looked at. By itself in `text.ts`: making one text of two that were changed at the same time |
| `cases/` | The messages word for word; the tests of both halves read them. In `text/`, texts that two hands changed and what becomes of them |

## The words

| Word | What it is |
| --- | --- |
| **thing** | A kind, an id, a version and a value |
| **feed** | A named set of things that a page may follow |
| **version** | Compared only for "the same or not". What an app counts by itself goes out as `<start>.<number>`, for a bare number is given twice when a server is set back |
| **mark** | "Everything up to here": the table, the start of the server and a running number, `k3fa-9x2m-4812` |

## The wire

`GET /sync?feed=<name>[@<mark>][&hold]`, behind the app's own sign-in. `feed` may stand several times.

Without `hold` the answer is JSON:

```
GET /sync?feed=list@k3fa-9x2m-4812
→ {"mark":"k3fa-9x2m-4813","news":[{"feed":"list","things":[
     {"kind":"list","id":"list","version":"9x2m.8","by":"owner","ago":40,"value":{…}}]}]}
nothing new → {"mark":"k3fa-9x2m-4812","news":[]}
```

`by` is who changed it last, in a word of the app's; `ago` how many milliseconds before the sending that was. No two clocks are compared.

Where the feed cannot be told from the mark on, it comes whole, and `"whole"` beside `"feed"` says why. That is an answer and no error.

| `whole` | Why |
| --- | --- |
| `first` | There was no mark |
| `expired` | The mark is of another table: what came after it is not known here |
| `restored` | The mark is of this table and later than anything it knows: the server was set back |

With `hold` the answer is `text/event-stream` and stays open. First comes what was missed, also if that is nothing, and then each piece of news as it happens, in the same shape as `data: {…}`. A sign of life, the line `:`, comes a second after the first message and then after every 50 seconds without news. A 401 is the door's; any other answer than an event stream means that no line can be held here.

## Holding a line

One for each window that can be seen, none in the background.

- It **is held** once the first message and something after it have come. Until then, and whenever there is none, `line.is` is `"away"`: the page asks by its own clock, as it would without this engine. A page needs that way in any case.
- It is **dead** after 75 seconds without a sign, and is taken anew then, on the `online` event, and when the machine has slept. One that was lost is taken again after 1, 2, 10 and then every 60 seconds.
- It **does not get through** if the first message, or the sign after it, does not come within 5 seconds, or if it is cut before that, twice in a row; or if the server says no. Then it is tried again every five minutes, and whenever the page comes to the front.

A proxy must hand on an event stream as it comes. Caddy does so by itself, `encode zstd gzip` included, and compresses the stream as one: a small change in a large thing that is told whole costs what differs.

## Taking it in

As a git submodule at `engine/`: `git submodule add <address> engine`.

On the server: `engine = { path = "../engine/rust" }`, and `exclude = ["engine"]` in the workspace. The app implements `App::values` (its things as they are now), answers `GET /sync` with `Engine::ask` or `Engine::hold`, calls `ring` after whatever may have changed one of them, and `close` when it stops.

In the page: an alias `engine` for `engine/web`, and

```ts
import { http, line } from "engine";
const live = line<List>({ truth: http("/sync"), feeds: ["list"], heard: (news) => …, signedOut: () => … });
live.begin();                                        // once signed in
setInterval(() => live.is === "away" && ask(), 20_000);
```

## Trying it

```sh
cargo test --manifest-path rust/Cargo.toml
node --test web/*.test.ts
```

## Not built yet

- Sending changes: `POST /sync`, the queue on the device, and what happens when two hands meet on one thing. For a text there is `web/text.ts`; nothing here calls it yet.
- Things that go from a feed (`gone`), `within` for truths that others write past the app, and a table that is kept over a start.
- `GET /sync/about` and `/sync/link`: another app as one more follower.
