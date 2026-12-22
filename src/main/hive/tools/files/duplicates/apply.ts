/**
 * Moving the copies of a plan to the Recycle Bin, one at a time. Each is looked at again as it is then: the file to go and the one that stays are still the files that were found (a file
 * that was since given up to the cloud is not even read), they still hold the same bytes, their folders are still the folders of the sorted one (no link was put in the place of one), and
 * only then, after the last word, is the file handed to Windows. What Windows cannot put in the Recycle Bin it does not delete.
 */
import { win32 } from 'node:path';
import { checkRoot, folderStaysInside, sameFile, samePath, type Places } from '../changes/guard';
import type { HoldReason } from '../changes/engine';
import type { FileOpsPort } from '../changes/ports';
import type { DuplicateCandidate, HashPort } from './group';
import type { DuplicatePlan } from './plan';

export interface TrashPort {
  /** Puts the file in the Recycle Bin, never deleting it in another way; false when it could not. Never rejects. */
  trash(path: string): Promise<boolean>;
}

export interface RemoveEnv {
  ops: FileOpsPort;
  hashes: HashPort;
  trash: TrashPort;
  places: Places;
  /** Why nothing may be changed now, or null: asked right before each file. */
  hold: () => HoldReason | null;
}

export interface Removed {
  removed: number;
  /** Files that were not as they were found, or whose kept file was not: they are where they were. */
  changed: number;
  /** Files that Windows would not put in the Recycle Bin. */
  failed: number;
  bytes: number;
  stoppedBy: 'stop' | 'hold' | null;
}

export async function removeCopies(
  env: RemoveEnv,
  plan: DuplicatePlan,
  signal: AbortSignal,
): Promise<Removed> {
  const { ops, hashes } = env;
  const done: Removed = { removed: 0, changed: 0, failed: 0, bytes: 0, stoppedBy: null };
  const interrupted = (): boolean => {
    if (signal.aborted) done.stoppedBy = 'stop';
    else if (env.hold() !== null) done.stoppedBy = 'hold';
    return done.stoppedBy !== null;
  };
  const still = async (file: DuplicateCandidate): Promise<boolean> =>
    sameFile(await ops.facts(file.path), file.was);
  const inFolder = async (file: DuplicateCandidate): Promise<boolean> => {
    const folder = win32.dirname(file.path);
    return samePath(folder, plan.root)
      ? (await checkRoot(ops, env.places, plan.root, plan.rootReal)).ok
      : folderStaysInside(ops, env.places, plan.root, plan.rootReal, folder);
  };

  for (const set of plan.sets) {
    for (const extra of set.remove) {
      if (interrupted()) return done;
      // Not read when it is no longer the file that was found: reading a file that is only in the cloud brings it here.
      if (!(await still(extra)) || !(await still(set.keeper))) {
        done.changed += 1;
        continue;
      }
      const read = await hashes.hash(extra.path, null, signal);
      const kept = await hashes.hash(set.keeper.path, null, signal);
      if (interrupted()) return done;
      if (read !== set.hash || kept !== set.hash) {
        done.changed += 1;
        continue;
      }
      // The folders and the files as they are now, after the long reads: a file may have been changed, or a folder replaced, while they went on.
      if (
        !(await inFolder(extra)) ||
        !(await inFolder(set.keeper)) ||
        !(await still(set.keeper)) ||
        !(await still(extra))
      ) {
        done.changed += 1;
        continue;
      }
      // The last word, and the call right after it.
      if (interrupted()) return done;
      if (!(await env.trash.trash(extra.path)) || (await ops.facts(extra.path)) !== null) {
        done.failed += 1;
        continue;
      }
      done.removed += 1;
      done.bytes += set.sizeBytes;
    }
  }
  return done;
}
