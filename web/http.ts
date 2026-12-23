// The truth over HTTP, as the Rust half answers it. The line is a fetch that is read as it comes and no EventSource:
// that one does not say why it was refused, and a page has to know a 401 from a server that is away.
import { Refused, type Marks, type News, type Truth } from "./wire.ts";

const query = (marks: Marks) => Object.entries(marks).map(([feed, mark]) => `feed=${encodeURIComponent(feed)}${mark ? `@${mark}` : ""}`).join("&");

export function http<T>(address = "/sync"): Truth<T> {
  async function ask(query: string, kind: string, signal?: AbortSignal): Promise<Response> {
    const answer = await fetch(`${address}?${query}`, { cache: "no-store", credentials: "same-origin", signal });
    const is = answer.headers.get("content-type")?.split(";")[0]?.trim();
    if (answer.ok && is === kind) return answer;
    void answer.body?.cancel().catch(() => {});
    // A server that knows nothing of this may give its page for any address.
    throw new Refused(answer.ok ? 404 : answer.status);
  }

  return {
    since: async (marks, signal) => (await ask(query(marks), "application/json", signal)).json() as Promise<News<T>>,

    async hold(marks, heard, signal, alive) {
      const answer = await ask(`${query(marks)}&hold`, "text/event-stream", signal);
      const reader = answer.body!.getReader();
      const decoder = new TextDecoder();
      let rest = "";
      for (;;) {
        // One that breaks has ended like any other: there was a line, and nobody has said no.
        const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
        if (done) return;
        const pieces = (rest + decoder.decode(value, { stream: true })).split("\n\n");
        rest = pieces.pop()!;
        for (const piece of pieces) {
          // What was on its way when the line was put down is not told any more.
          if (signal.aborted) return;
          if (piece.startsWith("data:")) heard(JSON.parse(piece.slice(5)) as News<T>);
          else alive?.();
        }
      }
    },
  };
}
