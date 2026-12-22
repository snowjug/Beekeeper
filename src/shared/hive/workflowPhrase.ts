/**
 * The phrases that the user gives to workflows (a custom voice command, LE-06): what a phrase and what was said are compared as, and what a phrase has to be. Saying or typing the phrase of a workflow only asks for
 * it to be run: the window of Windows that shows its steps is what starts it.
 */
import { normalizeInput } from '../assistant/normalize';
import { HINDI_STOP_COMPANIONS } from '../assistant/stopWords';

export const PHRASE_LIMITS = {
  /** A single word is too easily said in passing, or heard for another. */
  minWords: 2,
  maxChars: 80,
} as const;

export const PHRASE_PROBLEMS = ['short', 'long'] as const;
export type PhraseProblem = (typeof PHRASE_PROBLEMS)[number];

/** The articles of English, in Latin and in Devanagari letters: the commands of Hindi set them aside, but a phrase keeps them. */
const ARTICLES: ReadonlySet<string> = new Set(['a', 'an', 'the', 'अ', 'एन', 'द', 'दि']);

/** The words that the commands of Hindi set aside (polite words, calls, "beekeeper"): they are set aside at both ends of a phrase too. */
const HINDI_FILLERS: ReadonlySet<string> = new Set(
  HINDI_STOP_COMPANIONS.FILLER.split(' ')
    .map((word) => word.replace(/^!+/, ''))
    .filter((word) => word !== '' && !word.includes('_') && !ARTICLES.has(word)),
);

/**
 * What a phrase and what was said are compared as: the words as the commands read them (without the wake phrase, the fillers of English and of Hindi at its ends, and the case), and without the marks between
 * them, since what was heard may hold a comma that what was typed did not.
 */
export function phraseKey(text: string): string {
  const words = normalizeInput(text)
    .text.replace(/[^\p{L}\p{M}\p{N}' ]+/gu, ' ')
    .split(' ')
    .filter(Boolean);
  let start = 0;
  let end = words.length;
  while (start < end && HINDI_FILLERS.has(words[start] ?? '')) start += 1;
  while (end > start && HINDI_FILLERS.has(words[end - 1] ?? '')) end -= 1;
  return words.slice(start, end).join(' ');
}

/** What is wrong with a phrase by its shape, or null. Whether it is taken, or read as something else, is for the program to say. */
export function phraseProblem(phrase: string): PhraseProblem | null {
  if (phrase.length > PHRASE_LIMITS.maxChars) return 'long';
  return phraseKey(phrase).split(' ').filter(Boolean).length < PHRASE_LIMITS.minWords
    ? 'short'
    : null;
}
