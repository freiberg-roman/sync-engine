// The messages of `cases/`, which the server's half answers with, read as the page reads them.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { http, Refused, type Marks, type News } from "./index.ts";

const cases = <Case>(name: string): Case[] => JSON.parse(readFileSync(new URL(`../cases/${name}.json`, import.meta.url), "utf8"));
const fetched = globalThis.fetch;
afterEach(() => { globalThis.fetch = fetched; });

/** Plays the server: this answer to whatever is asked, and the addresses that were asked. */
function plays(body: BodyInit, type: string, status = 200): string[] {
  const asked: string[] = [];
  globalThis.fetch = (async (address: string) => {
    asked.push(address);
    return new Response(body, { status, headers: { "content-type": type } });
  }) as typeof fetch;
  return asked;
}

test("a question goes out and its answer comes in as the cases say", async () => {
  const all = cases<{ name: string; marks: Marks; query: string; answer: News<unknown> }>("ask");
  assert.ok(all.length > 5);
  for (const { name, marks, query, answer } of all) {
    const asked = plays(JSON.stringify(answer), "application/json");
    assert.deepEqual(await http("/sync").since(marks), answer, name);
    assert.deepEqual(asked, [`/sync?${query}`], name);
  }
});

test("a line is read as the cases say, however it is cut on its way", async () => {
  const all = cases<{ name: string; marks: Marks; query: string; line: { told: News<unknown> | ":" }[] }>("hold");
  assert.ok(all.length > 2);
  for (const { name, marks, query, line } of all) {
    const text = line.map(({ told }) => (told === ":" ? ":\n\n" : `data: ${JSON.stringify(told)}\n\n`)).join("");
    const bytes = new TextEncoder().encode(text);
    for (const size of [1, 2, 7, 64, bytes.length]) {
      const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
        start(way) {
          for (let at = 0; at < bytes.length; at += size) way.enqueue(bytes.slice(at, at + size));
          way.close();
        },
      });
      const asked = plays(body, "text/event-stream");
      const heard: unknown[] = [];
      await http("/sync").hold(marks, (news) => heard.push(news), new AbortController().signal, () => heard.push(":"));
      assert.deepEqual(heard, line.map(({ told }) => told), `${name}, in pieces of ${size}`);
      assert.deepEqual(asked, [`/sync?${query}`]);
    }
  }
});

test("whoever is refused is told by what; a page in the place of an answer is as good as none", async () => {
  for (const [status, type, is] of [[401, "application/json", 401], [404, "application/json", 404], [502, "text/html", 502], [200, "text/html; charset=utf-8", 404]] as const) {
    plays("<title>Not what was asked for</title>", type, status);
    const no = (error: unknown) => error instanceof Refused && error.status === is;
    await assert.rejects(http("/sync").since({ list: null }), no);
    plays("<title>Not what was asked for</title>", type, status);
    await assert.rejects(http("/sync").hold({ list: null }, assert.fail, new AbortController().signal), no);
  }
  // A line is not an answer to a question either, nor the other way round.
  plays("{}", "application/json");
  await assert.rejects(http("/sync").hold({ list: null }, assert.fail, new AbortController().signal), Refused);
});

test("a line that breaks has ended, and what it had said by then holds", async () => {
  const text = new TextEncoder().encode('data: {"mark":"a-b-1","news":[]}\n\ndata: {"mark":');
  for (const pieces of [[], [text]]) {
    const heard: unknown[] = [];
    plays(new ReadableStream<Uint8Array<ArrayBuffer>>({
      pull(way) {
        const piece = pieces.shift();
        if (piece) way.enqueue(piece);
        else way.error(new TypeError("network"));
      },
    }), "text/event-stream");
    const all = pieces.length;
    await http("/sync").hold({ list: null }, (news) => heard.push(news.mark), new AbortController().signal);
    assert.equal(heard.length, all);
  }
});

test("nothing is told once the line is put down", async () => {
  const putDown = new AbortController();
  const heard: unknown[] = [];
  plays('data: {"mark":"a-b-1","news":[]}\n\ndata: {"mark":"a-b-2","news":[]}\n\n', "text/event-stream");
  await http("/sync").hold({ list: null }, (news) => {
    heard.push(news.mark);
    putDown.abort();
  }, putDown.signal);
  assert.deepEqual(heard, ["a-b-1"]);
});
