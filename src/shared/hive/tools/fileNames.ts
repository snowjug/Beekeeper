/**
 * What a name of a file or a folder may be on Windows: the one rule that the engine that changes files, and the rules that the user writes for it, are held to. A name that a disk
 * would refuse, or would take for something else (a device, a stream, a name that Explorer cannot show), is never made by the engine, and is never taken as the name of a rule.
 */

const MAX_NAME_CHARS = 255;

/** Windows refuses a path of 260 characters or more in many places; a change of files stays one character under it, whatever the programs of the user do. */
export const MAX_PATH_CHARS = 259;

/** Whether a whole path is short enough to be used everywhere. */
export function pathFits(path: string): boolean {
  return path.length <= MAX_PATH_CHARS;
}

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
