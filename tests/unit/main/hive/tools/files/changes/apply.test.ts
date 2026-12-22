import { describe, expect, it } from 'vitest';
import { createFileChanges } from '@main/hive/tools/files/changes/engine';
import { createPlanStore, PLAN_TTL_MS } from '@main/hive/tools/files/changes/store';
import type { UndoBatch } from '@main/hive/tools/files/changes/types';
import { FakeOps } from '../../support/fakeOps';
import {
  changesWorld,
  DAY,
  DOCUMENTS,
  DOWNLOADS,
  KB,
  messyDownloads,
  NOW,
  OWN_DATA,
  type ChangesWorld,
} from '../../support/changesHarness';

async function planFor(
  world: ChangesWorld,
  strategy: 'kind' | 'month' | 'kind-and-month' = 'kind',
) {
  const result = await world.changes.plan({ folder: 'downloads', strategy }, 'user', world.signal);
  if (!result.ok) throw new Error(`no plan: ${result.reason}`);
  return result.plan;
}

const applied = (world: ChangesWorld, id: string, signal = world.signal) =>
  world.changes.apply(id, 'user', signal);

/** The disk of the messy folder after everything went where the plan said. */
const SORTED = [
  `${DOWNLOADS}`,
  `${DOWNLOADS}\\Archives`,
  `${DOWNLOADS}\\Archives\\backup.zip`,
  `${DOWNLOADS}\\Documents`,
  `${DOWNLOADS}\\Documents\\Q3 report.docx`,
  `${DOWNLOADS}\\Images`,
  `${DOWNLOADS}\\Images\\cat.png`,
  `${DOWNLOADS}\\Images\\holiday.jpg`,
  `${DOWNLOADS}\\Installers`,
  `${DOWNLOADS}\\Installers\\setup.exe`,
  `${DOWNLOADS}\\Other`,
  `${DOWNLOADS}\\Other\\mystery.xyz`,
  `${DOWNLOADS}\\Spreadsheets`,
  `${DOWNLOADS}\\Spreadsheets\\budget.xlsx`,
];

function snapshot(ops: FakeOps): string[] {
  return ops.paths().filter((path) => path.startsWith(DOWNLOADS));
}

describe('doing what a plan says', () => {
  it('puts each file in its folder, makes the folders first, and keeps every file the file that it was', async () => {
    const world = changesWorld();
    const ids = messyDownloads(world.ops);
    const before = snapshot(world.ops);
    const plan = await planFor(world);
    const result = await applied(world, plan.id);
    expect(result).toMatchObject({ ok: true, moved: 7, skipped: 0, failed: 0, stoppedBy: null });
    expect(snapshot(world.ops)).toEqual(SORTED);
    expect(world.ops.pathOf(ids['report'] ?? '')).toBe(`${DOWNLOADS}\\Documents\\Q3 report.docx`);
    expect(world.ops.pathOf(ids['photo'] ?? '')).toBe(`${DOWNLOADS}\\Images\\holiday.jpg`);
    // Every folder is made before any file is put in one.
    const firstMove = world.ops.log.findIndex((line) => line.startsWith('move '));
    expect(world.ops.log.slice(0, firstMove).every((line) => line.startsWith('mkdir '))).toBe(true);
    expect(world.ops.log.filter((line) => line.startsWith('mkdir ')).length).toBe(6);
    expect(before).not.toEqual(snapshot(world.ops));
    expect(world.audits).toEqual([
      { what: 'organize', phase: 'begin', files: 7, folder: 'Downloads', by: 'user' },
      { what: 'organize', phase: 'end', files: 7, folder: 'Downloads', by: 'user' },
    ]);
  });

  it('writes to the audit log what it is about to do before it does it, in numbers and the name of the folder, and who asked', async () => {
    const world = changesWorld();
    messyDownloads(world.ops);
    const plan = await planFor(world);
    let moves = 0;
    world.ops.onCall = (call) => {
      if (call === 'move') {
        moves += 1;
        // At the first move the log already says what is being done, and has not yet said that it was done.
        if (moves === 1) expect(world.audits.map((entry) => entry.phase)).toEqual(['begin']);
      }
    };
    const result = await world.changes.apply(plan.id, 'task:t1', world.signal);
    expect(result).toMatchObject({ ok: false, reason: 'not-yours' });
    const mine = await world.changes.plan(
      { folder: 'downloads', strategy: 'kind' },
      'task:t1',
      world.signal,
    );
    if (!mine.ok) throw new Error('no plan');
    expect(await world.changes.apply(mine.plan.id, 'task:t1', world.signal)).toMatchObject({
      ok: true,
    });
    expect(moves).toBe(7);
    expect(world.audits[0]).toEqual({
      what: 'organize',
      phase: 'begin',
      files: 7,
      folder: 'Downloads',
      by: 'task:t1',
    });
    for (const entry of world.audits)
      expect(JSON.stringify(entry)).not.toMatch(/\.(?:docx|xlsx|jpg|png|exe|zip|xyz)/);
  });

  it('moves nothing when the audit log cannot be written, as nothing is when the record cannot', async () => {
    const world = changesWorld();
    messyDownloads(world.ops);
    const plan = await planFor(world);
    world.auditFails.on = true;
    expect(await applied(world, plan.id)).toEqual({ ok: false, reason: 'no-record' });
    expect(world.ops.log).toEqual([]);
    expect(world.storage.state.file.batches).toEqual([]);
  });

  it('does not stop a change that was made because the log could not be told that it ended', async () => {
    const world = changesWorld();
    messyDownloads(world.ops);
    const plan = await planFor(world);
    world.ops.afterMove = () => {
      // After the change has begun the log may fail: what was done stands.
      world.auditFails.on = true;
    };
    expect(await applied(world, plan.id)).toMatchObject({ ok: true, moved: 7 });
  });

  it('says which folders got files, and what it left alone', async () => {
    const world = changesWorld();
    messyDownloads(world.ops);
    const plan = await planFor(world);
    world.ops.edit(`${DOWNLOADS}\\backup.zip`, 99, NOW);
    const result = await applied(world, plan.id);
    expect(result).toMatchObject({ ok: true, moved: 6, skipped: 1 });
    expect(result.ok && result.folders.sort()).toEqual([
      'Documents',
      'Images',
      'Installers',
      'Other',
      'Spreadsheets',
    ]);
    // The folder that nothing was put in is not left behind.
    expect(world.ops.has(`${DOWNLOADS}\\Archives`)).toBe(false);
    expect(world.ops.log).toContain(`rmdir ${DOWNLOADS}\\Archives`);
  });

  it('writes the record of the whole batch before the first move, and the end of it after the last', async () => {
    const world = changesWorld();
    messyDownloads(world.ops);
    const plan = await planFor(world);
    let atFirstMove: UndoBatch | undefined;
    world.ops.onCall = (call) => {
      if (call === 'move' && atFirstMove === undefined) {
        atFirstMove = structuredClone(world.storage.state.file.batches[0]);
      }
    };
    await applied(world, plan.id);
    expect(atFirstMove?.state).toBe('applying');
    expect(atFirstMove?.moves).toHaveLength(7);
    expect(atFirstMove?.moves.every((move) => move.state === 'planned')).toBe(true);
    const last = world.storage.state.file.batches[0];
    expect(last?.state).toBe('done');
    expect(last?.moves.every((move) => move.state === 'moved')).toBe(true);
    expect(last?.madeFolders).toHaveLength(6);
    expect(last?.root).toBe(DOWNLOADS);
  });

  it('leaves no change behind that "undo" would offer when the record cannot be written, whatever the store holds of it in memory', async () => {
    const world = changesWorld();
    messyDownloads(world.ops);
    const plan = await planFor(world);
    world.storage.state.failFlush = true;
    expect(await applied(world, plan.id)).toEqual({ ok: false, reason: 'no-record' });
    expect(world.changes.lastChange()).toBeNull();
    // A later write of the store puts nothing of it on the disk.
    expect(world.storage.state.file.batches).toEqual([]);
  });

  it('moves nothing, and makes nothing, when the record cannot be written', async () => {
    const world = changesWorld();
    messyDownloads(world.ops);
    const plan = await planFor(world);
    const before = world.ops.paths();
    world.storage.state.failFlush = true;
    expect(await applied(world, plan.id)).toEqual({ ok: false, reason: 'no-record' });
    expect(world.ops.paths()).toEqual(before);
    expect(world.ops.log).toEqual([]);
    // The log was told what was about to be done, and that nothing was.
    expect(world.audits.map((entry) => `${entry.phase}:${String(entry.files)}`)).toEqual([
      'begin:7',
      'end:0',
    ]);
  });

  it('applies a plan once, for the one who made it', async () => {
    const world = changesWorld();
    messyDownloads(world.ops);
    const plan = await planFor(world);
    expect(await world.changes.apply(plan.id, 'a task', world.signal)).toEqual({
      ok: false,
      reason: 'not-yours',
    });
    expect(world.ops.log).toEqual([]);
    expect(await applied(world, plan.id)).toMatchObject({ ok: true });
    const moves = world.ops.log.length;
    expect(await applied(world, plan.id)).toEqual({ ok: false, reason: 'missing' });
    expect(world.ops.log).toHaveLength(moves);
    expect(await applied(world, 'made-up')).toEqual({ ok: false, reason: 'missing' });
  });

  it('does not apply a plan that is ten minutes old', async () => {
    const world = changesWorld();
    messyDownloads(world.ops);
    const plan = await planFor(world);
    world.clock.now += PLAN_TTL_MS + 1;
    expect(await applied(world, plan.id)).toEqual({ ok: false, reason: 'expired' });
    expect(world.ops.log).toEqual([]);
  });

  it('is held back by what holds changes back, and the plan is still there when that goes away', async () => {
    const world = changesWorld();
    messyDownloads(world.ops);
    const plan = await planFor(world);
    world.hold.reason = 'read-only';
    expect(await applied(world, plan.id)).toEqual({
      ok: false,
      reason: 'held',
      held: 'read-only',
    });
    expect(world.ops.log).toEqual([]);
    world.hold.reason = null;
    expect(await applied(world, plan.id)).toMatchObject({ ok: true, moved: 7 });
  });

  it('stops before the next file when what holds changes back begins in the middle, and the record says what was done', async () => {
    const world = changesWorld();
    messyDownloads(world.ops);
    const plan = await planFor(world);
    let moves = 0;
    world.ops.afterMove = () => {
      moves += 1;
      if (moves === 3) world.hold.reason = 'read-only';
    };
    const result = await applied(world, plan.id);
    expect(result).toMatchObject({ ok: true, moved: 3, stoppedBy: 'hold' });
    expect(world.ops.log.filter((line) => line.startsWith('move '))).toHaveLength(3);
    const states = world.storage.state.file.batches[0]?.moves.map((move) => move.state);
    expect(states?.filter((state) => state === 'moved')).toHaveLength(3);
    // What was not tried is as it was, and the record says so: it is not counted as something that may have been done.
    expect(states?.filter((state) => state === 'skipped')).toHaveLength(4);
    expect(states?.filter((state) => state === 'planned')).toHaveLength(0);
    expect(world.storage.state.file.batches[0]?.state).toBe('done');
  });

  it('stops between two files when it is stopped, never in the middle of one', async () => {
    const world = changesWorld();
    messyDownloads(world.ops);
    const plan = await planFor(world);
    const stop = new AbortController();
    let moves = 0;
    world.ops.afterMove = () => {
      moves += 1;
      if (moves === 2) stop.abort();
    };
    const result = await applied(world, plan.id, stop.signal);
    expect(result).toMatchObject({ ok: true, moved: 2, stoppedBy: 'stop' });
    // Nothing on the disk is changed once the stop has come, the folders that nothing was put in included: the record names them, and the undo takes them away.
    const folders = world.ops
      .paths()
      .filter(
        (path) =>
          path.split('\\').length === DOWNLOADS.split('\\').length + 1 && !path.includes('.'),
      );
    expect(folders.length).toBe(6);
    expect(world.ops.log.filter((line) => line.startsWith('rmdir '))).toEqual([]);
    expect(world.storage.state.file.batches[0]?.madeFolders).toHaveLength(6);
  });

  it('does nothing when it is stopped before it begins, and keeps the plan', async () => {
    const world = changesWorld();
    messyDownloads(world.ops);
    const plan = await planFor(world);
    const stop = new AbortController();
    stop.abort();
    expect(await applied(world, plan.id, stop.signal)).toEqual({ ok: false, reason: 'stopped' });
    expect(world.ops.log).toEqual([]);
    expect(await applied(world, plan.id)).toMatchObject({ ok: true, moved: 7 });
  });

  it('leaves out a file that changed after the plan was made, whichever way it changed', async () => {
    const world = changesWorld();
    const { ops } = world;
    const keep = ops.file(`${DOWNLOADS}\\keep.pdf`, KB, NOW - DAY);
    ops.file(`${DOWNLOADS}\\edited.pdf`, KB, NOW - DAY);
    ops.file(`${DOWNLOADS}\\deleted.pdf`, KB, NOW - DAY);
    ops.file(`${DOWNLOADS}\\replaced.pdf`, KB, NOW - DAY);
    ops.file(`${DOWNLOADS}\\linked.pdf`, KB, NOW - DAY);
    ops.file(`${DOWNLOADS}\\hidden.pdf`, KB, NOW - DAY);
    ops.file(`${DOWNLOADS}\\cloud.pdf`, KB, NOW - DAY);
    ops.file(`${DOWNLOADS}\\swapped.pdf`, KB, NOW - DAY);
    const plan = await planFor(world);
    ops.edit(`${DOWNLOADS}\\edited.pdf`, 2 * KB, NOW - DAY);
    ops.remove(`${DOWNLOADS}\\deleted.pdf`);
    ops.remove(`${DOWNLOADS}\\replaced.pdf`);
    ops.file(`${DOWNLOADS}\\replaced.pdf`, KB, NOW - DAY);
    ops.remove(`${DOWNLOADS}\\linked.pdf`);
    ops.file(`${DOWNLOADS}\\linked.pdf`, KB, NOW - DAY, { links: 2 });
    ops.remove(`${DOWNLOADS}\\hidden.pdf`);
    ops.file(`${DOWNLOADS}\\hidden.pdf`, KB, NOW - DAY, { hidden: true });
    ops.remove(`${DOWNLOADS}\\cloud.pdf`);
    ops.file(`${DOWNLOADS}\\cloud.pdf`, KB, NOW - DAY, { placeholder: true });
    ops.remove(`${DOWNLOADS}\\swapped.pdf`);
    ops.link(`${DOWNLOADS}\\swapped.pdf`, OWN_DATA);
    const result = await applied(world, plan.id);
    expect(result).toMatchObject({ ok: true, moved: 1, skipped: 7 });
    expect(ops.pathOf(keep)).toBe(`${DOWNLOADS}\\Documents\\keep.pdf`);
    expect(ops.has(`${DOWNLOADS}\\edited.pdf`)).toBe(true);
    expect(ops.has(`${DOWNLOADS}\\replaced.pdf`)).toBe(true);
    // The record holds what was going to be done, and not what was left out.
    expect(world.storage.state.file.batches[0]?.moves).toHaveLength(1);
  });

  it.each([
    ['became another name for a file (a hard link)', { links: 2 }],
    ['was made hidden', { hidden: true }],
    ['was put in the cloud only', { placeholder: true }],
  ])(
    'leaves out a file that %s after the plan was made, though it is the same file of the same size and date',
    async (_what, flags) => {
      const world = changesWorld();
      const id = world.ops.file(`${DOWNLOADS}\\a.pdf`, KB, NOW - DAY);
      const plan = await planFor(world);
      world.ops.mark(`${DOWNLOADS}\\a.pdf`, flags);
      expect(await applied(world, plan.id)).toMatchObject({ ok: true, moved: 0 });
      expect(world.ops.pathOf(id)).toBe(`${DOWNLOADS}\\a.pdf`);
    },
  );

  it('never replaces a file that appeared where one was to go', async () => {
    const world = changesWorld();
    const { ops } = world;
    ops.file(`${DOWNLOADS}\\a.pdf`, KB, NOW - DAY);
    ops.file(`${DOWNLOADS}\\b.pdf`, KB, NOW - DAY);
    const plan = await planFor(world);
    // Between the plan and the apply someone puts a file there.
    const intruder = ops.file(`${DOWNLOADS}\\Documents\\a.pdf`, 9 * KB, NOW);
    const result = await applied(world, plan.id);
    expect(result).toMatchObject({ ok: true, moved: 1, skipped: 1 });
    expect(ops.idOf(`${DOWNLOADS}\\Documents\\a.pdf`)).toBe(intruder);
    expect(ops.has(`${DOWNLOADS}\\a.pdf`)).toBe(true);
  });

  it('never replaces a file that appears after the last look, in the very moment of a move', async () => {
    const world = changesWorld();
    const { ops } = world;
    ops.file(`${DOWNLOADS}\\a.pdf`, KB, NOW - DAY);
    ops.file(`${DOWNLOADS}\\b.pdf`, KB, NOW - DAY);
    const plan = await planFor(world);
    let made = false;
    ops.onCall = (call, path) => {
      // The second file is about to be moved: another program puts a file in its place.
      if (call === 'move' && path.endsWith('b.pdf') && !made) {
        made = true;
        ops.file(`${DOWNLOADS}\\Documents\\b.pdf`, 5 * KB, NOW);
      }
    };
    const result = await applied(world, plan.id);
    expect(result).toMatchObject({ ok: true, moved: 1, skipped: 1, failed: 0 });
    expect(ops.has(`${DOWNLOADS}\\b.pdf`)).toBe(true);
    expect(ops.log.filter((line) => line.startsWith('move '))).toHaveLength(1);
  });

  it('counts a file that a program holds as failed, and goes on with the others', async () => {
    const world = changesWorld();
    const { ops } = world;
    ops.file(`${DOWNLOADS}\\a.pdf`, KB, NOW - DAY);
    ops.file(`${DOWNLOADS}\\b.pdf`, KB, NOW - DAY);
    ops.file(`${DOWNLOADS}\\c.pdf`, KB, NOW - DAY);
    const plan = await planFor(world);
    ops.held.add(ops.key(`${DOWNLOADS}\\b.pdf`));
    ops.failing.add(ops.key(`${DOWNLOADS}\\c.pdf`));
    const result = await applied(world, plan.id);
    expect(result).toMatchObject({ ok: true, moved: 1, failed: 2, skipped: 0 });
    expect(world.storage.state.file.batches[0]?.moves.map((move) => move.state)).toEqual([
      'moved',
      'failed',
      'failed',
    ]);
  });

  it('leaves the files of a folder that is not a folder any more, or that leads somewhere else', async () => {
    const world = changesWorld();
    const { ops } = world;
    ops.file(`${DOWNLOADS}\\report.docx`, KB, NOW - DAY);
    ops.file(`${DOWNLOADS}\\pic.png`, KB, NOW - DAY);
    ops.file(`${DOWNLOADS}\\song.mp3`, KB, NOW - DAY);
    const plan = await planFor(world);
    // A file is put where a folder was to be made, and a link where another was.
    ops.file(`${DOWNLOADS}\\Documents`, KB, NOW);
    ops.link(`${DOWNLOADS}\\Images`, OWN_DATA);
    const result = await applied(world, plan.id);
    expect(result).toMatchObject({ ok: true, moved: 1, skipped: 0, failed: 2, unmade: 2 });
    expect(ops.has(`${DOWNLOADS}\\Audio\\song.mp3`)).toBe(true);
    expect(ops.has(`${DOWNLOADS}\\report.docx`)).toBe(true);
    expect(ops.has(`${DOWNLOADS}\\pic.png`)).toBe(true);
  });

  it('does not use a folder that is a folder of the same name but really leads out of the folder that is sorted', async () => {
    class Sneaky extends FakeOps {
      override realpath(path: string): Promise<string | null> {
        return path.toLowerCase().endsWith('\\documents') &&
          path.toLowerCase().startsWith(DOWNLOADS.toLowerCase())
          ? Promise.resolve('D:\\somewhere\\else')
          : super.realpath(path);
      }
    }
    const world = changesWorld({ ops: new Sneaky() });
    world.ops.file(`${DOWNLOADS}\\report.docx`, KB, NOW - DAY);
    const plan = await planFor(world);
    const result = await applied(world, plan.id);
    expect(result).toMatchObject({ ok: true, moved: 0, skipped: 1 });
    expect(world.ops.has(`${DOWNLOADS}\\report.docx`)).toBe(true);
  });

  it('refuses a folder that is not one of the folders of the user any more, and keeps nothing moved', async () => {
    const world = changesWorld();
    messyDownloads(world.ops);
    const plan = await planFor(world);
    world.roots.splice(0, world.roots.length, DOCUMENTS);
    expect(await applied(world, plan.id)).toEqual({ ok: false, reason: 'not-a-folder' });
    expect(world.ops.log).toEqual([]);
  });

  it('refuses a folder that Guardian protects by now, and one that is on a drive that is not of this PC by now', async () => {
    const guarded = changesWorld();
    messyDownloads(guarded.ops);
    const first = await planFor(guarded);
    guarded.protectedList.push(DOWNLOADS);
    expect(await applied(guarded, first.id)).toEqual({ ok: false, reason: 'protected' });

    const mapped = changesWorld();
    messyDownloads(mapped.ops);
    const second = await planFor(mapped);
    mapped.ops.remote.add('c:');
    expect(await applied(mapped, second.id)).toEqual({ ok: false, reason: 'not-local' });
    expect(guarded.ops.log).toEqual([]);
    expect(mapped.ops.log).toEqual([]);
  });

  it('refuses a folder that is not where it was when the plan was made', async () => {
    class Moved extends FakeOps {
      away = false;
      override realpath(path: string): Promise<string | null> {
        return this.away && path === DOWNLOADS
          ? Promise.resolve('D:\\Elsewhere')
          : super.realpath(path);
      }
    }
    const world = changesWorld({ ops: new Moved() });
    messyDownloads(world.ops);
    const plan = await planFor(world);
    (world.ops as Moved).away = true;
    expect(await applied(world, plan.id)).toEqual({ ok: false, reason: 'moved' });
    expect(world.ops.log).toEqual([]);
  });

  it('never throws what a disk throws, and still writes the record of what was done', async () => {
    const world = changesWorld();
    messyDownloads(world.ops);
    const plan = await planFor(world);
    let moves = 0;
    world.ops.afterMove = () => {
      moves += 1;
      if (moves === 2) {
        world.ops.onCall = (call) => {
          if (call === 'facts') throw new Error('the disk fell off the table');
        };
      }
    };
    const result = await applied(world, plan.id);
    expect(result).toMatchObject({
      ok: false,
      reason: 'failed',
      message: 'the disk fell off the table',
    });
    const record = world.storage.state.file.batches[0];
    expect(record?.state).toBe('done');
    expect(record?.moves.filter((move) => move.state === 'moved')).toHaveLength(2);
  });

  it('writes the record now and then on the way, so that a cut-off change can still be taken back', async () => {
    const world = changesWorld({ limits: { saveEvery: 2 } });
    messyDownloads(world.ops);
    const plan = await planFor(world);
    const seen: number[] = [];
    let moves = 0;
    world.ops.afterMove = () => {
      moves += 1;
      const stored = world.storage.state.file.batches[0];
      seen.push(stored?.moves.filter((move) => move.state === 'moved').length ?? -1);
    };
    await applied(world, plan.id);
    // After the 3rd move the record holds the first two; after the 5th, the first four.
    expect(seen[2]).toBe(2);
    expect(seen[4]).toBe(4);
    expect(moves).toBe(7);
  });

  it('does one change at a time, in the order that they were asked for', async () => {
    const world = changesWorld();
    world.ops.file(`${DOWNLOADS}\\a.pdf`, KB, NOW - DAY);
    world.ops.file(`${DOWNLOADS}\\b.pdf`, KB, NOW - DAY);
    world.ops.file(`${DOCUMENTS}\\c.pdf`, KB, NOW - DAY);
    world.ops.file(`${DOCUMENTS}\\d.pdf`, KB, NOW - DAY);
    const one = await planFor(world);
    const twoResult = await world.changes.plan(
      { folder: 'documents', strategy: 'kind' },
      'user',
      world.signal,
    );
    if (!twoResult.ok) throw new Error('no plan');
    const both = await Promise.all([applied(world, one.id), applied(world, twoResult.plan.id)]);
    expect(both.map((result) => result.ok)).toEqual([true, true]);
    const moves = world.ops.log.filter((line) => line.startsWith('move '));
    expect(
      moves.map((line) => (line.includes('\\Downloads\\') ? 'downloads' : 'documents')),
    ).toEqual(['downloads', 'downloads', 'documents', 'documents']);
  });

  it('keeps nothing on the disk in a private session, and the change can still be taken back', async () => {
    const world = changesWorld();
    messyDownloads(world.ops);
    world.privateSession.on = true;
    const plan = await planFor(world);
    expect(await applied(world, plan.id)).toMatchObject({ ok: true, moved: 7 });
    expect(world.storage.state.file.batches).toEqual([]);
    expect(world.changes.lastChange()).toMatchObject({ files: 7, root: DOWNLOADS });
  });

  it('writes nothing to the disk when the private session ends while the files are being moved, and keeps no record of what was moved', async () => {
    const world = changesWorld();
    messyDownloads(world.ops);
    world.privateSession.on = true;
    const plan = await planFor(world);
    let moves = 0;
    world.ops.afterMove = () => {
      moves += 1;
      // The user ends the private session in the middle of the sorting.
      if (moves === 3) {
        world.journal.endPrivateSession();
        world.privateSession.on = false;
      }
    };
    expect(await applied(world, plan.id)).toMatchObject({ ok: true, moved: 7 });
    // The names of the files are in no file on the disk, nothing was flushed, and there is nothing that could put them back.
    expect(world.storage.state.file.batches).toEqual([]);
    expect(JSON.stringify(world.storage.state.file)).not.toContain('report');
    expect(world.storage.state.flushes).toBe(0);
    expect(world.changes.lastChange()).toBeNull();
    // The next sorting is written to the disk as usual.
    world.ops.file(`${DOWNLOADS}\\later.pdf`, KB, NOW - DAY);
    const next = await planFor(world);
    expect(await applied(world, next.id)).toMatchObject({ ok: true, moved: 1 });
    expect(world.storage.state.file.batches).toHaveLength(1);
  });

  it('leaves out a file that changed while the ones before it were being moved', async () => {
    const world = changesWorld();
    const { ops } = world;
    ops.file(`${DOWNLOADS}\\a.pdf`, KB, NOW - DAY);
    const second = ops.file(`${DOWNLOADS}\\b.pdf`, KB, NOW - DAY);
    ops.file(`${DOWNLOADS}\\c.pdf`, KB, NOW - DAY);
    const plan = await planFor(world);
    ops.afterMove = (from) => {
      // After the first file is moved, a program writes to the second.
      if (from.endsWith('a.pdf')) ops.edit(`${DOWNLOADS}\\b.pdf`, 9 * KB, NOW);
    };
    const result = await applied(world, plan.id);
    expect(result).toMatchObject({ ok: true, moved: 2, skipped: 1 });
    expect(ops.pathOf(second)).toBe(`${DOWNLOADS}\\b.pdf`);
    expect(world.storage.state.file.batches[0]?.moves.map((move) => move.state)).toEqual([
      'moved',
      'skipped',
      'moved',
    ]);
  });

  it('leaves what cannot be moved out of the record that it writes first, and records no folder that was there already', async () => {
    const world = changesWorld();
    const { ops } = world;
    ops.file(`${DOWNLOADS}\\a.pdf`, KB, NOW - DAY);
    ops.file(`${DOWNLOADS}\\b.pdf`, KB, NOW - DAY);
    const plan = await planFor(world);
    // Someone puts a file where one is to go: it is not in the record, which holds what is going to be done.
    ops.file(`${DOWNLOADS}\\Documents\\a.pdf`, 9 * KB, NOW);
    let atFirstMove: UndoBatch | undefined;
    ops.onCall = (call) => {
      if (call === 'move' && atFirstMove === undefined) {
        atFirstMove = structuredClone(world.storage.state.file.batches[0]);
      }
    };
    await applied(world, plan.id);
    expect(atFirstMove?.moves.map((move) => move.from)).toEqual([`${DOWNLOADS}\\b.pdf`]);
    // The folder was there already: nothing was made, so nothing is to be taken away.
    expect(atFirstMove?.madeFolders).toEqual([]);
  });

  it('writes the folders that it made to the record before the first file is moved', async () => {
    const world = changesWorld();
    messyDownloads(world.ops);
    const plan = await planFor(world);
    let atFirstMove: UndoBatch | undefined;
    world.ops.onCall = (call) => {
      if (call === 'move' && atFirstMove === undefined) {
        atFirstMove = structuredClone(world.storage.state.file.batches[0]);
      }
    };
    await applied(world, plan.id);
    expect(atFirstMove?.madeFolders).toHaveLength(6);
  });

  it('writes the record every fifty files when it is not told how often', async () => {
    const world = changesWorld();
    for (let n = 0; n < 120; n += 1)
      world.ops.file(`${DOWNLOADS}\\f${String(n).padStart(3, '0')}.txt`, KB, NOW - DAY);
    const plan = await planFor(world);
    const seen: number[] = [];
    world.ops.afterMove = () => {
      seen.push(
        world.storage.state.file.batches[0]?.moves.filter((move) => move.state === 'moved')
          .length ?? -1,
      );
    };
    await applied(world, plan.id);
    // The 50th file is written after it is moved: the hook of the 51st sees fifty, and the hook of the 50th sees none.
    expect(seen[49]).toBe(0);
    expect(seen[50]).toBe(50);
    expect(seen[99]).toBe(50);
    expect(seen[100]).toBe(100);
  });

  it('moves nothing when the audit log throws, as when it says that it cannot be written', async () => {
    const throwing = changesWorld();
    messyDownloads(throwing.ops);
    const plan = await planFor(throwing);
    // The harness cannot throw from its audit: the engine is made again with one that does.
    const engine = createFileChanges({
      ops: throwing.ops,
      roots: () => throwing.roots,
      protectedPaths: () => throwing.protectedList,
      plans: createPlanStore({ now: () => throwing.clock.now }),
      journal: throwing.journal,
      now: () => throwing.clock.now,
      newId: () => 'x',
      hold: () => null,
      audit: () => {
        throw new Error('the log is broken');
      },
    });
    const made = await engine.plan(
      { folder: 'downloads', strategy: 'kind' },
      'user',
      throwing.signal,
    );
    if (!made.ok) throw new Error('no plan');
    expect(await engine.apply(made.plan.id, 'user', throwing.signal)).toEqual({
      ok: false,
      reason: 'no-record',
    });
    expect(throwing.ops.log).toEqual([]);
    expect(plan.moves).toHaveLength(7);
  });

  it('does not use a folder that really is the folder that is sorted, nor one that Windows says is no folder', async () => {
    class Lying extends FakeOps {
      mode: 'same' | 'file' | 'none' = 'none';
      override realpath(path: string): Promise<string | null> {
        return this.mode === 'same' && path.endsWith('\\Documents')
          ? Promise.resolve(DOWNLOADS)
          : super.realpath(path);
      }
      override async facts(path: string) {
        const facts = await super.facts(path);
        return this.mode === 'file' && facts !== null && path.endsWith('\\Documents')
          ? { ...facts, kind: 'other' as const }
          : facts;
      }
    }
    for (const mode of ['same', 'file'] as const) {
      const world = changesWorld({ ops: new Lying() });
      world.ops.file(`${DOWNLOADS}\\report.docx`, KB, NOW - DAY);
      const plan = await planFor(world);
      (world.ops as Lying).mode = mode;
      const result = await applied(world, plan.id);
      expect(result, mode).toMatchObject({ ok: true, moved: 0, skipped: 1 });
      expect(world.ops.has(`${DOWNLOADS}\\report.docx`), mode).toBe(true);
    }
  });

  it('stops while it looks at the files again, before the record is written, and then nothing is recorded and nothing is moved', async () => {
    const world = changesWorld();
    messyDownloads(world.ops);
    const plan = await planFor(world);
    const stop = new AbortController();
    let looks = 0;
    world.ops.onCall = (call) => {
      if (call === 'facts' && (looks += 1) === 3) stop.abort();
    };
    expect(await applied(world, plan.id, stop.signal)).toEqual({ ok: false, reason: 'stopped' });
    // Two looks for the first file and two for the second, which was being looked at when the stop came: no third file was looked at.
    expect(looks).toBe(4);
    expect(world.ops.log).toEqual([]);
    expect(world.journal.latest()).toBeNull();
  });

  it('does not use a folder that it could not make, even when what it finds there is a folder', async () => {
    class Refusing extends FakeOps {
      override makeFolder(): Promise<'failed'> {
        return Promise.resolve('failed');
      }
    }
    const world = changesWorld({ ops: new Refusing() });
    world.ops.file(`${DOWNLOADS}\\Documents\\old.pdf`, KB, NOW - DAY);
    world.ops.file(`${DOWNLOADS}\\report.docx`, KB, NOW - DAY);
    const plan = await planFor(world);
    expect(plan.moves).toHaveLength(1);
    expect(await applied(world, plan.id)).toMatchObject({
      ok: true,
      moved: 0,
      failed: 1,
      unmade: 1,
    });
    expect(world.ops.log).toEqual([]);
  });

  it('does not try to take away a folder that it put files in', async () => {
    const world = changesWorld();
    messyDownloads(world.ops);
    const plan = await planFor(world);
    const asked: string[] = [];
    world.ops.onCall = (call, path) => {
      if (call === 'removeFolderIfEmpty') asked.push(path);
    };
    expect(await applied(world, plan.id)).toMatchObject({ ok: true, moved: 7 });
    expect(asked).toEqual([]);
  });

  it('remembers where the folder really is, so that a folder that is a link to another place is not taken for one that moved', async () => {
    const real = 'D:\\Data\\Downloads';
    class Linked extends FakeOps {
      override async realpath(path: string): Promise<string | null> {
        const found = await super.realpath(path);
        if (found === null) return null;
        const base = this.key(DOWNLOADS);
        const key = this.key(found);
        return key === base || key.startsWith(`${base}\\`)
          ? `${real}${found.slice(DOWNLOADS.length)}`
          : found;
      }
    }
    const world = changesWorld({ ops: new Linked() });
    messyDownloads(world.ops);
    const plan = await planFor(world);
    expect(plan.root).toBe(DOWNLOADS);
    expect(plan.rootReal).toBe(real);
    expect(await applied(world, plan.id)).toMatchObject({ ok: true, moved: 7 });
  });
});
