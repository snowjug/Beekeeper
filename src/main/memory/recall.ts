import type { MemoryItem } from '@shared/memory/types';

/**
 * Which of the memories to put before a planner for a request. It reads nothing and writes nothing, and it never throws (a hostile
 * argument gives nothing back); what it is given is not touched, and the memories in its result are the very objects that it was given.
 * It has no import that is more than a type, so that the benchmark (`scripts/bench-memory-recall.mjs`) can run this very source.
 *
 * A memory scores `6 x (it has a key, and every word of the key is a word of the request) + 2 x (how many different words of its text
 * are also in the request, at most 3)`. The words of a text are the runs of letters, marks and digits of it after NFKC and lower case,
 * with at least two characters; the marks are in them so that a word of Hindi or Thai, which is cut by its vowel signs otherwise, is one
 * word. No negation is left out: "not", "no", "never" and the words that "n't" makes are words like any other, and a memory is given
 * whole, so the planner reads its negation in its own text. A short list of words that say nothing (the, my, is, of ...) is left out
 * of the count of shared words only: the key is matched against every word of the request. A memory that scores less than 2 is not
 * given. The best come first (the highest score, then the lowest id, so that the same memories in any order give the same answer),
 * whole, until the next would pass the number of memories or of characters that may be given: it stops there, and no later and shorter
 * memory takes its place. A memory that is longer than all the characters that may be given is passed over.
 */

export interface RecallOptions {
  /** The most memories to give back. Default 8. */
  maxItems?: number;
  /** The most characters of their text to give back, counted as `text.length`. Default 1200. */
  maxChars?: number;
}

export interface Recalled {
  /** Whole memories, the best first. */
  items: MemoryItem[];
  /** How many of the memories that it was given are not in `items`: they scored below 2, or a cap was reached, or they were too long. */
  dropped: number;
}

const DEFAULT_MAX_ITEMS = 8;
const DEFAULT_MAX_CHARS = 1200;
const KEY_WEIGHT = 6;
const TEXT_WEIGHT = 2;
/** More shared words than this are worth no more: a long memory is not better for being long. */
const MAX_SHARED = 3;
const THRESHOLD = 2;
/** Words that say nothing of what a memory is about. A negation is never one of them. */
const STOP_WORDS: ReadonlySet<string> = new Set([
  'a',
  'an',
  'the',
  'my',
  'i',
  'me',
  'is',
  'are',
  'to',
  'of',
  'and',
  'or',
  'for',
  'in',
  'on',
  'it',
  'its',
]);
const WORD = /[\p{L}\p{M}\p{N}]+/gu;

function wordsIn(text: string): string[] {
  return text.normalize('NFKC').toLowerCase().match(WORD) ?? [];
}

/** At least two characters: two UTF-16 units that are one letter of a plane beyond the first are one character, and too short. */
function isWord(word: string): boolean {
  return word.length > 2 || (word.length === 2 && (word.codePointAt(0) ?? 0) < 0x10000);
}

interface Question {
  /** Every word of the request: the words of a key are looked for among these. */
  all: ReadonlySet<string>;
  /** The words of the request that count when the shared words are counted. */
  counted: ReadonlySet<string>;
}

function scoreOf(item: MemoryItem, question: Question): number {
  const keyed =
    item.key !== undefined && item.key.split('_').every((word) => question.all.has(word));
  const shared = new Set<string>();
  for (const word of wordsIn(item.text)) {
    if (question.counted.has(word)) shared.add(word);
  }
  return (keyed ? KEY_WEIGHT : 0) + TEXT_WEIGHT * Math.min(MAX_SHARED, shared.size);
}

/** Ids are compared by their code units and not by a locale, so that the order is the same on every machine. */
function byId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function cap(value: number | undefined, fallback: number): number {
  return typeof value !== 'number' || Number.isNaN(value) ? fallback : Math.floor(value);
}

function select(items: readonly MemoryItem[], query: string, options: RecallOptions): Recalled {
  const maxItems = cap(options.maxItems, DEFAULT_MAX_ITEMS);
  const maxChars = cap(options.maxChars, DEFAULT_MAX_CHARS);
  const all = new Set(wordsIn(query).filter(isWord));
  const counted = new Set([...all].filter((word) => !STOP_WORDS.has(word)));
  const total = items.length;
  if (total === 0 || counted.size === 0) return { items: [], dropped: total };

  const ranked: Array<{ item: MemoryItem; score: number }> = [];
  for (const item of items) {
    const score = scoreOf(item, { all, counted });
    if (score >= THRESHOLD) ranked.push({ item, score });
  }
  ranked.sort((a, b) => b.score - a.score || byId(a.item.id, b.item.id));

  const given: MemoryItem[] = [];
  let chars = 0;
  for (const { item } of ranked) {
    if (given.length >= maxItems) break;
    const length = item.text.length;
    if (length > maxChars) continue;
    if (chars + length > maxChars) break;
    given.push(item);
    chars += length;
  }
  return { items: given, dropped: total - given.length };
}

export function recall(
  items: readonly MemoryItem[],
  query: string,
  options: RecallOptions = {},
): Recalled {
  try {
    return select(items, query, options);
  } catch {
    return { items: [], dropped: 0 };
  }
}
