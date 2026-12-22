/**
 * Which files hold the same bytes: by size, then by the hash of their first part, then by the hash of all of them. A hash is read only of files that could still be copies, within a bound
 * on the bytes read and a time, and a set is only what was read whole: what a bound leaves out is said (`complete`), never guessed.
 */
import type { Identity } from '../changes/types';

export interface DuplicateCandidate {
  path: string;
  was: Identity;
}

/** Files of one size that hold the same bytes. */
export interface DuplicateSet {
  sizeBytes: number;
  hash: string;
  files: DuplicateCandidate[];
}

export interface HashPort {
  /** The SHA-256 of the file, or of its first `limit` bytes, as hex; null when it cannot be read or when the signal stopped it. Never rejects. */
  hash(path: string, limit: number | null, signal: AbortSignal): Promise<string | null>;
}

/** The first part of a file that is read before all of it is. */
export const PARTIAL_BYTES = 64 * 1024;
/** The most bytes that one search reads in all. */
export const MAX_HASHED_BYTES = 4 * 1024 ** 3;

export interface GroupOptions {
  partialBytes?: number;
  maxHashedBytes?: number;
  /** Whether the time of the search is up. */
  expired?: () => boolean;
  /** Aborted when the time of the search is up: it ends a read that is under way. */
  deadline?: AbortSignal;
}

export type Grouping = { sets: DuplicateSet[]; complete: boolean; unreadable: number } | 'stopped';

/** What a set of copies of one size could free: all of it but one file. */
const saving = (files: readonly DuplicateCandidate[]): number =>
  (files[0]?.was.sizeBytes ?? 0) * (files.length - 1);

const byPath = (a: DuplicateCandidate, b: DuplicateCandidate): number =>
  a.path < b.path ? -1 : a.path > b.path ? 1 : 0;

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const held = map.get(key);
  if (held === undefined) map.set(key, [value]);
  else held.push(value);
}

/** The sets of files that hold the same bytes, the ones that would free the most first; the files of a set in the order of their paths. */
export async function findSets(
  candidates: readonly DuplicateCandidate[],
  hashes: HashPort,
  signal: AbortSignal,
  options: GroupOptions = {},
): Promise<Grouping> {
  const partial = options.partialBytes ?? PARTIAL_BYTES;
  const budget = options.maxHashedBytes ?? MAX_HASHED_BYTES;
  const expired = options.expired ?? (() => false);
  // What ends a read: the stop, or the end of the time.
  const reading =
    options.deadline === undefined ? signal : AbortSignal.any([signal, options.deadline]);
  let read = 0;
  let unreadable = 0;
  let complete = true;

  /**
   * The files of `group` that have the same hash (of the first `limit` bytes, or of all), as sets of two or more; null when the group cannot be read within the bounds or the search was
   * stopped.
   */
  const split = async (
    group: readonly DuplicateCandidate[],
    limit: number | null,
  ): Promise<{ hash: string; files: DuplicateCandidate[] }[] | null> => {
    const cost = group.reduce(
      (sum, file) =>
        sum + (limit === null ? file.was.sizeBytes : Math.min(file.was.sizeBytes, limit)),
      0,
    );
    // A group that is larger than what may still be read is left out whole, and a smaller one that comes after it may still be looked at.
    if (read + cost > budget) {
      complete = false;
      return null;
    }
    const byHash = new Map<string, DuplicateCandidate[]>();
    for (const file of group) {
      if (signal.aborted) return null;
      if (expired()) {
        complete = false;
        return null;
      }
      read += limit === null ? file.was.sizeBytes : Math.min(file.was.sizeBytes, limit);
      const hash = await hashes.hash(file.path, limit, reading);
      if (hash === null) {
        if (signal.aborted) return null;
        if (reading.aborted) {
          complete = false;
          return null;
        }
        unreadable += 1;
        continue;
      }
      push(byHash, hash, file);
    }
    return [...byHash]
      .filter(([, files]) => files.length > 1)
      .map(([hash, files]) => ({ hash, files: [...files].sort(byPath) }));
  };

  const bySize = new Map<number, DuplicateCandidate[]>();
  for (const file of candidates) {
    if (file.was.sizeBytes > 0) push(bySize, file.was.sizeBytes, file);
  }
  const groups = [...bySize]
    .filter(([, files]) => files.length > 1)
    .sort(([sizeA, a], [sizeB, b]) => saving(b) - saving(a) || sizeB - sizeA);

  const sets: DuplicateSet[] = [];
  for (const [sizeBytes, group] of groups) {
    if (signal.aborted) return 'stopped';
    // A file that is no longer than the first part is read whole at once.
    const parts = sizeBytes <= partial ? [{ files: group }] : ((await split(group, partial)) ?? []);
    for (const part of parts) {
      for (const same of (await split(part.files, null)) ?? []) {
        sets.push({ sizeBytes, ...same });
      }
    }
  }
  if (signal.aborted) return 'stopped';
  const first = (set: DuplicateSet): string => set.files[0]?.path ?? '';
  sets.sort((a, b) => saving(b.files) - saving(a.files) || (first(a) < first(b) ? -1 : 1));
  return { sets, complete, unreadable };
}
