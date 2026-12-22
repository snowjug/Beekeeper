/**
 * The name that a file waits under while it is given the letters of another case, when Windows will not do that in one call (see `noReplaceMoveOver`): in its own folder, with a dot at the start
 * (which no sorting or renaming of this engine takes up), eight hex digits that come from where the file is and not from chance, and the ending that the file has, in small letters, so that a
 * file that is left under it can still be opened with the program that is its own. It comes from the place and not from chance because whoever looks for a file that is at neither of its names
 * (the undo, after a rename that was cut off or whose way back was refused) must be able to tell where else to look, without a record that was written before anyone knew that it was needed.
 */
export const WAITING_PREFIX = '.beekeeper-case-';

/** FNV-1a over the units of a text, as eight hex digits. It tells names apart and keeps nothing secret. */
function fingerprint(text: string): string {
  let hash = 0x811c9dc5;
  for (let at = 0; at < text.length; at += 1) {
    hash ^= text.charCodeAt(at);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Where a file that is at `path`, or at the same path in other letters (Windows does not tell case, nor a slash from a backslash), waits while its letters are changed: the same for a path and
 * for the same path in another case, so that a file that went to its new letters and one that comes back from them wait in the same place.
 */
export function waitingPathOf(path: string): string {
  const whole = path.replace(/\//g, '\\');
  const cut = whole.lastIndexOf('\\');
  const name = whole.slice(cut + 1);
  const dot = name.lastIndexOf('.');
  const ending = dot > 0 ? name.slice(dot).toLowerCase() : '';
  return `${whole.slice(0, cut + 1)}${WAITING_PREFIX}${fingerprint(whole.toLowerCase())}${ending}`;
}
