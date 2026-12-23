import { MEMORY_LIMITS, type MemoryItem, type MemoryRefusal } from '@shared/memory/types';
import { pluralize } from './format';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long ago a memory was written, in words: "just now", "5 minutes ago", "2 hours ago", "yesterday", "3 days ago", then the date. */
export function howLongAgo(then: number, now: number): string {
  const span = Math.max(0, now - then);
  if (span < MINUTE) return 'just now';
  if (span < HOUR) return `${pluralize(Math.floor(span / MINUTE), 'minute')} ago`;
  if (span < DAY) return `${pluralize(Math.floor(span / HOUR), 'hour')} ago`;
  const days = Math.floor(span / DAY);
  if (days === 1) return 'yesterday';
  if (days < 30) return `${days} days ago`;
  return new Date(then).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}

/** The moment as the `dateTime` of a `<time>`; nothing for a number that is not a date (a damaged file could hold one). */
export function isoOf(timestamp: number): string | undefined {
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/** The newest memory first: the one that was written last, then the one that was made last, then by id so that the order never jumps. */
export function newestFirst(items: readonly MemoryItem[]): MemoryItem[] {
  return [...items].sort(
    (a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt || a.id.localeCompare(b.id),
  );
}

/**
 * How many characters the words are, as a person counts them and as the memory counts them: a character outside the Basic Multilingual Plane (an
 * emoji, for one) is one, though a string holds two units for it. It is the number of code points: a letter and the mark after it are two.
 */
export function countCharacters(text: string): number {
  return Array.from(text).length;
}

/** The words on one line: a line break that was pasted into the field, of any kind, is one space. */
export function oneLine(text: string): string {
  return text.replace(/[\r\n\u2028\u2029]+/g, ' ');
}

/**
 * What the page tells the user when a request to forget (one memory, or all of them) was not done. The reasons that the page is never
 * refused with (the memory is off or full, the request was not valid, a change of the assistant was stopped) and any that is added to
 * the memory later have one sentence, which says only that it was not done.
 */
export function forgetRefusal(reason: MemoryRefusal): string {
  switch (reason) {
    case 'stale':
      return 'That changed in the meantime. The list is up to date now.';
    case 'not-found':
      return 'That was already forgotten.';
    case 'private':
      return 'Nothing is forgotten in a private session. Try again when it ends.';
    case 'read-only':
      return 'Read-only mode is on (Settings > Guardian), so nothing was forgotten. Turn it off there and try again.';
    case 'locked':
      return 'Beekeeper cannot open its memory, so nothing was forgotten.';
    case 'damaged':
      return 'The memory file is damaged, so nothing was forgotten.';
    case 'unavailable':
      return 'Another program may be using the memory file, so nothing was forgotten. Try again in a moment.';
    case 'write-failed':
      return 'The memory could not be saved, so nothing was forgotten. Try again in a moment.';
    case 'unknown-outcome':
      return 'I am not sure that was forgotten. Check the list.';
    default:
      return 'That could not be done. Check the list.';
  }
}

/**
 * What the page tells the user when a request to forget all of the memory was not done: as for one thing, but a list that is not the one that the user
 * confirmed any more (something was kept, forgotten or edited after it was shown) is said as it is, with what to do.
 */
export function forgetAllRefusal(reason: MemoryRefusal): string {
  if (reason === 'stale') {
    return 'The memory changed while you were deciding, so nothing was forgotten. The list is up to date now: forget all again if you still want to.';
  }
  return forgetRefusal(reason);
}

/**
 * What the page tells the user when it closes the question about forgetting all of the memory, because the memory changed while the question was open: the
 * question named a list that is not the one that is kept any more. No request was made, and the change may be the user's own (they forgot one thing meanwhile),
 * so it says nothing of what was forgotten.
 */
export const FORGET_ALL_WITHDRAWN =
  'The memory changed while you were deciding, so the question was closed. The list is up to date now: forget all again if you still want to.';

/**
 * What the page says in place of "Forgotten.", "Everything was forgotten." or "Saved." when the answer says that an older copy of the memory file could not be removed
 * yet (`leftover`): the words of the bar. It says that the change was made, and that it is an older copy (sealed, and another program has it open) that stands, which is
 * tried again at every change and at every start; it does not say that the memory itself still holds what was forgotten or changed.
 */
export function leftoverWarning(done: 'Forgotten' | 'Everything was forgotten' | 'Saved'): string {
  return `${done}, but an older copy is still on this PC. Another program has an older version of the memory file open, so Beekeeper could not remove it yet. It is encrypted, and Beekeeper tries again at every change and when it starts.`;
}

/**
 * What the page tells the user when an edit of the words of one memory was not saved, under the field that holds the words: they are the user's own, and
 * none of them is repeated here. The reasons that the page is never refused with, and any that is added to the memory later, have one sentence, which
 * says only that it was not done.
 */
export function editRefusal(reason: MemoryRefusal): string {
  switch (reason) {
    case 'secret':
      return 'That looks like a password, a PIN or a key. Beekeeper does not keep those, so nothing was changed. Take it out of the words and save again.';
    case 'invalid':
      return `Keep it to one line of ${MEMORY_LIMITS.textChars} characters at most.`;
    case 'full':
      return 'The memory file is full. Forget something first.';
    case 'stale':
      return 'That changed in the meantime. The list is up to date now.';
    case 'not-found':
      return 'That was already forgotten.';
    case 'private':
      return 'Nothing is changed in a private session. Try again when it ends.';
    case 'read-only':
      return 'Read-only mode is on (Settings > Guardian), so nothing was changed. Turn it off there and try again.';
    case 'locked':
      return 'Beekeeper cannot open its memory, so nothing was changed.';
    case 'damaged':
      return 'The memory file is damaged, so nothing was changed.';
    case 'unavailable':
      return 'Another program may be using the memory file, so nothing was changed. Try again in a moment.';
    case 'write-failed':
      return 'The memory could not be saved, so nothing was changed. Try again in a moment.';
    case 'unknown-outcome':
      return 'I am not sure that was saved. Check the list.';
    default:
      return 'That could not be done. Check the list.';
  }
}

/** The key of the memory that says which browser the user opens for "my browser": the one memory that code reads, and the only key that this page has words for. */
const BROWSER_KEY = 'default_browser';

/**
 * What a memory that is kept under a key is used for, in words, to be said under its text: nothing for a memory that has none, and nothing for a key that this
 * page has no words for, which it does not guess at.
 */
export function typedNote(key: string | undefined): string | null {
  return key === BROWSER_KEY ? 'Sets the browser that Beekeeper opens for “my browser”' : null;
}

/**
 * What the page says when an edit left a memory without the key that it was kept under: the memory never keeps a key that its words do not state, so it holds
 * the words only, and nothing uses it for what it was kept for. The sentence for a key that this page has no words for names no key and no use.
 */
export function keyLostNote(key: string): string {
  return key === BROWSER_KEY
    ? 'These words no longer say your browser, so Beekeeper no longer uses this memory for it.'
    : 'These words no longer say what this memory was used for, so Beekeeper no longer uses it for that.';
}

/**
 * What the page tells the user when a request to start with a new, empty memory was not done. The reasons that it is never refused
 * with, and any that is added to the memory later, have one sentence, which says only that it was not done.
 */
export function startFreshRefusal(reason: MemoryRefusal): string {
  switch (reason) {
    case 'private':
      return 'Nothing is changed in a private session. Try again when it ends.';
    case 'read-only':
      return 'Read-only mode is on (Settings > Guardian), so nothing was changed. Turn it off there and try again.';
    case 'unavailable':
      return 'Another program may be using the memory file, so nothing was changed. Try again in a moment.';
    case 'write-failed':
      return 'The old memory could not be put aside, so nothing was changed. Try again in a moment.';
    case 'unknown-outcome':
      return 'I am not sure that worked. Check this page.';
    default:
      return 'That could not be done. Check this page.';
  }
}
