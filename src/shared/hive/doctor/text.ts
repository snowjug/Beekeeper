/**
 * The words and names of the PC doctor. Everything that comes from the PC (the name of a program, the name of a service) is data written by someone else:
 * it is made one plain line before it is used, and a name that is not a plain name is not used at all (it is told as a program that has no name that can
 * be told, and nothing is offered for it).
 */
import { asMatched, asShown, singleLine } from '../../guardian/text';

/** One line of plain text: what a reader does not see is gone, blanks are one, and it is cut to `max` characters. */
export function plain(text: string, max: number): string {
  return singleLine(asShown(text), max);
}

/** The longest name of a program that the doctor tells: Windows allows more, and a name this long is no name of a program that anyone knows. */
export const MAX_PROGRAM_NAME = 60;

const PROGRAM_NAME = new RegExp(
  `^[\\p{L}\\p{N}][\\p{L}\\p{N}\\p{M} ._()+&-]{0,${MAX_PROGRAM_NAME - 1}}$`,
  'u',
);
/** Marks stacked on a letter beyond what any script needs: a name made to be a smear is no name. */
const STACKED_MARKS = /\p{M}{4,}/u;

/**
 * The name of a program as the doctor keeps it (the image name of the process, without ".exe"), or null when it is not a plain name: letters (with the marks
 * that their script puts on them), digits, blanks and a few marks that names have, on one line. A name that a reader would see otherwise than it is written (a
 * character that is not seen in it, a control character, a letter in its full-width form) is another name than it looks like: it is refused and never cleaned,
 * since a name that is shown with something left out is not the one that Windows has. A path or a quote in it makes it no name either.
 */
export function programName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (asShown(trimmed) !== trimmed) return null;
  const name = trimmed.replace(/\.exe$/i, '');
  return PROGRAM_NAME.test(name) && !STACKED_MARKS.test(name) ? name : null;
}

/**
 * The name of the program that an entry of the startup list starts, as the script tells it: the file name WITH its ending already taken off (see `Get-StartupProgram`), so that nothing
 * is taken off again and nothing is trimmed. A name that cleaning would change is another name than the one that it looks like ("Spotify.exe.exe", "Spotify .exe" and " Spotify.exe" are
 * three programs that are not Spotify), and is none: no known program is taken for it, and nothing is offered for it.
 */
export function startupProgramName(raw: unknown): string | null {
  const name = programName(raw);
  return name === raw ? name : null;
}

/**
 * The name of an entry that starts with Windows (the name of a value of a Run key, the name of a file of a Startup folder) as the doctor keeps it, or null when it is not a plain
 * name. It is data that someone else wrote and may hold a path, a user name or worse, so it passes the same filter as the name of a program (a name that a reader would see otherwise
 * than it is written is refused, and never cleaned); unlike a program it keeps its ending (".lnk").
 */
export function entryName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (asShown(trimmed) !== trimmed) return null;
  return PROGRAM_NAME.test(trimmed) && !STACKED_MARKS.test(trimmed) ? trimmed : null;
}

/** A name as a part of an id: lower case letters, digits and "-", at most `max` characters, never empty. */
export function slug(text: string, max = 24): string {
  const flat = asMatched(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, max)
    .replace(/-+$/, '');
  return flat === '' ? 'x' : flat;
}

const KIB = 1024;
const MIB = KIB * 1024;
const GIB = MIB * 1024;

/** "4.2 GB", "512 MB", "40 KB": as Windows says sizes, in powers of 1024. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return 'an unknown amount';
  if (bytes >= GIB) return `${(Math.round((bytes / GIB) * 10) / 10).toString()} GB`;
  if (bytes >= MIB) return `${Math.round(bytes / MIB).toString()} MB`;
  return `${Math.max(1, Math.round(bytes / KIB)).toString()} KB`;
}

/** "93%": a whole number, the way a person says it. */
export function formatPercent(value: number): string {
  return `${Math.round(value).toString()}%`;
}

/** "866 Mbps", "1 Gbps", "2.5 Gbps": how fast a link runs, in the unit that a person reads it in. */
export function formatSpeed(megabitsPerSecond: number): string {
  if (!Number.isFinite(megabitsPerSecond) || megabitsPerSecond < 0) return 'an unknown speed';
  const whole = Math.round(megabitsPerSecond);
  if (whole >= 1000) return `${(Math.round(whole / 100) / 10).toString()} Gbps`;
  return `${whole.toString()} Mbps`;
}

/** "866 megabits a second", for speech. */
export function spokenSpeed(megabitsPerSecond: number): string {
  if (!Number.isFinite(megabitsPerSecond) || megabitsPerSecond < 0) return 'an unknown speed';
  const whole = Math.round(megabitsPerSecond);
  if (whole >= 1000) {
    const gigabits = Math.round(whole / 100) / 10;
    return `${gigabits.toString()} ${gigabits === 1 ? 'gigabit' : 'gigabits'} a second`;
  }
  return `${whole.toString()} ${whole === 1 ? 'megabit' : 'megabits'} a second`;
}

/** "24 ms", "1.5 s": how long something took, in the unit that a person reads it in. */
export function formatMillis(milliseconds: number): string {
  if (!Number.isFinite(milliseconds) || milliseconds < 0) return 'an unknown time';
  const whole = Math.round(milliseconds);
  if (whole >= 1000) return `${(Math.round(whole / 100) / 10).toString()} s`;
  return `${whole.toString()} ms`;
}

/** "about 4 gigabytes", for speech: no abbreviation that a voice would spell out. */
export function spokenBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return 'an unknown amount';
  if (bytes >= GIB) {
    const gigabytes = Math.round((bytes / GIB) * 10) / 10;
    return `${gigabytes.toString()} ${gigabytes === 1 ? 'gigabyte' : 'gigabytes'}`;
  }
  return `${Math.max(1, Math.round(bytes / MIB)).toString()} megabytes`;
}

/** "1 day", "3 days", "5 hours": how long the PC has been on, in the largest unit that says it. */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return 'an unknown time';
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  const unit = (count: number, name: string): string =>
    `${count.toString()} ${name}${count === 1 ? '' : 's'}`;
  if (days >= 1) return unit(days, 'day');
  if (hours >= 1) return unit(hours, 'hour');
  return unit(Math.max(1, minutes), 'minute');
}

/** "5 hours ago", "2 days ago", "less than a minute ago": how long ago something was written, in the largest unit that says it. A time that is not yet (a clock that was set back) is just now. */
export function formatAgo(seconds: number): string {
  if (!Number.isFinite(seconds)) return 'at an unknown time';
  if (seconds < 60) return 'less than a minute ago';
  return `${formatDuration(seconds)} ago`;
}
