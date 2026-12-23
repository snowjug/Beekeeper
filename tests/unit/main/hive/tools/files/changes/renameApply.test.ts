import { describe, expect, it } from 'vitest';
import { EVERY_FILE, type RenameRequest } from '@shared/hive/tools/fileRename';
import { parseJournalFile } from '@main/hive/tools/files/changes/journal';
import type { UndoBatch } from '@main/hive/tools/files/changes/types';
import {
  changesWorld,
  DAY,
  DOWNLOADS,
  KB,
  NOW,
  OWN_DATA,
  type ChangesWorld,
} from '../../support/changesHarness';
import type { FakeOps } from '../../support/fakeOps';
import { Relinked } from '../../support/relinkedOps';

const LONG_AGO = NOW - 3 * DAY;
const PREFIX: RenameRequest['steps'] = [{ op: 'prefix', text: 'x-' }];

function file(ops: FakeOps, name: string, at = LONG_AGO): string {
  return ops.file(`${DOWNLOADS}\\${name}`, KB, at);
}

async function planFor(
  world: ChangesWorld,
  steps: RenameRequest['steps'] = PREFIX,
  selection: RenameRequest['selection'] = EVERY_FILE,
) {
  const result = await world.changes.planRename(
    { folder: 'downloads', selection, steps },
    'user',
    world.signal,
  );
  if (!result.ok) throw new Error(`no plan: ${result.reason}`);
  return result.plan;
}

/** Plans and applies a renaming, and says what came of it. */
async function renamed(
  world: ChangesWorld,
  steps: RenameRequest['steps'] = PREFIX,
  signal = world.signal,
) {
  const plan = await planFor(world, steps);
  return world.changes.apply(plan.id, 'user', signal);
}

const undoLast = (world: ChangesWorld, signal = world.signal) =>
  world.changes.undo(world.changes.lastChange()?.id ?? 'no change', signal);

/** What is in the folder, as it is spelled there. */
const listing = (ops: FakeOps): string[] =>
  ops
    .paths()
    .filter((path) => path.startsWith(`${DOWNLOADS}\\`))
    .map((path) => path.slice(DOWNLOADS.length + 1));

const moves = (ops: FakeOps): string[] => ops.log.filter((line) => line.startsWith('move '));

describe('giving the files of a folder other names', () => {
  it('gives each file its new name, keeps it the file that it was, makes no folder, and writes what it does to the audit log in numbers and the name of the folder', async () => {
    const world = changesWorld();
    const a = file(world.ops, 'a.txt');
    const b = file(world.ops, 'b.pdf');
    const result = await renamed(world);
    expect(result).toMatchObject({
      ok: true,
      moved: 2,
      skipped: 0,
      failed: 0,
      stoppedBy: null,
      folders: [],
    });
    expect(listing(world.ops)).toEqual(['x-a.txt', 'x-b.pdf']);
    expect(world.ops.pathOf(a)).toBe(`${DOWNLOADS}\\x-a.txt`);
    expect(world.ops.pathOf(b)).toBe(`${DOWNLOADS}\\x-b.pdf`);
    expect(world.ops.log.every((line) => line.startsWith('move '))).toBe(true);
    expect(world.audits).toEqual([
      { what: 'rename', phase: 'begin', files: 2, folder: 'Downloads', by: 'user' },
      { what: 'rename', phase: 'end', files: 2, folder: 'Downloads', by: 'user' },
    ]);
    for (const entry of world.audits) expect(JSON.stringify(entry)).not.toMatch(/\.(?:txt|pdf)/);
  });

  it('writes the record of what it is about to do first, as a record of a renaming, and renames nothing when it cannot', async () => {
    const world = changesWorld();
    file(world.ops, 'a.txt');
    const plan = await planFor(world);
    world.storage.state.failFlush = true;
    expect(await world.changes.apply(plan.id, 'user', world.signal)).toEqual({
      ok: false,
      reason: 'no-record',
    });
    expect(world.ops.log).toEqual([]);

    const ok = changesWorld();
    file(ok.ops, 'a.txt');
    file(ok.ops, 'b.txt');
    let first = true;
    ok.ops.onCall = (call) => {
      if (call !== 'move' || !first) return;
      first = false;
      expect(ok.storage.state.file.batches[0]).toMatchObject({
        kind: 'rename',
        root: DOWNLOADS,
        madeFolders: [],
        state: 'applying',
        moves: [
          { from: `${DOWNLOADS}\\a.txt`, to: `${DOWNLOADS}\\x-a.txt`, state: 'planned' },
          { from: `${DOWNLOADS}\\b.txt`, to: `${DOWNLOADS}\\x-b.txt`, state: 'planned' },
        ],
      });
    };
    await renamed(ok);
    expect(first).toBe(false);
    expect(ok.storage.state.file.batches[0]).toMatchObject({ kind: 'rename', state: 'done' });
  });

  it('renames nothing when the audit log cannot be written', async () => {
    const world = changesWorld();
    file(world.ops, 'a.txt');
    const plan = await planFor(world);
    world.auditFails.on = true;
    expect(await world.changes.apply(plan.id, 'user', world.signal)).toEqual({
      ok: false,
      reason: 'no-record',
    });
    expect(world.ops.log).toEqual([]);
  });

  it('leaves a file that changed since the plan was made, and does not replace what was put at a new name since', async () => {
    const world = changesWorld();
    const { ops } = world;
    file(ops, 'a.txt');
    file(ops, 'b.txt');
    file(ops, 'c.txt');
    const plan = await planFor(world);
    ops.edit(`${DOWNLOADS}\\a.txt`, 5 * KB, NOW - DAY);
    const taker = ops.file(`${DOWNLOADS}\\x-b.txt`, 9, NOW - DAY);
    const result = await world.changes.apply(plan.id, 'user', world.signal);
    expect(result).toMatchObject({ ok: true, moved: 1, skipped: 2, failed: 0 });
    expect(listing(ops)).toEqual(['a.txt', 'b.txt', 'x-b.txt', 'x-c.txt']);
    expect(ops.pathOf(taker)).toBe(`${DOWNLOADS}\\x-b.txt`);
    expect(moves(ops)).toEqual([`move ${DOWNLOADS}\\c.txt > ${DOWNLOADS}\\x-c.txt`]);
  });

  it('gives a file the letters of its new name in another case, as the same file', async () => {
    const world = changesWorld();
    const { ops } = world;
    const id = file(ops, 'Report.PDF');
    const result = await renamed(world, [{ op: 'case', to: 'lower' }]);
    expect(result).toMatchObject({ ok: true, moved: 1, skipped: 0 });
    expect(listing(ops)).toEqual(['report.pdf']);
    expect(ops.idOf(`${DOWNLOADS}\\report.pdf`)).toBe(id);
  });

  it('says that the files were renamed in the record, and nowhere that a folder was', async () => {
    const world = changesWorld();
    file(world.ops, 'a.txt');
    await renamed(world);
    expect(world.changes.lastChange()).toMatchObject({ kind: 'rename', root: DOWNLOADS, files: 1 });
    expect(world.storage.state.file.batches[0]?.madeFolders).toEqual([]);
  });

  it('keeps the record of a private session in memory, and writes the notes of the log without a word', async () => {
    const world = changesWorld();
    file(world.ops, 'a.txt');
    world.privateSession.on = true;
    await renamed(world);
    expect(world.storage.state.file.batches).toEqual([]);
    expect(world.changes.lastChange()).toMatchObject({ kind: 'rename', files: 1 });
    expect(world.audits.map((entry) => entry.private)).toEqual([true, true]);
  });

  describe('looking at the sorted folder again before each file', () => {
    it('renames no more files when the folder was made a link to another place after the first', async () => {
      const ops = new Relinked();
      const world = changesWorld({ ops });
      file(ops, 'a.txt');
      file(ops, 'b.txt');
      file(ops, 'c.txt');
      const plan = await planFor(world);
      ops.afterMove = () => {
        ops.afterMove = null;
        ops.junction(DOWNLOADS, OWN_DATA).rebase(DOWNLOADS, OWN_DATA);
      };
      const result = await world.changes.apply(plan.id, 'user', world.signal);
      expect(result).toMatchObject({ ok: true, moved: 1, skipped: 2, failed: 0 });
      expect(moves(ops)).toEqual([`move ${DOWNLOADS}\\a.txt > ${DOWNLOADS}\\x-a.txt`]);
    });

    it('renames no file when the folder is protected by the time that its turn comes', async () => {
      const world = changesWorld();
      file(world.ops, 'a.txt');
      file(world.ops, 'b.txt');
      const plan = await planFor(world);
      world.ops.afterMove = () => {
        world.ops.afterMove = null;
        world.protectedList.push(DOWNLOADS);
      };
      const result = await world.changes.apply(plan.id, 'user', world.signal);
      expect(result).toMatchObject({ ok: true, moved: 1, skipped: 1 });
      expect(moves(world.ops)).toHaveLength(1);
    });
  });

  describe('stopping', () => {
    it('ends between two files when it is stopped, and says how far it came', async () => {
      const world = changesWorld();
      file(world.ops, 'a.txt');
      file(world.ops, 'b.txt');
      file(world.ops, 'c.txt');
      const stop = new AbortController();
      world.ops.afterMove = () => stop.abort();
      const result = await renamed(world, PREFIX, stop.signal);
      expect(result).toMatchObject({ ok: true, moved: 1, stoppedBy: 'stop' });
      expect(listing(world.ops)).toEqual(['b.txt', 'c.txt', 'x-a.txt']);
      expect(world.changes.lastChange()).toMatchObject({ kind: 'rename', files: 1 });
    });

    it('asks once more right before each rename, and renames no more once something holds changes back', async () => {
      const world = changesWorld();
      file(world.ops, 'a.txt');
      file(world.ops, 'b.txt');
      const plan = await planFor(world);
      let moveCalls = 0;
      world.ops.onCall = (call) => {
        if (call !== 'move') return;
        moveCalls += 1;
        // Right as the second file is about to be renamed: read-only mode is turned on.
        if (moveCalls === 2) world.hold.reason = 'read-only';
      };
      const result = await world.changes.apply(plan.id, 'user', world.signal);
      expect(result).toMatchObject({ ok: true, moved: 1, stoppedBy: 'hold' });
      expect(listing(world.ops)).toEqual(['b.txt', 'x-a.txt']);
    });
  });
});

describe('putting the old names back', () => {
  it('gives every file the name that it had, the files being the files that they were, and no folder is touched', async () => {
    const world = changesWorld();
    const { ops } = world;
    const ids = [file(ops, 'a.txt'), file(ops, 'b.pdf'), file(ops, 'c.jpg')];
    ops.folder(`${DOWNLOADS}\\Keep`);
    await renamed(world);
    expect(listing(ops)).toEqual(['Keep', 'x-a.txt', 'x-b.pdf', 'x-c.jpg']);
    const result = await undoLast(world);
    expect(result).toEqual({ ok: true, restored: 3, left: 0, stoppedBy: null });
    expect(listing(ops)).toEqual(['Keep', 'a.txt', 'b.pdf', 'c.jpg']);
    expect(ids.map((id) => ops.pathOf(id))).toEqual([
      `${DOWNLOADS}\\a.txt`,
      `${DOWNLOADS}\\b.pdf`,
      `${DOWNLOADS}\\c.jpg`,
    ]);
    expect(
      ops.log.filter((line) => line.startsWith('rmdir ') || line.startsWith('mkdir ')),
    ).toEqual([]);
    expect(world.changes.lastChange()).toBeNull();
    expect(world.audits.slice(-2)).toEqual([
      { what: 'undo', phase: 'begin', files: 3, folder: 'Downloads', by: 'user' },
      { what: 'undo', phase: 'end', files: 3, folder: 'Downloads', by: 'user' },
    ]);
  });

  it('puts back the old letters of a name that was only given other letters', async () => {
    const world = changesWorld();
    file(world.ops, 'Report.PDF');
    await renamed(world, [{ op: 'case', to: 'lower' }]);
    expect(listing(world.ops)).toEqual(['report.pdf']);
    expect(await undoLast(world)).toEqual({ ok: true, restored: 1, left: 0, stoppedBy: null });
    expect(listing(world.ops)).toEqual(['Report.PDF']);
  });

  it('puts back the old letters of a name whose new letters are not all small ones', async () => {
    const world = changesWorld();
    file(world.ops, 'report card.pdf');
    await renamed(world, [{ op: 'case', to: 'title' }]);
    expect(listing(world.ops)).toEqual(['Report Card.pdf']);
    expect(await undoLast(world)).toEqual({ ok: true, restored: 1, left: 0, stoppedBy: null });
    expect(listing(world.ops)).toEqual(['report card.pdf']);
  });

  it('leaves a file that was renamed again since, or that is another file now, and a file whose old name was taken since', async () => {
    const world = changesWorld();
    const { ops } = world;
    file(ops, 'a.txt');
    file(ops, 'b.txt');
    file(ops, 'c.txt');
    await renamed(world);
    // a: renamed again by the user. b: replaced by another file. c: its old name is taken.
    await ops.move(`${DOWNLOADS}\\x-a.txt`, `${DOWNLOADS}\\mine.txt`);
    ops.remove(`${DOWNLOADS}\\x-b.txt`);
    ops.file(`${DOWNLOADS}\\x-b.txt`, KB, LONG_AGO);
    ops.file(`${DOWNLOADS}\\c.txt`, 1, LONG_AGO);
    const result = await undoLast(world);
    expect(result).toEqual({ ok: true, restored: 0, left: 3, kept: 1, stoppedBy: null });
    expect(listing(ops)).toEqual(['c.txt', 'mine.txt', 'x-b.txt', 'x-c.txt']);
  });

  it('leaves a file that was given other letters since, since it is found under the old letters as well', async () => {
    const world = changesWorld();
    const { ops } = world;
    file(ops, 'Report.PDF');
    await renamed(world, [{ op: 'case', to: 'lower' }]);
    await ops.move(`${DOWNLOADS}\\report.pdf`, `${DOWNLOADS}\\REPORT.pdf`);
    expect(await undoLast(world)).toEqual({ ok: true, restored: 0, left: 1, stoppedBy: null });
    expect(listing(ops)).toEqual(['REPORT.pdf']);
  });

  it('renames no file back when the folder was made a link to another place, or is protected now', async () => {
    const ops = new Relinked();
    const world = changesWorld({ ops });
    file(ops, 'a.txt');
    file(ops, 'b.txt');
    await renamed(world);
    ops.junction(DOWNLOADS, 'D:\\Elsewhere').rebase(DOWNLOADS, 'D:\\Elsewhere');
    expect(await undoLast(world)).toEqual({ ok: false, reason: 'moved' });
    ops.junction(DOWNLOADS, DOWNLOADS).rebase(DOWNLOADS, DOWNLOADS);
    world.protectedList.push(DOWNLOADS);
    expect(await undoLast(world)).toEqual({ ok: false, reason: 'protected' });
    expect(listing(ops)).toEqual(['x-a.txt', 'x-b.txt']);
  });

  it('looks at the folder before each file, and leaves what is left when it was made a link in between', async () => {
    const ops = new Relinked();
    const world = changesWorld({ ops });
    file(ops, 'a.txt');
    file(ops, 'b.txt');
    file(ops, 'c.txt');
    await renamed(world);
    ops.afterMove = () => {
      ops.afterMove = null;
      ops.junction(DOWNLOADS, OWN_DATA).rebase(DOWNLOADS, OWN_DATA);
    };
    expect(await undoLast(world)).toEqual({
      ok: true,
      restored: 1,
      left: 2,
      kept: 2,
      stoppedBy: null,
    });
  });

  describe('a record that this engine did not write', () => {
    /** A record of a renaming, as a file on the disk could be made to say it. */
    function recordOf(world: ChangesWorld, over: Partial<UndoBatch>, id: string): void {
      void world.journal.begin({
        id: 'record',
        at: NOW,
        kind: 'rename',
        root: DOWNLOADS,
        rootReal: DOWNLOADS,
        madeFolders: [],
        moves: [
          {
            from: `${DOWNLOADS}\\old.txt`,
            to: `${DOWNLOADS}\\new.txt`,
            was: { id, sizeBytes: KB, modifiedAt: LONG_AGO },
            state: 'moved',
          },
        ],
        state: 'done',
        ...over,
      });
    }

    it('is not followed to a file in another folder than the one that was changed', async () => {
      const world = changesWorld();
      const id = world.ops.file(`${DOWNLOADS}\\Sub\\new.txt`, KB, LONG_AGO);
      recordOf(
        world,
        {
          moves: [
            {
              from: `${DOWNLOADS}\\old.txt`,
              to: `${DOWNLOADS}\\Sub\\new.txt`,
              was: { id, sizeBytes: KB, modifiedAt: LONG_AGO },
              state: 'moved',
            },
          ],
        },
        id,
      );
      expect(await undoLast(world)).toEqual({
        ok: true,
        restored: 0,
        left: 1,
        kept: 1,
        stoppedBy: null,
      });
      expect(world.ops.log).toEqual([]);
    });

    it('is not followed to a name that Windows would refuse, nor from one', async () => {
      const world = changesWorld();
      const id = world.ops.file(`${DOWNLOADS}\\new.txt`, KB, LONG_AGO);
      recordOf(
        world,
        {
          moves: [
            {
              from: `${DOWNLOADS}\\con.txt`,
              to: `${DOWNLOADS}\\new.txt`,
              was: { id, sizeBytes: KB, modifiedAt: LONG_AGO },
              state: 'moved',
            },
          ],
        },
        id,
      );
      expect(await undoLast(world)).toEqual({
        ok: true,
        restored: 0,
        left: 1,
        kept: 1,
        stoppedBy: null,
      });
      expect(world.ops.log).toEqual([]);

      const other = changesWorld();
      const there = other.ops.file(`${DOWNLOADS}\\aux.txt`, KB, LONG_AGO);
      recordOf(
        other,
        {
          moves: [
            {
              from: `${DOWNLOADS}\\old.txt`,
              to: `${DOWNLOADS}\\aux.txt`,
              was: { id: there, sizeBytes: KB, modifiedAt: LONG_AGO },
              state: 'moved',
            },
          ],
        },
        there,
      );
      expect(await undoLast(other)).toEqual({
        ok: true,
        restored: 0,
        left: 1,
        kept: 1,
        stoppedBy: null,
      });
      expect(other.ops.log).toEqual([]);
    });

    it('takes no folder away, even when it says that the change made one', async () => {
      const world = changesWorld();
      const id = world.ops.file(`${DOWNLOADS}\\new.txt`, KB, LONG_AGO);
      world.ops.folder(`${DOWNLOADS}\\Empty`);
      const empty = `${DOWNLOADS}\\Empty`;
      recordOf(
        world,
        { madeFolders: [empty], folderIds: { [empty]: world.ops.idOf(empty) ?? '' } },
        id,
      );
      expect(await undoLast(world)).toEqual({ ok: true, restored: 1, left: 0, stoppedBy: null });
      expect(world.ops.has(`${DOWNLOADS}\\Empty`)).toBe(true);
      expect(world.ops.log.filter((line) => line.startsWith('rmdir '))).toEqual([]);
    });

    it('is put back as the disk says when it was cut off: a rename that was made, and one that was not', async () => {
      const world = changesWorld();
      const { ops } = world;
      const made = ops.file(`${DOWNLOADS}\\made-new.txt`, KB, LONG_AGO);
      const notMade = ops.file(`${DOWNLOADS}\\not-made-old.txt`, KB, LONG_AGO);
      recordOf(
        world,
        {
          state: 'applying',
          moves: [
            {
              from: `${DOWNLOADS}\\made-old.txt`,
              to: `${DOWNLOADS}\\made-new.txt`,
              was: { id: made, sizeBytes: KB, modifiedAt: LONG_AGO },
              state: 'planned',
            },
            {
              from: `${DOWNLOADS}\\not-made-old.txt`,
              to: `${DOWNLOADS}\\not-made-new.txt`,
              was: { id: notMade, sizeBytes: KB, modifiedAt: LONG_AGO },
              state: 'planned',
            },
          ],
        },
        made,
      );
      expect(await undoLast(world)).toEqual({ ok: true, restored: 1, left: 0, stoppedBy: null });
      expect(listing(ops)).toEqual(['made-old.txt', 'not-made-old.txt']);
    });

    it('is put back by the letters of a name that were only changed in case: the folder says which it is spelled with', async () => {
      const world = changesWorld();
      const { ops } = world;
      // The rename was never made: the file is still spelled as it was, and is found under the new letters as well.
      const unmade = ops.file(`${DOWNLOADS}\\Report.pdf`, KB, LONG_AGO);
      const made = ops.file(`${DOWNLOADS}\\notes.txt`, KB, LONG_AGO);
      recordOf(
        world,
        {
          state: 'applying',
          moves: [
            {
              from: `${DOWNLOADS}\\Report.pdf`,
              to: `${DOWNLOADS}\\report.pdf`,
              was: { id: unmade, sizeBytes: KB, modifiedAt: LONG_AGO },
              state: 'planned',
            },
            {
              from: `${DOWNLOADS}\\Notes.txt`,
              to: `${DOWNLOADS}\\notes.txt`,
              was: { id: made, sizeBytes: KB, modifiedAt: LONG_AGO },
              state: 'planned',
            },
          ],
        },
        unmade,
      );
      expect(await undoLast(world)).toEqual({ ok: true, restored: 1, left: 0, stoppedBy: null });
      expect(listing(ops)).toEqual(['Notes.txt', 'Report.pdf']);
      expect(ops.log).toEqual([`move ${DOWNLOADS}\\notes.txt > ${DOWNLOADS}\\Notes.txt`]);
    });
  });
});

// c-cor 203836 F1 (P1): asking again reaches the files that one renaming did not, and renames none of the first ones a second time.
describe('a renaming of more files than one change takes', () => {
  const toNames = (plan: { moves: { from: string; to: string }[] }): string[][] =>
    plan.moves.map((move) => [
      move.from.split('\\').at(-1) ?? '',
      move.to.split('\\').at(-1) ?? '',
    ]);

  async function apply(world: ChangesWorld, planId: string, signal = world.signal) {
    const result = await world.changes.apply(planId, 'user', signal);
    if (!result.ok) throw new Error(result.reason);
    return result;
  }

  it.each<[string, RenameRequest['steps'], string]>([
    ['lowercase', [{ op: 'case', to: 'lower' }], 'f501.txt'],
    ['a prefix', PREFIX, 'x-F501.txt'],
  ])('goes on with the rest of 501 files when %s is asked again', async (_what, steps, last) => {
    const world = changesWorld();
    for (let n = 1; n <= 501; n += 1) file(world.ops, `F${String(n).padStart(3, '0')}.txt`);
    const first = await planFor(world, steps);
    expect(first).toMatchObject({ capped: true });
    expect(first.moves).toHaveLength(500);
    await apply(world, first.id);

    const second = await planFor(world, steps);
    expect(toNames(second)).toEqual([['F501.txt', last]]);
    expect(second).toMatchObject({ capped: false, skippedCount: { done: 500 } });
    await apply(world, second.id);
    expect(listing(world.ops)).toHaveLength(501);
  });

  it('goes on numbering where the first part stopped', async () => {
    const world = changesWorld({ limits: { moves: 2 } });
    for (const name of ['a.txt', 'b.txt', 'c.txt']) file(world.ops, name);
    const numbering: RenameRequest['steps'] = [
      { op: 'number', start: 1, digits: 1, name: null, order: 'name' },
    ];
    await apply(world, (await planFor(world, numbering)).id);
    const second = await planFor(world, numbering);
    expect(toNames(second)).toEqual([['c.txt', 'c 3.txt']]);
  });

  it('goes on after a stop with the files that were not renamed', async () => {
    const world = changesWorld();
    for (const name of ['a.txt', 'b.txt']) file(world.ops, name);
    const stop = new AbortController();
    world.ops.afterMove = () => {
      stop.abort();
    };
    await apply(world, (await planFor(world)).id, stop.signal);
    world.ops.afterMove = null;
    expect(toNames(await planFor(world))).toEqual([['b.txt', 'x-b.txt']]);
  });

  // c-wire 195342 F1 (P1): the record of the first part is pushed out by the twenty that are kept, and the renaming still goes on after it.
  it('goes on to the last file though it takes more parts than the record keeps', async () => {
    const world = changesWorld({ limits: { moves: 1 } });
    for (let n = 1; n <= 22; n += 1) file(world.ops, `f${String(n).padStart(2, '0')}.txt`);
    const zero: RenameRequest['steps'] = [{ op: 'prefix', text: '0-' }];
    for (let part = 1; part <= 21; part += 1) {
      await apply(world, (await planFor(world, zero)).id);
      world.clock.now += 1000;
    }
    const last = await planFor(world, zero);
    expect(toNames(last)).toEqual([['f22.txt', '0-f22.txt']]);
    expect(last).toMatchObject({ capped: false, skippedCount: { done: 21 } });
  });

  // c-adv 193933: a new file under a name that an earlier part gave is not the file that was renamed.
  it('renames a new file that has a name that an earlier part gave', async () => {
    const world = changesWorld({ limits: { moves: 1 } });
    for (const name of ['a.txt', 'b.txt']) file(world.ops, name);
    await apply(world, (await planFor(world)).id);
    world.ops.remove(`${DOWNLOADS}\\x-a.txt`);
    file(world.ops, 'x-a.txt');
    const second = await planFor(world);
    expect(second).toMatchObject({ capped: true });
    await apply(world, second.id);
    expect(toNames(await planFor(world))).toEqual([['x-a.txt', 'x-x-a.txt']]);
  });

  // c-adv 193933 F6 (P1): the numbering goes on after the files that were renamed, not after those that were only planned.
  const NUMBERING: RenameRequest['steps'] = [
    { op: 'number', start: 1, digits: 1, name: null, order: 'name' },
  ];

  it('numbers on after the last file that a stopped numbering renamed', async () => {
    const world = changesWorld();
    for (const name of ['a.txt', 'b.txt']) file(world.ops, name);
    const stop = new AbortController();
    world.ops.afterMove = () => {
      stop.abort();
    };
    await apply(world, (await planFor(world, NUMBERING)).id, stop.signal);
    world.ops.afterMove = null;
    expect(toNames(await planFor(world, NUMBERING))).toEqual([['b.txt', 'b 2.txt']]);
  });

  it.each<[string, RenameRequest['steps'], RenameRequest['selection']]>([
    ['the files keep their place in the selection', NUMBERING, EVERY_FILE],
    // c-cor 205911 F2: the renamed files leave a selection by name.
    [
      'the renamed files leave the selection',
      [{ op: 'number', start: 1, digits: 1, name: 'Doc', order: 'name' }],
      { ...EVERY_FILE, words: ['invoice'] },
    ],
  ])(
    'numbers on after a renaming that was cut off, with the files that it did rename, when %s',
    async (_what, steps, selection) => {
      const world = changesWorld();
      for (const name of ['invoice a.txt', 'invoice b.txt']) file(world.ops, name);
      await apply(world, (await planFor(world, steps, selection)).id);
      // The record as it is when the power is lost between the two moves: both only planned, and the second not made.
      const record = structuredClone(world.storage.state.file);
      const [cut] = record.batches;
      if (cut?.asked === undefined) throw new Error('no record');
      cut.state = 'applying';
      cut.asked.more = true;
      for (const move of cut.moves) move.state = 'planned';
      world.storage.state.file = record;
      const [, second] = cut.moves;
      if (second === undefined) throw new Error('no second move');
      await world.ops.move(second.to, second.from);
      expect(toNames(await planFor(world, steps, selection))).toEqual([
        ['invoice b.txt', second.to.split('\\').at(-1)],
      ]);
    },
  );

  // c-win 214048 F1: a case-only rename that was not made is found under its new letters all the same, and counts for nothing.
  it('numbers from the start after a cut before the first move, though one rename only changes the case', async () => {
    const world = changesWorld();
    for (const name of ['doc 1.txt', 'invoice.txt']) file(world.ops, name);
    const steps: RenameRequest['steps'] = [
      { op: 'number', start: 1, digits: 1, name: 'Doc', order: 'name' },
    ];
    await apply(world, (await planFor(world, steps)).id);
    const record = structuredClone(world.storage.state.file);
    const [cut] = record.batches;
    if (cut?.asked === undefined) throw new Error('no record');
    cut.state = 'applying';
    cut.asked.more = true;
    for (const move of cut.moves) {
      move.state = 'planned';
      await world.ops.move(move.to, move.from);
    }
    world.storage.state.file = record;
    expect(toNames(await planFor(world, steps))).toEqual([
      ['doc 1.txt', 'Doc 1.txt'],
      ['invoice.txt', 'Doc 2.txt'],
    ]);
  });

  it('spends no look on a file that was renamed already', async () => {
    const world = changesWorld({ limits: { looked: 1 } });
    for (const name of ['a.txt', 'b.txt']) file(world.ops, name);
    // The renamed file sorts before the other one.
    const zero: RenameRequest['steps'] = [{ op: 'prefix', text: '0-' }];
    const first = await planFor(world, zero);
    expect(toNames(first)).toEqual([['a.txt', '0-a.txt']]);
    await apply(world, first.id);
    expect(toNames(await planFor(world, zero))).toEqual([['b.txt', '0-b.txt']]);
  });

  it('goes on after the record is read again, and knows a renamed file that was renamed once more', async () => {
    const world = changesWorld({ limits: { moves: 2 } });
    for (const name of ['a.txt', 'b.txt', 'c.txt']) file(world.ops, name);
    await apply(world, (await planFor(world)).id);
    world.storage.state.file = parseJournalFile(
      JSON.parse(JSON.stringify(world.storage.state.file)),
    );
    await world.ops.move(`${DOWNLOADS}\\x-a.txt`, `${DOWNLOADS}\\x-a final.txt`);
    expect(toNames(await planFor(world))).toEqual([['c.txt', 'x-c.txt']]);
    // Another request is one of its own.
    expect((await planFor(world, [{ op: 'prefix', text: 'y-' }])).moves).toHaveLength(2);
  });

  it('starts afresh once one renaming did all that was left, and once a part was taken back', async () => {
    const world = changesWorld({ limits: { moves: 2 } });
    for (const name of ['a.txt', 'b.txt', 'c.txt']) file(world.ops, name);
    await apply(world, (await planFor(world)).id);
    await undoLast(world);
    expect(toNames(await planFor(world))).toEqual([
      ['a.txt', 'x-a.txt'],
      ['b.txt', 'x-b.txt'],
    ]);
    await apply(world, (await planFor(world)).id);
    world.clock.now += 1000;
    await apply(world, (await planFor(world)).id);
    // All of it is done: asking again is asking for the change to be made once more.
    expect(toNames(await planFor(world))).toEqual([
      ['x-a.txt', 'x-x-a.txt'],
      ['x-b.txt', 'x-x-b.txt'],
    ]);
  });
});
