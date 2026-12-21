/**
 * Which memories use nearly the same words (ME-13). The page of the settings points them out, so that the user can forget the one that they do not need: Beekeeper never merges, edits or forgets
 * a memory that the user asked it to keep, and this keeps nothing. It compares the words of two texts as a person reads them, in any language that separates its words by blanks (a text
 * that does not is the same only when it is the same text), and it is made for the list that the page shows, at most 500 texts of 300 characters. Words are all that it compares: two memories
 * that say the opposite with nearly the same words ("I like it" and "I do not like it") are pointed out as well, and the page says so.
 */

export const LOOKALIKE = {
  /** How many different words each of two memories needs before the share of their words says that they are alike. */
  words: 3,
  /** The share of all the words of both that they have in common, from which they are alike: three of four. */
  share: 0.75,
  /** How many pairs are pointed out at the most. */
  pairs: 10,
} as const;

/** A memory as it is compared: the id that the memory has, what it says and when it was last changed. */
export interface Say {
  id: string;
  text: string;
  at: number;
}

/** Two memories that use nearly the same words: the one that was changed earlier, and the one that was changed later. */
export interface Alike<T extends Say = Say> {
  older: T;
  newer: T;
}

/** A text as it is compared: its words, wide and compatibility forms made plain, in lower case, only letters, marks and digits; and each different word of them once. */
interface Words {
  plain: string;
  list: readonly string[];
  set: ReadonlySet<string>;
}

function wordsOf(text: string): Words {
  const plain = text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();
  const list = plain === '' ? [] : [...new Set(plain.split(' '))];
  return { plain, list, set: new Set(list) };
}

/** Whether two texts are alike: the same words in the same order, or at least three different words in each and at least three of four of all the different words are in both. */
function alike(a: Words, b: Words): boolean {
  if (a.plain === '' || b.plain === '') return false;
  if (a.plain === b.plain) return true;
  const [few, many] = a.list.length <= b.list.length ? [a, b] : [b, a];
  if (few.list.length < LOOKALIKE.words) return false;
  const sharing = few.list.filter((word) => many.set.has(word)).length;
  return sharing / (few.list.length + many.list.length - sharing) >= LOOKALIKE.share;
}

/** Whether two memories use nearly the same words. A text without a letter or a digit has none, and is like nothing. */
export function similarWords(first: string, second: string): boolean {
  return alike(wordsOf(first), wordsOf(second));
}

const before = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The pairs of memories that use nearly the same words: the pairs of the memories that were changed last first, the older of each pair named first, and no more than `LOOKALIKE.pairs`; none twice, none of a
 * memory with itself. Of two memories that were changed at the same time the one with the greater id counts as the later. The same list always gives the same pairs.
 */
export function lookAlikes<T extends Say>(items: readonly T[]): Array<Alike<T>> {
  const latestFirst = items
    .map((item) => ({ item, words: wordsOf(item.text) }))
    .sort((a, b) => b.item.at - a.item.at || before(b.item.id, a.item.id));
  const pairs: Array<Alike<T>> = [];
  for (let later = 0; later < latestFirst.length; later += 1) {
    const newer = latestFirst[later];
    if (newer === undefined) continue;
    for (let earlier = later + 1; earlier < latestFirst.length; earlier += 1) {
      const older = latestFirst[earlier];
      if (older === undefined || !alike(older.words, newer.words)) continue;
      pairs.push({ older: older.item, newer: newer.item });
      if (pairs.length === LOOKALIKE.pairs) return pairs;
    }
  }
  return pairs;
}
