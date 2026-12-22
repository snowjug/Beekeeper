/**
 * Which file of a set of copies stays. By default the one that does not say in its name that it is a copy, the oldest of those (Windows keeps the date of a file that it copies, so that the
 * copies of one file often have one date), then the one that is filed deepest (a file that was put away in a folder, rather than the one left lying at the top); or the oldest, or the newest,
 * by the day of the last change.
 */
import { win32 } from 'node:path';
import type { KeepPolicy } from '@shared/hive/tools/duplicates';
import type { DuplicateCandidate } from './group';

/** What Windows and browsers put at the end of the name of a copy ("report (2)", "report - Copy", "report - Copy (3)") or at its start ("Copy of report"). */
const COPY_NAME = /(?: - copy(?: \(\d+\))?| \(\d+\))$|^copy (?:\(\d+\) )?of /i;

export function looksLikeCopy(path: string): boolean {
  const name = win32.basename(path);
  const dot = name.lastIndexOf('.');
  return COPY_NAME.test(dot > 0 ? name.slice(0, dot) : name);
}

const depth = (path: string): number => path.split('\\').length;

/** The file of the set that stays; the set has two files or more. */
export function keeperOf(
  files: readonly DuplicateCandidate[],
  policy: KeepPolicy,
): DuplicateCandidate {
  const copy = (file: DuplicateCandidate): number => (looksLikeCopy(file.path) ? 1 : 0);
  const place = (a: DuplicateCandidate, b: DuplicateCandidate): number =>
    depth(b.path) - depth(a.path) ||
    a.path.length - b.path.length ||
    (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const age = (a: DuplicateCandidate, b: DuplicateCandidate): number =>
    a.was.modifiedAt - b.was.modifiedAt;
  const order = (a: DuplicateCandidate, b: DuplicateCandidate): number => {
    if (policy === 'original') return copy(a) - copy(b) || age(a, b) || place(a, b);
    return (policy === 'oldest' ? age(a, b) : age(b, a)) || copy(a) - copy(b) || place(a, b);
  };
  const [kept] = [...files].sort(order);
  if (kept === undefined) throw new Error('a set of copies with no file in it');
  return kept;
}
