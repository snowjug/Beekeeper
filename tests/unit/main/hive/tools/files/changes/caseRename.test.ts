import { describe, expect, it, vi } from 'vitest';
import type { Card, StatusCard } from '@shared/cards';
import { EVERY_FILE } from '@shared/hive/tools/fileRename';
import { waitingPathOf } from '@shared/hive/tools/waitingName';
import { appliedCard, undoneCard } from '@main/hive/tools/files/changes/present';
import type { Applied } from '@main/hive/tools/files/changes/apply';
import type { UndoBatch } from '@main/hive/tools/files/changes/types';
import { noReplaceMoveOver } from '@main/system/noReplaceMove';
import type { Win32Move } from '@main/system/win32Move';
import { runContext } from '../../../../commands/helpers';
import {
  changesWorld,
  DAY,
  DOWNLOADS,
  KB,
  NOW,
  OWN_DATA,
  type ChangesWorld,
} from '../../support/changesHarness';
import { Relinked } from '../../support/relinkedOps';

const FROM = `${DOWNLOADS}\\Report.PDF`;
const TO = `${DOWNLOADS}\\report.pdf`;
const WAITING = waitingPathOf(FROM);
const WAS = (id: string) => ({ id, sizeBytes: KB, modifiedAt: NOW - DAY });

/**
 * The disk is moved through the port of the engine, over a Windows that answers as NTFS is said to: a name that is there under other letters is a name that is taken (183). `refuse` says what else
 * it refuses (a number of Windows), by the paths that the call is about.
 */
function windowsMoves(
  world: ChangesWorld,
  refuse: (from: string, to: string) => number | null = () => null,
): void {
  const raw = world.ops.move.bind(world.ops);
  const plain = (path: string): string => path.replace(/^\\\\\?\\/, '');
  let last = 0;
  const native: Win32Move = {
    moveFileExW: (source, target) => {
      const from = plain(source);
      const to = plain(target);
      const sameButForLetters = from !== to && world.ops.key(from) === world.ops.key(to);
      const error =
        refuse(from, to) ??
        (!world.ops.has(from) ? 2 : sameButForLetters || world.ops.has(to) ? 183 : null);
      if (error !== null) {
        last = error;
        return 0;
      }
      void raw(from, to);
      return 1;
    },
    getLastError: () => last,
  };
  const port = noReplaceMoveOver(native);
  world.ops.move = (from, to, proceed) =>
    port.move(from, to, proceed).then((result) => (result === 'not-found' ? 'missing' : result));
}

async function lowercase(world: ChangesWorld) {
  const planned = await world.changes.planRename(
    { folder: 'downloads', selection: EVERY_FILE, steps: [{ op: 'case', to: 'lower' }] },
    'user',
    world.signal,
  );
  if (!planned.ok) throw new Error(`no plan: ${planned.reason}`);
  const applied = await world.changes.apply(planned.plan.id, 'user', world.signal);
  if (!applied.ok) throw new Error(`no apply: ${applied.reason}`);
  return applied;
}

const undoLast = (world: ChangesWorld) =>
  world.changes.undo(world.changes.lastChange()?.id ?? 'no change', world.signal);

/** The record that a PC that lost power leaves: the move as it was written before it was made, or after it. */
function record(id: string, state: 'planned' | 'moved'): UndoBatch {
  return {
    id: 'cut-off',
    at: NOW,
    kind: 'rename',
    root: DOWNLOADS,
    rootReal: DOWNLOADS,
    madeFolders: [],
    moves: [{ from: FROM, to: TO, was: WAS(id), state }],
    state: 'applying',
  };
}

function world(options: Parameters<typeof changesWorld>[0] = {}): {
  it: ChangesWorld;
  id: string;
} {
  const made = changesWorld(options);
  const id = made.ops.file(FROM, KB, NOW - DAY);
  return { it: made, id };
}

describe('a rename that only changes the letters, over a Windows that refuses the one call', () => {
  it('goes by the name that it waits under, and the undo comes back the same way', async () => {
    const { it: w, id } = world();
    windowsMoves(w);
    const applied = await lowercase(w);
    expect(applied).toMatchObject({ moved: 1, failed: 0 });
    expect(applied).not.toHaveProperty('stranded');
    expect(w.ops.pathOf(id)).toBe(TO);
    expect(await undoLast(w)).toEqual({ ok: true, restored: 1, left: 0, stoppedBy: null });
    expect(w.ops.pathOf(id)).toBe(FROM);
  });

  it('tells of a file that could be put neither at the new letters nor back, keeps it in the record, and the undo puts it back when the disk lets it', async () => {
    const { it: w, id } = world();
    let held = true;
    windowsMoves(w, (from) => (held && from === WAITING ? 32 : null));
    expect(await lowercase(w)).toMatchObject({ moved: 0, failed: 1, stranded: 1 });
    expect(w.ops.pathOf(id)).toBe(WAITING);
    expect(w.changes.lastChange()).toMatchObject({ kind: 'rename', files: 1 });
    // While the program has it, the undo says that it waits and keeps it.
    expect(await undoLast(w)).toEqual({
      ok: true,
      restored: 0,
      left: 1,
      stranded: 1,
      stoppedBy: null,
    });
    expect(w.ops.pathOf(id)).toBe(WAITING);
    held = false;
    expect(await undoLast(w)).toEqual({ ok: true, restored: 1, left: 0, stoppedBy: null });
    expect(w.ops.pathOf(id)).toBe(FROM);
    expect(w.changes.lastChange()).toBeNull();
  });

  it('gives a stranded file one more try when the others are done, and says that it could not be renamed when that works', async () => {
    const { it: w, id } = world();
    let refusals = 4;
    windowsMoves(w, (from, to) => {
      if (from === WAITING && to === TO) return 32;
      if (from !== WAITING || refusals === 0) return null;
      refusals -= 1;
      return 32;
    });
    const applied = await lowercase(w);
    expect(applied).toMatchObject({ moved: 0, failed: 1 });
    expect(applied).not.toHaveProperty('stranded');
    expect(w.ops.pathOf(id)).toBe(FROM);
    expect(w.changes.lastChange()).toBeNull();
  });

  it('says only that it could not be renamed, and not that it waits, when somebody took the file from its name of the wait before it was tried again', async () => {
    const made = changesWorld();
    const first = `${DOWNLOADS}\\A.PDF`;
    made.ops.file(first, KB, NOW - DAY);
    made.ops.file(`${DOWNLOADS}\\B.PDF`, KB, NOW - DAY);
    const waiting = waitingPathOf(first);
    windowsMoves(made, (from) => (from === waiting ? 32 : null));
    made.ops.onCall = (call, path) => {
      if (call === 'move' && path.endsWith('B.PDF')) made.ops.remove(waiting);
    };
    const applied = await lowercase(made);
    expect(applied).toMatchObject({ moved: 1, failed: 1 });
    expect(applied).not.toHaveProperty('stranded');
    expect(made.changes.lastChange()).toMatchObject({ files: 1 });
  });

  it('says that it was stopped when a stop came between the two calls and the file could not be put back, and waits for nothing', async () => {
    let waits = 0;
    const { it: w, id } = world({
      sleep: () => {
        waits += 1;
        return Promise.resolve();
      },
    });
    windowsMoves(w, (from) => {
      if (from !== WAITING) return null;
      w.hold.reason = 'read-only';
      return 32;
    });
    // The hold comes as the second call is refused, and the way back is refused as well.
    expect(await lowercase(w)).toMatchObject({
      moved: 0,
      failed: 1,
      stranded: 1,
      stoppedBy: 'hold',
    });
    expect(w.ops.pathOf(id)).toBe(WAITING);
    expect(waits).toBe(0);
  });

  it('waits a little longer each time between the tries that put a file back, and stops trying after the last', async () => {
    const slept: number[] = [];
    const { it: w, id } = world({
      sleep: (milliseconds) => {
        slept.push(milliseconds);
        return Promise.resolve();
      },
    });
    let tries = 0;
    windowsMoves(w, (from) => {
      if (from !== WAITING) return null;
      tries += 1;
      return 32;
    });
    expect(await lowercase(w)).toMatchObject({ failed: 1, stranded: 1 });
    expect(slept).toEqual([50, 150, 450]);
    // The second call, the way back at once, and four tries of the engine.
    expect(tries).toBe(6);
    expect(w.ops.pathOf(id)).toBe(WAITING);
  });

  it('gives a file its name back in an undo that had left it under its name of the wait for a moment', async () => {
    const { it: w, id } = world();
    let refusals = 0;
    windowsMoves(w, (from) => {
      if (from !== WAITING || refusals === 0) return null;
      refusals -= 1;
      return 32;
    });
    await lowercase(w);
    refusals = 3;
    expect(await undoLast(w)).toEqual({ ok: true, restored: 1, left: 0, stoppedBy: null });
    expect(w.ops.pathOf(id)).toBe(FROM);
    expect(w.changes.lastChange()).toBeNull();
  });

  it('says that it was stopped when a stop comes while a file that an undo stranded is taken back', async () => {
    const { it: w } = world({
      sleep: () => {
        w.hold.reason = 'read-only';
        return Promise.resolve();
      },
    });
    let held = false;
    windowsMoves(w, (from) => (held && from === WAITING ? 32 : null));
    await lowercase(w);
    held = true;
    expect(await undoLast(w)).toEqual({
      ok: true,
      restored: 0,
      left: 1,
      stranded: 1,
      stoppedBy: 'hold',
    });
  });

  it.each([
    ['before the second call was made', 'planned'],
    ['after the move was written down as made', 'moved'],
  ] as const)(
    'is put back by the undo when the PC lost power %s, and the file waits under its name',
    async (_what, state) => {
      const made = changesWorld();
      const id = made.ops.file(WAITING, KB, NOW - DAY);
      made.storage.state.file = { version: 1, batches: [record(id, state)] };
      expect(await made.changes.undo('cut-off', made.signal)).toEqual({
        ok: true,
        restored: 1,
        left: 0,
        stoppedBy: null,
      });
      expect(made.ops.pathOf(id)).toBe(FROM);
    },
  );

  it('leaves a file that waits there but is not the file that was renamed, and lets the move go', async () => {
    const made = changesWorld();
    const other = made.ops.file(WAITING, KB, NOW - DAY);
    made.storage.state.file = { version: 1, batches: [record('vol1:not-this-one', 'planned')] };
    expect(await made.changes.undo('cut-off', made.signal)).toEqual({
      ok: true,
      restored: 0,
      left: 1,
      stoppedBy: null,
    });
    expect(made.ops.pathOf(other)).toBe(WAITING);
    expect(made.changes.lastChange()).toBeNull();
  });

  it('keeps the move for another try when what waits there cannot be read', async () => {
    const made = changesWorld();
    const id = made.ops.file(WAITING, KB, NOW - DAY);
    made.ops.unknown.add(made.ops.key(WAITING));
    made.storage.state.file = { version: 1, batches: [record(id, 'planned')] };
    expect(await made.changes.undo('cut-off', made.signal)).toEqual({
      ok: true,
      restored: 0,
      left: 1,
      stoppedBy: null,
    });
    made.ops.unknown.clear();
    expect(await made.changes.undo('cut-off', made.signal)).toMatchObject({ restored: 1, left: 0 });
    expect(made.ops.pathOf(id)).toBe(FROM);
  });

  it('keeps the move, and says that the file waits, when the old name is taken by another file, and moves nothing onto it', async () => {
    const made = changesWorld();
    const id = made.ops.file(WAITING, KB, NOW - DAY);
    made.ops.file(FROM, 2 * KB, NOW - DAY);
    made.storage.state.file = { version: 1, batches: [record(id, 'planned')] };
    let moves = 0;
    made.ops.onCall = (call) => {
      if (call === 'move') moves += 1;
    };
    expect(await made.changes.undo('cut-off', made.signal)).toEqual({
      ok: true,
      restored: 0,
      left: 1,
      stranded: 1,
      stoppedBy: null,
    });
    expect(moves).toBe(0);
    expect(made.changes.lastChange()).not.toBeNull();
  });

  it('stops, and says so, when a hold comes as the file is taken back from its name of the wait', async () => {
    const made = changesWorld();
    const id = made.ops.file(WAITING, KB, NOW - DAY);
    made.storage.state.file = { version: 1, batches: [record(id, 'planned')] };
    made.ops.onCall = (call) => {
      if (call === 'move') made.hold.reason = 'read-only';
    };
    expect(await made.changes.undo('cut-off', made.signal)).toEqual({
      ok: true,
      restored: 0,
      left: 0,
      stoppedBy: 'hold',
    });
    expect(made.ops.pathOf(id)).toBe(WAITING);
    expect(made.changes.lastChange()).not.toBeNull();
  });

  it('keeps the move and says that the file waits when the undo itself leaves it under its name of the wait', async () => {
    const { it: w, id } = world();
    let held = false;
    windowsMoves(w, (from) => (held && from === WAITING ? 32 : null));
    await lowercase(w);
    held = true;
    expect(await undoLast(w)).toEqual({
      ok: true,
      restored: 0,
      left: 1,
      stranded: 1,
      stoppedBy: null,
    });
    expect(w.ops.pathOf(id)).toBe(WAITING);
    held = false;
    expect(await undoLast(w)).toMatchObject({ restored: 1, left: 0 });
    expect(w.ops.pathOf(id)).toBe(FROM);
  });
});

describe('the undo of a case-only rename of a file that was changed since', () => {
  it('leaves the file under its new letters and counts it as left, and not as back where it was', async () => {
    const { it: w, id } = world();
    await lowercase(w);
    w.ops.edit(TO, 2 * KB, NOW);
    expect(await undoLast(w)).toEqual({ ok: true, restored: 0, left: 1, stoppedBy: null });
    expect(w.ops.pathOf(id)).toBe(TO);
    // It is let go of: no later undo waits for it.
    expect(w.changes.lastChange()).toBeNull();
  });

  it('takes the file that the user renamed back, and then changed, as back where it was', async () => {
    const { it: w, id } = world();
    await lowercase(w);
    await w.ops.move(TO, FROM);
    w.ops.edit(FROM, 2 * KB, NOW);
    expect(await undoLast(w)).toEqual({ ok: true, restored: 0, left: 0, stoppedBy: null });
    expect(w.ops.pathOf(id)).toBe(FROM);
  });

  it('keeps the move for another try when the folder cannot be listed to say how the name is spelled', async () => {
    const { it: w } = world();
    await lowercase(w);
    w.ops.edit(TO, 2 * KB, NOW);
    w.ops.unreadable.add(w.ops.key(DOWNLOADS));
    expect(await undoLast(w)).toEqual({ ok: true, restored: 0, left: 1, stoppedBy: null });
    expect(w.changes.lastChange()).not.toBeNull();
  });
});

const status = (card: Card): StatusCard => {
  if (card.kind !== 'status') throw new Error('not a status card');
  return card;
};

describe('a file that waits is taken back only through the folder that was changed', () => {
  const ELSEWHERE = `${OWN_DATA}\\Downloads`;

  /**
   * The renaming of one file that strands it: the disk refuses the way out of the name that it waits under while the file is renamed, and lets it be once the folder has been made what
   * `then` makes it, so that the try that follows would move it.
   */
  async function stranding(then: (ops: Relinked) => void) {
    const ops = new Relinked();
    const made = changesWorld({ ops });
    const id = ops.file(FROM, KB, NOW - DAY);
    let held = true;
    windowsMoves(made, (from) => (held && from === WAITING ? 32 : null));
    const overWindows = made.ops.move.bind(made.ops);
    made.ops.move = async (from, to, proceed) => {
      const result = await overWindows(from, to, proceed);
      if (result === 'stranded') {
        held = false;
        then(ops);
      }
      return result;
    };
    const applied = await lowercase(made);
    return { it: made, ops, id, applied };
  }

  it('does not take it back, when the renaming is over, through a folder that was made a link to a protected place', async () => {
    const {
      it: w,
      ops,
      id,
      applied,
    } = await stranding((ops) => ops.junction(DOWNLOADS, ELSEWHERE));
    expect(applied).toMatchObject({ moved: 0, failed: 1, stranded: 1 });
    expect(ops.pathOf(id)).toBe(WAITING);
    ops.unlink(DOWNLOADS);
    expect(await undoLast(w)).toEqual({ ok: true, restored: 1, left: 0, stoppedBy: null });
    expect(ops.pathOf(id)).toBe(FROM);
  });

  it('renames nothing once the folder is made a link during a wait, whoever it is that waits (c-adv 065009 F1)', async () => {
    const ops = new Relinked();
    let held = true;
    const swap = (): void => {
      held = false;
      ops.junction(DOWNLOADS, ELSEWHERE);
    };
    const made = changesWorld({
      ops,
      sleep: () => {
        swap();
        return Promise.resolve();
      },
    });
    const id = ops.file(FROM, KB, NOW - DAY);
    windowsMoves(made, (from) => (held && from === WAITING ? 32 : null));
    // A wait on a timer of its own, as the move once made, is one too.
    const timer = globalThis.setTimeout;
    const timers = vi
      .spyOn(globalThis, 'setTimeout')
      .mockImplementation((handler: () => void, milliseconds?: number) => {
        swap();
        return timer(handler, milliseconds);
      });
    try {
      expect(await lowercase(made)).toMatchObject({ failed: 1, stranded: 1 });
    } finally {
      timers.mockRestore();
    }
    expect(ops.pathOf(id)).toBe(WAITING);
  });

  it('keeps the move when the file is not found there because the folder was moved, rather than letting it go', async () => {
    const { it: w, applied } = await stranding((ops) => {
      ops.junction(DOWNLOADS, ELSEWHERE);
      ops.remove(WAITING);
    });
    expect(applied).toMatchObject({ failed: 1, stranded: 1 });
    expect(w.changes.lastChange()).not.toBeNull();
  });

  it('does not take it back in an undo through a folder that was made a link between the look at the file and the call', async () => {
    const ops = new Relinked();
    const made = changesWorld({ ops });
    const id = ops.file(WAITING, KB, NOW - DAY);
    made.storage.state.file = { version: 1, batches: [record(id, 'planned')] };
    ops.onCall = (call, path) => {
      if (call === 'facts' && path === WAITING) ops.junction(DOWNLOADS, ELSEWHERE);
    };
    expect(await made.changes.undo('cut-off', made.signal)).toEqual({
      ok: true,
      restored: 0,
      left: 1,
      stoppedBy: null,
    });
    expect(ops.pathOf(id)).toBe(WAITING);
    expect(made.changes.lastChange()).not.toBeNull();
  });
});

describe('what is said of a file that is left under its name of the wait', () => {
  const done = (over: Partial<Applied> = {}) => ({
    ok: true as const,
    batchId: 'b',
    moved: 0,
    skipped: 0,
    failed: 1,
    stranded: 1,
    stoppedBy: null,
    folders: [],
    undoable: true,
    ...over,
  });

  it('says where it is and how to have it back, with the button that does it', () => {
    const card = status(appliedCard(runContext(), done(), 1, 'rename'));
    expect(card.title).toBe('No file was renamed');
    expect(card.tone).toBe('warning');
    expect(card.detail).toBe(
      '1 file is left in its folder under a temporary name that begins with .beekeeper-case-: say "undo" to put its old name back.',
    );
    expect(card.actions).toEqual([{ type: 'command', label: 'Undo', text: 'undo the renaming' }]);
  });

  it('tells apart those that are still as they were from those that wait, and counts both among what was not renamed', () => {
    const card = status(
      appliedCard(runContext(), done({ moved: 2, failed: 3, stranded: 2 }), 5, 'rename'),
    );
    expect(card.title).toBe('Renamed 2 files');
    expect(card.tone).toBe('warning');
    expect(card.detail).toBe(
      'Say "undo" to put the old names back. 1 file could not be renamed (a program has it open, perhaps). 2 files are left in their folder under a temporary name that begins with .beekeeper-case-: say "undo" to put their old names back.',
    );
  });

  it('says that it has to be renamed by hand when no record was kept, with no button', () => {
    const card = status(appliedCard(runContext(), done({ undoable: false }), 1, 'rename'));
    expect(card.detail).toBe(
      '1 file is left in its folder under a temporary name that begins with .beekeeper-case-: rename it back by hand (the ending of the name is kept).',
    );
    expect(card.actions).toBeUndefined();
  });

  it('says of a putting back that it is to be tried again, and keeps it apart from what stayed for good', () => {
    const card = status(
      undoneCard(runContext(), { ok: true, restored: 0, left: 2, stranded: 1, stoppedBy: null }),
    );
    expect(card.title).toBe('No file was put back');
    expect(card.detail).toBe(
      '1 file stayed where it is: changed since, not there any more, or the old place is taken. 1 file is left in its folder under a temporary name that begins with .beekeeper-case-: say "undo" again to put it back.',
    );
  });
});
