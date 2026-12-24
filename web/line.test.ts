// When a line is held, when it is given up, and that a page always knows whether it has to ask by itself.
import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { line, Refused, type Line, type Marks, type News } from "./index.ts";

// What of a browser is needed: whether the page is seen, and two events.
let page: EventTarget & { visibilityState: string };
let network: EventTarget;
const sees = (state: "visible" | "hidden") => {
  page.visibilityState = state;
  page.dispatchEvent(new Event("visibilitychange"));
};

/** One line that was taken, from the server's side. */
class Taken {
  marks: Marks;
  tell: (mark: string) => void;
  sign: () => void;
  ends: (error?: unknown) => void;
  dropped = false;
  constructor(marks: Marks, tell: (mark: string) => void, sign: () => void, ends: (error?: unknown) => void) {
    this.marks = marks;
    this.tell = tell;
    this.sign = sign;
    this.ends = ends;
  }
  /** What a server says that is there: what was missed, and a second later a sign. */
  async opens(mark = "t-s-1") {
    this.tell(mark);
    await pass(1);
    this.sign();
  }
}

let taken: Taken[];
let heard: string[];
let out: number;
let held: Line;
const last = () => taken.at(-1)!;

/** Lets everything happen that waits for nothing but its turn. */
const settle = async () => { for (let turn = 0; turn < 10; turn++) await Promise.resolve(); };
async function pass(seconds: number) {
  await settle();
  for (let second = 0; second < seconds; second++) {
    mock.timers.tick(1000);
    await settle();
  }
}

/** A page of its own, with nothing in it but the line. */
function make(hears: (news: News<unknown>) => void = (news) => heard.push(news.mark)) {
  page = Object.assign(new EventTarget(), { visibilityState: "visible" });
  network = new EventTarget();
  Object.assign(globalThis, { document: page, addEventListener: network.addEventListener.bind(network) });
  held = line<unknown>({
    truth: {
      since: () => assert.fail("nobody asks here"),
      hold: (marks, heard, signal, alive) => new Promise((resolve, reject) => {
        const tell = (mark: string) => {
          try {
            heard({ mark, news: [] });
          } catch (error) {
            reject(error);
          }
        };
        const one = new Taken(marks, tell, () => alive!(), (error) => (error ? reject(error) : resolve()));
        signal.addEventListener("abort", () => {
          one.dropped = true;
          reject(new DOMException("aborted", "AbortError"));
        });
        taken.push(one);
      }),
    },
    feeds: ["list"],
    heard: hears,
    signedOut: () => out++,
  });
}

beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_800_000_000_000 });
  [taken, heard, out] = [[], [], 0];
  make();
});
afterEach(() => {
  held.end();
  mock.timers.reset();
});

test("held once it has said what was missed and shown that small pieces come through", async () => {
  assert.equal(held.is, "away");
  held.begin();
  held.begin();
  assert.equal(taken.length, 1);
  assert.deepEqual(last().marks, { list: null });
  last().tell("t-s-1");
  assert.equal(held.is, "away", "a proxy may still hold back what is small");
  await pass(1);
  last().sign();
  assert.equal(held.is, "held");
  last().tell("t-s-2");
  assert.deepEqual(heard, ["t-s-1", "t-s-2"]);
  for (let minutes = 0; minutes < 10; minutes++) {
    await pass(50);
    last().sign();
  }
  assert.equal(taken.length, 1);
  assert.equal(held.is, "held");
});

test("in the background nothing is held, and in front again it goes on from the mark", async () => {
  held.begin();
  await last().opens("t-s-7");
  sees("hidden");
  assert.equal(held.is, "away");
  assert.ok(taken[0]!.dropped);
  await pass(1000);
  assert.equal(taken.length, 1);
  sees("visible");
  assert.equal(taken.length, 2);
  assert.deepEqual(last().marks, { list: "t-s-7" });
  // What the old one still says is nobody's.
  taken[0]!.tell("t-s-99");
  taken[0]!.sign();
  taken[0]!.sign();
  assert.equal(held.is, "away");
  taken[0]!.ends();
  await settle();
  assert.deepEqual(heard, ["t-s-7"]);
  await last().opens("t-s-8");
  assert.equal(held.is, "held");
  assert.equal(taken.length, 2);
});

test("begun in the background it waits for the front", async () => {
  sees("hidden");
  held.begin();
  await pass(100);
  assert.equal(taken.length, 0);
  sees("visible");
  assert.equal(taken.length, 1);
});

test("a line that is lost is taken again after 1, 2, 10 and then every 60 seconds, and from the start once it held", async () => {
  held.begin();
  await last().opens("t-s-3");
  let at = 1;
  for (const seconds of [1, 2, 10, 60, 60]) {
    last().ends(new TypeError("network"));
    await settle();
    assert.equal(held.is, "away");
    await pass(seconds - 1);
    assert.equal(taken.length, at, `not before ${seconds} s`);
    await pass(1);
    assert.equal(taken.length, ++at, `after ${seconds} s`);
    assert.deepEqual(last().marks, { list: "t-s-3" });
  }
  await last().opens();
  last().ends(new Refused(502));
  await pass(1);
  assert.equal(taken.length, ++at);
});

test("without a sign for 75 seconds it is dead", async () => {
  held.begin();
  await last().opens();
  await pass(74);
  assert.equal(held.is, "held");
  await pass(1);
  assert.equal(held.is, "away");
  assert.ok(taken[0]!.dropped);
  await pass(1);
  assert.equal(taken.length, 2);
});

test("answers that are held back: after two tries it is left alone for five minutes", async () => {
  held.begin();
  await pass(5);
  assert.ok(taken[0]!.dropped, "the first message did not come within five seconds");
  await pass(1);
  assert.equal(taken.length, 2);
  await pass(5);
  assert.ok(taken[1]!.dropped);
  await pass(299);
  assert.equal(taken.length, 2);
  await pass(1);
  assert.equal(taken.length, 3);
  // One more in vain, and it is five minutes again; one that carries, and it is as if nothing had been.
  await pass(5 + 299);
  assert.equal(taken.length, 3);
  await pass(1);
  assert.equal(taken.length, 4);
  await last().opens();
  assert.equal(held.is, "held");
  last().ends();
  await pass(1);
  assert.equal(taken.length, 5);
});

test("only the small pieces are held back: the same", async () => {
  held.begin();
  last().tell("t-s-1");
  await pass(4);
  assert.equal(taken[0]!.dropped, false);
  await pass(1);
  assert.ok(taken[0]!.dropped);
  assert.equal(held.is, "away");
  await pass(1);
  last().tell("t-s-1");
  await pass(5);
  await pass(299);
  assert.equal(taken.length, 2);
  await pass(1);
  assert.equal(taken.length, 3);
});

test("every line is cut at once: the same", async () => {
  for (const [says, error] of [[true, undefined], [true, new TypeError("network")], [false, undefined]] as const) {
    held.end();
    taken = [];
    make();
    const cut = () => {
      if (says) last().tell("t-s-1");
      last().ends(error);
    };
    held.begin();
    cut();
    await pass(1);
    assert.equal(taken.length, 2);
    cut();
    await pass(299);
    assert.equal(taken.length, 2);
    await pass(1);
    assert.equal(taken.length, 3);
    // Once one has carried, those before it do not count any more.
    await last().opens();
    last().ends(error);
    await pass(1);
    assert.equal(taken.length, 4);
    cut();
    await pass(2);
    assert.equal(taken.length, 5);
  }
});

test("a server that knows no lines is asked again after five minutes, or when the page comes to the front", async () => {
  held.begin();
  last().ends(new Refused(404));
  await pass(299);
  // Begun already: that is no reason to try it again.
  held.begin();
  assert.equal(taken.length, 1);
  sees("hidden");
  sees("visible");
  assert.equal(taken.length, 2);
  last().ends(new Refused(404));
  await pass(299);
  assert.equal(taken.length, 2);
  await pass(1);
  assert.equal(taken.length, 3);
});

test("signed out: no line until it is begun again, and then from nothing", async () => {
  held.begin();
  await last().opens("t-s-5");
  last().ends(new Refused(401));
  await settle();
  assert.equal(out, 1);
  await pass(1000);
  network.dispatchEvent(new Event("online"));
  sees("hidden");
  sees("visible");
  assert.equal(taken.length, 1);
  held.begin();
  assert.equal(taken.length, 2);
  assert.deepEqual(last().marks, { list: null });
});

test("back on the network, or after a sleep, the line is another one", async () => {
  held.begin();
  await last().opens("t-s-5");
  network.dispatchEvent(new Event("online"));
  assert.ok(taken[0]!.dropped);
  assert.equal(taken.length, 2);
  await last().opens("t-s-6");
  // The clock went on and nothing ran: no timer knows of it.
  const now = Date.now;
  Date.now = () => now() + 3_600_000;
  await pass(10);
  Date.now = now;
  assert.ok(taken[1]!.dropped);
  assert.equal(taken.length, 3);
  assert.deepEqual(last().marks, { list: "t-s-6" });
});

test("whoever waits for the first word gets it, or learns in time that it does not come", async () => {
  assert.equal(await held.first(700), false, "nothing was begun");
  held.begin();
  const told = held.first(700);
  last().tell("t-s-1");
  assert.equal(await told, true);
  assert.equal(await held.first(700), true, "said already");
  await pass(1);
  last().sign();

  sees("hidden");
  assert.equal(await held.first(700), false);
  sees("visible");
  const slow = held.first(700);
  await pass(1);
  assert.equal(await slow, false);

  sees("hidden");
  sees("visible");
  const refused = held.first(700);
  last().ends(new Refused(404));
  assert.equal(await refused, false);
  sees("hidden");
  sees("visible");
  assert.equal(await held.first(700), false, "where none gets through nobody waits for it");
  assert.equal(taken.at(-1)!.dropped, false, "but it is tried");
});

test("what the page could not take in is not known: it comes again", async () => {
  const reported: unknown[] = [];
  Object.assign(globalThis, { reportError: (error: Error) => reported.push(error.message) });
  let fails = true;
  make((news) => {
    if (fails) throw new Error("a fault");
    heard.push(news.mark);
  });
  held.begin();
  last().tell("t-s-4");
  await settle();
  assert.deepEqual(reported, ["a fault"], "and whoever looks for it finds it");
  assert.ok(taken[0]!.dropped, "the server would hold it on for nobody");
  fails = false;
  await pass(1);
  assert.equal(taken.length, 2);
  assert.deepEqual(last().marks, { list: null });
  last().tell("t-s-4");
  assert.deepEqual(heard, ["t-s-4"]);
});
