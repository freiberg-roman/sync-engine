// node --test web/text.test.ts
// Longer: TEXT_PLAYS=50000 node --test web/text.test.ts. One play again: TEXT_SEED=4711, the seed that a failure names.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { apply, lines, merge, stamp, type Aside, type Edit } from "./text.ts";

const PLAYS = Number(process.env.TEXT_PLAYS ?? 2000);
const ONE = process.env.TEXT_SEED === undefined ? undefined : Number(process.env.TEXT_SEED);
type Random = (below: number) => number;

/** The same numbers for the same seed, everywhere. */
function random(seed: number): Random {
  let now = Math.imul(seed + 1, 0x9e3779b1) >>> 0 || 1;
  return (below) => {
    now = (now ^ (now << 13)) >>> 0;
    now = (now ^ (now >>> 17)) >>> 0;
    now = (now ^ (now << 5)) >>> 0;
    return now % below;
  };
}

/** Plays all of them and then says how many went wrong, with which seeds, and shows the first. */
function play(name: string, round: (r: Random, seed: number) => void, times = PLAYS) {
  test(`${name} (${ONE === undefined ? times : 1} plays)`, () => {
    const failed: [number, Error][] = [];
    for (let seed = ONE ?? 0; seed < (ONE === undefined ? times : ONE + 1); seed++) {
      try {
        round(random(seed), seed);
      } catch (error) {
        failed.push([seed, error as Error]);
      }
    }
    if (!failed.length) return;
    const [seed, error] = failed[0]!;
    throw new Error(`${failed.length} of ${times} went wrong, seeds ${failed.slice(0, 12).map(([each]) => each).join(", ")}. Seed ${seed}: ${error.message}`);
  });
}

/** Merges, and looks that it is the same whichever of the two is called mine. */
function both(base: string, mine: string, theirs: string, later: "mine" | "theirs" = "mine") {
  const met = merge(base, mine, theirs, later);
  assert.deepEqual(merge(base, theirs, mine, later === "mine" ? "theirs" : "mine"), met, "who is called mine must not matter");
  return met;
}

// The cases that a Rust half can run as well.

interface Case { name: string; base: string; mine: string; theirs: string; later: "mine" | "theirs"; text: string; aside: Aside[] }
const cases = <T>(file: string) => (JSON.parse(readFileSync(new URL(`../cases/text/${file}`, import.meta.url), "utf8")) as { cases: T[] }).cases;

for (const file of ["different.json", "collisions.json", "shapes.json"])
  for (const each of cases<Case>(file)) test(`${file}: ${each.name}`, () => assert.deepEqual(both(each.base, each.mine, each.theirs, each.later), { text: each.text, aside: each.aside }));

for (const each of cases<{ name: string; from: string; to: string; edits: Edit[]; stamp: string }>("lines.json"))
  test(`lines.json: ${each.name}`, () => {
    assert.deepEqual(lines(each.from, each.to), each.edits);
    assert.equal(stamp(each.from), each.stamp);
    assert.equal(apply(each.from, each.edits, each.stamp), each.to);
  });

// Notes made up of words that occur once each, so that each can be followed.

const WORD = /(?<![<\/\w])[a-z]+\d+/g;
const words = (text: string): string[] => text.match(WORD) ?? [];

/** Whether every tag that is opened is closed, in order. Written apart from the one in `text.ts`. */
function fits(text: string): boolean {
  const open: string[] = [];
  for (const [, slash, name] of text.matchAll(/<(\/?)([a-z][a-z0-9]*)[^<>]*>/g)) {
    if (!slash) open.push(name!);
    else if (open.pop() !== name) return false;
  }
  return !open.length;
}

/** A few words that come again and again, as in any language. */
const COMMON = ["the", "a", "is", "of", "and", "to", "tap", "water", "in", "not", "it", "house"];

/** A note as the vault's standard has it: a paragraph, an item, a row is one line. In one of three the words are
    those that come again and again: there only what the hands wrote can be followed. */
function note(r: Random): string {
  let n = 0;
  const plain = !r(3), some = (count: number) => Array.from({ length: count }, () => (plain ? COMMON[r(COMMON.length)] : `b${++n}`)).join(" ");
  const out = [`<h1>${some(2)}</h1>`, ""];
  for (let left = 4 + r(5); left; left--) {
    const kind = r(6);
    if (kind < 2) out.push(`<p>${some(4 + r(12))}.</p>`, "");
    else if (kind === 2) out.push("<ul>", ...Array.from({ length: 2 + r(4) }, () => `  <li>${some(1 + r(6))}</li>`), "</ul>", "");
    else if (kind === 3) out.push(`<details class="card" id="b${++n}">`, `  <summary>${some(3 + r(3))}</summary>`, `  <p>${some(2 + r(5))}</p>`, "</details>", "");
    else if (kind === 4) out.push(`<p>${some(3)} <strong>${some(2)}</strong> ${some(2)} $b${++n} = b${++n}$ ${some(2)}</p>`, "");
    else out.push("<table>", ...Array.from({ length: 2 + r(2) }, () => `  <tr><td>${some(1)}</td><td>${some(1)}</td></tr>`), "</table>", "");
  }
  return out.join("\n");
}

/** What a hand does to a note, by name. Each gives the text back as it was where it finds nothing to do. */
const pick = <T>(r: Random, list: readonly T[]): T | undefined => list[r(list.length || 1)];
const places = (list: string[], fit: RegExp) => list.flatMap((line, i) => (fit.test(line) ? [i] : []));
function blocks(list: string[]): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0, from = -1; i <= list.length; i++) {
    if (list[i]?.trim()) from = from < 0 ? i : from;
    else if (from >= 0) out.push([from, i]), (from = -1);
  }
  return out;
}
const byLine = (change: (list: string[], r: Random, fresh: () => string) => void) => (text: string, r: Random, fresh: () => string) => {
  const list = text.split("\n");
  change(list, r, fresh);
  return list.join("\n");
};
const byWord = (change: (before: string, word: string, after: string, r: Random, fresh: () => string) => string) => (text: string, r: Random, fresh: () => string) => {
  const at = pick(r, [...text.matchAll(/(?<=[ >$])[a-z]+\d*(?=[ <$.])/g)]);
  return at ? change(text.slice(0, at.index), at[0], text.slice(at.index + at[0].length), r, fresh) : text;
};
const DEEDS: Record<string, (text: string, r: Random, fresh: () => string) => string> = {
  word: byWord((before, _, after, __, fresh) => before + fresh() + after),
  insert: byWord((before, word, after, _, fresh) => `${before}${fresh()} ${word}${after}`),
  drop: byWord((before, _, after) => before + after.replace(/^ /, "")),
  bold: byWord((before, word, after, r) => {
    if ((before.slice(before.lastIndexOf("\n") + 1).match(/\$/g) ?? []).length % 2) return before + word + after;
    const more = after.match(/^(?: [a-z]+\d*){0,2}/)![0], tag = r(2) ? "strong" : "em";
    return `${before}<${tag}>${word}${more}</${tag}>${after.slice(more.length)}`;
  }),
  formula: (text, _, fresh) => text.replace(/\$[^$\n]+\$/, () => `$${fresh()}$`),
  dropLine: byLine((list, r) => {
    const at = pick(r, places(list, /^\s*<(?:li|tr|p)>/));
    if (at !== undefined) list.splice(at, 1);
  }),
  rewrite: byLine((list, r, fresh) => {
    const at = pick(r, places(list, /^<p>/));
    if (at !== undefined) list[at] = `<p>${Array.from({ length: 3 + r(5) }, fresh).join(" ")}</p>`;
  }),
  item: byLine((list, r, fresh) => {
    const at = pick(r, places(list, /^\s*<li>/));
    if (at !== undefined) list.splice(at + r(2), 0, `  <li>${fresh()} ${fresh()}</li>`);
  }),
  paragraph: byLine((list, r, fresh) => void list.splice(pick(r, blocks(list))?.[1] ?? 0, 0, "", `<p>${fresh()} ${fresh()} ${fresh()}</p>`)),
  card: byLine((list, r, fresh) =>
    void list.splice(pick(r, blocks(list))?.[1] ?? 0, 0, "", `<details class="card" id="${fresh()}">`, `  <summary>${fresh()}</summary>`, `  <p>${fresh()}</p>`, "</details>"),
  ),
  split: byLine((list, r) => {
    const at = pick(r, places(list, /^<p>[a-z0-9 .]+ [a-z0-9 .]+<\/p>$/));
    if (at === undefined) return;
    const cut = pick(r, [...list[at]!.matchAll(/ /g)])!.index;
    list.splice(at, 1, `${list[at]!.slice(0, cut)}</p>`, "", `<p>${list[at]!.slice(cut + 1)}`);
  }),
  joinUp: byLine((list) => {
    const at = list.findIndex((line, i) => /^<p>.*<\/p>$/.test(line) && list[i + 1] === "" && /^<p>.*<\/p>$/.test(list[i + 2] ?? ""));
    if (at >= 0) list.splice(at, 3, `${list[at]!.slice(0, -4)} ${list[at + 2]!.slice(3)}`);
  }),
  wrapLines: byLine((list, r) => {
    const block = pick(r, blocks(list));
    if (block) list.splice(block[1], 0, "</div>"), list.splice(block[0], 0, '<div class="grid">');
  }),
  wrapWithin: byLine((list, r) => {
    const block = pick(r, blocks(list));
    if (block) (list[block[1] - 1] += "</div>"), (list[block[0]] = `<div>${list[block[0]]}`);
  }),
  dropBlock: byLine((list, r) => {
    const all = blocks(list), block = pick(r, all);
    if (block && all.length > 2) list.splice(block[0], block[1] - block[0] + 1);
  }),
  moveBlock: byLine((list, r) => {
    const all = blocks(list), block = pick(r, all);
    if (!block || all.length < 3) return;
    const run = list.splice(block[0], block[1] - block[0] + 1);
    if (run.at(-1)?.trim()) run.push("");
    list.splice((pick(r, places(list, /^$/)) ?? list.length - 1) + 1, 0, ...run);
  }),
  moveItem: byLine((list, r) => {
    const at = pick(r, places(list, /^\s*<li>/));
    if (at === undefined) return;
    const [line] = list.splice(at, 1);
    list.splice((pick(r, places(list, /^\s*<li>/)) ?? at) + r(2), 0, line!);
  }),
};
const names = Object.keys(DEEDS);

/** `deeds` things that one hand does, one after the other. Its new words begin with `who`. */
function hand(text: string, who: string, deeds: number, r: Random, told: string[], first = 0): string {
  let n = first;
  const fresh = () => `${who}${++n}`;
  for (; deeds; deeds--) {
    const name = pick(r, names)!;
    told.push(`${who}:${name}`);
    text = DEEDS[name]!(text, r, fresh);
  }
  return text;
}

/** What is wrong with a text that two hands made. `chance`: how many new words may stand twice, if both hands had them. */
function judge(base: string, mine: string, theirs: string, met: { text: string; aside: Aside[] }, chance = 0) {
  const count = new Map<string, number>();
  for (const word of words(met.text)) count.set(word, (count.get(word) ?? 0) + 1);
  const [was, one, other, put] = [base, mine, theirs, met.aside.map((each) => each.words).join("\n")].map((text) => new Set(words(text))) as [Set<string>, Set<string>, Set<string>, Set<string>];
  const wrong: string[] = [];
  for (const [word, times] of count) {
    if (times > 1 && (was.has(word) || times > 2)) wrong.push(`${word} stands ${times} times`);
    if (!one.has(word) && !other.has(word)) wrong.push(`${word} is from nobody`);
  }
  const twice = [...count].filter(([word, times]) => times === 2 && !was.has(word)).map(([word]) => word);
  if (twice.length > chance) wrong.push(`${twice.join(", ")} stand twice`);
  for (const word of new Set([...one, ...other])) {
    if (count.has(word) || put.has(word)) continue;
    if (!was.has(word)) wrong.push(`${word}, which one of them wrote, is gone without a word`);
    else if (one.has(word) && other.has(word)) wrong.push(`${word}, which both left alone, is gone`);
  }
  // A line that stands once with everybody stands once, whatever words it is made of.
  const times = (text: string, line: string) => text.split("\n").filter((each) => each.trim() === line).length;
  for (const line of new Set(met.text.split("\n").map((each) => each.trim()).filter((each) => each.split(" ").length > 3)))
    if (times(met.text, line) > 1 && [base, mine, theirs].every((text) => times(text, line) === 1)) wrong.push(`a line stands twice: ${line}`);
  if (fits(base) && fits(mine) && fits(theirs) && !fits(met.text)) wrong.push("the tags do not fit");
  return wrong;
}

play("whatever two hands do to a note: nothing lost, nothing doubled, nothing from nobody, the tags fit", (r) => {
  const base = note(r), told: string[] = [];
  const mine = hand(base, "m", 1 + r(4), r, told), theirs = hand(base, "t", 1 + r(4), r, told);
  for (const later of ["mine", "theirs"] as const) {
    const met = both(base, mine, theirs, later), wrong = judge(base, mine, theirs, met);
    assert.ok(!wrong.length, `${wrong.join("; ")}\n${told.join(" ")}, later: ${later}\n--- base\n${base}\n--- mine\n${mine}\n--- theirs\n${theirs}\n--- text\n${met.text}\n--- aside ${JSON.stringify(met.aside)}`);
  }
});

play("the same after an answer that was lost: both begin with something the base does not have", (r) => {
  const base = note(r), told: string[] = [], start = hand(base, "s", 1 + r(3), r, told);
  const mine = hand(start, "m", r(4), r, told), theirs = hand(start, "t", r(3), r, told);
  for (const later of ["mine", "theirs"] as const) {
    const met = both(base, mine, theirs, later), wrong = judge(base, mine, theirs, met, 2);
    assert.ok(!wrong.length, `${wrong.join("; ")}\n${told.join(" ")}, later: ${later}\n--- base\n${base}\n--- mine\n${mine}\n--- theirs\n${theirs}\n--- text\n${met.text}\n--- aside ${JSON.stringify(met.aside)}`);
  }
});

/** A text as a table of words, each touched by one hand at most: so what has to come out can be written down. */
type Touch = (word: string, fresh: string) => string;
const TOUCHES: Touch[] = [(_, fresh) => fresh, (word, fresh) => `${word} ${fresh}`, (word, fresh) => `${fresh}, ${word}`, (word) => `<em>${word}</em>`];

play("different words of the same lines, touched in the same moment: exactly both, nothing aside, whoever was later", (r) => {
  // The same word does not stand again among the next three: which of two was changed cannot be told from the text.
  const lines = Array.from({ length: 2 + r(6) }, () => {
    const row: string[] = [];
    for (const count = 6 + r(9); row.length < count; ) row.push(pick(r, COMMON.filter((word) => !row.slice(-3).includes(word)))!);
    return row;
  });
  const all = lines.flatMap((line, i) => line.map((_, k) => `${i}.${k}`)), touched = [new Map<string, string>(), new Map<string, string>()] as const, deeds = new Map<string, [number, number]>();
  for (let n = 2 + r(7); n; n--) {
    const cell = all.splice(r(all.length), 1)[0]!, [i, k] = cell.split(".").map(Number) as [number, number], who = n % 2, how = r(TOUCHES.length);
    // One adding after a word and the other before the next one add at the same place: either order is right.
    const [left, right] = [k - 1, k + 1].map((next) => deeds.get(`${i}.${next}`) ?? [who, -1]) as [[number, number], [number, number]];
    if ((how === 2 && left[0] !== who && left[1] === 1) || (how === 1 && right[0] !== who && right[1] === 2)) continue;
    // And "is m1 m2" out of "is not" does not say which of the two came for the "not".
    if (left[0] === who && left[1] >= 0 && left[1] + how < 3 && left[1] * how === 0 && left[1] !== how) continue;
    if (right[0] === who && right[1] >= 0 && right[1] + how < 3 && right[1] * how === 0 && right[1] !== how) continue;
    deeds.set(cell, [who, how]);
    touched[who]!.set(cell, TOUCHES[how]!(lines[i]![k]!, `${"mt"[who]}${n}`));
  }
  const form = r(3), end = r(4) ? "\n" : "", eol = r(5) ? "\n" : "\r\n";
  const put = (...sets: ReadonlyMap<string, string>[]) => {
    const rows = lines.map((line, i) => line.map((word, k) => sets.map((set) => set.get(`${i}.${k}`)).find((found) => found !== undefined) ?? word).join(" "));
    const text = form === 0 ? rows.map((row) => `<p>${row}.</p>`).join("\n\n") : form === 1 ? `<ul>\n${rows.map((row) => `  <li>${row}</li>`).join("\n")}\n</ul>` : rows.join("\n");
    return (text + end).replaceAll("\n", eol);
  };
  const [base, mine, theirs, wanted] = [put(), put(touched[0]), put(touched[1]), put(...touched)];
  for (const later of ["mine", "theirs"] as const) assert.deepEqual(both(base, mine, theirs, later), { text: wanted, aside: [] }, `base: ${base}\nmine: ${mine}\ntheirs: ${theirs}`);
});

play("the same word changed by both: the later one's stands, the other's is put aside, and nothing else moves", (r) => {
  const row = Array.from({ length: 5 + r(12) }, (_, i) => (r(3) ? COMMON[r(COMMON.length)]! : `b${i}`)), at = r(row.length);
  const text = (word: string) => `<h1>x</h1>\n\n<p>${row.map((each, i) => (i === at ? word : each)).join(" ")}</p>\n`;
  const met = both(text(row[at]!), text("m1"), text("t1"), "mine");
  assert.equal(met.text, text("m1"));
  assert.deepEqual(met.aside.map((each) => each.words), ["t1"]);
  assert.ok(met.aside[0]!.before.length < 50 && met.aside[0]!.after.length < 50, "one line is enough to show it");
  assert.equal(merge(text(row[at]!), text("m1"), text("t1"), "theirs").text, text("t1"));
});

play("what one hand did where the other was not comes out as that hand has it", (r) => {
  const base = note(r), told: string[] = [], mine = hand(base, "m", 1 + r(5), r, told), last = "<p>t1 t2</p>\n";
  for (const later of ["mine", "theirs"] as const) {
    // The other hand added a line at the very end; with a rule between, so that nothing can stand at the same place.
    const met = both(`${base}<hr class="end">\n`, `${mine}<hr class="end">\n`, `${base}<hr class="end">\n${last}`, later);
    assert.deepEqual(met, { text: `${mine}<hr class="end">\n${last}`, aside: [] }, told.join(" "));
  }
  assert.deepEqual(merge(base, mine, base, "theirs"), { text: mine, aside: [] });
  assert.deepEqual(merge(base, base, mine, "mine"), { text: mine, aside: [] });
  assert.deepEqual(merge(base, mine, mine, "mine"), { text: mine, aside: [] });
});

// Lines.

/** The length of the longest common part, by the book: slow and plain. */
function common(a: string[], b: string[]): number {
  let row = new Array<number>(b.length + 1).fill(0);
  for (const one of a) {
    const next = [0];
    b.forEach((other, j) => next.push(one === other ? row[j]! + 1 : Math.max(row[j + 1]!, next[j]!)));
    row = next;
  }
  return row[b.length]!;
}

play("edits by line make the one text the other, and are as few as can be", (r) => {
  const few = () => Array.from({ length: r(14) }, () => ["", "a", "b", "c", "</ul>", "d\r"][r(6)]!).join("\n");
  const [from, to] = r(2) ? [few(), few()] : ((base) => [base, hand(base, "m", 1 + r(6), r, [])])(note(r));
  const edits = lines(from!, to!), [a, b] = [from!.split("\n"), to!.split("\n")];
  assert.equal(apply(from!, edits, stamp(from!)), to);
  assert.equal(edits.reduce((sum, [, gone]) => sum + gone, 0), a.length - common(a, b), "lines taken out");
  assert.equal(edits.reduce((sum, [, , came]) => sum + came.length, 0), b.length - common(a, b), "lines put in");
  if (from !== to) assert.equal(apply(to!, edits, stamp(from!)), null, "they fit no other text");
  if (from === to) assert.deepEqual(edits, []);
});

test("edits that do not fit are refused, not tried", () => {
  assert.equal(apply("a\nb", [[1, 2, ["x"]]]), null);
  assert.equal(apply("a\nb", [[1, 1, ["x"]], [0, 1, ["y"]]]), null);
  assert.equal(apply("a\nb", [[-1, 1, []]]), null);
  assert.equal(apply("a\nb", [[0, 2, []]]), null);
  assert.equal(apply("a\nb", [[Number.NaN, 0, ["x"]]]), null);
  assert.equal(apply("a\nb", [], stamp("a\nc")), null);
  assert.equal(apply("a\nb", []), "a\nb");
});

// Whatever may stand in a text.

play("any signs at all: it does not throw, and each hand's new word is there or aside", (r) => {
  const SIGNS = ["\n", "\n", "\r\n", "\r", " ", "  ", "\t", "a", "b", "the", "<", ">", "</", "<b>", "</b>", "<p>", "</p>", "<br>", "<svg/>", "$", "$x$", "$$", "&", "&amp;", ";", "é", "e\u0301", "漢字", "🔧", "👩🏽‍🚒", "🇨🇭", "\ud83d", "\udd27", "\0", "\u2028", "_", "1.5", '"', "<!--", "-->"];
  const some = (n: number) => Array.from({ length: n }, () => SIGNS[r(SIGNS.length)]!);
  const base = some(r(40));
  const change = (who: string) => {
    const list = [...base];
    for (let n = r(4); n; n--) list.splice(r(list.length + 1), r(4), ...some(r(4)));
    list.splice(r(list.length + 1), 0, ` ${who}1 `);
    return list.join("");
  };
  const [mine, theirs] = [change("mine"), change("theirs")];
  for (const later of ["mine", "theirs"] as const) {
    const met = both(base.join(""), mine, theirs, later), kept = met.text + met.aside.map((each) => each.words).join("");
    assert.ok(kept.includes("mine1") && kept.includes("theirs1"), JSON.stringify({ base: base.join(""), mine, theirs, met }));
  }
  assert.equal(apply(mine, lines(mine, theirs), stamp(mine)), theirs);
});

// Two devices and an editor that knows nothing of them, on one file.

play(
  "two devices and an outside editor write into one note for a while: in the end all have the same, and every word is there or was said",
  (r) => {
    let file = note(r), n = 0;
    const devices = ["m", "t"].map((who) => ({ who, base: file, text: file })), written: string[] = [], said: string[] = [];
    const add = (text: string, who: string) => {
      const list = text.split("\n"), at = pick(r, places(list, /^\s*<(?:p|li|summary)>/)), word = `${who}${++n}`;
      written.push(word);
      if (at === undefined || !r(4)) list.splice(pick(r, blocks(list))?.[1] ?? 0, 0, "", `<p>${word}</p>`);
      else if (r(2) || !/ /.test(list[at]!.trim())) list[at] = list[at]!.replace(/<\/(?:p|li|summary)>$/, (end) => ` ${word}${end}`);
      else list[at] = list[at]!.replace(/(?<=\S) /, () => ` ${word} `);
      return list.join("\n");
    };
    const sync = (device: (typeof devices)[number]) => {
      if (file !== device.base) {
        const met = both(device.base, device.text, file, r(2) ? "mine" : "theirs");
        said.push(...met.aside.map((each) => each.words));
        (device.text = met.text), (device.base = file);
      }
      file = device.base = device.text;
    };
    for (let round = 0; round < 24; round++) {
      const device = devices[r(2)]!, what = r(6);
      if (what < 3) device.text = add(device.text, device.who);
      else if (what === 3) file = add(file, "e");
      else sync(device);
    }
    for (const device of [...devices, devices[0]!]) sync(device);
    assert.equal(devices[0]!.text, file);
    assert.equal(devices[1]!.text, file);
    const kept = words(`${file}\n${said.join("\n")}`);
    assert.deepEqual(written.filter((word) => !kept.includes(word)), []);
    assert.deepEqual(words(file).filter((word, i, list) => list.indexOf(word) !== i), [], "nothing stands twice");
    assert.ok(fits(file));
  },
  Math.ceil(PLAYS / 4),
);

test("long texts: a lecture changed at both ends, one set in anew throughout, and two that have nothing in common", () => {
  const r = random(1), row = () => `<p>${Array.from({ length: 30 }, () => COMMON[r(COMMON.length)]!).join(" ")}</p>`;
  const long = Array.from({ length: 2500 }, row), text = long.join("\n\n");
  const mine = [`<p>m1</p>`, ...long.slice(0, -1), long.at(-1)!.replace("</p>", " m2</p>")].join("\n\n"), theirs = [long[0]!.replace("<p>", "<p>t1 "), ...long.slice(1), "<p>t2</p>"].join("\n\n");
  const met = both(text, mine, theirs);
  assert.deepEqual(met.aside, []);
  assert.equal(met.text, [`<p>m1</p>`, long[0]!.replace("<p>", "<p>t1 "), ...long.slice(1, -1), long.at(-1)!.replace("</p>", " m2</p>"), "<p>t2</p>"].join("\n\n"));
  const inset = both(text, text.replaceAll("<p>", "  <p>"), text.replace(long[1200]!, long[1200]!.replace("<p>", "<p>t1 ")));
  assert.deepEqual(inset, { text: text.replace(long[1200]!, long[1200]!.replace("<p>", "<p>t1 ")).replaceAll("<p>", "  <p>"), aside: [] });
  const [one, other] = [Array.from({ length: 2500 }, row).join("\n"), Array.from({ length: 2400 }, row).join("\n")], apart = both(text, one, other);
  assert.ok(apart.text.length >= one.length, "the later hand's text stands");
  assert.equal(apply(one, lines(one, other)), other);
});
