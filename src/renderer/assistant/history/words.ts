/** The words of the list of the saved requests in the bar (ME-03, ME-09): the days, the clock times, the counts and what is said of a delete and of a task. They are made of numbers and of fixed words, and of nothing that was asked. */
import type { HistoryEntry, HistoryTask } from '@shared/cards';
import { dayKeyOf } from '@shared/hive/extras/timeline';

/** How a request was said, in a word, for the filter and for what a screen reader is told of a request. */
export const SOURCE_WORDS = { text: 'Typed', voice: 'Voice', circle: 'Circle' } as const;

/** How the task that a request started went, in a word and its number of steps. */
export function taskWords({ state, steps }: HistoryTask): string {
  if (state === 'running') return 'Task under way';
  const count = `${steps} ${steps === 1 ? 'step' : 'steps'}`;
  if (state === 'done') return steps === 0 ? 'Task done' : `Task done in ${count}`;
  const what = state === 'failed' ? 'Task failed' : 'Task stopped';
  return steps === 0 ? what : `${what} after ${count}`;
}

/** The second line of a row, which the search looks at: how its task went, or the first line of the answer. */
export function detailOf(entry: HistoryEntry): string {
  return entry.task === undefined ? entry.summary : taskWords(entry.task);
}

const requests = (count: number): string => `${count} ${count === 1 ? 'request' : 'requests'}`;
const conversations = (count: number): string =>
  `${count} ${count === 1 ? 'conversation' : 'conversations'}`;

/** The day of a group of requests: Today, Yesterday, or the date, with the year when it is not this year's. */
export function dayLabel(day: string, now: number = Date.now(), locale?: string): string {
  if (day === dayKeyOf(now)) return 'Today';
  const before = new Date(now);
  before.setDate(before.getDate() - 1);
  if (day === dayKeyOf(before.getTime())) return 'Yesterday';
  const [year = 1970, month = 1, date = 1] = day.split('-').map(Number);
  return new Date(year, month - 1, date).toLocaleDateString(locale, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    ...(year === new Date(now).getFullYear() ? {} : { year: 'numeric' }),
  });
}

/** The time of day of a moment on this PC, or nothing for a moment that no date can hold. */
export function clockOf(at: number, locale?: string): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
}

/** The first and the last time of a conversation: one time when they are in the same minute. */
export function rangeOf(from: number, to: number, locale?: string): string {
  const first = clockOf(from, locale);
  const last = clockOf(to, locale);
  return first === last ? first : `${first} – ${last}`;
}

/** What is shown, for the status that is read out and drawn under the filter. */
export function shownWords(shownRequests: number, shownConversations: number): string {
  if (shownRequests === 0) return 'No requests.';
  return shownConversations === shownRequests
    ? `${requests(shownRequests)}.`
    : `${requests(shownRequests)} in ${conversations(shownConversations)}.`;
}

/** How many requests of a conversation are shown, when a filter or the search hides some. */
export function conversationWords(shown: number, all: number): string {
  return shown === all ? requests(all) : `${shown} of ${requests(all)}`;
}

/** The question that comes before a conversation is deleted: it is about all of its requests, and says how many of them are not on the page. */
export function confirmWords(all: number, hidden: number): string {
  const question = `Delete the ${requests(all)} of this conversation?`;
  if (hidden === 0) return question;
  return `${question} ${hidden} ${hidden === 1 ? 'is' : 'are'} hidden by the search or the filter.`;
}

/** What is told of a clear of the history, before the count of what is left (nothing). */
export const CLEARED_WORDS = 'Cleared.';

/** What is told of a delete: deleted only when the file on this PC says so. */
export function deletedWords(removed: number, saved: boolean): string {
  if (saved)
    return removed === 0 ? 'Those requests were already deleted.' : `Deleted ${requests(removed)}.`;
  const what =
    removed === 0
      ? 'Those requests were already removed from the list'
      : `Removed ${requests(removed)} from the list`;
  return `${what}, but the file on this PC has not been updated yet. Beekeeper tries again by itself.`;
}

/** A request in the name of a button: in one line, and cut short (not in the middle of a letter) with an ellipsis. */
export function briefly(text: string, max = 60): string {
  const letters = Array.from(text.replace(/\s+/g, ' ').trim());
  return letters.length <= max ? letters.join('') : `${letters.slice(0, max - 1).join('')}…`;
}
