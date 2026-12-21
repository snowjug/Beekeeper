import { looksSecret } from './looksSecret';

/** A name that a class of errors has: letters and digits, and short. */
const NAME = /^[A-Za-z][A-Za-z0-9]{0,40}$/;

/** A kind or a reason is a word of the code: lowercase, with hyphens, short. A sentence, or a name, is not one. */
const WORD = /^[a-z][a-z0-9]*(?:-[a-z0-9]+){0,3}$/;
const MAX_WORD_CHARS = 24;

/**
 * A code is a constant of capitals ("ENOENT", "ERR_STREAM_PREMATURE_CLOSE"), a few words of lowercase letters ("rate_limit_exceeded", "auth.expired") or a whole number. What a key, a token and
 * a password are made of, capitals and lowercase letters and digits together, is not one; and a code is never longer than a line of a log needs.
 */
const CODE = /^(?:-?[0-9]{1,10}|[A-Z][A-Z0-9_]{1,39}|[a-z]+(?:[._-][a-z]+){0,4})$/;
const MAX_CODE_CHARS = 40;
/** The largest number that is a code: the codes of Windows are numbers of 32 bits. */
const MAX_CODE_NUMBER = 2 ** 32;

/** A place that an error came from: `at` and the words, the path and the position that a place is made of, and nothing else. It is the shape of what the program writes of one, as a line of a log keeps it. */
const PLACE = new RegExp('^at [\\p{L}\\p{M}\\p{N}_$.<>\\[\\]@:\\\\/ ()-]{1,137}$', 'u');
const MAX_PLACES = 3;
const MAX_PLACE_CHARS = 140;

/** The most fields that are written of a failure, in its brackets: a code, a status, a kind and a reason. */
const MAX_MARKS = 4;

const isWord = (word: string): boolean => word.length <= MAX_WORD_CHARS && WORD.test(word);
const isCode = (code: string): boolean => code.length <= MAX_CODE_CHARS && CODE.test(code);
const isStatus = (status: number): boolean =>
  Number.isInteger(status) && status >= 100 && status <= 599;
const isPlace = (place: string): boolean => PLACE.test(place) && !looksSecret(place);

/** The name of a class of errors, as a window writes it: `Error`, or a name that ends in `Error` or in `Exception` (`TypeError`, `NotAllowedError`). A bare word is not one. */
const WINDOW_NAME = /^(?:Error|[A-Z][A-Za-z0-9]{0,30}(?:Error|Exception))$/;

/** A field in the brackets of a line, with the shape of what it says it is and not the shape of a secret. */
function isMark(mark: string): boolean {
  if (looksSecret(mark)) return false;
  if (isCode(mark) || /^status [1-5][0-9]{2}$/.test(mark)) return true;
  const named = /^(?:kind|reason) (.+)$/.exec(mark);
  return named !== null && isWord(named[1] ?? '');
}

/**
 * The lines that this process has written (`failureForLog`, `failureFromWindow`), the oldest first, and no more than are asked of the log in a moment: a line is written to be handed to a
 * logger on the next line of the code that wrote it.
 */
const REMEMBERED_MAX = 500;
const remembered = new Set<string>();

function remember(line: string): string {
  remembered.delete(line);
  remembered.add(line);
  if (remembered.size > REMEMBERED_MAX) {
    const oldest = remembered.values().next();
    if (oldest.done !== true) remembered.delete(oldest.value);
  }
  return line;
}

/**
 * Whether a text is a line that `failureForLog` or `failureFromWindow` wrote in this process. It is the only thing that makes the text of a failure what the logs keep as it is: the shape
 * of a failure is the shape of a word and a word in brackets and a few places, which a key, a token, a hash or any word that a person typed has as well, so that no text is taken for the text
 * of a failure because of what it looks like.
 */
export function isFailureText(text: string): boolean {
  return remembered.has(text);
}

function lineOf(name: string, marks: readonly string[], places: readonly string[]): string {
  const marked = marks.length > 0 ? ` (${marks.join(', ')})` : '';
  return [`${name}${marked}`, ...places].join(' | ');
}

/**
 * What a log may say of a failure that happened while a request was being answered. The log stays on the disk, and what a
 * person asked is not in it (PRIVACY.md): the message of an error may carry it (a name, an address, a city, a word that
 * was looked up), and so may its cause. So only what kind of failure it was is written: its name, its code when it has
 * one, the status of an HTTP failure, the kind or the reason that the code of Beekeeper names (a short word with hyphens,
 * never a sentence), and the first places it came from. What the user is told is on the card, and is another matter.
 *
 * Each field is written only when it has the shape of what it is and does not look like a secret (`looksSecret`): a field that is not, or that does, is left out, and the rest of the line
 * is written. The line is remembered as one that the program wrote (`isFailureText`).
 */
export function failureForLog(error: unknown): string {
  if (!(error instanceof Error)) return 'a failure that is not an Error';
  const name = NAME.test(error.name) && !looksSecret(error.name) ? error.name : 'Error';
  return remember(lineOf(name, marksOf(error), framesOf(error)));
}

/**
 * What a log keeps of the text of a failure that a window sent it, or null when the text is not one. A window writes a failure with the same `failureForLog` (its own copy of it, which this
 * process cannot tell from any other text), so the text is read as the program writes it: the name of a class of errors (`Error`, or a name that ends in `Error` or in `Exception`), the
 * fields in brackets, each with the shape of what it is and none of them like a secret, and no more than a few places that are what a place is made of. It is kept as its kind, with its
 * name and its fields and without its places, which are of the code of the window and are of no use to anyone but a person who has its files; and it is written as a line that the program wrote.
 * A text that is anything else (a word, a key, a token, a hash, a line that has a field that is not what it says it is) is not given the standing of a failure.
 */
export function failureFromWindow(text: string): string | null {
  const [head = '', ...places] = text.split(' | ');
  if (places.length > MAX_PLACES || !places.every(isPlace)) return null;
  const open = head.indexOf(' (');
  const name = open < 0 ? head : head.slice(0, open);
  if (!WINDOW_NAME.test(name)) return null;
  let marks: string[] = [];
  if (open >= 0) {
    if (!head.endsWith(')')) return null;
    marks = head.slice(open + 2, -1).split(', ');
    if (marks.length > MAX_MARKS || !marks.every(isMark)) return null;
  }
  return remember(lineOf(name, marks, []));
}

/** The fields of a failure that are written of it, each only when it has the shape of what it is. Never its message. */
function marksOf(error: Error): string[] {
  const { code, status, kind, reason } = error as {
    code?: unknown;
    status?: unknown;
    kind?: unknown;
    reason?: unknown;
  };
  const marks: string[] = [];
  if (typeof code === 'number' && Number.isInteger(code) && Math.abs(code) <= MAX_CODE_NUMBER) {
    marks.push(String(code));
  } else if (typeof code === 'string' && isCode(code)) {
    marks.push(code);
  }
  if (typeof status === 'number' && isStatus(status)) marks.push(`status ${String(status)}`);
  if (typeof kind === 'string' && isWord(kind)) marks.push(`kind ${kind}`);
  if (typeof reason === 'string' && isWord(reason)) marks.push(`reason ${reason}`);
  return marks.filter((mark) => !looksSecret(mark));
}

/**
 * What is written of a word that came from outside and that the code lists (the reason that a window gave, one that
 * Electron gives): the word when it is one of those, and "other" when it is not, so that a word that was made up, or that
 * holds what somebody said, is never written as it came.
 */
export function listed(word: unknown, allowed: readonly string[]): string {
  return typeof word === 'string' && allowed.includes(word) ? word : 'other';
}

/**
 * The first places that an error came from. They are read from what follows the header of the stack (the name and the
 * message, which may be several lines of whatever was asked): a stack that does not begin as expected gives none. A
 * place that is not made of what a place is made of, or that looks like a secret, is left out.
 */
function framesOf(error: Error): string[] {
  const stack = error.stack ?? '';
  // The header is made when the error is, so a class that names itself afterwards (this.name = ...) has "Error: ...".
  const headers = [error.name, 'Error'].map((name) =>
    error.message === '' ? name : `${name}: ${error.message}`,
  );
  const header = headers.find((candidate) => stack.startsWith(candidate));
  if (header === undefined) return [];
  return stack
    .slice(header.length)
    .split('\n')
    .filter((line) => /^\s+at /.test(line))
    .map((line) => line.trim().slice(0, MAX_PLACE_CHARS))
    .filter(isPlace)
    .slice(0, MAX_PLACES);
}
