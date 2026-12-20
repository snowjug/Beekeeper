/**
 * What a log may say of a failure that happened while a request was being answered. The log stays on the disk, and what a
 * person asked is not in it (PRIVACY.md): the message of an error may carry it (a name, an address, a city, a word that
 * was looked up), and so may its cause. So only what kind of failure it was is written: its name, its code when it has
 * one, the status of an HTTP failure, the kind or the reason that the code of Beekeeper names (a short word with hyphens,
 * never a sentence), and the first places it came from. What the user is told is on the card, and is another matter.
 */
export function failureForLog(error: unknown): string {
  if (!(error instanceof Error)) return 'a failure that is not an Error';
  const name = /^[A-Za-z][A-Za-z0-9]{0,40}$/.test(error.name) ? error.name : 'Error';
  const marks = marksOf(error);
  const marked = marks.length > 0 ? ` (${marks.join(', ')})` : '';
  return [`${name}${marked}`, ...framesOf(error)].join(' | ');
}

/** A kind or a reason is a word of the code: lowercase, with hyphens, short. A sentence, or a name, is not one. */
const WORD = /^[a-z][a-z0-9]*(?:-[a-z0-9]+){0,3}$/;

/** The fields of a failure that are written of it, each only when it has the shape of what it is. Never its message. */
function marksOf(error: Error): string[] {
  const { code, status, kind, reason } = error as {
    code?: unknown;
    status?: unknown;
    kind?: unknown;
    reason?: unknown;
  };
  const marks: string[] = [];
  if (
    typeof code === 'number' ||
    (typeof code === 'string' && /^[A-Za-z0-9_.-]{1,40}$/.test(code))
  ) {
    marks.push(String(code));
  }
  if (typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599) {
    marks.push(`status ${String(status)}`);
  }
  if (typeof kind === 'string' && kind.length <= 24 && WORD.test(kind)) marks.push(`kind ${kind}`);
  if (typeof reason === 'string' && reason.length <= 24 && WORD.test(reason)) {
    marks.push(`reason ${reason}`);
  }
  return marks;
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
 * message, which may be several lines of whatever was asked): a stack that does not begin as expected gives none.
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
    .slice(0, 3)
    .map((line) => line.trim().slice(0, 140));
}
