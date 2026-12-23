// What is said between a page and its server. The words are in the README; `cases/` has them as they go over the wire.

/** How far each feed is known, by the feed's name; null: nothing of it yet. */
export type Marks = Record<string, string | null>;

export interface Thing<T> {
  kind: string;
  id: string;
  /** Compared only for "the same or not". One that the app counts begins with the start of the server and a dot. */
  version: string;
  /** Who changed it last. */
  by: string;
  /** How many ms before the sending that was. */
  ago: number;
  value: T;
}

export interface News<T> {
  /** Everything up to here is known now. */
  mark: string;
  news: {
    feed: string;
    /** This is all there is in the feed, and why it is told whole. Without it these are only the things that changed. */
    whole?: "first" | "expired" | "restored";
    things: Thing<T>[];
  }[];
}

/** Where the truth is asked. */
export interface Truth<T> {
  since(marks: Marks, signal?: AbortSignal): Promise<News<T>>;
  /** Stays open and tells: what was missed at once, then each piece of news as it happens. Resolves when the line ends,
      however that comes about, and rejects if there was none to be had. `alive`: a sign of life. */
  hold(marks: Marks, heard: (news: News<T>) => void, signal: AbortSignal, alive?: () => void): Promise<void>;
}

/** The server, or whoever answered in its place, gave no news. `status` is what it said. */
export class Refused extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`The server answered ${status}.`);
    this.status = status;
  }
}
