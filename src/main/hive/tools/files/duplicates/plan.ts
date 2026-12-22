/**
 * What a removal of copies would do: the sets of files that hold the same bytes, the one of each set that stays, and the ones that would go to the Recycle Bin. A plan lists every removal
 * and there are no more than a person can read: what is over that is left for another time. Changes nothing.
 */
import { win32 } from 'node:path';
import type { DuplicateRequest, DuplicateScope, KeepPolicy } from '@shared/hive/tools/duplicates';
import { fileFolderStays, sameFile, samePath } from '../changes/guard';
import { findSets, type DuplicateCandidate, type HashPort } from './group';
import { keeperOf, looksLikeCopy } from './keeper';
import { scanForCopies, type Scan, type ScanEnv } from './scan';

/** The most files that one plan would remove. */
export const MAX_REMOVALS = 100;
/** How long one search may take. */
export const SEARCH_MS = 90_000;

export interface CopySet {
  keeper: DuplicateCandidate;
  remove: DuplicateCandidate[];
  hash: string;
  sizeBytes: number;
}

export interface DuplicatePlan {
  id: string;
  createdAt: number;
  root: string;
  rootReal: string;
  keep: KeepPolicy;
  scope: DuplicateScope;
  /** The kinds of file that were asked for; none is every kind. */
  kinds: DuplicateRequest['kinds'];
  sets: CopySet[];
  /** The files that would be removed, in all, and what they take up. */
  removals: number;
  bytes: number;
  /** Files that are the same as one that stays and are left, since they are in other folders and do not say that they are copies. */
  elsewhere: number;
  /** There are more copies than one plan takes. */
  capped: boolean;
  /** Not everything was looked at. */
  partial: boolean;
  left: Scan['left'];
  unreadable: number;
  /** It was made in a private session: nothing may be done with it once the session is over. */
  private: boolean;
}

export interface DuplicatePlanEnv extends Omit<ScanEnv, 'now' | 'expired'> {
  hashes: HashPort;
  now: () => number;
  newId: () => string;
  maxRemovals?: number;
  maxHashedBytes?: number;
  /** The first part of a file that is read before all of it is. */
  partialBytes?: number;
  /** The signal that is aborted when the time of a search is up. Default: `AbortSignal.timeout`. */
  deadline?: (milliseconds: number) => AbortSignal;
}

/** Whether a file of a set may be offered for removal when only the copies are: its name says so, or it lies in the folder of the file that stays. */
const isCopy = (file: DuplicateCandidate, keeper: DuplicateCandidate): boolean =>
  looksLikeCopy(file.path) || samePath(win32.dirname(file.path), win32.dirname(keeper.path));

export async function makeDuplicatePlan(
  env: DuplicatePlanEnv,
  request: DuplicateRequest,
  root: string,
  rootReal: string,
  privately: boolean,
  signal: AbortSignal,
): Promise<DuplicatePlan | 'stopped' | 'unreadable'> {
  const createdAt = env.now();
  // One time for the whole search: the walk and the reading of the files end together.
  const deadline = (env.deadline ?? ((milliseconds) => AbortSignal.timeout(milliseconds)))(
    SEARCH_MS,
  );
  const expired = (): boolean => deadline.aborted || env.now() - createdAt > SEARCH_MS;
  const scan = await scanForCopies(
    { ...env, now: createdAt, expired },
    root,
    rootReal,
    request.kinds,
    signal,
  );
  if (scan === 'stopped' || scan === 'unreadable') return scan;
  // A file is read only while its folder is still a plain folder of the searched one and it is still the file that the walk found: a folder replaced by a link since would have the file behind
  // it read (one of a protected place, it may be), and reading a file that has been given up to the cloud since brings it here.
  const walked = new Map(scan.files.map((file) => [file.path, file.was]));
  const hashes: HashPort = {
    hash: async (path, limit, at) => {
      const was = walked.get(path);
      const still =
        was !== undefined &&
        (await fileFolderStays(env.ops, env.places, root, rootReal, path)) &&
        sameFile(await env.ops.facts(path), was);
      return still ? env.hashes.hash(path, limit, at) : null;
    },
  };
  const grouping = await findSets(scan.files, hashes, signal, {
    expired,
    deadline,
    ...(env.maxHashedBytes === undefined ? {} : { maxHashedBytes: env.maxHashedBytes }),
    ...(env.partialBytes === undefined ? {} : { partialBytes: env.partialBytes }),
  });
  if (grouping === 'stopped') return 'stopped';

  const most = env.maxRemovals ?? MAX_REMOVALS;
  const sets: CopySet[] = [];
  let removals = 0;
  let bytes = 0;
  let elsewhere = 0;
  let capped = false;
  for (const set of grouping.sets) {
    const keeper = keeperOf(set.files, request.keep);
    const others = set.files.filter((file) => file !== keeper);
    const copies = request.scope === 'all' ? others : others.filter((file) => isCopy(file, keeper));
    elsewhere += others.length - copies.length;
    const remove = copies.slice(0, Math.max(0, most - removals));
    capped ||= remove.length < copies.length;
    if (remove.length === 0) continue;
    removals += remove.length;
    bytes += remove.length * set.sizeBytes;
    sets.push({ keeper, remove, hash: set.hash, sizeBytes: set.sizeBytes });
  }
  return {
    id: env.newId(),
    createdAt,
    root,
    rootReal,
    keep: request.keep,
    scope: request.scope,
    kinds: request.kinds,
    sets,
    removals,
    bytes,
    elsewhere,
    capped,
    partial: !scan.complete || !grouping.complete,
    left: scan.left,
    unreadable: grouping.unreadable,
    private: privately,
  };
}
