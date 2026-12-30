// Holding the line: one for each window that can be seen, and none in the background. A line that cannot be held is no
// failure. The page is told that nothing is held, asks by its own clock as if there were no lines, and it is tried
// again now and then.
import { Refused, type Marks, type News, type Truth } from "./wire.ts";

const SECOND = 1000;
/** How long the first message may take, and the first sign of life after it. A proxy that holds small pieces back is
    found out by the second. */
const PROOF = 5 * SECOND;
/** A line that is there gives a sign every 50 seconds. */
const DEAD = 75 * SECOND;
/** When a line that was lost is taken again: after the first time, the second and so on. */
const AGAIN = [1, 2, 10, 60].map((seconds) => seconds * SECOND);
/** Where lines do not get through they are not tried all the time. */
const LATER = 300 * SECOND;
/** Opened and lost this often in a row before it was proven, a line does not get through. */
const POOR = 2;
/** How often it is looked whether the machine has slept, and how late such a look is after a sleep. */
const PULSE = 10 * SECOND;
const SLEPT = 30 * SECOND;

export interface Line {
  /** "held": there is a line, and it has shown that it carries, so what is new comes by itself. "away": the page has to
      ask by its own clock. */
  readonly is: "held" | "away";
  /** From now on a line is held whenever the page can be seen. */
  begin(): void;
  /** No line any more, until the next `begin`. What is known is forgotten. */
  end(): void;
  /** Takes the line at once if there is none, and resolves to whether it has said within that many ms what is new. */
  first(patience: number): Promise<boolean>;
}

export function line<T>(app: {
  truth: Truth<T>;
  feeds: string[];
  heard(news: News<T>): void;
  /** The server was heard, whatever it said. */
  alive?(): void;
  /** The server does not know this device any more. Nothing is held until the next `begin`. */
  signedOut(): void;
}): Line {
  const none = (): Marks => Object.fromEntries(app.feeds.map((feed) => [feed, null]));
  let marks = none();
  let wanted = false;
  let held = false;
  /** Puts down the line there is, also one that is not proven yet. */
  let hung: AbortController | null = null;
  /** Whether it has said what was missed. */
  let told = false;
  let waiting: ((told: boolean) => void)[] = [];
  let lost = 0;
  let poor = 0;
  let next: ReturnType<typeof setTimeout> | undefined;

  const visible = () => document.visibilityState === "visible";
  function answer(whether: boolean) {
    const all = waiting;
    waiting = [];
    for (const each of all) each(whether);
  }

  function drop() {
    clearTimeout(next);
    const was = hung;
    hung = null;
    held = told = false;
    was?.abort();
    answer(false);
  }

  async function take() {
    clearTimeout(next);
    if (!wanted || hung || !visible()) return;
    const mine = (hung = new AbortController());
    /** How often it was heard: once is what was missed, twice is a line that carries. */
    let times = 0;
    let watch = setTimeout(() => mine.abort(), PROOF);
    const heard = () => {
      if (hung !== mine) return;
      times++;
      clearTimeout(watch);
      watch = setTimeout(() => mine.abort(), times < 2 ? PROOF : DEAD);
      if (times > 1) {
        held = true;
        lost = poor = 0;
      }
      app.alive?.();
    };
    let failure: unknown = null;
    try {
      await app.truth.hold(marks, (news) => {
        heard();
        // Either callback may end this line and start another.
        if (hung !== mine) return;
        try {
          app.heard(news);
        } catch (error) {
          // Not taken in, so it is not known: it comes again with the next line. Whoever looks for the fault finds it.
          reportError(error);
          throw error;
        }
        if (hung !== mine) return;
        marks = Object.fromEntries(app.feeds.map((feed) => [feed, news.mark]));
        told = true;
        answer(true);
      }, mine.signal, heard);
    } catch (error) {
      failure = error;
    }
    clearTimeout(watch);
    // Put down here, or another one has taken its place.
    if (hung !== mine) return;
    hung = null;
    held = told = false;
    const status = failure instanceof Refused ? failure.status : 0;
    if (status === 401) {
      end();
      return app.signedOut();
    }
    // Nobody there, or only a proxy with nobody behind it: that passes. A "no" stays one for a while.
    const away = [0, 502, 503, 504].includes(status);
    if (!away) poor = POOR;
    // Taken, and then nothing more or not in time.
    else if (times === 1 || (times < 1 && (!failure || mine.signal.aborted))) poor++;
    // It may have ended here and not on the wire: with a message that could not be taken in.
    mine.abort();
    next = setTimeout(take, poor >= POOR ? LATER : AGAIN[Math.min(lost++, AGAIN.length - 1)]);
    answer(false);
  }

  function end() {
    wanted = false;
    marks = none();
    lost = poor = 0;
    drop();
  }

  /** What is there may be dead without saying so. */
  function anew() {
    drop();
    pulse = Date.now();
    lost = 0;
    void take();
  }

  document.addEventListener("visibilitychange", () => (visible() ? anew() : drop()));
  addEventListener("online", anew);
  // A machine that wakes up finds its line dead, and would wait long for a sign of it.
  let pulse = Date.now();
  setInterval(() => {
    if (hung && Date.now() - pulse > SLEPT) anew();
    pulse = Date.now();
  }, PULSE);

  return {
    get is() { return held ? "held" : "away"; },
    begin() {
      if (wanted) return;
      wanted = true;
      void take();
    },
    end,
    first(patience) {
      void take();
      if (told) return Promise.resolve(true);
      if (!hung || poor >= POOR) return Promise.resolve(false);
      return new Promise((resolve) => {
        waiting.push(resolve);
        setTimeout(() => resolve(false), patience);
      });
    },
  };
}
