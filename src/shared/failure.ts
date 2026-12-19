/**
 * What a log may say of a failure that happened while a request was being answered. The log stays on the disk, and what a
 * person asked is not in it (PRIVACY.md): the message of an error may carry it (a name, an address, a city, a word that
 * was looked up), and so may its cause. So only what kind of failure it was is written: its name, its code when it has
 * one, and the first places it came from. What the user is told is on the card, and is another matter.
 */
export function failureForLog(error: unknown): string {
  if (!(error instanceof Error)) return 'a failure that is not an Error';
  const name = /^[A-Za-z][A-Za-z0-9]{0,40}$/.test(error.name) ? error.name : 'Error';
  const code: unknown = (error as { code?: unknown }).code;
  const coded =
    typeof code === 'number' || (typeof code === 'string' && /^[A-Za-z0-9_.-]{1,40}$/.test(code))
      ? ` (${String(code)})`
      : '';
  return [`${name}${coded}`, ...framesOf(error)].join(' | ');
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
