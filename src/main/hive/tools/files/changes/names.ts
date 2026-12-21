/**
 * What a name of a file or a folder may be on Windows, and how a free one is found. A name that a disk would refuse, or would take for something
 * else (a device, a stream, a name that Explorer cannot show), is never made by the engine: it is checked here, for every name that it makes.
 */
import { win32 } from 'node:path';

/** Windows refuses a path of 260 characters or more in many places; the engine stays one character under it, whatever the programs of the user do. */
export const MAX_PATH_CHARS = 259;
const MAX_NAME_CHARS = 255;

/** Why a name cannot be used, in a word that a test and a log can hold. */
export type NameProblem =
  'empty' | 'too-long' | 'illegal-character' | 'ends-with-dot-or-space' | 'reserved';

const ILLEGAL_CHARACTERS = new Set(['<', '>', ':', '"', '/', '\\', '|', '?', '*']);
/** The names of devices: a file called so is the device, whatever its extension, and `COM\u00b9` is one too. */
const RESERVED_STEM = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9\u00b9\u00b2\u00b3])$/i;

/** Why `name` cannot be the name of one file or one folder, or null when it can. */
export function nameProblem(name: string): NameProblem | null {
  if (name === '' || name === '.' || name === '..') return 'empty';
  if (name.length > MAX_NAME_CHARS) return 'too-long';
  for (const character of name) {
    if (ILLEGAL_CHARACTERS.has(character) || (character.codePointAt(0) ?? 0) < 0x20) {
      return 'illegal-character';
    }
  }
  if (name.endsWith('.') || name.endsWith(' ')) return 'ends-with-dot-or-space';
  // The device is named by what is before the first dot, with the spaces that end it taken off.
  const stem = (name.split('.')[0] ?? '').replace(/ +$/, '');
  return RESERVED_STEM.test(stem) ? 'reserved' : null;
}

/** Whether a whole path is short enough to be used everywhere. */
export function pathFits(path: string): boolean {
  return path.length <= MAX_PATH_CHARS;
}

/** The name without its extension, and the extension with its dot ('' for a name that has none: `.gitignore` is all name). */
export function splitName(name: string): { stem: string; extension: string } {
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return { stem: name, extension: '' };
  return { stem: name.slice(0, dot), extension: name.slice(dot) };
}

/**
 * `name`, or the same name with " (2)", " (3)" and so on put before its extension, whichever is not in `taken` (names in lower case: Windows does not tell
 * `A.txt` from `a.txt`). Null when no name that is free can be made (a number past 999, or a name that would not be one).
 */
export function uniqueName(name: string, taken: ReadonlySet<string>): string | null {
  if (!taken.has(name.toLowerCase())) return name;
  const { stem, extension } = splitName(name);
  for (let n = 2; n <= 999; n += 1) {
    const candidate = `${stem} (${String(n)})${extension}`;
    if (!taken.has(candidate.toLowerCase()))
      return nameProblem(candidate) === null ? candidate : null;
  }
  return null;
}

/** The ends of names that a program that is still writing the file leaves on it: such a file is not to be moved under it. */
const PARTIAL = /\.(?:crdownload|part|partial|tmp|temp|download|opdownload|!ut|aria2)$/i;

/** Whether a name is of a file that is being written, a lock file of Office, or one that a dot hides: none of them is sorted. */
export function isTemporaryName(name: string): boolean {
  return PARTIAL.test(name) || name.startsWith('~$') || name.startsWith('.');
}

/** `parent\child` for a child that is one name, and nothing else: a child that says where else to go is no child. */
export function childPath(parent: string, child: string): string | null {
  if (nameProblem(child) !== null) return null;
  const path = win32.join(parent, child);
  return pathFits(path) ? path : null;
}
