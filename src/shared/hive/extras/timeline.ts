/**
 * The timeline of the requests that the history keeps (ME-03, ME-09): conversations and days, made from the requests as they are, and the words of a search marked in a text. Nothing here is
 * stored: a conversation is the requests with no more than half an hour between them, named by the oldest of them, and the marks are pieces of the text that the page puts in as text and never
 * as markup. The functions work on any item that has an `id` and an `at`, so that what else is put in a timeline (a task, UX-15) goes through the same grouping.
 */

export const TIMELINE = {
  /** No more than this between two requests of one conversation. */
  gapMs: 30 * 60_000,
  /** How many words of a search are marked. */
  words: 12,
} as const;

/** What an item of a timeline has: a name that is its own, and the moment of it in milliseconds since 1970. */
export interface Timed {
  id: string;
  at: number;
}

/** Requests that follow each other closely. `id` is that of the oldest, so it is the same when newer ones join. */
export interface Conversation<T extends Timed> {
  id: string;
  /** The moment of the oldest and of the newest. */
  from: number;
  to: number;
  /** All of them, the newest first. */
  items: T[];
}

/** A conversation and which of its items are shown (the others are filtered out of the page but are still in the conversation). */
export interface ShownConversation<T extends Timed> extends Conversation<T> {
  shown: T[];
}

export interface TimelineDay<T extends Timed> {
  /** `YYYY-MM-DD` on the calendar of the user. */
  day: string;
  /** The moment of the newest conversation of the day. */
  at: number;
  conversations: ShownConversation<T>[];
}

/** The furthest moment from 1970 that a date holds, in milliseconds. */
const FURTHEST_MOMENT = 8.64e15;

/** A moment that is no moment (a file written by something else: not a number, or too far for a date; a comparison with a number that is not one is false) is the oldest there is. */
const sane = (at: number): number => (Math.abs(at) <= FURTHEST_MOMENT ? at : 0);

/** The conversations of some items, the newest first. Items at the same moment stay in the order that they were given in (a sort is stable). Nothing that is given is changed. */
export function conversationsOf<T extends Timed>(
  items: readonly T[],
  gapMs: number = TIMELINE.gapMs,
): Conversation<T>[] {
  const ordered = items.map((item) => ({ item, at: sane(item.at) })).sort((a, b) => b.at - a.at);
  const conversations: Conversation<T>[] = [];
  let current: { items: T[]; to: number; from: number } | null = null;
  const close = (): void => {
    if (current === null) return;
    const oldest = current.items.at(-1);
    if (oldest !== undefined) {
      conversations.push({
        id: oldest.id,
        from: current.from,
        to: current.to,
        items: current.items,
      });
    }
  };
  for (const { item, at } of ordered) {
    if (current !== null && current.from - at <= gapMs) {
      current.items.push(item);
      current.from = at;
    } else {
      close();
      current = { items: [item], to: at, from: at };
    }
  }
  close();
  return conversations;
}

/** The day of a moment on the calendar of this PC (its time zone), as `YYYY-MM-DD`. */
export function dayKeyOf(at: number): string {
  const date = new Date(sane(at));
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export interface TimelineOptions<T extends Timed> {
  gapMs?: number;
  /** The day of a moment: the calendar of the PC unless a test gives its own. */
  dayOf?: (at: number) => string;
  /** Which items the page shows. A conversation is what it was whatever is kept: a filter makes no new conversation, and a conversation with nothing to show is left out. */
  keep?: (item: T) => boolean;
}

/** The items by day (the newest day first) and, in a day, by conversation. A conversation that goes over midnight is under the day of its newest item, whole. */
export function timelineOf<T extends Timed>(
  items: readonly T[],
  options: TimelineOptions<T> = {},
): TimelineDay<T>[] {
  const dayOf = options.dayOf ?? dayKeyOf;
  const days = new Map<string, TimelineDay<T>>();
  for (const conversation of conversationsOf(items, options.gapMs)) {
    const shown =
      options.keep === undefined ? conversation.items : conversation.items.filter(options.keep);
    if (shown.length === 0) continue;
    const day = dayOf(conversation.to);
    let into = days.get(day);
    if (into === undefined) {
      into = { day, at: conversation.to, conversations: [] };
      days.set(day, into);
    }
    into.conversations.push({ ...conversation, shown });
  }
  return [...days.values()];
}

/** A letter in lower case, with the two small sigmas of Greek read as one letter (a capital sigma is `ς` at the end of a word when a whole text is made lower case and `σ` when it is made so by itself, so that a search for either finds the other and the capital). */
const foldLetter = (letter: string): string => letter.toLowerCase().replace('\u03c2', '\u03c3');

/** A text as a search reads it, letter by letter: where a letter is in the text is then where it is in what is read (`markWords` says where the words are in the text that was written). */
const fold = (text: string): string => Array.from(text, foldLetter).join('');

/** The words of a search as the history looks for them: in lower case, apart by any blank. Every one of them is looked for (`hasWords`); only the first `TIMELINE.words` are marked (`markWords`). */
export function searchWords(query: string): string[] {
  return query
    .split(/\s+/)
    .filter((word) => word !== '')
    .map(fold);
}

/** Whether every word is somewhere in the texts, as the history looks for the words of a search: in any case, as the letters that they are. No words are in every text. */
export function hasWords(words: readonly string[], ...texts: readonly string[]): boolean {
  if (words.length === 0) return true;
  const haystack = fold(texts.join('\n'));
  return words.every((word) => haystack.includes(fold(word)));
}

export interface MarkedPart {
  text: string;
  match: boolean;
}

/**
 * The text in pieces, the ones that some word is in marked. A word is read as the letters that it is (it is looked for with `indexOf`, and never made a pattern), in any case, and a piece is a
 * piece of the text as it was written: the page shows it as text. Places that overlap or touch are one piece. Where a letter in lower case is longer than the capital that it was made from
 * (an `İ` is two) the piece is the whole letter. Only the first `TIMELINE.words` words are marked: the others are looked for by `hasWords` and not shown.
 */
export function markWords(text: string, words: readonly string[]): MarkedPart[] {
  // The text in lower case, and for each of its units where it began and ended in the text that was written.
  let folded = '';
  const begins: number[] = [];
  const ends: number[] = [];
  let at = 0;
  for (const letter of text) {
    const lower = foldLetter(letter);
    for (let unit = 0; unit < lower.length; unit += 1) {
      begins.push(at);
      ends.push(at + letter.length);
    }
    folded += lower;
    at += letter.length;
  }
  const places: Array<[number, number]> = [];
  for (const word of words.slice(0, TIMELINE.words)) {
    const needle = fold(word);
    if (needle === '') continue;
    for (let from = folded.indexOf(needle); from !== -1; from = folded.indexOf(needle, from + 1)) {
      const first = begins[from];
      const last = ends[from + needle.length - 1];
      if (first !== undefined && last !== undefined) places.push([first, last]);
    }
  }
  places.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const parts: MarkedPart[] = [];
  let written = 0;
  for (const [first, last] of mergePlaces(places)) {
    if (first > written) parts.push({ text: text.slice(written, first), match: false });
    parts.push({ text: text.slice(first, last), match: true });
    written = last;
  }
  if (written < text.length) parts.push({ text: text.slice(written), match: false });
  return parts;
}

/** Places that overlap or touch are one place. */
function mergePlaces(places: ReadonlyArray<[number, number]>): Array<[number, number]> {
  const merged: Array<[number, number]> = [];
  for (const [first, last] of places) {
    const before = merged.at(-1);
    if (before !== undefined && first <= before[1]) before[1] = Math.max(before[1], last);
    else merged.push([first, last]);
  }
  return merged;
}
