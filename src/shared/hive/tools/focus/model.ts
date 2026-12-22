/**
 * What focus mode is made of (TO-16), as numbers and words that the main process, the settings page and the bar's chip all use: how long a focus may be, the programs that it keeps out of the way,
 * and what is left of it said in words. Nothing here asks the PC for anything.
 */
import { z } from 'zod';
import { MAX_PROGRAM_NAME, ProgramNameSchema } from '../windows/program';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** A focus that was asked for with no time: it always ends by itself, so that a forgotten one cannot keep windows out of the way for days. */
export const DEFAULT_FOCUS_MS = 25 * MINUTE;
export const MIN_FOCUS_MS = MINUTE;
export const MAX_FOCUS_MS = 8 * HOUR;
export const MAX_FOCUS_APPS = 10;
export { MAX_PROGRAM_NAME as MAX_FOCUS_APP_NAME };

/** What the group of Settings > Tools that holds focus mode is called, and its switch: the page and the words that tell the user to turn it on use these. */
export const FOCUS_GROUP_TITLE = 'Focus';
export const FOCUS_SWITCH_LABEL = 'Focus mode';

/**
 * What a program is compared as: the name of its file as a person writes it, in lower case and without a trailing ".exe", so that "Slack", "slack.exe" and " SLACK " are one program. A mark is part of a name:
 * "notepad++" is not "notepad", and "ms-teams" is not "msteams".
 */
export function focusKey(name: string): string {
  return name
    .trim()
    .normalize('NFC')
    .toLowerCase()
    .replace(/\.exe$/, '');
}

/** Whether a name has a letter or a digit (of any alphabet) in it: no program is called by marks alone, and one named so would be kept for nothing. */
export function hasLetterOrDigit(name: string): boolean {
  return /[\p{L}\p{N}]/u.test(focusKey(name));
}

/** The programs that focus keeps minimized: up to ten, by the name of the program as a workspace names one, none of them twice, and each with a letter or a digit in it. */
export const FocusAppsSchema = z
  .array(ProgramNameSchema)
  .max(MAX_FOCUS_APPS)
  .refine((names) => names.every(hasLetterOrDigit), {
    message: 'a program is named by letters or digits, and not by marks alone',
  })
  .refine((names) => new Set(names.map(focusKey)).size === names.length, {
    message: 'a program is in the list once',
  });

/** The most programs that the picker of Settings offers. */
export const MAX_PICKABLE_PROGRAMS = 40;

/**
 * The programs that have a window, as the picker of Settings offers them: the name of the file in lower case without a path and without ".exe" (the name that is kept, and that a window is compared with), once
 * each however it is written, the ones that no list may hold (a path, a switch) left out, in order of name, and no more than the picker shows.
 */
export function pickablePrograms(
  apps: readonly (string | null)[],
  limit: number = MAX_PICKABLE_PROGRAMS,
): string[] {
  const names = new Map<string, string>();
  for (const app of apps) {
    if (app === null) continue;
    const file = app.split(/[\\/]/).at(-1) ?? '';
    const parsed = ProgramNameSchema.safeParse(file.replace(/\.exe$/i, '').toLowerCase());
    if (!parsed.success) continue;
    const key = focusKey(parsed.data);
    if (hasLetterOrDigit(parsed.data) && !names.has(key)) names.set(key, parsed.data);
  }
  return [...names.values()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).slice(0, limit);
}

export type FocusLength = { ok: true; ms: number } | { ok: false; reason: 'short' | 'long' };

/** A time that focus may last, or which end of the range a time is past. */
export function clampFocusMs(ms: number): FocusLength {
  if (!Number.isFinite(ms) || ms < MIN_FOCUS_MS) return { ok: false, reason: 'short' };
  return ms > MAX_FOCUS_MS ? { ok: false, reason: 'long' } : { ok: true, ms };
}

/** Whole minutes that are left, counted up: the last minute is "1 minute" until it is over. */
export function minutesLeft(ms: number): number {
  return ms <= 0 ? 0 : Math.ceil(ms / MINUTE);
}

const plural = (count: number, one: string): string =>
  `${String(count)} ${one}${count === 1 ? '' : 's'}`;

/** What is left, in words: "25 minutes", "1 hour 30 minutes", "less than a minute". */
export function leftWords(ms: number): string {
  const total = minutesLeft(ms);
  if (total === 0) return 'less than a minute';
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  if (hours === 0) return plural(minutes, 'minute');
  return minutes === 0
    ? plural(hours, 'hour')
    : `${plural(hours, 'hour')} ${plural(minutes, 'minute')}`;
}
