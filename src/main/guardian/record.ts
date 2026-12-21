/**
 * What the audit log and the logs keep of a text that a person or a model wrote. It FAILS CLOSED: a text is kept as it is only when everything about it is plain, and anything else is kept as a short
 * label that says that there was a text, how long it was and which digest it has, and nothing of what it said. A deny-list (names that are followed by a value, in the dozens of
 * ways that a value can be written) is a guess at what a secret looks like, and every syntax that it did not think of left the secret in the log; this does not look for secrets. It lets through
 * what cannot be one.
 *
 * Plain is: one short line (`MAX_KEPT_CHARS`), as NFKC writes it, with no character that is hidden, of words that are made of letters, digits and a few marks of punctuation (`. , ! ? ' - + _ ( ) %`, the colon that ends a
 * label ("Asked:") or stands between digits ("3:30"), and quotes that come in pairs at the edges of words, never doubled) with each word of one script, of at most `MAX_WORD_CHARS` characters, with no run of more
 * than `MAX_DIGITS` digits, no mix of letters and digits that is longer than `MAX_MIXED_CHARS`, no more than `MAX_CASE_SWITCHES` changes from a small letter to a capital (the words of camel case,
 * "PowerPoint"), no run of more than `MAX_SPELLED` words of one character (a word that is spelled out); and no word that names a secret (a password, a PIN, a code, a token, a key of a network or a licence, in
 * English and in Hindi) anywhere in it, followed by a value or not. Brackets, `= ; @ / \ # & $ * | < >`, a quote that is not paired, a line break, a long word, a number that could be a card, a word that is half
 * letters and half digits: each of them makes a text that is not kept. A text that is lost this way is lost to the log, and never to the user, who has it where they wrote it.
 *
 * What is not covered, and is said: a secret that is written as plain letters, in a short line, and with no word that names it ("type correcthorsebattery") is kept, for nothing about it is different
 * from what the user said. The words of a person are theirs.
 */
import { createHmac, randomBytes } from 'node:crypto';
import { failureForLog, isFailureText } from '@shared/failure';
import { isActionKind } from '@shared/guardian/actions';
import { holdsSecret } from '@shared/guardian/secret';
import { hasUnseen } from '@shared/guardian/text';
import { looksSecret } from '@shared/looksSecret';

/** The most characters of a text that are kept as they are: one short line. */
export const MAX_KEPT_CHARS = 200;
/** The most characters of a word. A key, a token and a hash are longer than any word that a request is made of. */
export const MAX_WORD_CHARS = 24;
/** The longest run of digits: a code of a bank or a phone is longer. */
export const MAX_DIGITS = 6;
/** The most characters of a word that has letters and digits in it ("3pm", "win11", "1080p"). */
export const MAX_MIXED_CHARS = 6;
/** The most times that a word may go from a small letter to a capital ("PowerPoint" does once, "OneDrive" once). */
export const MAX_CASE_SWITCHES = 2;
/** The most letters of a word that is all capitals: a key is written so, and nothing that is said is. */
export const MAX_CAPITALS = 14;
/** The most marks (accents, the signs of Indic scripts) that may follow a letter one after another. */
const MAX_MARKS = 3;

/** Why a text is not kept: one word of a closed list, and never anything of the text. */
export type Withheld = 'long' | 'lines' | 'hidden' | 'structure' | 'value' | 'secret' | 'kind';

const WHAT: Readonly<Record<Withheld, string>> = {
  long: 'a long text',
  lines: 'text of several lines',
  hidden: 'text with hidden or look-alike characters',
  structure: 'text with structure',
  value: 'text with a long or odd word',
  secret: 'text that names a secret',
  kind: 'a kind of action that Guardian does not know',
};

/** What a digest is keyed with: a key that lives in this run only, so that a digest tells two texts of one run apart and cannot be guessed at from outside. */
const KEY = randomBytes(16);

/**
 * The words that a text is not kept for in Hindi (a loan word, a word of Hindi), at the beginning of a word: the signs of the letters are the signs of NFKC, as a text that is read is (a text is read as NFKC writes it
 * before this is asked).
 */
const HINDI_SECRET = new RegExp(
  `(?<![\\p{L}\\p{M}])(?:${[
    'पासवर्ड',
    'पासकोड',
    'पासफ्रेज',
    'कूटशब्द',
    'पिनकोड',
    'पिन',
    'ओटीपी',
    'सीवीवी',
    'सीवीसी',
    'टोकन',
    'गुप्त',
  ]
    .map((word) => word.normalize('NFKC'))
    .join('|')})`,
  'u',
);

const SCRIPTS: ReadonlyArray<readonly [string, RegExp]> = [
  'Latin',
  'Cyrillic',
  'Greek',
  'Armenian',
  'Hebrew',
  'Arabic',
  'Syriac',
  'Thaana',
  'Devanagari',
  'Bengali',
  'Gurmukhi',
  'Gujarati',
  'Oriya',
  'Tamil',
  'Telugu',
  'Kannada',
  'Malayalam',
  'Sinhala',
  'Thai',
  'Lao',
  'Tibetan',
  'Myanmar',
  'Georgian',
  'Hangul',
  'Ethiopic',
  'Khmer',
  'Mongolian',
  'Hiragana',
  'Katakana',
  'Han',
  'Bopomofo',
].map((name) => [name, new RegExp(`^\\p{Script=${name}}$`, 'u')] as const);

/** The scripts that one word of Japanese, Chinese or Korean is made of together. */
const MIXES_OF_ONE_LANGUAGE: ReadonlySet<string> = new Set([
  'Han',
  'Hiragana',
  'Katakana',
  'Bopomofo',
  'Hangul',
]);

const LETTER = /^\p{L}$/u;
const MARK = /^\p{M}$/u;
const DIGIT = /^\p{Nd}$/u;
const SMALL = /^\p{Ll}$/u;
const CAPITAL = /^\p{Lu}$/u;
/** What may stand between two letters or digits of a word (an underscore: the name of a tool, "open_app"). */
const JOINERS: ReadonlySet<string> = new Set(["'", '\u2019', '.', '-', '+', ',', '_']);
/** What may begin a word: an opening bracket, an opening quote. */
const OPENINGS: ReadonlySet<string> = new Set(['(', '"']);
/** What may end a word: the end of a sentence, the colon of a label ("Asked:"), a closing bracket or quote, a percent sign. */
const ENDINGS: ReadonlySet<string> = new Set(['.', ',', '!', '?', ':', ')', '%', '"', '\u0964']);
/** What may stand alone between two words. */
const ALONE: ReadonlySet<string> = new Set([
  '-',
  '\u2013',
  '\u2014',
  '+',
  '.',
  ',',
  '!',
  '?',
  '\u0964',
]);
/** How many words of one character, one after another, are a word that was spelled out ("p a s s w o r d") and not a sentence. */
const MAX_SPELLED = 3;

const isAlphanumeric = (character: string | undefined): character is string =>
  character !== undefined &&
  (LETTER.test(character) || MARK.test(character) || DIGIT.test(character));

function scriptOf(letter: string): string {
  for (const [name, test] of SCRIPTS) if (test.test(letter)) return name;
  return 'other';
}

/** Whether the letters of a word are of one script (a Latin word with a Cyrillic letter in it looks like itself and is not). */
function oneScript(letters: readonly string[]): boolean {
  const scripts = new Set(letters.map(scriptOf));
  if (scripts.size <= 1) return true;
  return [...scripts].every((script) => MIXES_OF_ONE_LANGUAGE.has(script));
}

/** What is wrong with one word of a text, or null when it is plain. */
function wordProblem(word: string): Withheld | null {
  if (ALONE.has(word)) return null;
  const characters = Array.from(word);
  if (characters.length > MAX_WORD_CHARS) return 'value';
  let start = 0;
  let end = characters.length;
  while (start < Math.min(2, characters.length) && OPENINGS.has(characters[start] ?? ''))
    start += 1;
  while (end > start && ENDINGS.has(characters[end - 1] ?? '')) end -= 1;
  const core = characters.slice(start, end);
  if (core.length === 0) return 'structure';

  for (const [at, character] of core.entries()) {
    if (isAlphanumeric(character)) continue;
    const between = at > 0 && at < core.length - 1;
    if (between && JOINERS.has(character)) {
      if (isAlphanumeric(core[at - 1]) && isAlphanumeric(core[at + 1])) continue;
    }
    if (
      between &&
      character === ':' &&
      DIGIT.test(core[at - 1] ?? '') &&
      DIGIT.test(core[at + 1] ?? '')
    ) {
      continue;
    }
    return 'structure';
  }

  const letters = core.filter((character) => LETTER.test(character));
  const digits = core.filter((character) => DIGIT.test(character));
  if (!oneScript(letters)) return 'hidden';

  let run = 0;
  let marks = 0;
  let switches = 0;
  let before = '';
  for (const character of core) {
    run = DIGIT.test(character) ? run + 1 : 0;
    if (run > MAX_DIGITS) return 'value';
    if (MARK.test(character)) {
      marks += 1;
      if (marks > MAX_MARKS) return 'hidden';
    } else {
      marks = 0;
    }
    if (SMALL.test(before) && CAPITAL.test(character)) switches += 1;
    if (LETTER.test(character)) before = character;
  }
  if (switches > MAX_CASE_SWITCHES) return 'value';
  if (letters.length > MAX_CAPITALS && letters.every((letter) => CAPITAL.test(letter)))
    return 'value';
  if (letters.length > 0 && digits.length > 0 && core.length > MAX_MIXED_CHARS) return 'value';
  // A word that is spelled out inside a word ("p-a-s-s-w-o-r-d").
  let single = 0;
  for (const segment of core.join('').split(/['\u2019.\-+,_]/u)) {
    single = Array.from(segment).length === 1 ? single + 1 : 0;
    if (single > MAX_SPELLED) return 'value';
  }
  return null;
}

/** What is wrong with the shape of a text, whatever it says: everything that makes a text not plain except the words that name a secret. */
function shapeProblem(text: string): Withheld | null {
  if (text.length > MAX_KEPT_CHARS) return 'long';
  if (/[\r\n\u2028\u2029\u0085\v\f]/.test(text)) return 'lines';
  if (hasUnseen(text) || text.normalize('NFKC') !== text) return 'hidden';
  // Quotes come in pairs at the edges of words, and never doubled (a doubled quote is how a quote is written inside a quote).
  if (text.includes('""') || (text.split('"').length - 1) % 2 !== 0) return 'structure';
  let spelled = 0;
  for (const word of text.split(' ')) {
    if (word === '') continue;
    const problem = wordProblem(word);
    if (problem !== null) return problem;
    spelled = Array.from(word).length === 1 && !ALONE.has(word) ? spelled + 1 : 0;
    if (spelled > MAX_SPELLED) return 'value';
  }
  return null;
}

/** Whether the words name a secret, in English or in Hindi (a text of any shape: it is read as the words that it holds). */
const namesASecret = (text: string): boolean => holdsSecret(text) || HINDI_SECRET.test(text);

/** Why a text is not kept as it is, or null when every part of it is plain. */
export function withheldBecause(text: string): Withheld | null {
  return shapeProblem(text) ?? (namesASecret(text) ? 'secret' : null);
}

/** How many characters a text has, as a person counts them: an emoji is one. */
function charactersIn(text: string): number {
  let count = 0;
  for (const _character of text) count += 1;
  return count;
}

/** A digest of the text that two entries of one run share when their text is the same: keyed with a key that is lost when the program ends, and short. */
function digestOf(text: string): string {
  return createHmac('sha256', KEY).update(text).digest('hex').slice(0, 8);
}

/** What is kept of a text that is not kept: that it was, why, how long, and its digest. */
function labelFor(why: Withheld, text: string): string {
  const count = charactersIn(text);
  return `[${WHAT[why]}, ${String(count)} ${count === 1 ? 'character' : 'characters'}, not shown, ${digestOf(text)}]`;
}

/**
 * What a value that is not kept is measured and digested as: a text as it is, a number, a bigint or a boolean as it is written, and anything else by its kind alone. A list or an object is never asked to turn itself
 * into text: an object with no prototype refuses (and the entry of a log line that threw was lost), one with a `toString` of its own runs it, and a list would hand over the words of what it holds (c-adv 142029 F2).
 */
function measuredAs(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'bigint' || typeof value === 'boolean') {
    return String(value);
  }
  if (Array.isArray(value)) return '[a list]';
  return typeof value === 'object' ? '[an object]' : `[a ${typeof value}]`;
}

/**
 * The text as the record may keep it: as it is when it is plain, and a label when it is not (see the top of this file). It is the one place that decides what of the words of a person or a model
 * is written down.
 */
export function forTheRecord(text: string): string {
  const why = withheldBecause(text);
  return why === null ? text : labelFor(why, text);
}

/**
 * What the program writes of itself into a field of an entry (an id, a kind, a code, a note) as the record may keep it: as it is, except when it looks like a secret (`looksSecret`), and then a label. These are fixed
 * words, and what a person typed into them has been through `forTheRecord` or `forTheName` where it came in: this is a second line, which says yes or no to what a secret looks like, and the log does not rely on it.
 */
export function forTheProgram(text: string): string {
  return looksSecret(text) ? labelFor('secret', text) : text;
}

/**
 * A name that a person typed into a box that is for names (the program of a rule, the title of a window, what a provider is called), as the record may keep it: as it is when its shape is plain, in every way
 * that `forTheRecord` reads a shape, and a label when it is not. It is not read for the words that name a secret as a sentence is: a name is the name of a thing, and the programs that a person protects are named
 * "Password Safe" and "KeePass". But a name that holds such a word and also a digit, a colon or an equals sign is the shape of a word that names a secret and its value ("pin: 4937", "api_key: abcdefgh"), and no
 * name of a thing is that: it is a label (c-adv 171335 F2). What cannot be told of a name that is plain is what cannot be told of any words that are plain (see the top of this file).
 */
export function forTheName(text: string): string {
  const why =
    shapeProblem(text) ?? (namesASecret(text) && /[\p{Nd}:=]/u.test(text) ? 'secret' : null);
  return why === null ? text : labelFor(why, text);
}

/**
 * The kind of an action as the record keeps it. A kind that Guardian knows is a name that the program made (`input.click`) and is kept; any other is a request that was refused, and what it said is a word of
 * whoever made the request (a model, a page): it is never kept, whatever shape it has, and a label stands for it (c-adv 171335 F2). The kinds are a closed list, so that nothing that is not on it can be written.
 */
export function forTheKind(text: string): string {
  return isActionKind(text) ? text : labelFor('kind', text);
}

// --- The logs ------------------------------------------------------------------------------------------------------------------------------------------------------

/** How deep into an object, and how many entries of it, a log line goes: what is below or beyond is said to be. */
const MAX_LOG_DEPTH = 4;
const MAX_LOG_ENTRIES = 50;

/**
 * One text of a log line: the text of a failure that the program wrote (`failureForLog`, which is the program's own words about itself and the one text of a log that is not plain: it has the
 * brackets of the fields, the bars between the places, and a path), and any other text as the record keeps it. A text is the text of a failure because the program wrote it, and never because of
 * the shape that it has (a key, a token, a hash or a word has the shape of a name, and of a name with a code): see `isFailureText`.
 */
function logText(text: string): string {
  return isFailureText(text) ? text : forTheRecord(text);
}

/**
 * What a log line keeps of a value that was handed to the logger. A number, a boolean and nothing are kept; a text is kept as the record keeps it (or is the text of a failure that the program wrote); an
 * error is kept as `failureForLog` writes it, which is never its message; a list and an object are kept entry by entry, to a depth and a number of entries, and the value of a field that names a secret is
 * never kept, whatever it is. A field whose own name is not plain has a label for a name. Anything else (a function, a symbol) is said to be one.
 */
export function forTheLog(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined || typeof value === 'boolean') return value;
  if (typeof value === 'number' || typeof value === 'bigint') return value;
  if (typeof value === 'string') return logText(value);
  if (value instanceof Error) return logText(failureForLog(value));
  if (value instanceof Date)
    return Number.isNaN(value.getTime()) ? 'an invalid date' : value.toISOString();
  if (ArrayBuffer.isView(value)) return `[${String(value.byteLength)} bytes]`;
  if (typeof value !== 'object') return `[a ${typeof value}]`;
  if (depth >= MAX_LOG_DEPTH) return '[too deep]';
  if (Array.isArray(value)) {
    const kept = value.slice(0, MAX_LOG_ENTRIES).map((entry) => forTheLog(entry, depth + 1));
    return value.length > MAX_LOG_ENTRIES
      ? [...kept, `[${String(value.length - MAX_LOG_ENTRIES)} more]`]
      : kept;
  }
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value).slice(0, MAX_LOG_ENTRIES)) {
    const problem = shapeProblem(key);
    const shown = problem === null ? key : labelFor(problem, key);
    // The value of a field whose name says that it is a secret, or whose name is not plain (it may be a name that was written to be missed), is never kept.
    const hidden =
      entry !== null &&
      entry !== undefined &&
      entry !== '' &&
      (problem !== null || namesASecret(key));
    result[shown] = hidden ? labelFor('secret', measuredAs(entry)) : forTheLog(entry, depth + 1);
  }
  return result;
}
