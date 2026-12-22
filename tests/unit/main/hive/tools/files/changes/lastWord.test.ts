import { describe, expect, it } from 'vitest';
import {
  changesWorld,
  DAY,
  DOWNLOADS,
  KB,
  NOW,
  OCTOBER,
  type ChangesWorld,
} from '../../support/changesHarness';

/** Everything that stops a change between two files: the emergency stop, and each reason to hold that the settings can give. */
const REASONS = ['stop', 'read-only', 'denied', 'off'] as const;
type Reason = (typeof REASONS)[number];

async function planFor(world: ChangesWorld, strategy: 'kind' | 'kind-and-month' = 'kind') {
  const result = await world.changes.plan({ folder: 'downloads', strategy }, 'user', world.signal);
  if (!result.ok) throw new Error(`no plan: ${result.reason}`);
  return result.plan;
}

/** Brings the reason about, as it comes: a stop is a signal that is aborted, anything else is a reason to hold that the settings give. */
function bring(world: ChangesWorld, stop: AbortController, reason: Reason): void {
  if (reason === 'stop') stop.abort();
  else world.hold.reason = reason;
}

const stoppedBy = (reason: Reason) => (reason === 'stop' ? 'stop' : 'hold');
const moves = (world: ChangesWorld) => world.ops.log.filter((line) => line.startsWith('move '));

describe('the last word, right before a file is touched', () => {
  it.each(REASONS)(
    'does not move a file when %s comes while the file is looked at one more time',
    async (reason) => {
      const world = changesWorld();
      const source = `${DOWNLOADS}\\report.pdf`;
      const id = world.ops.file(source, KB, NOW - DAY);
      const plan = await planFor(world);
      const stop = new AbortController();
      let looks = 0;
      world.ops.onCall = (call, path) => {
        // The first look is the one before the record is written, the second is the last one before the move.
        if (call === 'facts' && path === source) {
          looks += 1;
          if (looks === 2) bring(world, stop, reason);
        }
      };
      const result = await world.changes.apply(plan.id, 'user', stop.signal);
      expect(looks).toBe(2);
      expect(result).toMatchObject({ ok: true, moved: 0, stoppedBy: stoppedBy(reason) });
      expect(world.ops.pathOf(id)).toBe(source);
      expect(moves(world)).toEqual([]);
    },
  );

  it.each(REASONS)(
    'does not put a file back when %s comes while its old place is looked at',
    async (reason) => {
      const world = changesWorld();
      const source = `${DOWNLOADS}\\report.pdf`;
      const id = world.ops.file(source, KB, NOW - DAY);
      const plan = await planFor(world);
      await world.changes.apply(plan.id, 'user', world.signal);
      const last = world.changes.lastChange();
      if (last === null) throw new Error('no change to take back');
      const stop = new AbortController();
      world.ops.onCall = (call, path) => {
        if (call === 'facts' && path === source) bring(world, stop, reason);
      };
      const result = await world.changes.undo(last.id, stop.signal);
      expect(result).toEqual({ ok: true, restored: 0, left: 0, stoppedBy: stoppedBy(reason) });
      expect(world.ops.pathOf(id)).toBe(`${DOWNLOADS}\\Documents\\report.pdf`);
      expect(moves(world)).toHaveLength(1);
    },
  );

  it('moves the files that come before the reason and none after it, and says where it stopped', async () => {
    const world = changesWorld();
    world.ops.file(`${DOWNLOADS}\\a.pdf`, KB, NOW - DAY);
    const second = world.ops.file(`${DOWNLOADS}\\b.pdf`, KB, NOW - DAY);
    const third = world.ops.file(`${DOWNLOADS}\\c.pdf`, KB, NOW - DAY);
    const plan = await planFor(world);
    let looks = 0;
    world.ops.onCall = (call, path) => {
      // The second look at the second file is the last one before it is moved.
      if (call === 'facts' && path === `${DOWNLOADS}\\b.pdf`) {
        looks += 1;
        if (looks === 2) world.hold.reason = 'read-only';
      }
    };
    const result = await world.changes.apply(plan.id, 'user', world.signal);
    expect(result).toMatchObject({ ok: true, moved: 1, skipped: 2, stoppedBy: 'hold' });
    expect(world.ops.pathOf(second)).toBe(`${DOWNLOADS}\\b.pdf`);
    expect(world.ops.pathOf(third)).toBe(`${DOWNLOADS}\\c.pdf`);
    expect(world.storage.state.file.batches[0]?.moves.map((move) => move.state)).toEqual([
      'moved',
      'skipped',
      'skipped',
    ]);
    expect(world.changes.lastChange()).toMatchObject({ files: 1 });
  });

  it('does not look at the next file once a stop has come between two files', async () => {
    const world = changesWorld();
    world.ops.file(`${DOWNLOADS}\\a.pdf`, KB, NOW - DAY);
    world.ops.file(`${DOWNLOADS}\\b.pdf`, KB, NOW - DAY);
    const plan = await planFor(world);
    const stop = new AbortController();
    let looks = 0;
    world.ops.onCall = (call, path) => {
      if (call === 'facts' && path === `${DOWNLOADS}\\b.pdf`) looks += 1;
    };
    world.ops.afterMove = () => {
      stop.abort();
    };
    const result = await world.changes.apply(plan.id, 'user', stop.signal);
    expect(result).toMatchObject({ ok: true, moved: 1, stoppedBy: 'stop' });
    // Once, before the record was written, and not again for a file that is not going to be moved.
    expect(looks).toBe(1);
  });

  it('makes no folder once a reason to hold has come, and moves no file', async () => {
    const world = changesWorld();
    world.ops.file(`${DOWNLOADS}\\a.jpg`, KB, NOW - DAY);
    world.ops.file(`${DOWNLOADS}\\b.pdf`, KB, NOW - DAY);
    const plan = await planFor(world);
    world.ops.onCall = (call) => {
      if (call === 'makeFolder') world.hold.reason = 'read-only';
    };
    const result = await world.changes.apply(plan.id, 'user', world.signal);
    expect(result).toMatchObject({ ok: true, moved: 0, stoppedBy: 'hold' });
    // The folder that was being made when it came is made; the next one is not.
    expect(world.ops.log.filter((line) => line.startsWith('mkdir '))).toHaveLength(1);
    expect(moves(world)).toEqual([]);
  });

  it('takes no folder away once a stop has come: the record still names what the change made, and the undo takes it away', async () => {
    const world = changesWorld();
    world.ops.file(`${DOWNLOADS}\\a.jpg`, KB, NOW - DAY);
    world.ops.file(`${DOWNLOADS}\\b.pdf`, KB, NOW - DAY);
    const plan = await planFor(world);
    const stop = new AbortController();
    world.ops.afterMove = () => {
      stop.abort();
    };
    let asked = 0;
    world.ops.onCall = (call) => {
      if (call === 'removeFolderIfEmpty') asked += 1;
    };
    const result = await world.changes.apply(plan.id, 'user', stop.signal);
    expect(result).toMatchObject({ ok: true, moved: 1, stoppedBy: 'stop' });
    expect(world.ops.log.filter((line) => line.startsWith('rmdir '))).toEqual([]);
    // Not so much as asked about: the stop was heard before the first folder was looked at.
    expect(asked).toBe(0);
    expect(world.ops.has(`${DOWNLOADS}\\Documents`)).toBe(true);
    expect(world.storage.state.file.batches[0]?.madeFolders).toEqual([
      `${DOWNLOADS}\\Images`,
      `${DOWNLOADS}\\Documents`,
    ]);

    const last = world.changes.lastChange();
    if (last === null) throw new Error('no change to take back');
    expect(await world.changes.undo(last.id, world.signal)).toMatchObject({
      ok: true,
      restored: 1,
      stoppedBy: null,
    });
    expect(world.ops.has(`${DOWNLOADS}\\Documents`)).toBe(false);
    expect(world.ops.has(`${DOWNLOADS}\\Images`)).toBe(false);
  });

  it('takes no folder away when a reason to hold comes during the undo, and puts back no more files', async () => {
    const world = changesWorld();
    world.ops.file(`${DOWNLOADS}\\a.jpg`, KB, NOW - DAY);
    world.ops.file(`${DOWNLOADS}\\b.pdf`, KB, NOW - DAY);
    const plan = await planFor(world);
    await world.changes.apply(plan.id, 'user', world.signal);
    const last = world.changes.lastChange();
    if (last === null) throw new Error('no change to take back');
    world.ops.afterMove = () => {
      world.hold.reason = 'denied';
    };
    const result = await world.changes.undo(last.id, world.signal);
    expect(result).toMatchObject({ ok: true, restored: 1, stoppedBy: 'hold' });
    expect(world.ops.log.filter((line) => line.startsWith('rmdir '))).toEqual([]);
    expect(world.ops.has(`${DOWNLOADS}\\Images`)).toBe(true);
  });

  it('takes no folder away, and does not so much as ask about one, when a reason to hold comes as the last file is put back', async () => {
    const world = changesWorld();
    const id = world.ops.file(`${DOWNLOADS}\\a.pdf`, KB, NOW - DAY);
    const plan = await planFor(world);
    await world.changes.apply(plan.id, 'user', world.signal);
    const last = world.changes.lastChange();
    if (last === null) throw new Error('no change to take back');
    world.ops.afterMove = () => {
      world.hold.reason = 'read-only';
    };
    let asked = 0;
    world.ops.onCall = (call) => {
      if (call === 'removeFolderIfEmpty') asked += 1;
    };
    const result = await world.changes.undo(last.id, world.signal);
    expect(result).toEqual({ ok: true, restored: 1, left: 0, stoppedBy: null });
    expect(world.ops.pathOf(id)).toBe(`${DOWNLOADS}\\a.pdf`);
    expect(asked).toBe(0);
    expect(world.ops.has(`${DOWNLOADS}\\Documents`)).toBe(true);

    // c-wire 182529 F1: the folder is still to be taken away, by another undo once the reason is gone.
    expect(world.changes.lastChange()).toMatchObject({ id: last.id, files: 0 });
    world.hold.reason = null;
    world.ops.afterMove = null;
    expect(await world.changes.undo(last.id, world.signal)).toEqual({
      ok: true,
      restored: 0,
      left: 0,
      stoppedBy: null,
    });
    expect(world.ops.has(`${DOWNLOADS}\\Documents`)).toBe(false);
    expect(world.changes.lastChange()).toBeNull();
  });

  it('takes away in the next undo the folders that a stop left, and keeps the record on the disk for it', async () => {
    const world = changesWorld();
    world.ops.file(`${DOWNLOADS}\\a.pdf`, KB, OCTOBER);
    world.ops.file(`${DOWNLOADS}\\b.jpg`, KB, OCTOBER);
    const plan = await planFor(world, 'kind-and-month');
    await world.changes.apply(plan.id, 'user', world.signal);
    const last = world.changes.lastChange();
    if (last === null) throw new Error('no change to take back');
    const stop = new AbortController();
    world.ops.onCall = (call) => {
      if (call === 'removeFolderIfEmpty') stop.abort();
    };
    await world.changes.undo(last.id, stop.signal);
    expect(world.storage.state.file.batches[0]?.state).toBe('partly-undone');
    expect(world.changes.lastChange()).toMatchObject({ id: last.id, files: 0 });
    world.ops.onCall = null;
    await world.changes.undo(last.id, world.signal);
    expect(world.ops.paths().filter((path) => path.startsWith(`${DOWNLOADS}\\`))).toEqual([
      `${DOWNLOADS}\\a.pdf`,
      `${DOWNLOADS}\\b.jpg`,
    ]);
    expect(world.storage.state.file.batches[0]).toMatchObject({
      state: 'undone',
      madeFolders: [],
    });
    expect(world.changes.lastChange()).toBeNull();
  });

  it('does not look at the next file once a stop has come between two files that are put back', async () => {
    const world = changesWorld();
    world.ops.file(`${DOWNLOADS}\\a.pdf`, KB, NOW - DAY);
    world.ops.file(`${DOWNLOADS}\\b.pdf`, KB, NOW - DAY);
    const plan = await planFor(world);
    await world.changes.apply(plan.id, 'user', world.signal);
    const last = world.changes.lastChange();
    if (last === null) throw new Error('no change to take back');
    const stop = new AbortController();
    let looks = 0;
    world.ops.onCall = (call, path) => {
      if (call === 'facts' && path === `${DOWNLOADS}\\Documents\\a.pdf`) looks += 1;
    };
    world.ops.afterMove = () => {
      stop.abort();
    };
    // The newest is put back first: b.pdf, and then the stop comes.
    const result = await world.changes.undo(last.id, stop.signal);
    expect(result).toMatchObject({ ok: true, restored: 1, stoppedBy: 'stop' });
    expect(looks).toBe(0);
  });

  it('takes no folder away that a reason to hold came for while it was looked at, and takes away the one before it', async () => {
    const world = changesWorld();
    world.ops.file(`${DOWNLOADS}\\report.pdf`, KB, OCTOBER);
    const plan = await planFor(world, 'kind-and-month');
    await world.changes.apply(plan.id, 'user', world.signal);
    const last = world.changes.lastChange();
    if (last === null) throw new Error('no change to take back');
    world.ops.onCall = (call, path) => {
      if (call === 'realpath' && path === `${DOWNLOADS}\\Documents`) {
        world.hold.reason = 'read-only';
      }
    };
    const result = await world.changes.undo(last.id, world.signal);
    expect(result).toMatchObject({ ok: true, restored: 1, stoppedBy: null });
    expect(world.ops.log.filter((line) => line.startsWith('rmdir '))).toEqual([
      `rmdir ${DOWNLOADS}\\Documents\\2026-10`,
    ]);
    expect(world.ops.has(`${DOWNLOADS}\\Documents`)).toBe(true);
  });

  it('takes no folder away when a reason to hold comes while the folder is looked at right before, and says nothing more of it', async () => {
    const world = changesWorld();
    const busy = `${DOWNLOADS}\\a.pdf`;
    const id = world.ops.file(busy, KB, NOW - DAY);
    world.ops.held.add(world.ops.key(busy));
    const plan = await planFor(world);
    world.ops.onCall = (call) => {
      if (call === 'removeFolderIfEmpty') world.hold.reason = 'read-only';
    };
    const result = await world.changes.apply(plan.id, 'user', world.signal);
    // Nothing could be moved, and the folder that was made for it is left, empty, since the last word said no.
    expect(result).toMatchObject({ ok: true, moved: 0, failed: 1, stoppedBy: null });
    expect(world.ops.pathOf(id)).toBe(busy);
    expect(world.ops.log.filter((line) => line.startsWith('rmdir '))).toEqual([]);
    expect(world.ops.has(`${DOWNLOADS}\\Documents`)).toBe(true);
    expect(world.storage.state.file.batches[0]?.madeFolders).toEqual([`${DOWNLOADS}\\Documents`]);
  });

  it('keeps in the record a folder that it made and could not take away, since something was put in it by then', async () => {
    const world = changesWorld();
    const busy = `${DOWNLOADS}\\a.pdf`;
    world.ops.file(busy, KB, OCTOBER);
    world.ops.held.add(world.ops.key(busy));
    const plan = await planFor(world, 'kind-and-month');
    world.ops.onCall = (call, path) => {
      if (call === 'move' && path === busy) {
        world.ops.onCall = null;
        world.ops.file(`${DOWNLOADS}\\Documents\\2026-10\\other.txt`, KB, OCTOBER);
      }
    };
    const result = await world.changes.apply(plan.id, 'user', world.signal);
    expect(result).toMatchObject({ ok: true, moved: 0, failed: 1 });
    expect(world.ops.log.filter((line) => line.startsWith('rmdir '))).toEqual([]);
    expect(world.storage.state.file.batches[0]?.madeFolders).toEqual([
      `${DOWNLOADS}\\Documents`,
      `${DOWNLOADS}\\Documents\\2026-10`,
    ]);
  });

  it('takes no folder away when a reason to hold comes while the folder is looked at right before, in the undo, and the files are back', async () => {
    const world = changesWorld();
    const id = world.ops.file(`${DOWNLOADS}\\a.pdf`, KB, NOW - DAY);
    const plan = await planFor(world);
    await world.changes.apply(plan.id, 'user', world.signal);
    const last = world.changes.lastChange();
    if (last === null) throw new Error('no change to take back');
    world.ops.onCall = (call) => {
      if (call === 'removeFolderIfEmpty') world.hold.reason = 'denied';
    };
    const result = await world.changes.undo(last.id, world.signal);
    expect(result).toEqual({ ok: true, restored: 1, left: 0, stoppedBy: null });
    expect(world.ops.pathOf(id)).toBe(`${DOWNLOADS}\\a.pdf`);
    expect(world.ops.log.filter((line) => line.startsWith('rmdir '))).toEqual([]);
    expect(world.ops.has(`${DOWNLOADS}\\Documents`)).toBe(true);
  });

  it('does not look at the next folder once the last word has said no to the first', async () => {
    const world = changesWorld();
    world.ops.file(`${DOWNLOADS}\\a.pdf`, KB, NOW - DAY);
    const plan = await planFor(world, 'kind-and-month');
    await world.changes.apply(plan.id, 'user', world.signal);
    const last = world.changes.lastChange();
    if (last === null) throw new Error('no change to take back');
    const asked: string[] = [];
    world.ops.onCall = (call, path) => {
      if (call === 'removeFolderIfEmpty') {
        asked.push(path);
        world.hold.reason = 'off';
      }
    };
    await world.changes.undo(last.id, world.signal);
    // The month folder, which is the deepest, is asked about first, and the folder above it is not asked about after that.
    expect(asked).toHaveLength(1);
  });

  it('does not go on to move files when a reason to hold came while the folders were made and has gone by the time they are done', async () => {
    const world = changesWorld();
    world.ops.file(`${DOWNLOADS}\\a.jpg`, KB, NOW - DAY);
    world.ops.file(`${DOWNLOADS}\\b.pdf`, KB, NOW - DAY);
    const plan = await planFor(world);
    world.ops.onCall = (call) => {
      if (call === 'makeFolder') world.hold.reason = 'read-only';
    };
    // The reason goes as the record is written after the folders: what came is not forgotten.
    const held = world.storage.storage;
    const flush = held.flush.bind(held);
    held.flush = () => {
      world.hold.reason = null;
      return flush();
    };
    const result = await world.changes.apply(plan.id, 'user', world.signal);
    expect(result).toMatchObject({ ok: true, moved: 0, stoppedBy: 'hold' });
    expect(moves(world)).toEqual([]);
  });
});
