import {
  wordsOfKind,
  type LearnedProblem,
  type LearnedRefusal,
  type Outcome,
} from '@shared/hive/extras/learned';
import { TIDY, type LogEntry, type TidyDone } from '@shared/hive/extras/tidy';
import { ROOT_WORDS, type FolderRoot } from '@shared/hive/extras/usage';
import { pluralize } from '@renderer/settings/lib/format';

const DAY = 86_400_000;
/** How many days before the newest thing that was kept a task is folded, and a counter forgotten, and how many years the totals of the months are kept: said as the rules have them. */
export const FOLD_DAYS = TIDY.foldAfter / DAY;
export const EXPIRE_DAYS = TIDY.expireAfter / DAY;
const KEPT_YEARS = TIDY.months / 12;

/** How a task ended, in the words of a person. */
export const RESULT_WORDS: Readonly<Record<Outcome['result'], string>> = {
  succeeded: 'worked',
  failed: 'did not work',
  cancelled: 'was stopped',
};

/** "Sums, units and the time" -> "Sums, units and the time": the words of a kit begin with a capital where they are a title. */
export function titleOfKind(kind: string): string {
  const words = wordsOfKind(kind);
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

/** What the kinds of work of one task are, in words: "Opening apps, sites, settings and files and notes", or that it named none. */
export function kindsInWords(kinds: readonly string[]): string {
  if (kinds.length === 0) return 'No tool was used';
  const words = kinds.map((kind) => wordsOfKind(kind)).join('; ');
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

/** The sentence about all the tasks. */
export function totalsInWords(
  total: number,
  succeeded: number,
  failed: number,
  cancelled: number,
): string {
  if (total === 0) return 'No task has ended since Beekeeper began to learn.';
  const parts = [
    `${succeeded} worked`,
    `${failed} did not work`,
    `${cancelled} ${cancelled === 1 ? 'was' : 'were'} stopped`,
  ];
  return `${pluralize(total, 'task')}: ${parts.join(', ')}.`;
}

/** What the tasks of one kind came to, without the parts that are none. */
export function tallyInWords(succeeded: number, failed: number, cancelled: number): string {
  const parts: string[] = [];
  if (succeeded > 0) parts.push(`${succeeded} worked`);
  if (failed > 0) parts.push(`${failed} did not work`);
  if (cancelled > 0) parts.push(`${cancelled} ${cancelled === 1 ? 'was' : 'were'} stopped`);
  return parts.join(', ');
}

/** What was refused when the page asked to forget, in words that never repeat anything that was kept. */
export function forgetRefusal(reason: LearnedRefusal): string {
  switch (reason) {
    case 'private':
      return 'A private session is on, so nothing is forgotten now. End the private session first.';
    case 'off':
      return 'Learning is off, so nothing is tidied now.';
    case 'stale':
      return 'Something changed while Beekeeper was getting to it, so nothing was tidied. Try again.';
    case 'locked':
      return 'What Beekeeper learned was made for another user of Windows, so it is left alone.';
    case 'damaged':
      return 'The file of what Beekeeper learned is damaged, so it is left alone. You can start fresh.';
    case 'unavailable':
      return 'Another program may be using the file of what Beekeeper learned. Try again in a moment.';
    case 'unknown-outcome':
      return 'It is not known whether that was forgotten. Look at the list again.';
    case 'write-failed':
      return 'Beekeeper could not save that. Nothing was changed.';
    case 'not-found':
      return 'That is not there any more.';
    case 'full':
      return 'Beekeeper keeps no more of your decisions. Forget one first.';
    case 'memory-off':
      return 'The memory is off, so it cannot be remembered. Turn the memory on above first.';
    case 'read-only':
      return 'Read-only mode is on in Settings > Guardian, so nothing is changed now.';
    case 'memory-refused':
      return 'The memory did not keep it: it may be full, or it may hold a browser already. Look at the list of memories above.';
    case 'invalid':
      return 'That cannot be done now.';
  }
}

/** What is said when something was forgotten and an older copy of the file could not be removed yet. */
export const LEFTOVER =
  'Forgotten, but an older copy is still on this PC: another program has an older version of the file open, so Beekeeper could not remove it yet. It is encrypted, and Beekeeper tries again at every change and when it starts.';

/** What is said when the last change could not be kept, in words that say nothing of what it was. */
export const PROBLEM_WORDS: Readonly<Record<LearnedProblem, string>> = {
  'write-failed':
    'Beekeeper could not save what it learned just now. The disk may be full, or another program may be using the file. What is shown here may be out of date, and what happens next may not be kept.',
  'unknown-outcome':
    'It is not known whether the last change of what Beekeeper learned was saved. This page shows what the file holds now.',
};

/** How often something was used, in words. */
export function timesInWords(count: number): string {
  return count === 1 ? 'once' : `${count} times`;
}

/** "Documents > Clients > Acme": the place and the names on the path, for a window to show. */
export function pathInWords(root: string, parts: readonly string[]): string {
  const place = Object.hasOwn(ROOT_WORDS, root) ? ROOT_WORDS[root as FolderRoot] : root;
  return [place, ...parts].join(' \u203A ');
}

/** A month as a person says it: "October 2026". The months are those of UTC, as the totals are kept. */
export function monthInWords(month: string): string {
  const [year, number] = month.split('-').map(Number);
  return new Date(Date.UTC(year ?? 1970, (number ?? 1) - 1, 1)).toLocaleDateString(undefined, {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/** What a tidying did, in words: what went, without the parts that are none; or that nothing was to do. */
export function tidyInWords(did: TidyDone): string {
  const parts = [
    did.folded > 0 ? `${pluralize(did.folded, 'task')} folded into monthly totals` : '',
    did.apps > 0 ? `${pluralize(did.apps, 'app')} forgotten` : '',
    did.picks > 0 ? `${pluralize(did.picks, 'pick')} forgotten` : '',
    did.folders > 0 ? `${pluralize(did.folders, 'folder')} forgotten` : '',
    did.months > 0 ? `the totals of ${pluralize(did.months, 'month')} dropped` : '',
  ].filter((part) => part !== '');
  return parts.length === 0 ? 'Nothing needed tidying.' : `Tidied: ${parts.join('; ')}.`;
}

const was = (count: number): string => (count === 1 ? 'was' : 'were');

/** One line of the log in the words of Beekeeper: what was done and how many, and nothing of what it was. */
export function logLineInWords(line: LogEntry): string {
  switch (line.action) {
    case 'folded':
      return `Folded ${pluralize(line.count, 'task')} into the totals of their months.`;
    case 'expired-apps':
      return `Forgot ${pluralize(line.count, 'app')} that ${was(line.count)} not used for ${EXPIRE_DAYS} days.`;
    case 'expired-picks':
      return `Forgot ${pluralize(line.count, 'pick')} of an app for some words that ${was(line.count)} not made for ${EXPIRE_DAYS} days.`;
    case 'expired-folders':
      return `Forgot ${pluralize(line.count, 'folder')} that ${was(line.count)} not used for ${EXPIRE_DAYS} days.`;
    case 'expired-months':
      return `Dropped the totals of ${pluralize(line.count, 'month')} that ${was(line.count)} more than ${KEPT_YEARS} years older than the latest.`;
  }
}
