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

/**
 * What a window may say of a failure, from lists and from nothing else. A window is as far from this process as any text that comes in (`app:log` takes any text from every window, and a page that was taken over
 * writes what it likes), so a line that a window sends is never taken for the text of a failure because of the shape that it has: a name, a code and a word of the code have the shape of a PIN, an account number,
 * a passphrase (`Pin4937Exception`, `Error (1234567890)`, `Error (kind pin4937)`), and no rule of shape can tell them from what they say that they are (c-sec 112841 F1). It is kept when every word of it is a word that
 * these lists have, and then it can hold nothing but what they hold: the choice among a few hundred words is all that a window can write into the log in this way.
 */

/** The classes of errors that a window may name: of the language, of the web platform, and the one of Beekeeper's own that a window raises (`MicError`). */
export const WINDOW_NAMES: ReadonlySet<string> = new Set([
  'Error',
  'AggregateError',
  'EvalError',
  'RangeError',
  'ReferenceError',
  'SyntaxError',
  'TypeError',
  'URIError',
  'AbortError',
  'ConstraintError',
  'DataCloneError',
  'DataError',
  'EncodingError',
  'HierarchyRequestError',
  'IndexSizeError',
  'InvalidAccessError',
  'InvalidCharacterError',
  'InvalidModificationError',
  'InvalidNodeTypeError',
  'InvalidStateError',
  'NamespaceError',
  'NetworkError',
  'NoModificationAllowedError',
  'NotAllowedError',
  'NotFoundError',
  'NotReadableError',
  'NotSupportedError',
  'OperationError',
  'OverconstrainedError',
  'QuotaExceededError',
  'ReadOnlyError',
  'SecurityError',
  'TimeoutError',
  'TransactionInactiveError',
  'UnknownError',
  'VersionError',
  'WrongDocumentError',
  'MicError',
]);

/** The codes that a window may give: the names of the system calls that failed, and the legacy numbers of the exceptions of the web platform (0 to 25). */
export const WINDOW_CODES: ReadonlySet<string> = new Set([
  'EACCES',
  'EADDRINUSE',
  'EADDRNOTAVAIL',
  'EAGAIN',
  'EAI_AGAIN',
  'EBADF',
  'EBUSY',
  'ECANCELED',
  'ECONNABORTED',
  'ECONNREFUSED',
  'ECONNRESET',
  'EEXIST',
  'EFAULT',
  'EHOSTUNREACH',
  'EINTR',
  'EINVAL',
  'EIO',
  'EISDIR',
  'ELOOP',
  'EMFILE',
  'ENAMETOOLONG',
  'ENETDOWN',
  'ENETUNREACH',
  'ENFILE',
  'ENODEV',
  'ENOENT',
  'ENOMEM',
  'ENOSPC',
  'ENOSYS',
  'ENOTDIR',
  'ENOTEMPTY',
  'ENOTFOUND',
  'ENOTSUP',
  'ENXIO',
  'EPERM',
  'EPIPE',
  'EPROTO',
  'EROFS',
  'ESRCH',
  'ETIMEDOUT',
  'EXDEV',
  ...Array.from({ length: 26 }, (_, number) => String(number)),
]);

/** The statuses of HTTP that its standards name. */
export const HTTP_STATUSES: ReadonlySet<number> = new Set([
  100, 101, 102, 103, 200, 201, 202, 203, 204, 205, 206, 207, 208, 226, 300, 301, 302, 303, 304,
  305, 307, 308, 400, 401, 402, 403, 404, 405, 406, 407, 408, 409, 410, 411, 412, 413, 414, 415,
  416, 417, 418, 421, 422, 423, 424, 425, 426, 428, 429, 431, 451, 500, 501, 502, 503, 504, 505,
  506, 507, 508, 510, 511,
]);

/** The kinds and the reasons that a window may give: the kinds of `MicError`, and the few words that say why a thing did not work. */
export const WINDOW_WORDS: ReadonlySet<string> = new Set([
  'denied',
  'no-device',
  'busy',
  'unknown',
  'blocked',
  'timeout',
  'aborted',
  'cancelled',
  'unavailable',
  'offline',
  'invalid',
  'locked',
  'refused',
  'failed',
]);

/** A field in the brackets of a line from a window: a code, a status, or a kind or a reason, each one that the lists have. */
function isWindowMark(mark: string): boolean {
  if (WINDOW_CODES.has(mark)) return true;
  const status = /^status ([1-5][0-9]{2})$/.exec(mark);
  if (status !== null) return HTTP_STATUSES.has(Number(status[1]));
  const named = /^(?:kind|reason) (.+)$/.exec(mark);
  return named !== null && WINDOW_WORDS.has(named[1] ?? '');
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
 * process cannot tell from any other text), and a window is any text that comes in: so the text is read as the program writes it and is kept only when every word of it is one that the lists above
 * have: the name of a class of errors, and in brackets a code, a status, a kind or a reason (no more than four), with no more than a few places that are what a place is made of. It is kept as its
 * name and its fields, which are all from the lists, and without its places, which are of the code of the window and are of no use to anyone but a person who has its files; and it is written as a
 * line that the program wrote. A text that is anything else is not given the standing of a failure and is kept as any text is: a word, a key, a token, a hash, a name or a code that the lists do not
 * have (a PIN, an account number and a passphrase have the shape of one), a line that has a field that is not what it says it is.
 */
export function failureFromWindow(text: string): string | null {
  const [head = '', ...places] = text.split(' | ');
  if (places.length > MAX_PLACES || !places.every(isPlace)) return null;
  const open = head.indexOf(' (');
  const name = open < 0 ? head : head.slice(0, open);
  if (!WINDOW_NAMES.has(name)) return null;
  let marks: string[] = [];
  if (open >= 0) {
    if (!head.endsWith(')')) return null;
    marks = head.slice(open + 2, -1).split(', ');
    if (marks.length > MAX_MARKS || !marks.every(isWindowMark)) return null;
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
