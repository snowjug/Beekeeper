/**
 * Doing what a plan says, and taking it back. Both are looked at file by file against the disk as it is at that moment, never against what it was when the plan was made, and both
 * leave a record of what they did that is written even when they are stopped.
 */
import { win32 } from 'node:path';
import { inside, sameFile, samePath } from './guard';
import type { UndoJournal } from './journal';
import type { FileOpsPort } from './ports';
import type { FilePlan, RecordedMove, UndoBatch } from './types';

export interface ApplyEnv {
  ops: FileOpsPort;
  journal: UndoJournal;
  now: () => number;
  newId: () => string;
  /** Why nothing may be changed now, or null: asked before each move. */
  hold: () => string | null;
  /** Written to the journal after this many moves, and at the end. */
  saveEvery: number;
}

export interface Applied {
  batchId: string;
  moved: number;
  skipped: number;
  failed: number;
  stoppedBy: 'stop' | 'hold' | null;
  /** The folders that files were put in. */
  folders: string[];
}

/**
 * Applies the plan, whose folder has been looked at already (`rootReal` is where it is). `no-record` when the record could not be written, in which case nothing was moved; `stopped` when a
 * stop came before anything was. It never throws what a disk throws before the record is written, and writes the record on the way out, whatever happened after.
 */
export async function applyOrganizePlan(
  env: ApplyEnv,
  plan: FilePlan,
  rootReal: string,
  signal: AbortSignal,
): Promise<Applied | 'no-record' | 'stopped'> {
  const { ops, journal } = env;

  // Every move is looked at once more before anything is done: what has changed since the plan was made is left out of the record, so that the record says what will be done.
  const folderOf = new Map(plan.moves.map((move) => [move.from, move.folder]));
  const recorded: RecordedMove[] = [];
  for (const move of plan.moves) {
    if (signal.aborted) return 'stopped';
    if (!sameFile(await ops.facts(move.from), move.was)) continue;
    if ((await ops.facts(move.to)) !== null) continue;
    recorded.push({ from: move.from, to: move.to, was: move.was, state: 'planned' });
  }

  const batch: UndoBatch = {
    id: env.newId(),
    at: env.now(),
    kind: plan.kind,
    root: plan.root,
    rootReal: plan.rootReal,
    madeFolders: [],
    moves: recorded,
    state: 'applying',
  };
  if (!(await journal.begin(batch))) return 'no-record';

  let moved = 0;
  let failed = 0;
  let stoppedBy: Applied['stoppedBy'] = null;
  const filled = new Set<string>();
  try {
    // The folders: each is made if it is not there, and is looked at as it is, so that a folder that turned out to be a link takes none of the files.
    const refused = new Set<string>();
    for (const folder of plan.folders) {
      if (signal.aborted) break;
      const parts = folder.name.split('\\');
      for (let depth = 1; depth <= parts.length; depth += 1) {
        const path = win32.join(plan.root, ...parts.slice(0, depth));
        const made = await ops.makeFolder(path);
        if (made === 'failed') {
          refused.add(folder.name.toLowerCase());
          break;
        }
        if (made === 'made') batch.madeFolders.push(path);
        const facts = await ops.facts(path);
        const real = await ops.realpath(path);
        if (
          facts === null ||
          facts.kind !== 'folder' ||
          real === null ||
          !inside(rootReal, real) ||
          samePath(real, rootReal)
        ) {
          refused.add(folder.name.toLowerCase());
          break;
        }
      }
    }
    if (batch.madeFolders.length > 0) await journal.save(batch);

    let sinceSave = 0;
    for (const move of batch.moves) {
      if (signal.aborted) {
        stoppedBy = 'stop';
        break;
      }
      if (env.hold() !== null) {
        stoppedBy = 'hold';
        break;
      }
      const folder = (folderOf.get(move.from) ?? '').toLowerCase();
      if (refused.has(folder)) {
        move.state = 'skipped';
        continue;
      }
      // The file may have changed while the ones before it were moved.
      if (!sameFile(await ops.facts(move.from), move.was)) {
        move.state = 'skipped';
        continue;
      }
      const result = await ops.move(move.from, move.to);
      if (result === 'moved') {
        move.state = 'moved';
        moved += 1;
        filled.add(folder);
      } else if (result === 'failed' || result === 'busy') {
        move.state = 'failed';
        failed += 1;
      } else {
        move.state = 'skipped';
      }
      sinceSave += 1;
      if (sinceSave >= env.saveEvery) {
        sinceSave = 0;
        await journal.save(batch);
      }
    }
  } finally {
    // Whatever ended the loop, the record says what was done. A folder that this change made and that nothing was put in is taken away again.
    for (const path of [...batch.madeFolders].reverse()) {
      const relative = win32.relative(plan.root, path).toLowerCase();
      const holdsFiles = [...filled].some(
        (folder) => folder === relative || folder.startsWith(`${relative}\\`),
      );
      if (!holdsFiles && (await ops.removeFolderIfEmpty(path)) === 'removed') {
        batch.madeFolders = batch.madeFolders.filter((made) => made !== path);
      }
    }
    batch.state = 'done';
    await journal.save(batch);
  }

  return {
    batchId: batch.id,
    moved,
    skipped: plan.moves.length - moved - failed,
    failed,
    stoppedBy,
    folders: plan.folders
      .filter((folder) => filled.has(folder.name.toLowerCase()))
      .map((folder) => folder.name),
  };
}

export interface Undone {
  restored: number;
  /** Files that were not put back: they are not where the batch put them, or something is at their old place. */
  left: number;
  stoppedBy: 'stop' | 'hold' | null;
}

/** Puts back what the batch moved, the newest first, each file only if it is still the file that was moved and its old place is free. */
export async function undoBatch(
  env: Pick<ApplyEnv, 'ops' | 'journal' | 'hold'>,
  batch: UndoBatch,
  signal: AbortSignal,
): Promise<Undone> {
  const { ops } = env;
  let restored = 0;
  let left = 0;
  let stoppedBy: Undone['stoppedBy'] = null;
  try {
    for (const move of [...batch.moves].reverse()) {
      if (move.state !== 'moved' && move.state !== 'planned') continue;
      if (signal.aborted) {
        stoppedBy = 'stop';
        break;
      }
      if (env.hold() !== null) {
        stoppedBy = 'hold';
        break;
      }
      const there = await ops.facts(move.to);
      // A move that the record has as planned may or may not have been made (the PC lost power): the disk says. It is the same file when it has the same identity, whatever was done to
      // it since.
      if (there === null || there.kind !== 'file' || there.id !== move.was.id) {
        if (move.state === 'planned') move.state = 'skipped';
        else left += 1;
        continue;
      }
      if ((await ops.facts(move.from)) !== null) {
        left += 1;
        continue;
      }
      if ((await ops.move(move.to, move.from)) === 'moved') {
        move.state = 'undone';
        restored += 1;
      } else {
        left += 1;
      }
    }
    if (stoppedBy === null) {
      for (const path of [...batch.madeFolders].reverse()) await ops.removeFolderIfEmpty(path);
    }
  } finally {
    const open = batch.moves.some((move) => move.state === 'moved' || move.state === 'planned');
    batch.state = open ? 'partly-undone' : 'undone';
    await env.journal.save(batch);
  }
  return { restored, left, stoppedBy };
}
