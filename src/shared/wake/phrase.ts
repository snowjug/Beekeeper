/**
 * The phrase that wakes Beekeeper: what a phrase may be, the grammar that the recognizer is given for it, and when what
 * the recognizer said is that phrase. It is plain text with no DOM and no Node in it, so that the settings, the main
 * process and the hidden window that listens all read a phrase in one way.
 *
 * The match is strict on purpose. A wake word that fires on a half-heard word, on a word that only begins like the
 * phrase, or on a result that is still changing is one that wakes the assistant at the television. So it is decided only
 * on a result that is final, only on whole words that follow one another, and on nothing else: no letters are run
 * together and no word that is only close to one is taken for it.
 */
import { asRead } from '../guardian/text';

export const DEFAULT_WAKE_PHRASE = 'hey beekeeper';
/** How the built-in phrase is written for a person to read. */
export const DEFAULT_WAKE_PHRASE_SHOWN = 'Hey Beekeeper';
/** The other way that the recognizer writes the default phrase: it hears "beekeeper" as two words as often as as one. */
export const DEFAULT_WAKE_ALIASES: readonly string[] = ['hey bee keeper'];

export const MIN_PHRASE_WORDS = 2;
export const MAX_PHRASE_WORDS = 4;
export const MIN_WORD_LETTERS = 2;
export const MAX_WORD_LETTERS = 20;
/** The longest phrase: the worker tells main which phrase it heard in a field that holds 80 characters. */
export const MAX_PHRASE_LENGTH = 80;

/**
 * The words that cannot be a wake phrase, whatever else is in it: the emergency commands. "Stop" and "cancel" end what
 * Beekeeper is doing and must never be the thing that starts it listening.
 */
export const RESERVED_WORDS: readonly string[] = ['stop', 'cancel'];

/**
 * Words that are said in every room all day: the small words of a sentence, the answers and greetings that people use
 * to each other, and the names of the thing itself. A phrase made only of them is said by chance, so it would wake the
 * assistant by chance; one word that is not on this list gives a phrase something of its own. It is a floor against a
 * careless phrase, not a measure of how well a phrase is heard.
 */
export const COMMON_WORDS: readonly string[] = [
  // the small words of a sentence
  ...['a', 'an', 'the', 'and', 'or', 'but', 'if', 'so', 'to', 'of', 'in', 'on', 'at', 'for'],
  ...['with', 'by', 'from', 'as', 'is', 'are', 'was', 'be', 'am', 'do', 'does', 'did', 'have'],
  ...['has', 'had', 'can', 'could', 'will', 'would', 'should', 'may', 'might', 'must', 'not'],
  ...['it', 'i', 'me', 'my', 'you', 'your', 'we', 'us', 'our', 'he', 'she', 'they', 'them'],
  ...['this', 'that', 'there', 'here', 'what', 'who', 'how', 'when', 'where', 'why', 'one'],
  // answers, greetings and the noises that fill a pause
  ...['yes', 'no', 'yeah', 'yep', 'nope', 'ok', 'okay', 'sure', 'right', 'well', 'now', 'then'],
  ...['just', 'please', 'thanks', 'thank', 'sorry', 'hey', 'hi', 'hello', 'hmm', 'um', 'uh'],
  ...['oh', 'ah', 'wow'],
  // what people say to each other to get a thing done
  ...['go', 'come', 'get', 'let', 'look', 'listen', 'wait', 'say', 'tell', 'show', 'call'],
  ...['wake', 'up', 'down', 'again', 'more', 'stop', 'cancel'],
  // the thing itself
  ...['computer', 'assistant', 'phone', 'device'],
];

const COMMON = new Set(COMMON_WORDS);
const RESERVED = new Set(RESERVED_WORDS);

/** Why a phrase is not one that may wake Beekeeper. */
export type PhraseProblem =
  'empty' | 'too-short' | 'too-long' | 'not-letters' | 'too-common' | 'reserved';

export type PhraseCheck =
  { ok: true; phrase: string; words: string[] } | { ok: false; reason: PhraseProblem };

/** What the recognizer gave: its text, and whether that is a final result or one that can still change. */
export interface Heard {
  text: string;
  final: boolean;
}

/** What the recognizer writes for what it could not make out. It is no word, and no phrase has it. */
const UNKNOWN = '[unk]';
/** Stands for UNKNOWN while a text is cut into words; a private-use character, which is no letter and no digit. */
const UNKNOWN_MARK = '\uE000';
const WORD = /^[a-z]+(?:['-][a-z]+)*$/;
const TOKEN = /\uE000|[\p{L}\p{N}]+(?:'[\p{L}\p{N}]+)*/gu;

/**
 * The text as it is matched: hidden characters gone, look-alike forms written plainly, the dotted and the dotless i of
 * Turkish as i, lower case, and the typographic apostrophes and hyphens as plain ones.
 */
function read(text: string): string {
  return asRead(text)
    .toLowerCase()
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[\u2010\u2011]/g, '-');
}

/**
 * The words of a text as the recognizer writes them: separated by spaces, a hyphen being a space, a word being its
 * letters and digits with an apostrophe inside it. What was not made out stays a mark of its own, so that it comes
 * between the words around it and is not mistaken for a word.
 */
function wordsOf(text: string): string[] {
  const marked = read(text).replace(/\[unk\]/g, UNKNOWN_MARK);
  return (marked.match(TOKEN) ?? []).map((word) => (word === UNKNOWN_MARK ? UNKNOWN : word));
}

function refuse(reason: PhraseProblem): PhraseCheck {
  return { ok: false, reason };
}

/**
 * Whether a text may be a phrase that wakes Beekeeper, and the phrase as it is kept: two to four words, each of two to
 * twenty letters of a to z (an apostrophe or a hyphen may be inside a word), no more than 80 characters in all, no digit
 * or other sign, not made only of words that are said all day, and not with "stop" or "cancel" in it. What is said first
 * about a text that is wrong in more than one way is the letters, then the length, then the words themselves.
 */
export function normalizePhrase(text: string): PhraseCheck {
  const words = read(text)
    .split(/\s+/)
    .filter((word) => word !== '');
  if (words.length === 0) return refuse('empty');
  if (!words.every((word) => WORD.test(word))) return refuse('not-letters');
  if (words.length < MIN_PHRASE_WORDS) return refuse('too-short');
  if (words.length > MAX_PHRASE_WORDS) return refuse('too-long');
  const letters = words.map((word) => word.replace(/[^a-z]/g, '').length);
  if (letters.some((count) => count < MIN_WORD_LETTERS)) return refuse('too-short');
  if (letters.some((count) => count > MAX_WORD_LETTERS)) return refuse('too-long');
  const phrase = words.join(' ');
  if (phrase.length > MAX_PHRASE_LENGTH) return refuse('too-long');
  const spoken = words.flatMap((word) => word.split('-'));
  if (spoken.some((word) => RESERVED.has(word))) return refuse('reserved');
  if (spoken.every((word) => COMMON.has(word))) return refuse('too-common');
  return { ok: true, phrase, words };
}

/** The phrase as people read it: the one they chose, as they wrote it without the spaces round it, or the built-in one. */
export function shownWakePhrase(phrase: string): string {
  const chosen = phrase.trim();
  return chosen === '' ? DEFAULT_WAKE_PHRASE_SHOWN : chosen;
}

/**
 * The phrase as a place that cannot take any text names it (the hover text of the tray icon): the built-in one when none was
 * chosen, the chosen one as the recognizer is given it (`normalizePhrase`: words of letters with an apostrophe or a hyphen
 * inside, no more than 80 characters in all, so no quote and nothing that is hidden), and null when what was chosen is not a
 * phrase that is listened for.
 */
export function namedWakePhrase(chosen: string): string | null {
  if (chosen.trim() === '') return DEFAULT_WAKE_PHRASE_SHOWN;
  const checked = normalizePhrase(chosen);
  return checked.ok ? checked.phrase : null;
}

/** The other spellings that the recognizer is given for a phrase: those of the default one, and none for another. */
export function wakeAliasesOf(phrase: string): readonly string[] {
  return wordsOf(phrase).join(' ') === wordsOf(DEFAULT_WAKE_PHRASE).join(' ')
    ? DEFAULT_WAKE_ALIASES
    : [];
}

/**
 * The grammar that the recognizer is given, as the text of a JSON list: the phrase, its aliases and [unk] (anything
 * else), each once and written as the recognizer writes words. With it the recognizer can only say the phrase or that
 * it heard something else, which keeps it small and cheap.
 */
export function grammarFor(phrase: string, aliases: readonly string[] = []): string {
  const entries = [phrase, ...aliases]
    .map((entry) => wordsOf(entry))
    .filter((words) => words.length > 0 && !words.includes(UNKNOWN))
    .map((words) => words.join(' '));
  return JSON.stringify([...new Set(entries), UNKNOWN]);
}

function followsInOrder(said: readonly string[], wanted: readonly string[]): boolean {
  for (let start = 0; start + wanted.length <= said.length; start += 1) {
    if (wanted.every((word, offset) => said[start + offset] === word)) return true;
  }
  return false;
}

/**
 * Whether what was heard is the phrase (or one of its aliases): only when the result is final, and only when its words
 * have the words of the phrase, whole and one after the other, among them. A word that only begins or ends like one, words
 * run together, a word between, and a word that was not made out are not it, and nothing else is let through.
 */
export function phraseMatches(
  heard: Heard,
  phrase: string,
  aliases: readonly string[] = [],
): boolean {
  if (!heard.final) return false;
  const said = wordsOf(heard.text);
  return [phrase, ...aliases].some((candidate) => {
    const wanted = wordsOf(candidate);
    return wanted.length > 0 && !wanted.includes(UNKNOWN) && followsInOrder(said, wanted);
  });
}

/** A word as the recognizer gives it with `setWords`: how sure it is of it, and where it is in the audio, in seconds. */
export interface RecognizedWord {
  word: string;
  conf: number;
  start: number;
  end: number;
}

/**
 * The least confidence of the first word of the phrase. The grammar holds little but the phrase, so it writes "hey" for a
 * "the" or an "a" before a "beekeeper"; those were measured at 0.5 to 0.72, and a "hey" that was said at 1 (5th
 * percentile). The other words are not held to it: a phrase that is said is often heard with less sureness at its end.
 */
export const FIRST_WORD_CONFIDENCE = 0.9;

/** Where the phrase stands in the words of a final result, when its first word was heard clearly; null otherwise. */
export function findPhrase(
  words: readonly RecognizedWord[],
  phrase: string,
  aliases: readonly string[] = [],
): { start: number; end: number } | null {
  const said = words.map((entry) => wordsOf(entry.word).join(' '));
  for (const candidate of [phrase, ...aliases]) {
    const wanted = wordsOf(candidate);
    if (wanted.length === 0 || wanted.includes(UNKNOWN)) continue;
    for (let at = 0; at + wanted.length <= said.length; at += 1) {
      const first = words[at];
      const last = words[at + wanted.length - 1];
      if (first === undefined || last === undefined) continue;
      if (!wanted.every((word, offset) => said[at + offset] === word)) continue;
      if (first.conf >= FIRST_WORD_CONFIDENCE) return { start: first.start, end: last.end };
    }
  }
  return null;
}

/** What people say that sounds like a part of "hey beekeeper": given to the second look, so that it can hear them instead. */
const DECOYS: readonly string[] = [
  ...['hey', 'bee', 'keeper', 'beekeeper', 'bee keeper', 'a beekeeper', 'the beekeeper'],
  ...['hey bee', 'hey keeper', 'book keeper', 'bookkeeper', 'keep', 'keeping', 'speaker'],
  ...['people', 'bigger', 'sleeper', 'he keeps', 'a', 'the', 'be', 'he'],
];

/**
 * The grammar of the second look at the audio of a phrase: the phrase and its aliases, their words after the first, and
 * words that sound like parts of them, so that what only sounded like the phrase comes out as something else.
 */
export function checkGrammarFor(phrase: string, aliases: readonly string[] = []): string {
  const spoken = [phrase, ...aliases].map((entry) => wordsOf(entry));
  const entries = [
    ...spoken.map((words) => words.join(' ')),
    ...DECOYS,
    ...spoken.map((words) => words.slice(1).join(' ')),
  ].filter((entry) => entry !== '' && !entry.includes(UNKNOWN));
  return JSON.stringify([...new Set(entries), UNKNOWN]);
}

/**
 * Whether the second look heard the phrase too: the words of the phrase (or an alias) that are not said all day, in their
 * order. For the built-in phrase that is "beekeeper" or "bee keeper".
 */
export function confirmsPhrase(
  text: string,
  phrase: string,
  aliases: readonly string[] = [],
): boolean {
  const said = wordsOf(text);
  return [phrase, ...aliases].some((candidate) => {
    const distinctive = wordsOf(candidate).filter((word) => !COMMON.has(word));
    let found = 0;
    for (const word of said) if (word === distinctive[found]) found += 1;
    return distinctive.length > 0 && found === distinctive.length;
  });
}
