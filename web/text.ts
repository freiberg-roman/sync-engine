// A text that two hands wrote in at the same time. `merge` makes one text of both: by line, and by word within a
// line that both changed. `lines` says in lines what turned one text into another, and `apply` does it again.
// Nothing else of the engine needs this file: it is loaded by an app that has texts, when it needs it.

/** What gave way: `words` as they read in the text they were written in, and what stood around them in that line. */
export interface Aside {
  before: string;
  words: string;
  after: string;
}

/** Line `at` of the old text and those after it, `gone` in number, became the lines `came`. Lines are what stands
    between two "\n", so a text that ends with one has an empty last line. All numbers count in the old text. */
export type Edit = [at: number, gone: number, came: string[]];

/** From `from` to `to` of one list became `start` to `end` of the other. */
type Stretch = [from: number, to: number, start: number, end: number];

// What differs.

/** How many steps all comparisons of one call may take, half of them any single one, and what each may take in any
    case. Beyond it (two long texts with little in common) what is left counts as changed altogether: right, though
    not as small as it could be. */
const STEPS = 1.6e7, LEAST = 1e5;
let spare = STEPS;

/** For every piece of `a` its place in `b`, or -1: the longest common part (Myers, in linear space). */
function match(a: readonly string[], b: readonly string[]): Int32Array {
  const names = new Map<string, number>();
  for (const piece of b) if (!names.has(piece)) names.set(piece, names.size);
  const inA = new Set(a), pairs = new Int32Array(a.length).fill(-1);
  // What only one of them has cannot be common.
  const placesA: number[] = [], placesB: number[] = [];
  a.forEach((piece, i) => names.has(piece) && placesA.push(i));
  b.forEach((piece, j) => inA.has(piece) && placesB.push(j));
  const A = Int32Array.from(placesA, (i) => names.get(a[i]!)!), B = Int32Array.from(placesB, (j) => names.get(b[j]!)!);
  const size = A.length + B.length + 3, ahead = new Int32Array(2 * size), back = new Int32Array(2 * size);
  const given = Math.max(LEAST, Math.min(STEPS / 2, spare));
  let steps = given;

  /** A point in the middle of the shortest way through the box, or nothing if that takes too long. */
  const middle = (a0: number, a1: number, b0: number, b1: number): [number, number] | undefined => {
    const n = a1 - a0, m = b1 - b0, apart = n - m, half = (n + m + 1) >> 1;
    ahead.fill(-1, size - half - 1, size + half + 2);
    back.fill(-1, size - half - 1, size + half + 2);
    ahead[size + 1] = back[size + 1] = 0;
    for (let d = 0; d <= half; d++) {
      for (const forward of [true, false]) {
        const own = forward ? ahead : back, other = forward ? back : ahead;
        for (let k = Math.max(-d, d - 2 * m); k <= Math.min(d, 2 * n - d); k += 2) {
          const right = own[size + k - 1]! < 0 ? -1 : own[size + k - 1]! + 1, down = own[size + k + 1]!;
          let x = right <= n && right - k <= m ? right : -1;
          if (down >= x && down - k <= m) x = down;
          if (x < 0 || x < k) {
            own[size + k] = -1;
            continue;
          }
          const from = x;
          if (forward) while (x < n && x - k < m && A[a0 + x] === B[b0 + x - k]) x++;
          else while (x < n && x - k < m && A[a1 - 1 - x] === B[b1 - 1 - x + k]) x++;
          own[size + k] = x;
          if ((steps -= x - from + 1) < 0) return undefined;
          const facing = apart - k, seen = forward ? d - 1 : d;
          if (forward === (apart % 2 !== 0) && Math.abs(facing) <= seen && other[size + facing]! >= 0 && x + other[size + facing]! >= n)
            return forward ? [a0 + x, b0 + x - k] : [a1 - x, b1 - x + k];
        }
      }
    }
    return undefined;
  };

  const boxes: Stretch[] = [[0, A.length, 0, B.length]];
  while (boxes.length) {
    let [a0, a1, b0, b1] = boxes.pop()!;
    while (a0 < a1 && b0 < b1 && A[a0] === B[b0]) pairs[placesA[a0++]!] = placesB[b0++]!;
    while (a0 < a1 && b0 < b1 && A[a1 - 1] === B[b1 - 1]) pairs[placesA[--a1]!] = placesB[--b1]!;
    const point = a0 < a1 && b0 < b1 && middle(a0, a1, b0, b1);
    if (point) boxes.push([a0, point[0], b0, point[1]], [point[0], a1, point[1], b1]);
  }
  spare -= given - steps;
  return pairs;
}

const blank = (piece: string) => !piece.trim();
/** `list.push(...more)` has a limit to how much more can be. */
const add = (list: string[], more: readonly string[]) => {
  for (const piece of more) list.push(piece);
};
const trimmed = (list: readonly string[]) => {
  let from = 0, to = list.length;
  while (from < to && blank(list[from]!)) from++;
  while (from < to && blank(list[to - 1]!)) to--;
  return list.slice(from, to);
};

/** One change can often be told in several ways: a paragraph and the empty line before it, or the one after it. Told
    the same way by both hands, the same change is seen to be the same: here always as far down as it goes. */
function settle(a: readonly string[], b: readonly string[], pairs: Int32Array) {
  for (let i = 0, lastA = -1, lastB = -1; i < a.length; i++) {
    const j = pairs[i]!;
    if (j < 0) continue;
    const gone = i > lastA + 1, came = j > lastB + 1;
    if (came && !gone && b[lastB + 1] === a[i]) pairs[i] = lastB + 1;
    else if (gone && !came && a[lastA + 1] === a[i]) {
      pairs[i] = -1;
      pairs[lastA + 1] = j;
      lastA++, (lastB = j);
      continue;
    }
    (lastA = i), (lastB = pairs[i]!);
  }
}

/** What lies between the pairs. Two lines that were paired though they differ are a stretch of their own. */
function stretches(a: readonly string[], b: readonly string[], pairs: Int32Array): Stretch[] {
  const out: Stretch[] = [];
  let i = 0, j = 0;
  for (let at = 0; at <= a.length; at++) {
    const to = at < a.length ? pairs[at]! : b.length;
    if (to < 0) continue;
    if (at > i || to > j) out.push([i, at, j, to]);
    if (at < a.length && a[at] !== b[to]) out.push([at, at + 1, to, to + 1]);
    (i = at + 1), (j = to + 1);
  }
  return out;
}

function differ(a: readonly string[], b: readonly string[]): Stretch[] {
  const pairs = match(a, b);
  settle(a, b, pairs);
  return stretches(a, b, pairs);
}

// Lines, for the way over the wire.

/** What turns `from` into `to`, in as few lines as it can be said. */
export function lines(from: string, to: string): Edit[] {
  const now = to.split("\n");
  spare = STEPS;
  return differ(from.split("\n"), now).map(([at, end, start, stop]) => [at, end - at, now.slice(start, stop)]);
}

/** A short sign of a text, to be sent along with edits: they fit no other text. */
export function stamp(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return `${text.length.toString(36)}-${(hash >>> 0).toString(36)}`;
}

/** The text after the edits, or `null` if they were not made for it: then the whole text has to be fetched. `version`
    is the `stamp` of the text they were made for. */
export function apply(text: string, edits: readonly Edit[], version?: string): string | null {
  if (version !== undefined && version !== stamp(text)) return null;
  const old = text.split("\n"), out: string[] = [];
  let from = 0;
  for (const [at, gone, came] of edits) {
    if (!(at >= from && gone >= 0 && at + gone <= old.length)) return null;
    for (; from < at; from++) out.push(old[from]!);
    for (const line of came) out.push(line);
    from = at + gone;
  }
  for (; from < old.length; from++) out.push(old[from]!);
  // A text has at least one line, though it may be empty: edits that leave none were not made by `lines`.
  return out.length ? out.join("\n") : null;
}

// Words.

/** What is changed as a whole: a tag, a formula, a sign written as `&amp;`, a word, a picture sign, a gap. */
const PIECES =
  /<\/?[a-z][^<>\n]*>|\$\$[^$\n]+\$\$|\$(?=[^\s$])[^$\n]*?[^\s$\\]\$(?![\p{L}\p{N}])|&#?\w+;|[\p{L}\p{M}\p{N}_]+|(?:\p{Extended_Pictographic}[\p{EMod}\u{FE0F}\u{200D}]*)+|\p{RI}+|\n|[^\S\n]+|[^]/giu;
const pieces = (text: string) => text.match(PIECES) ?? [];
const letter = /[\p{L}\p{N}]/u;
const word = (piece: string) => piece[0] !== "<" && letter.test(piece);
const opens = (piece: string) => /^<[a-z]/i.test(piece), closes = (piece: string) => piece.startsWith("</");
const TAG = /<(\/?)([a-z][^\s<>/]*)[^<>\n]*>/gi;
const EMPTY = /^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/;

/** The tags a piece of text leaves open or closes without having opened them, in their order. Two pieces that are
    the same in this can stand for one another without anything around them coming apart. */
function tags(text: string): string {
  const open: string[] = [];
  if (!text.includes("<")) return "";
  for (const [tag, slash, name] of text.matchAll(TAG)) {
    const what = name!.toLowerCase();
    if (EMPTY.test(what) || tag.endsWith("/>")) continue;
    if (!slash) open.push(what);
    else if (open.at(-1) === what) open.pop();
    else open.push(`/${what}`);
  }
  return open.join(" ");
}

/** What has to come out if two hands began with `was`: the change of the only one who made one. Nothing, if each
    made another one: then there is no telling. */
const due = (was: string, one: string, other: string) => (one === other || other === was ? one : one === was ? other : undefined);

// Two hands.

/** Whether a line says something of its own, so that finding it twice means something. */
const says = (line: string) => letter.test(line.replace(TAG, "")) || /<[^>]*\s(?:id|src)=/i.test(line);
const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((piece, i) => piece === b[i]);

/** Goes through what two hands changed in one list, in order. `alone`: only this hand was here. `both`: the changes
    lie over one another, or add at one spot. What only touches is not a meeting. */
function walk(
  hands: readonly [Stretch[], Stretch[]],
  alone: (hand: 0 | 1, stretch: Stretch) => void,
  both: (from: number, to: number, own: [Stretch[], Stretch[]]) => void,
) {
  const next = [0, 0];
  for (;;) {
    const [one, other] = [hands[0][next[0]!], hands[1][next[1]!]];
    if (!one && !other) return;
    const first = !other || (one && (one[0] - other[0] || one[1] - other[1]) <= 0) ? 0 : 1;
    let [from, to] = hands[first][next[first]!]!;
    const own: [Stretch[], Stretch[]] = [[], []];
    own[first].push(hands[first][next[first]!++]!);
    for (let more = true; more; ) {
      more = false;
      for (const hand of [0, 1] as const) {
        const stretch = hands[hand][next[hand]!];
        if (!stretch) continue;
        const [start, end] = stretch;
        const meets = from === to ? start === from && end === from && hand !== first : start < to && end > from;
        if (!meets) continue;
        (from = Math.min(from, start)), (to = Math.max(to, end));
        own[hand].push(stretch);
        next[hand]!++;
        more = true;
      }
    }
    if (own[0].length && own[1].length) both(from, to, own);
    else for (const stretch of own[first]) alone(first, stretch);
  }
}

/** How a hand's list reads from `from` to `to` of the old one. */
const side = (own: Stretch[], from: number, to: number): [number, number] => {
  const first = own[0]!, last = own.at(-1)!;
  return [first[2] - (first[0] - from), last[3] + (to - last[1])];
};

/** Whether what a hand added stands already in what the other wrote right beside it: then both told the same change
    in different ways, as after an answer that was lost. Of two bare additions the earlier hand's is the one left out. */
function told(
  hand: 0 | 1,
  [from, to, start, end]: Stretch,
  hands: readonly [Stretch[], Stretch[]],
  lists: readonly [readonly string[], readonly string[]],
  old: readonly string[],
  counts: (piece: string) => boolean,
): boolean {
  const added = trimmed(lists[hand].slice(start, end)), theirs = lists[1 - hand]!;
  if (from !== to || !added.some(counts)) return false;
  const beside = (left: number, right: number) => {
    while (left < right && blank(old[left]!)) left++;
    return left === right;
  };
  return hands[1 - hand]!.some(([first, last, a, b]) => {
    if (b - a < added.length || (first === last && hand)) return false;
    if (beside(last, from)) return same(added, trimmed(theirs.slice(a, b)).slice(-added.length));
    return beside(from, first) && same(added, trimmed(theirs.slice(a, b)).slice(0, added.length));
  });
}

/** The line around, for showing what gave way: a few words before it and after it, and no tag cut in two. */
function around(text: string, from: number, to: number): Aside {
  const start = from ? text.lastIndexOf("\n", from - 1) + 1 : 0, end = text.indexOf("\n", to);
  const few = (list: string[]) => {
    let count = 0, length = 0;
    while (count < list.length && length + list[count]!.length <= 48) length += list[count++]!.length;
    return count === list.length ? list : [...list.slice(0, count), "…"];
  };
  return {
    before: few(pieces(text.slice(start, from)).reverse()).reverse().join(""),
    words: text.slice(from, to),
    after: few(pieces(text.slice(to, end < 0 ? text.length : end))).join(""),
  };
}

interface Met {
  text: string;
  aside: Aside[];
}

/** What a hand added within a text, from its first word to its last: that is what has to be kept if it gives way. */
function wrote(own: Stretch[], list: readonly string[], text: string): Aside[] {
  const added = own.filter(([, , start, end]) => list.slice(start, end).some((piece) => !blank(piece)));
  if (!added.length) return [];
  let start = added[0]![2], end = added.at(-1)![3];
  while (blank(list[start]!)) start++;
  while (blank(list[end - 1]!)) end--;
  const upTo = (place: number) => list.slice(0, place).reduce((sum, piece) => sum + piece.length, 0);
  return [around(text, upTo(start), upTo(end))];
}

/** What a hand changed in a text by word. A line of which hardly a word is left was written anew: that "the" stands
    in both does not make two sentences one. */
function reworded(was: readonly string[], now: readonly string[]): Stretch[] {
  const pairs = match(was, now);
  for (let from = 0; from < was.length; ) {
    let to = from, words = 0, left = 0;
    for (; to < was.length && was[to] !== "\n"; to++) if (word(was[to]!)) words++, (left += Number(pairs[to]! >= 0));
    if (words > 3 && left * 4 < words) pairs.fill(-1, from, to);
    from = to + 1;
  }
  settle(was, now, pairs);
  return stretches(was, now, pairs);
}

/** One line (or a few that cannot be told apart) that both changed. `late` is the later hand. */
function meet(was: string, early: string, late: string): Met {
  if (early === late) return { text: late, aside: [] };
  const old = pieces(was), lists = [pieces(early), pieces(late)] as const;
  const hands: [Stretch[], Stretch[]] = [reworded(old, lists[0]), reworded(old, lists[1])];
  const out: string[] = [], aside: Aside[] = [];
  let at = 0;
  const keep = (to: number) => {
    while (at < to) out.push(old[at++]!);
  };
  walk(
    hands,
    (hand, stretch) => {
      keep(stretch[0]);
      const added = lists[hand].slice(stretch[2], stretch[3]);
      if (!told(hand, stretch, hands, lists, old, word)) add(out, added);
      at = stretch[1];
    },
    (from, to, own) => {
      keep(from);
      at = to;
      const [one, other] = [0, 1].map((hand) => lists[hand]!.slice(...side(own[hand]!, from, to))) as [string[], string[]];
      if (same(one, other)) return add(out, one);
      if (from === to) {
        // Two additions at one spot stand one after the other, and what both begin or end with stands once.
        let head = 0, tail = 0;
        const least = Math.min(one.length, other.length);
        while (head < least && one[head] === other[head]) head++;
        while (tail < least - head && one[one.length - 1 - tail] === other[other.length - 1 - tail]) tail++;
        if (!one.slice(0, head).some(word)) head = 0;
        if (!one.slice(one.length - tail).some(word)) tail = 0;
        const [first, second] = [one.slice(head, one.length - tail), other.slice(head, other.length - tail)];
        add(out, one.slice(0, head));
        const [, , start, end] = own[0][0]!, lost = head + tail ? wrote([[from, to, start + head, end - tail]], lists[0], early) : [];
        if (lost.length && !second.every(blank)) {
          // They began as the same words, and then each went on in another way.
          aside.push(...lost);
          return add(out, other.slice(head));
        }
        // A tag stays with the word it was set to: what opens comes last, what closes first.
        const turned = second.every(closes) || (first.every(opens) && !second.every(opens));
        for (const part of turned ? [second, first] : [first, second]) add(out, part);
        return add(out, one.slice(one.length - tail));
      }
      const lost = [0, 1].map((hand) => wrote(own[hand]!, lists[hand]!, hand ? late : early));
      if (lost[0]!.length && lost[1]!.length) {
        aside.push(...lost[0]!);
        add(out, other);
      } else if (lost[0]!.length || lost[1]!.length) add(out, lost[0]!.length ? one : other); // Writing stays over taking away.
      else for (let i = from; i < to; i++) if (![...own[0], ...own[1]].some(([start, end]) => start <= i && i < end)) out.push(old[i]!);
    },
  );
  keep(old.length);
  const text = out.join(""), wanted = due(tags(was), tags(early), tags(late));
  // Two words that ran into one, or a tag that lost its other half: neither hand wrote that. One line stands whole.
  const ran = out.some((piece, i) => i > 0 && /[\p{L}\p{M}\p{N}_]$/u.test(out[i - 1]!) && /^[\p{L}\p{M}\p{N}_]/u.test(piece));
  return ran || tags(text) !== wanted ? whole(hands, lists, early, late) : { text, aside };
}

function whole(hands: [Stretch[], Stretch[]], lists: readonly [readonly string[], readonly string[]], early: string, late: string): Met {
  const lost = wrote(hands[0], lists[0], early);
  return lost.length && !wrote(hands[1], lists[1], late).length ? { text: early, aside: [] } : { text: late, aside: lost };
}

// Lines.

type Bag = Map<string, number>;
const bag = (list: string[]): Bag => {
  const out: Bag = new Map();
  for (const piece of list) out.set(piece, (out.get(piece) ?? 0) + 1);
  return out;
};
/** Takes the words of a list out of a bag, and says how many were in it. */
const take = (from: Bag, list: string[]) => {
  let found = 0;
  for (const piece of list) {
    const left = from.get(piece) ?? 0;
    if (left) found++, from.set(piece, left - 1);
  }
  return found;
};
const mostly = (line: string[], of: Bag) => {
  let found = 0;
  for (const [piece, times] of bag(line)) found += Math.min(times, of.get(piece) ?? 0);
  return found * 2 > line.length;
};

/** How much two lines have in common, by their words: half or more, up to 1, or 0. */
function alike(one: string[], other: string[]): number {
  if (!one.length || !other.length) return 0;
  const common = take(bag(one), other);
  return common * 4 < one.length + other.length ? 0 : (2 * common) / (one.length + other.length);
}

/** What a hand changed in a text by line, and where it can be seen which line became which, line by line. */
function relined(a: readonly string[], b: readonly string[]): Stretch[] {
  const pairs = match(a, b), clusters: Stretch[] = [];
  // Empty lines and bare tags are the same everywhere. That one stands between two changes does not keep them apart.
  for (const [from, to, start, end] of stretches(a, b, pairs)) {
    const last = clusters.at(-1);
    if (last && !a.slice(last[1], from).some(says)) (last[1] = to), (last[3] = end);
    else clusters.push([from, to, start, end]);
  }
  for (const [from, to, start, end] of clusters) {
    const n = to - from, m = end - start, few = n * m <= 2500;
    if (!n || !m || (!few && n !== m)) continue;
    const [was, now] = [a.slice(from, to), b.slice(start, end)].map((list) => list.map((line) => pieces(line).filter(word))) as [string[][], string[][]];
    const found: [number, number][] = [];
    if (!few) was.forEach((line, i) => (a[from + i] === b[start + i] || alike(line, now[i]!)) && found.push([i, i]));
    else {
      // The pairs that have most in common, without crossing.
      const like = was.map((line, i) => now.map((other, j) => (a[from + i] === b[start + j] ? (says(a[from + i]!) ? 1 : 0.01) : alike(line, other))));
      const best = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
      const pair = (i: number, j: number) => (like[i]![j] ? like[i]![j]! + best[i + 1]![j + 1]! : -1);
      for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) best[i]![j] = Math.max(best[i + 1]![j]!, best[i]![j + 1]!, pair(i, j));
      for (let i = 0, j = 0; i < n && j < m; ) {
        if (pair(i, j) === best[i]![j]) found.push([i++, j++]);
        else if (best[i + 1]![j] === best[i]![j]) i++;
        else j++;
      }
    }
    pairs.fill(-1, from, to);
    // Words that went from one line into another: a paragraph was parted, or two became one. That is told by word.
    // A line that stands elsewhere as it was has only been moved.
    const pairedA = new Set(found.map(([i]) => i)), pairedB = new Set(found.map(([, j]) => j));
    const loneA = new Set(a.slice(from, to).filter((_, i) => !pairedA.has(i))), loneB = new Set(b.slice(start, end).filter((_, j) => !pairedB.has(j)));
    const gone = was.filter((_, i) => !pairedA.has(i) && !loneB.has(a[from + i]!)), came = now.filter((_, j) => !pairedB.has(j) && !loneA.has(b[start + j]!));
    const wentTo = (lone: string[][], here: string[][], there: string[][]) => {
      const left = bag([...here, ...lone].flat());
      for (const line of there) take(left, line);
      return (line: string[]) => mostly(line, left);
    };
    const before = found.map(([i]) => was[i]!), after = found.map(([, j]) => now[j]!);
    const went = came.some(wentTo(gone, before, after)) || gone.some(wentTo(came, after, before));
    if (!went) for (const [i, j] of found) pairs[from + i] = start + j;
  }
  settle(a, b, pairs);
  const all = stretches(a, b, pairs), came = new Set(all.flatMap(([, , start, end]) => b.slice(start, end)).filter(says));
  return all.flatMap((each) => (each[2] === each[3] ? parted(a, each, came) : [each]));
}

/** What was taken out beside a block that was only moved is a change of its own. Blocks end at an empty line. */
function parted(a: readonly string[], [from, to, start, end]: Stretch, came: ReadonlySet<string>): Stretch[] {
  const out: Stretch[] = [];
  let begin = from, last: boolean | undefined;
  for (let i = from; i < to; i++) {
    if (blank(a[i]!) || (i > from && !blank(a[i - 1]!))) continue;
    let stop = i;
    while (stop < to && !blank(a[stop]!)) stop++;
    const block = a.slice(i, stop).filter(says), went = block.length > 0 && block.every((line) => came.has(line));
    if (last !== undefined && went !== last) out.push([begin, i, start, end]), (begin = i);
    last = went;
  }
  return [...out, [begin, to, start, end]];
}

/** Lines that both added at one place: all of them, one hand's after the other's, and once what both have. */
function weave(one: readonly string[], other: readonly string[]): string[] {
  const out: string[] = [];
  let i = 0, j = 0, sure = false;
  for (const [from, to, start, end] of [...differ(one, other), [one.length, one.length, other.length, other.length] as Stretch]) {
    for (; i < from; i++) out.push(one[i]!), (sure ||= says(one[i]!));
    add(out, one.slice(from, to)), add(out, other.slice(start, end));
    (i = to), (j = end);
  }
  const apart = [...one, ...other], open = tags(out.join("\n"));
  return sure && (open === tags(one.join("\n")) || open === tags(other.join("\n"))) ? out : apart;
}

/** A place where the text is no longer as it was: lines `from` to `to` of it become `out`. */
interface Place {
  from: number;
  to: number;
  /** How the earlier and the later hand have it. */
  hands: [string[], string[]];
  /** Who was here: one of them, or both (2). */
  who: 0 | 1 | 2;
  out: string[];
  aside: Aside[];
  /** A block that was moved here has brought what gave way in it. */
  brought?: true;
  /** The later hand's lines stand, whatever the other did. */
  gave?: true;
}

const closed = (list: string[]) => tags(list.join("\n")) === "";
const wordsOf = (list: readonly string[]) => list.flatMap((line) => pieces(line).filter(word));

/** Where a block stands in a list, as it was or reworded: the run of as many lines that has most in common with it.
    `looks`: how many lines may still be read for that. */
function find(list: readonly string[], block: readonly string[], looks: { left: number }): number {
  const runs = list.length - block.length + 1;
  for (let i = 0; i < runs; i++) if (block.every((line, k) => list[i + k] === line)) return i;
  if (runs < 1 || (looks.left -= runs * block.length) < 0) return -1;
  const of = wordsOf(block);
  let place = -1, most = 0;
  for (let i = 0; i < runs; i++) {
    const run = list.slice(i, i + block.length), like = blank(run[0]!) || blank(run.at(-1)!) ? 0 : alike(of, wordsOf(run));
    if (like > most) (most = like), (place = i);
  }
  return place;
}

/** A block that was moved is one block. If the other hand changed it where it was, the change goes with it; if both
    moved it, it stands where the later hand put it. */
function moved(places: Place[], old: readonly string[]) {
  const grown = new Set<Place>(), looks = { left: 20_000 };
  const put = ({ to, now, run }: { to: Place; now: number; run: string[] }, met: Met) => {
    to.out = [...to.out.slice(0, now), ...met.text.split("\n"), ...to.out.slice(now + run.length)];
    to.aside = [...to.aside, ...met.aside];
    to.brought = true;
    grown.add(to);
  };
  for (const place of places) {
    const block = trimmed(old.slice(place.from, place.to)), size = block.length;
    if (grown.has(place) || !block.some(says) || !closed(block)) continue;
    /** Where a hand that took it away here put it down again. */
    const [one, other] = ([0, 1] as const).map((hand) => {
      if ((place.who !== 2 && place.who !== hand) || !place.hands[hand].every(blank)) return undefined;
      for (const to of places) {
        if (to === place || (to.who !== hand && to.who !== 2)) continue;
        const at = find(to.hands[hand], block, looks);
        if (at < 0) continue;
        const run = to.hands[hand].slice(at, at + size), now = to.out.findIndex((_, i) => run.every((line, k) => to.out[i + k] === line));
        if (now >= 0 && closed(run)) return { to, run, now };
      }
      return undefined;
    });
    const mover = other ?? one;
    if (!mover || (one && other && one.to === other.to)) continue;
    if (one && other) {
      const met = meet(block.join("\n"), one.run.join("\n"), other.run.join("\n"));
      one.to.out = one.to.out.toSpliced(one.now, size);
      if (one.to.from === one.to.to && one.to.out.every(blank)) one.to.out = [];
      put(other, met);
    } else if (place.who === 2) {
      const left = trimmed(place.hands[one ? 1 : 0]);
      if (!left.length || !closed(left)) continue;
      const [was, there, here] = [block, mover.run, left].map((list) => list.join("\n")) as [string, string, string];
      put(mover, one ? meet(was, there, here) : meet(was, here, there));
      (place.out = []), (place.aside = []);
    }
  }
}

/** Both hands' texts in one. Different lines both stand, and so do different words of one line. Where both changed the
    same words the later hand's stand, and the other's come out as `aside`. Writing stays over taking away. */
export function merge(base: string, mine: string, theirs: string, later: "mine" | "theirs"): { text: string; aside: Aside[] } {
  if (mine === theirs || theirs === base) return { text: mine, aside: [] };
  if (mine === base) return { text: theirs, aside: [] };
  const [early, late] = later === "mine" ? [theirs, mine] : [mine, theirs];

  // Some editors write every line end anew. That is one change, not one for each line.
  const ends = [base, early, late].map((text) => {
    if (!text.includes("\n")) return "";
    return !text.includes("\r\n") ? "\n" : /(?:^|[^\r])\n/.test(text) ? "both" : "\r\n";
  });
  const plain = !ends.includes("both");
  const [was, first, second] = [base, early, late].map((text) => (plain ? text.replaceAll("\r\n", "\n") : text)) as [string, string, string];
  spare = STEPS;
  const met = join(was, first, second);
  const end = plain ? due(ends[0]!, ends[1] || ends[0]!, ends[2] || ends[0]!) || ends[2] || ends[1] : "\n";
  return end === "\r\n" ? { ...met, text: met.text.replaceAll("\n", "\r\n") } : met;
}

function join(was: string, early: string, late: string): Met {
  const old = was.split("\n"), texts = [early.split("\n"), late.split("\n")] as const;
  const hands = texts.map((text) => relined(old, text)) as [Stretch[], Stretch[]];
  const places: Place[] = [];
  walk(
    hands,
    (hand, stretch) => {
      const [from, to, start, end] = stretch, added = texts[hand].slice(start, end), kept = old.slice(from, to);
      const out = told(hand, stretch, hands, texts, old, says) ? [] : [...added];
      places.push({ from, to, hands: hand ? [kept, added] : [added, kept], who: hand, out, aside: [] });
    },
    (from, to, own) => {
      const [one, other] = [0, 1].map((hand) => texts[hand]!.slice(...side(own[hand]!, from, to))) as [string[], string[]];
      const kept = old.slice(from, to), place: Place = { from, to, hands: [one, other], who: 2, out: other, aside: [] };
      places.push(place);
      if (same(one, other)) return;
      if (kept.every(blank)) place.out = one.every(blank) ? other : other.every(blank) ? one : weave(one, other);
      else if (one.every(blank) || other.every(blank)) {
        // One hand took it away. It stays if the other wrote something there meanwhile, and not if that one only took away too.
        const [taken, left] = one.every(blank) ? [one, other] : [other, one], now = pieces(left.join("\n"));
        place.out = wrote(reworded(pieces(kept.join("\n")), now), now, left.join("\n")).length ? left : taken;
      } else {
        const met = meet(kept.join("\n"), one.join("\n"), other.join("\n"));
        (place.out = met.text.split("\n")), (place.aside = met.aside);
      }
      place.out = [...place.out];
    },
  );
  const alone = places.map((place) => ({ ...place, out: [...place.out], aside: [...place.aside] }));
  moved(places, old);
  const sides = [was, early, late] as const;
  if (!amiss(places, old, sides).length) return read(places, old);
  // Too much was moved about by both to be told apart. Where it does not come out right the later hand's lines stand.
  for (let wrong = amiss(alone, old, sides); wrong.length; wrong = amiss(alone, old, sides)) for (const place of wrong) giveWay(place, old);
  return read(alone, old);
}

function read(places: Place[], old: readonly string[]): Met {
  const out: string[] = [];
  let at = 0;
  for (const place of places) {
    for (; at < place.from; at++) out.push(old[at]!);
    for (const line of place.out) out.push(line);
    at = place.to;
  }
  for (; at < old.length; at++) out.push(old[at]!);
  // Lines that the earlier hand only moved, and that stand somewhere, did not give way.
  const known = new Set(old), stands = new Set(out);
  const only = (place: Place) => !place.brought && place.hands[0].every((line) => blank(line) || (known.has(line) && stands.has(line)));
  return { text: out.join("\n"), aside: places.flatMap((place) => (place.aside.length && !only(place) ? place.aside : [])) };
}

/** The later hand's lines stand here, and what the other wrote is put aside. */
function giveWay(place: Place, old: readonly string[]) {
  const [one, other] = place.hands, given = one.join("\n"), now = pieces(given);
  place.aside = same(one, other) ? [] : wrote(reworded(pieces(old.slice(place.from, place.to).join("\n")), now), now, given);
  place.out = other;
  place.gave = true;
}

/** What a text can be followed by: its words, also those in a formula, and what it calls by a name (`id="k3v9qa"`: a
    card must stand once). */
const NAME = /\sid=(?:"[^"]*"|'[^']*'|[^\s>]+)/i;
const marks = (list: readonly string[]) =>
  list.flatMap((line) => pieces(line).flatMap((piece) => (piece[0] === "<" ? (piece.match(NAME) ?? []) : word(piece) ? (piece.match(/[\p{L}\p{M}\p{N}_]+/gu) ?? []) : [])));
/** Three words in a row: a sentence can be made of words that all stand elsewhere too. */
const runs = (list: readonly string[]) =>
  list.flatMap((line) => {
    const words = pieces(line).filter(word);
    return words.slice(2).map((_, i) => words.slice(i, i + 3).join("\n"));
  });

/** The places at which the text cannot stay as it came out, though each may look right by itself.
    A word that one hand wrote stands or was put aside. What stands once with both hands stands once: not twice,
    because one of them moved a block that the other was writing in, and not nowhere. And a tag that is opened in one
    line and closed in another must keep its other half. Once the later hand's lines stand at all these places, all
    of this holds as it holds in its text. */
function amiss(places: Place[], old: readonly string[], texts: readonly [string, string, string]): Place[] {
  const before = (place: Place) => old.slice(place.from, place.to), open = places.filter((place) => !place.gave);
  const sides = (place: Place) => [before(place), ...place.hands, place.out] as const;
  const count = (kind: typeof marks) =>
    ([0, 1, 2, 3] as const).map((side) => bag(places.flatMap((place) => kind(sides(place)[side])))) as [Bag, Bag, Bag, Bag];
  const wrong = new Set<string>(), twice: string[] = [];
  for (const kind of [marks, runs]) {
    const [first, one, other, out] = count(kind);
    let whole: Bag[] | undefined;
    for (const [mark, times] of other) {
      const stands = out.get(mark) ?? 0, known = first.get(mark) ?? 0;
      if (times !== 1 || one.get(mark) !== 1 || known > 1) continue;
      if (!stands && kind === marks) wrong.add(mark);
      if (stands < 2) continue;
      whole ??= texts.map((text) => bag(kind(text.split("\n"))));
      if (whole.some((text) => (text.get(mark) ?? 0) > 1)) continue;
      if (known || blank(mark[0]!)) wrong.add(mark);
      else if (kind === marks) twice.push(mark);
    }
    if (kind === runs) continue;
    const said = new Set(marks(places.flatMap((place) => place.aside.map((each) => each.words))));
    for (const mark of [...one.keys(), ...other.keys()]) if (!first.has(mark) && !out.has(mark) && !said.has(mark)) wrong.add(mark);
  }
  // One or two new words may come to both by chance, in two places. More of them have come from one hand, and so has
  // one that stands twice in one line.
  const lines = new Set(places.flatMap((place) => place.out.flatMap((line) => [...bag(marks([line]))].filter(([, times]) => times > 1).map(([mark]) => mark))));
  for (const mark of twice) if (twice.length > 2 || lines.has(mark)) wrong.add(mark);
  if (wrong.size) {
    const found = open.filter((place) => sides(place).some((list) => [...marks(list), ...runs(list)].some((mark) => wrong.has(mark))));
    if (found.length) return found;
  }
  const [was, one, other] = texts.map(tags) as [string, string, string], wanted = due(was, one, other);
  if (wanted === undefined || tags(read(places, old).text) === wanted) return [];
  return open.filter((place) => {
    const at = tags(before(place).join("\n"));
    return place.hands.some((list) => tags(list.join("\n")) !== at);
  });
}
