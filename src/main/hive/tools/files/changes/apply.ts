/**
 * Doing what a plan says, and taking it back. Both are looked at file by file against the disk as it is at that moment, never against what it was when the plan was made, and both
 * leave a record of what they did that is written even when they are stopped.
 */
import { win32 } from 'node:path';
import { waitingPathOf } from '@shared/hive/tools/waitingName';
import {
  checkRoot,
  folderStaysInside,
  isUnknown,
  onlyCase,
  placeIsFree,
  protectedFolder,
  sameFile,
  sameIdentity,
  samePath,
  type Places,
} from './guard';
import type { JournalOrigin, UndoJournal } from './journal';
import { nameProblem } from './names';
import type { FileOpsPort } from './ports';
import type { FilePlan, RecordedMove, UndoBatch } from './types';

/** The name that a folder has for the entry that `path` names, as it is spelled there (Windows finds an entry whatever the case of its name), or null when there is none. */
async function spelledAs(ops: FileOpsPort, path: string): Promise<string | null> {
  const names = await ops.names(win32.dirname(path));
  const wanted = win32.basename(path).toLowerCase();
  return names?.find((name) => name.toLowerCase() === wanted) ?? null;
}

/**
 * A file that was given the letters of another case by way of the name that it waits under (`waitingPathOf`), and was left there (the PC failed between the two calls, or the way back was
 * refused), put back under the name that it had: only the very file (by its identity), only to a place that is free, and only in a folder that `folderStays` says is still the one that was
 * changed (not moved, not a link, not protected), asked right before the call as before every move. `back` when it was; `absent` when no such file waits (nothing is left to put back); `stuck`
 * when it waits there and cannot be moved now (its old place is taken, or the move was refused); `later` when what waits there cannot be read now, or its folder is not as it was; `held` when
 * the last word said no.
 */
async function backFromWaiting(
  ops: FileOpsPort,
  move: RecordedMove,
  folderStays: () => Promise<boolean>,
  proceed?: () => boolean,
): Promise<Back> {
  const waiting = waitingPathOf(move.from);
  const found = await ops.facts(waiting);
  if (isUnknown(found)) return 'later';
  if (found === null || found.kind !== 'file' || found.id !== move.was.id) {
    // A folder that is not as it was says nothing of the file: it must not be taken for one that no longer waits.
    return (await folderStays()) ? 'absent' : 'later';
  }
  if (!(await placeIsFree(ops, waiting, move.from, move.was.id))) return 'stuck';
  if (!(await folderStays())) return 'later';
  const result = await ops.move(waiting, move.from, proceed);
  return result === 'moved' ? 'back' : result === 'held' ? 'held' : 'stuck';
}

type Back = 'back' | 'absent' | 'stuck' | 'later' | 'held';

/**
 * How long is waited between the tries that put a file back from the name that it waits under, in milliseconds: a program that scans a file that was just given another name holds it for a
 * moment, and lets go of it. There is one try more than there are waits.
 */
const PUT_BACK_PAUSES_MS: readonly number[] = [50, 150, 450];

const timer = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

/**
 * `attempt`, tried again after a moment while the file cannot be moved. Each try looks at the folder and the file again before its call, since either may have been replaced during a wait. No
 * wait is made once `mayWait` says no: a stop is not waited for.
 */
async function retried(
  attempt: () => Promise<Back>,
  sleep: (milliseconds: number) => Promise<void>,
  mayWait: () => boolean,
): Promise<Back> {
  let back = await attempt();
  for (const pause of PUT_BACK_PAUSES_MS) {
    if (back !== 'stuck') break;
    if (mayWait()) await sleep(pause);
    back = await attempt();
  }
  return back;
}

/**
 * Whether the folder at the path is the very one that the change made: a folder that took its place since is someone else's, and one whose identity was not recorded cannot be told from it, so both
 * are left.
 */
async function isMadeByChange(ops: FileOpsPort, batch: UndoBatch, path: string): Promise<boolean> {
  const id = batch.folderIds?.[path];
  return id !== undefined && (await ops.facts(path))?.id === id;
}

export interface ApplyEnv {
  ops: FileOpsPort;
  journal: UndoJournal;
  /** The folders of the user and the places that Guardian protects: what every folder that files go into or come out of is held to, each time. */
  places: Places;
  now: () => number;
  newId: () => string;
  /** Why nothing may be changed now, or null: asked before each move. */
  hold: () => string | null;
  /** Written to the journal after this many moves, and at the end. */
  saveEvery: number;
  /** Waits that long, between the tries that put a file back from the name that it waits under. Default: a timer. */
  sleep?: (milliseconds: number) => Promise<void>;
}

export interface Applied {
  batchId: string;
  moved: number;
  skipped: number;
  failed: number;
  /**
   * How many of the files counted in `failed` are left under the name that they wait under (`waitingPathOf`), because giving them the letters of another case could be neither made nor taken
   * back: they are in their folder under a name of the wait, and the undo puts them back. Not there when there is none.
   */
  stranded?: number;
  /** How many of the files counted in `failed` were not moved because their folder could not be made. Not there when there is none. */
  unmade?: number;
  /** How many of the files counted in `skipped` were left because their folder could not take them any more (hidden, only in the cloud, a link, protected or gone). Not there when there is none. */
  shut?: number;
  /** How many of the files counted in `skipped` were left because something else has, by now, the name that they would get. Not there when there is none. */
  taken?: number;
  stoppedBy: 'stop' | 'hold' | null;
  /** The folders that files were put in. */
  folders: string[];
  /** Whether the record that lets the change be put back is kept: it is not when a private session ended while the files were moved, and the change cannot be undone then. */
  undoable: boolean;
}

/**
 * Applies the plan, whose folder has been looked at already (`rootReal` is where it is). `origin` is where the change was admitted (taken before anything was awaited): a change that came from a
 * private session that has ended since is not begun. `no-record` when the record could not be written, in which case nothing was moved; `stopped` when a stop came before anything was. It
 * never throws what a disk throws before the record is written, and writes the record on the way out, whatever happened after. A plan that renames files has no folders: each file stays in the
 * sorted folder itself, which is looked at again before each of them as the folder of a file is when files are sorted.
 */
export async function applyPlan(
  env: ApplyEnv,
  plan: FilePlan,
  rootReal: string,
  signal: AbortSignal,
  origin: JournalOrigin,
): Promise<Applied | 'no-record' | 'stopped'> {
  const { ops, journal } = env;
  /** The last word before anything on the disk is changed: no stop, and no reason to hold. It is asked right before each call that changes the disk, never before something that is awaited. */
  const proceed = (): boolean => !signal.aborted && env.hold() === null;
  const interruption = (): 'stop' | 'hold' => (signal.aborted ? 'stop' : 'hold');

  // Every move is looked at once more before anything is done: what has changed since the plan was made is left out of the record, so that the record says what will be done.
  const folderOf = new Map(plan.moves.map((move) => [move.from, move.folder]));
  const recorded: RecordedMove[] = [];
  /** The files that are left because something else has the name that they would get. */
  let taken = 0;
  for (const move of plan.moves) {
    if (signal.aborted) return 'stopped';
    if (!sameFile(await ops.facts(move.from), move.was)) continue;
    if (!(await placeIsFree(ops, move.from, move.to, move.was.id))) {
      taken += 1;
      continue;
    }
    recorded.push({
      from: move.from,
      to: move.to,
      was: move.was,
      state: 'planned',
      ...(move.after === undefined ? {} : { after: move.after }),
    });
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
    // Said to have left some of it until the end says otherwise, so that a change that is cut off has.
    ...(plan.asked === undefined ? {} : { asked: { ...plan.asked, more: true } }),
  };
  if (!(await journal.begin(batch, origin))) return 'no-record';

  let moved = 0;
  let failed = 0;
  /** Of the `failed`, the files whose folder could not be made. */
  let notMade = 0;
  /** The files that are left because their folder could not take them any more. */
  let shutOut = 0;
  let stoppedBy: Applied['stoppedBy'] = null;
  const filled = new Set<string>();
  /** The moves whose file is left under the name that it waits under: neither at its old name nor at its new one. */
  const stranded = new Set<RecordedMove>();
  try {
    // The folders: each is made if it is not there, and is looked at as it is, so that a folder that turned out to be a link takes none of the files. None is made in a place that Guardian protects.
    const refused = new Set<string>();
    /** The folders that could not be made: their files are moves that did not work, not files that changed. */
    const unmade = new Set<string>();
    folders: for (const folder of plan.folders) {
      const parts = folder.name.split('\\');
      for (let depth = 1; depth <= parts.length; depth += 1) {
        const path = win32.join(plan.root, ...parts.slice(0, depth));
        if (await protectedFolder(ops, env.places, plan.root, rootReal, path)) {
          refused.add(folder.name.toLowerCase());
          break;
        }
        // The folder that this one is made in is looked at as it is now, right before it is made, and not as it was when the sorted folder was checked: the sorted folder itself for a folder of
        // the first level (it may have been made a link to another place while the record was written, and Windows makes the folder in the place that the link leads to), and a plain
        // folder of the sorted one, in sight and on this PC, for a folder inside another (it may have been made a link since it was made, or given up to the cloud, which making a folder in
        // it would fetch).
        const parentStays =
          depth === 1
            ? (await checkRoot(ops, env.places, plan.root, rootReal)).ok
            : await folderStaysInside(
                ops,
                env.places,
                plan.root,
                rootReal,
                win32.dirname(path),
                true,
              );
        if (!parentStays) {
          refused.add(folder.name.toLowerCase());
          break;
        }
        if (!proceed()) {
          stoppedBy = interruption();
          break folders;
        }
        const made = await ops.makeFolder(path);
        if (made === 'failed') {
          unmade.add(folder.name.toLowerCase());
          break;
        }
        if (made === 'made') {
          batch.madeFolders.push(path);
          const id = (await ops.facts(path))?.id;
          if (id) batch.folderIds = { ...batch.folderIds, [path]: id };
        }
        if (!(await folderStaysInside(ops, env.places, plan.root, rootReal, path))) {
          refused.add(folder.name.toLowerCase());
          break;
        }
      }
    }
    if (batch.madeFolders.length > 0) await journal.save(batch);

    let sinceSave = 0;
    for (const move of batch.moves) {
      // A stop or a reason to hold that came while the folders were made ends it here, whatever has become of the reason by now.
      if (stoppedBy !== null || !proceed()) {
        stoppedBy ??= interruption();
        break;
      }
      const folder = (folderOf.get(move.from) ?? '').toLowerCase();
      if (unmade.has(folder)) {
        move.state = 'failed';
        failed += 1;
        notMade += 1;
        continue;
      }
      if (refused.has(folder)) {
        move.state = 'skipped';
        shutOut += 1;
        continue;
      }
      // The file may have changed while the ones before it were moved.
      if (!sameFile(await ops.facts(move.from), move.was)) {
        move.state = 'skipped';
        continue;
      }
      // The folder that it goes into is looked at again, as it is now: one that was moved away, made a link, hidden, or found to be in a protected place since the files before it went in takes no
      // more. For a file that is only given another name that is the sorted folder itself: still where it really was, not protected, and on this PC.
      const into = win32.dirname(move.to);
      const stays =
        plan.kind === 'rename'
          ? (await checkRoot(ops, env.places, plan.root, rootReal)).ok
          : await folderStaysInside(ops, env.places, plan.root, rootReal, into, true);
      if (!stays) {
        move.state = 'skipped';
        shutOut += 1;
        continue;
      }
      const result = await ops.move(move.from, move.to, proceed);
      if (result === 'held') {
        stoppedBy = interruption();
        break;
      }
      if (result === 'moved') {
        move.state = 'moved';
        moved += 1;
        filled.add(folder);
      } else if (result === 'stranded') {
        // The file waits under its name of the wait, at neither of its own. The move stays one that may have been made (the record is read so, and the undo looks for the file where it waits), and
        // it is told of: it is not one that failed for a reason that leaves the file where it was. A stop or a hold that came meanwhile is told of as well, whether or not another file follows.
        stranded.add(move);
        failed += 1;
        if (!proceed()) stoppedBy = interruption();
      } else if (result === 'failed' || result === 'busy') {
        move.state = 'failed';
        failed += 1;
      } else {
        move.state = 'skipped';
        if (result === 'exists') taken += 1;
      }
      sinceSave += 1;
      if (sinceSave >= env.saveEvery) {
        sinceSave = 0;
        await journal.save(batch);
      }
    }
    // A file that was left under its name of the wait gets one more try to be put back, now that the others are done and whatever held it may have let go (the way back is never held back by
    // the last word: a file is not left under a name that is not its own). What cannot be put back is left in the record as it is. Only a rename can strand a file, so it is in the sorted folder.
    const rootStays = async (): Promise<boolean> =>
      (await checkRoot(ops, env.places, plan.root, rootReal)).ok;
    for (const move of stranded) {
      const back = await retried(
        () => backFromWaiting(ops, move, rootStays),
        env.sleep ?? timer,
        proceed,
      );
      if (back === 'back' || back === 'absent') {
        stranded.delete(move);
        move.state = 'failed';
      }
    }
    // What was not tried, because a stop or a reason to hold came, is as it was, and the record says so: a move that is only `planned` is one that may have been made, and the undo and the
    // question that asks about it count it as one. The files that wait under a name of the wait are the moves that may have been made, and stay so.
    for (const move of batch.moves) {
      if (move.state === 'planned' && !stranded.has(move)) move.state = 'skipped';
    }
  } finally {
    // Whatever ended the loop, the record says what was done, even when a disk that throws ends the tidying up. A folder that this change made and that nothing was put in is taken away again,
    // unless a stop or a reason to hold has come (the move loop's, even when the reason has gone since): nothing on the disk is changed after that, and the record still names the folder, so that
    // the undo of the files that were moved takes it away (a change that moved none has no undo, and the empty folder stays). Each is looked at as it is, the whole way from the sorted folder,
    // as the folder of a file is before the file goes in: a folder that is behind a link that took the place of one above it is not taken away.
    try {
      for (const path of [...batch.madeFolders].reverse()) {
        if (stoppedBy !== null || !proceed()) break;
        const relative = win32.relative(plan.root, path).toLowerCase();
        const holdsFiles = [...filled].some(
          (folder) => folder === relative || folder.startsWith(`${relative}\\`),
        );
        if (holdsFiles) continue;
        if (!(await isMadeByChange(ops, batch, path))) continue;
        if (!(await folderStaysInside(ops, env.places, plan.root, rootReal, path))) continue;
        const removal = await ops.removeFolderIfEmpty(path, proceed);
        if (removal === 'held') break;
        if (removal === 'removed') {
          batch.madeFolders = batch.madeFolders.filter((made) => made !== path);
        }
      }
    } finally {
      batch.state = 'done';
      if (batch.asked !== undefined) {
        batch.asked = { ...batch.asked, more: plan.capped || moved < plan.moves.length };
      }
      await journal.save(batch);
    }
  }

  return {
    batchId: batch.id,
    moved,
    skipped: plan.moves.length - moved - failed,
    failed,
    ...(stranded.size > 0 ? { stranded: stranded.size } : {}),
    ...(notMade > 0 ? { unmade: notMade } : {}),
    ...(shutOut > 0 ? { shut: shutOut } : {}),
    ...(taken > 0 ? { taken } : {}),
    stoppedBy,
    folders: plan.folders
      .filter((folder) => filled.has(folder.name.toLowerCase()))
      .map((folder) => folder.name),
    undoable: journal.kept(batch.id),
  };
}

export interface Undone {
  restored: number;
  /** Files that were not put back: they are gone, they changed since they were moved, something is at their old place, or they could not be read or moved now. */
  left: number;
  /** How many of those counted in `left` stay in the record, for another undo to try (not the `stranded`, which are told of by themselves). Not there when there is none. */
  kept?: number;
  /** How many of those counted in `left` wait under the name that they wait under (`waitingPathOf`), for the next undo to put back. Not there when there is none. */
  stranded?: number;
  stoppedBy: 'stop' | 'hold' | null;
}

/**
 * Puts back what the batch moved, the newest first, each file only if it is still the file that was moved, as it was left, and its old place is free. The record is not trusted more than the
 * disk: a file goes back only from a folder that is still a plain folder of the folder that was sorted (a junction put in the place of one would lead to another place, and a place that
 * Guardian protects must stay untouched), and to the folder itself; what the record names anywhere else stays where it is. The folder is looked at before each file, and before each folder is
 * taken away: what was found of it for the file before is not kept, since a folder can be moved and replaced between two files. A file that is not there, or not as it was left (it was edited, or
 * another file is in its place), is let go of: it is told of, and no other putting back is waited for by it. One that is at its old place already is done with: the record is behind the disk
 * (the putting back was cut off after it, or the move was written down and never made).
 */
export async function undoBatch(
  env: Pick<ApplyEnv, 'ops' | 'journal' | 'hold' | 'places' | 'sleep'>,
  batch: UndoBatch,
  signal: AbortSignal,
): Promise<Undone> {
  const { ops } = env;
  /** The last word before anything on the disk is changed: no stop, and no reason to hold. It is asked right before each call that changes the disk, never before something that is awaited. */
  const proceed = (): boolean => !signal.aborted && env.hold() === null;
  const interruption = (): 'stop' | 'hold' => (signal.aborted ? 'stop' : 'hold');
  let restored = 0;
  let left = 0;
  let stranded = 0;
  /** Of the `left`, the ones that are let go of: no other undo looks for them. */
  let gone = 0;
  let stoppedBy: Undone['stoppedBy'] = null;
  /** Whether every folder that the change made has been looked at: when a stop, a hold or a disk that fails cuts that off, the rest is for another undo. */
  let cleared = batch.kind !== 'organize';
  const stays = (folder: string): Promise<boolean> =>
    folderStaysInside(ops, env.places, batch.root, batch.rootReal, folder);
  /** A file that waits under its name, taken back to the name that it had, tried again while it is held. */
  const takeBack = (move: RecordedMove): Promise<Back> =>
    retried(
      () =>
        backFromWaiting(
          ops,
          move,
          async () => (await checkRoot(ops, env.places, batch.root, batch.rootReal)).ok,
          proceed,
        ),
      env.sleep ?? timer,
      proceed,
    );
  /**
   * Whether the file of a move is at the place that it came from already: the same file, whatever was done to it since (it is where it was wanted). It is looked for only in the folder that was
   * changed, as it is now, and under a name that Windows takes for a file. `unknown` is that it cannot be told now: the folder is not as it was, or what is there cannot be read.
   */
  const atHome = async (move: RecordedMove): Promise<'yes' | 'no' | 'unknown'> => {
    if (nameProblem(win32.basename(move.from)) !== null) return 'no';
    if (!(await checkRoot(ops, env.places, batch.root, batch.rootReal)).ok) return 'unknown';
    const found = await ops.facts(move.from);
    if (found === null) return 'no';
    if (isUnknown(found)) return 'unknown';
    return found.kind === 'file' && found.id === move.was.id ? 'yes' : 'no';
  };
  try {
    for (const move of [...batch.moves].reverse()) {
      if (move.state !== 'moved' && move.state !== 'planned') continue;
      if (!proceed()) {
        stoppedBy = interruption();
        break;
      }
      const wasMoved = move.state === 'moved';
      /** A move that can never be taken back is let go of, and told of: a move that the record has as planned may have been made, and the file that it was for is not where it was wanted. */
      const letGo = (): void => {
        left += 1;
        gone += 1;
        move.state = 'skipped';
      };
      /** The file is where it came from already: a move that was made is done, and one that was not never was. */
      const done = (): void => {
        move.state = wasMoved ? 'undone' : 'skipped';
      };
      if (!samePath(win32.dirname(move.from), batch.root)) {
        left += 1;
        continue;
      }
      // A file that was only given another name is in the folder that was changed, and so is the name that it had: both are looked at as the record has them (the names too: a record that
      // holds a name that Windows would refuse is not one that this engine wrote), and the folder as it is now.
      const inPlace =
        batch.kind === 'rename'
          ? samePath(win32.dirname(move.to), batch.root) &&
            nameProblem(win32.basename(move.from)) === null &&
            nameProblem(win32.basename(move.to)) === null &&
            (await checkRoot(ops, env.places, batch.root, batch.rootReal)).ok
          : await stays(win32.dirname(move.to));
      // A move that the record has as planned may or may not have been made (the PC lost power): the disk says. The file is looked for only in a folder that is as it should be.
      const there = inPlace ? await ops.facts(move.to) : null;
      if (!sameIdentity(there, move.was)) {
        // What cannot be told is not what is not there: a read that failed for a moment must not let go of a file, and the next undo looks again.
        if (isUnknown(there)) {
          left += 1;
          continue;
        }
        const home = await atHome(move);
        if (home === 'yes') {
          // A file that was only given the letters of another case is found under both of its names, so that finding it says nothing of how it is spelled: a file that is still spelled as it
          // was left, and that was changed since, is one that stays where it is, as any file that was changed since does. The folder says how the name is spelled; a folder that cannot be
          // listed says nothing, and the next undo looks again.
          if (onlyCase(move.from, move.to)) {
            const spelled = await spelledAs(ops, move.from);
            if (spelled === null) {
              left += 1;
              continue;
            }
            if (spelled !== win32.basename(move.from)) {
              letGo();
              continue;
            }
          }
          done();
        } else if (home === 'unknown' || !inPlace) {
          // A folder that is not as it was is one that nothing is looked for in; it is for the user to see to.
          left += 1;
        } else if (onlyCase(move.from, move.to)) {
          // At neither of its names: a rename of the letters that was cut off, or whose way back was refused, leaves the file under the name that it waits under.
          const waiting = await takeBack(move);
          if (waiting === 'back') {
            restored += 1;
            done();
          } else if (waiting === 'held') {
            stoppedBy = interruption();
            break;
          } else if (waiting === 'absent') {
            letGo();
          } else {
            left += 1;
            if (waiting === 'stuck') stranded += 1;
          }
        } else {
          letGo();
        }
        continue;
      }
      // A file that was only given its letters in another case is found under both of its names, so finding it cannot say whether it was renamed or is as it was, nor whether it was
      // renamed again since: the folder says how the name is spelled, and the file is put back only when it is spelled as it was left. A folder that cannot be listed says nothing of it.
      if (onlyCase(move.from, move.to)) {
        const spelled = await spelledAs(ops, move.to);
        if (spelled === null) {
          left += 1;
          continue;
        }
        if (spelled !== win32.basename(move.to)) {
          if (spelled === win32.basename(move.from)) done();
          else letGo();
          continue;
        }
      }
      if (!(await placeIsFree(ops, move.to, move.from, move.was.id))) {
        left += 1;
        continue;
      }
      const result = await ops.move(move.to, move.from, proceed);
      if (result === 'held') {
        stoppedBy = interruption();
        break;
      }
      if (result === 'moved') {
        move.state = 'undone';
        restored += 1;
      } else if (result === 'stranded') {
        // The way back of a rename of the letters left the file under its name of the wait: it may be given the name that it had after all.
        const back = await takeBack(move);
        if (back === 'back') {
          move.state = 'undone';
          restored += 1;
          continue;
        }
        left += 1;
        if (back !== 'absent') stranded += 1;
        if (back === 'held') {
          stoppedBy = interruption();
          break;
        }
      } else {
        left += 1;
      }
    }
    // A change that renamed files made no folder: a record that says it did is not one that this engine wrote, and nothing is taken away for it.
    if (stoppedBy === null && batch.kind === 'organize') {
      let cut = false;
      // A folder that could not be taken away just now (a program holds it) is still to be taken away, by the next undo.
      let refused = false;
      for (const path of [...batch.madeFolders].reverse()) {
        // Only the folder that the change made, and only while it is still a plain folder of the folder that was sorted: the record may not make the engine take away a folder anywhere else. And not
        // once a stop or a reason to hold has come: nothing on the disk is changed after that.
        if (!proceed()) {
          cut = true;
          break;
        }
        if (!(await isMadeByChange(ops, batch, path))) continue;
        if (!(await stays(path))) continue;
        const removal = await ops.removeFolderIfEmpty(path, proceed);
        if (removal === 'held') {
          cut = true;
          break;
        }
        if (removal === 'removed' || removal === 'missing') {
          batch.madeFolders = batch.madeFolders.filter((made) => made !== path);
        } else if (removal === 'failed') {
          refused = true;
        }
      }
      cleared = !cut && !refused;
    }
  } finally {
    const open = batch.moves.some((move) => move.state === 'moved' || move.state === 'planned');
    // Folders that were not looked at, or could not be taken away, are still to be undone.
    batch.state = open || (!cleared && batch.madeFolders.length > 0) ? 'partly-undone' : 'undone';
    await env.journal.save(batch);
  }
  const kept = left - gone - stranded;
  return {
    restored,
    left,
    ...(kept > 0 ? { kept } : {}),
    ...(stranded > 0 ? { stranded } : {}),
    stoppedBy,
  };
}
