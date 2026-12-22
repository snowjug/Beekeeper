import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { EVERY_FILE } from '@shared/hive/tools/fileRename';
import type { StatusCard } from '@shared/cards';
import { SettingsSchema } from '@shared/settings';
import { createHiveTools, EXPIRE_EVERY_MS } from '@main/hive/tools/compose';
import { undoneCard } from '@main/hive/tools/files/changes/present';
import { runContext } from '../../../../commands/helpers';
import {
  createUndoJournal,
  emptyJournal,
  KEEP_MS,
  MAX_BATCHES,
  parseJournalFile,
} from '@main/hive/tools/files/changes/journal';
import type { JournalFile, RecordedMove, UndoBatch } from '@main/hive/tools/files/changes/types';
import { JsonStore } from '@main/services/jsonStore';
import {
  changesDeps,
  changesWorld,
  DAY,
  DOCUMENTS,
  DOWNLOADS,
  KB,
  NOW,
  OWN_DATA,
  PICTURES,
  type ChangesWorld,
} from '../../support/changesHarness';
import { FakeOps } from '../../support/fakeOps';
import { fakeSearchPort } from '../../support/fakeSearchPort';
import { memoryStorage } from '../../support/memoryJournal';
import { Relinked } from '../../support/relinkedOps';

async function sort(world: ChangesWorld) {
  const planned = await world.changes.plan(
    { folder: 'downloads', strategy: 'kind' },
    'user',
    world.signal,
  );
  if (!planned.ok) throw new Error(`no plan: ${planned.reason}`);
  const applied = await world.changes.apply(planned.plan.id, 'user', world.signal);
  if (!applied.ok) throw new Error(`no apply: ${applied.reason}`);
  return applied;
}

/** Takes back the last change: the one that a question would have been asked about, by its identity. */
const undoLast = (world: ChangesWorld) =>
  world.changes.undo(world.changes.lastChange()?.id ?? 'no change', world.signal);

/** A record as the disk had it when the PC lost power: what was written, which the disk may be ahead of or behind. */
function written(moves: RecordedMove[], over: Partial<UndoBatch> = {}): UndoBatch {
  return {
    id: 'cut-off',
    at: NOW,
    kind: 'organize',
    root: DOWNLOADS,
    rootReal: DOWNLOADS,
    madeFolders: [],
    moves,
    state: 'done',
    ...over,
  };
}

/** The identity of the sorted folder that a record says it made, as the engine writes it. */
const documentsOf = (world: ChangesWorld): Record<string, string> => ({
  [`${DOWNLOADS}\\Documents`]: world.ops.idOf(`${DOWNLOADS}\\Documents`) ?? '',
});

const moveOf = (
  id: string,
  from: string,
  to: string,
  state: RecordedMove['state'] = 'moved',
): RecordedMove => ({ from, to, was: { id, sizeBytes: KB, modifiedAt: NOW - DAY }, state });

/** The moves of a change that has something to take back. */
const oneMove = (): RecordedMove[] => [
  moveOf('x', `${DOWNLOADS}\\a.pdf`, `${DOWNLOADS}\\Documents\\a.pdf`),
];

describe('the change that undo is for', () => {
  it('is the last change that moved a file, and not one that the disk refused file by file', async () => {
    const world = changesWorld();
    world.ops.file(`${DOWNLOADS}\\old.pdf`, KB, NOW - DAY);
    await sort(world);
    const first = world.changes.lastChange();
    expect(first).toMatchObject({ files: 1 });
    world.clock.now += 1000;
    world.ops.file(`${DOWNLOADS}\\busy.pdf`, KB, NOW - DAY);
    world.ops.held.add(world.ops.key(`${DOWNLOADS}\\busy.pdf`));
    expect(await sort(world)).toMatchObject({ moved: 0, failed: 1 });
    // The change that moved nothing is no change to take back, and it does not stand in front of the one before it.
    expect(world.changes.lastChange()).toEqual(first);
    expect(await undoLast(world)).toMatchObject({ ok: true, restored: 1, left: 0 });
    expect(world.ops.has(`${DOWNLOADS}\\old.pdf`)).toBe(true);
    expect(world.changes.lastChange()).toBeNull();
  });

  it('is not a change that was recorded with no move at all', async () => {
    const world = changesWorld();
    world.ops.file(`${DOWNLOADS}\\old.pdf`, KB, NOW - DAY);
    await sort(world);
    const first = world.changes.lastChange();
    world.clock.now += 1000;
    const second = world.ops.file(`${DOWNLOADS}\\new.pdf`, KB, NOW - DAY);
    const planned = await world.changes.plan(
      { folder: 'downloads', strategy: 'kind' },
      'user',
      world.signal,
    );
    if (!planned.ok) throw new Error('no plan');
    // The file changed after the preview: it is left out of what is written down.
    world.ops.edit(`${DOWNLOADS}\\new.pdf`, 5 * KB, NOW);
    expect(await world.changes.apply(planned.plan.id, 'user', world.signal)).toMatchObject({
      ok: true,
      moved: 0,
    });
    expect(world.ops.pathOf(second)).toBe(`${DOWNLOADS}\\new.pdf`);
    expect(world.changes.lastChange()).toEqual(first);
  });
});

describe('how long the record of a change is kept', () => {
  it('offers no change that is older than thirty days, whatever has been done since', async () => {
    const world = changesWorld();
    world.ops.file(`${DOWNLOADS}\\old.pdf`, KB, NOW - DAY);
    await sort(world);
    world.clock.now = NOW + 29 * DAY;
    expect(world.changes.lastChange()).toMatchObject({ files: 1 });
    world.clock.now = NOW + 31 * DAY;
    expect(world.changes.lastChange()).toBeNull();
    expect(await undoLast(world)).toEqual({ ok: false, reason: 'nothing' });
    expect(world.ops.has(`${DOWNLOADS}\\Documents\\old.pdf`)).toBe(true);
  });

  it('keeps a change that is thirty days old to the millisecond, and not one that is a millisecond older', async () => {
    const world = changesWorld();
    world.ops.file(`${DOWNLOADS}\\old.pdf`, KB, NOW - DAY);
    await sort(world);
    world.clock.now = NOW + KEEP_MS;
    expect(world.changes.lastChange()).not.toBeNull();
    await world.journal.expire();
    expect(world.storage.state.file.batches).toHaveLength(1);
    world.clock.now = NOW + KEEP_MS + 1;
    expect(world.changes.lastChange()).toBeNull();
    await world.journal.expire();
    expect(world.storage.state.file.batches).toEqual([]);
  });

  it('takes the record off the disk when nothing has been changed since, and writes only when there is something to take', async () => {
    const world = changesWorld();
    world.ops.file(`${DOWNLOADS}\\private-report.pdf`, KB, NOW - DAY);
    await sort(world);
    const flushes = world.storage.state.flushes;
    expect(await world.journal.expire()).toBe(true);
    expect(world.storage.state.flushes).toBe(flushes);
    world.clock.now += 31 * DAY;
    expect(await world.journal.expire()).toBe(true);
    expect(world.storage.state.file.batches).toEqual([]);
    expect(JSON.stringify(world.storage.state.file)).not.toContain('private-report');
    expect(world.storage.state.flushes).toBe(flushes + 1);
    expect(await world.journal.expire()).toBe(true);
    expect(world.storage.state.flushes).toBe(flushes + 1);
  });

  it('says that it could not take the record off the disk, tries again the next time, and does not throw', async () => {
    const world = changesWorld();
    world.ops.file(`${DOWNLOADS}\\old.pdf`, KB, NOW - DAY);
    await sort(world);
    world.clock.now += 31 * DAY;
    world.storage.state.failFlush = true;
    expect(await world.journal.expire()).toBe(false);
    // What was forgotten in memory is not on the disk yet: it is written the next time, though there is nothing more to forget.
    world.storage.state.failFlush = false;
    const flushes = world.storage.state.flushes;
    expect(await world.journal.expire()).toBe(true);
    expect(world.storage.state.flushes).toBe(flushes + 1);
    // A record that cannot be given to the store is not a reason to throw.
    world.storage.state.file.batches.push(written(oneMove(), { id: 'old', at: NOW }));
    world.storage.state.throwOnUpdate = true;
    expect(await world.journal.expire()).toBe(false);
  });

  it('does not let tries that moved nothing use up the places of the changes that were made', async () => {
    const world = changesWorld();
    world.ops.file(`${DOWNLOADS}\\a.pdf`, KB, NOW - DAY);
    await sort(world);
    const last = world.changes.lastChange();
    world.ops.file(`${DOWNLOADS}\\busy.png`, KB, NOW - DAY);
    world.ops.held.add(world.ops.key(`${DOWNLOADS}\\busy.png`));
    for (let attempt = 0; attempt < MAX_BATCHES + 2; attempt += 1) {
      world.clock.now += 1000;
      expect(await sort(world)).toMatchObject({ moved: 0, failed: 1 });
    }
    expect(world.changes.lastChange()).toEqual(last);
    // The tries are kept, counted apart (what they say of their folders), and do not push the change that was made out.
    expect(world.storage.state.file.batches).toHaveLength(1 + MAX_BATCHES);
    expect(world.storage.state.file.batches[0]?.id).toBe(last?.id);
  });

  it('keeps the twenty changes that were made when one more try moves nothing: a try takes no place before it is known to have moved something', async () => {
    const world = changesWorld();
    for (let n = 0; n < MAX_BATCHES; n += 1) {
      world.ops.file(`${DOWNLOADS}\\old-${String(n)}.pdf`, KB, NOW - DAY);
      expect(await sort(world)).toMatchObject({ moved: 1 });
      world.clock.now += 1000;
    }
    const made = world.storage.state.file.batches.map((batch) => batch.id);
    world.ops.file(`${DOWNLOADS}\\busy.png`, KB, NOW - DAY);
    world.ops.held.add(world.ops.key(`${DOWNLOADS}\\busy.png`));
    expect(await sort(world)).toMatchObject({ moved: 0, failed: 1 });
    const kept = world.storage.state.file.batches.map((batch) => batch.id);
    expect(kept).toEqual(expect.arrayContaining(made));
    // A change that does move something takes the place of the oldest, and no more than that.
    world.ops.held.clear();
    world.clock.now += 1000;
    expect(await sort(world)).toMatchObject({ moved: 1 });
    const after = world.storage.state.file.batches.map((batch) => batch.id);
    expect(after).not.toContain(made[0]);
    expect(after).toEqual(expect.arrayContaining(made.slice(1)));
  });

  it('keeps the record of a change that is under way, over the twenty that it keeps, while the files are moved', async () => {
    const world = changesWorld();
    for (let n = 0; n < MAX_BATCHES; n += 1) {
      world.ops.file(`${DOWNLOADS}\\old-${String(n)}.pdf`, KB, NOW - DAY);
      await sort(world);
      world.clock.now += 1000;
    }
    const made = world.storage.state.file.batches.map((batch) => batch.id);
    let during: string[] = [];
    world.ops.onCall = (call) => {
      if (call === 'move') during = world.storage.state.file.batches.map((batch) => batch.id);
    };
    world.ops.file(`${DOWNLOADS}\\one-more.pdf`, KB, NOW - DAY);
    await sort(world);
    expect(during).toHaveLength(MAX_BATCHES + 1);
    expect(during).toEqual(expect.arrayContaining(made));
  });

  it('holds on the disk, as the privacy text says, twenty changes that have something to put back and twenty apart that have nothing left, with the names of their files', async () => {
    const world = changesWorld();
    for (let n = 0; n < MAX_BATCHES + 1; n += 1) {
      world.ops.file(`${DOWNLOADS}\\done-${String(n)}.pdf`, KB, NOW - DAY);
      expect(await sort(world)).toMatchObject({ moved: 1 });
      world.clock.now += 1000;
    }
    world.ops.file(`${DOWNLOADS}\\busy.png`, KB, NOW - DAY);
    world.ops.held.add(world.ops.key(`${DOWNLOADS}\\busy.png`));
    for (let attempt = 0; attempt < MAX_BATCHES + 1; attempt += 1) {
      expect(await sort(world)).toMatchObject({ moved: 0, failed: 1 });
      world.clock.now += 1000;
    }
    const states = () =>
      world.storage.state.file.batches.map((batch) => batch.moves.map((move) => move.state).join());
    expect(states()).toHaveLength(2 * MAX_BATCHES);
    expect(states().filter((state) => state === 'moved')).toHaveLength(MAX_BATCHES);
    expect(states().filter((state) => state === 'failed')).toHaveLength(MAX_BATCHES);
    expect(world.storage.state.file.batches.at(-1)?.moves[0]?.from).toBe(`${DOWNLOADS}\\busy.png`);
  });

  it('keeps the last twenty changes at most when it clears away the old ones', async () => {
    const world = changesWorld();
    const stored = Array.from({ length: MAX_BATCHES + 5 }, (_, index) =>
      written(oneMove(), { id: `b${String(index)}`, at: NOW - index * 1000 }),
    );
    world.storage.state.file = { version: 1, batches: stored };
    expect(await world.journal.expire()).toBe(true);
    expect(world.storage.state.file.batches).toHaveLength(MAX_BATCHES);
    expect(world.storage.state.file.batches[0]?.id).toBe('b5');
    expect(world.storage.state.file.batches.at(-1)?.id).toBe(`b${String(MAX_BATCHES + 4)}`);
  });
});

describe('a change that cannot be undone', () => {
  it('is said to be one when the private session ended while its files were moved, and a change that can be undone is said to be one', async () => {
    const world = changesWorld();
    world.ops.file(`${DOWNLOADS}\\a.pdf`, KB, NOW - DAY);
    expect(await sort(world)).toMatchObject({ moved: 1, undoable: true });
    const first = world.changes.lastChange();
    world.clock.now += 1000;
    world.privateSession.on = true;
    world.ops.file(`${DOWNLOADS}\\b.png`, KB, NOW - DAY);
    world.ops.onCall = (call) => {
      if (call !== 'move') return;
      world.ops.onCall = null;
      world.privateSession.on = false;
      world.journal.endPrivateSession();
    };
    expect(await sort(world)).toMatchObject({ moved: 1, undoable: false });
    // Nothing was kept of it: what is offered to be put back is still the change before it.
    expect(world.changes.lastChange()).toEqual(first);
  });

  it('is one that can be undone in a private session that goes on', async () => {
    const world = changesWorld();
    world.privateSession.on = true;
    world.ops.file(`${DOWNLOADS}\\a.pdf`, KB, NOW - DAY);
    expect(await sort(world)).toMatchObject({ moved: 1, undoable: true });
    expect(world.changes.lastChange()).toMatchObject({ files: 1 });
  });
});

describe('a record that is behind the disk', () => {
  it('knows a file that was put back before the undo was cut off, so that the rest of the batch can be put back and the batch is done', async () => {
    const world = changesWorld();
    const back = world.ops.file(`${DOWNLOADS}\\a.pdf`, KB, NOW - DAY);
    const sorted = world.ops.file(`${DOWNLOADS}\\Documents\\b.pdf`, KB, NOW - DAY);
    await world.journal.begin(
      written(
        [
          moveOf(back, `${DOWNLOADS}\\a.pdf`, `${DOWNLOADS}\\Documents\\a.pdf`),
          moveOf(sorted, `${DOWNLOADS}\\b.pdf`, `${DOWNLOADS}\\Documents\\b.pdf`),
        ],
        { madeFolders: [`${DOWNLOADS}\\Documents`], folderIds: documentsOf(world) },
      ),
    );
    expect(await undoLast(world)).toEqual({ ok: true, restored: 1, left: 0, stoppedBy: null });
    expect(world.ops.pathOf(back)).toBe(`${DOWNLOADS}\\a.pdf`);
    expect(world.ops.pathOf(sorted)).toBe(`${DOWNLOADS}\\b.pdf`);
    expect(world.ops.has(`${DOWNLOADS}\\Documents`)).toBe(false);
    expect(world.changes.lastChange()).toBeNull();
  });

  it('lets go of a move that was written down and never made, when its folder was never made either', async () => {
    const world = changesWorld();
    const stayed = world.ops.file(`${DOWNLOADS}\\a.png`, KB, NOW - DAY);
    const done = world.ops.file(`${DOWNLOADS}\\Documents\\b.pdf`, KB, NOW - DAY);
    await world.journal.begin(
      written(
        [
          moveOf(done, `${DOWNLOADS}\\b.pdf`, `${DOWNLOADS}\\Documents\\b.pdf`),
          moveOf(stayed, `${DOWNLOADS}\\a.png`, `${DOWNLOADS}\\Images\\a.png`, 'planned'),
        ],
        { madeFolders: [`${DOWNLOADS}\\Documents`] },
      ),
    );
    expect(await undoLast(world)).toEqual({ ok: true, restored: 1, left: 0, stoppedBy: null });
    expect(world.ops.pathOf(stayed)).toBe(`${DOWNLOADS}\\a.png`);
    expect(world.changes.lastChange()).toBeNull();
  });

  it('is done with after a sorting that was stopped between two folders, and the undo of it', async () => {
    const world = changesWorld();
    const doc = world.ops.file(`${DOWNLOADS}\\a.pdf`, KB, NOW - DAY);
    const image = world.ops.file(`${DOWNLOADS}\\b.png`, KB, NOW - DAY);
    const archive = world.ops.file(`${DOWNLOADS}\\c.zip`, KB, NOW - DAY);
    let moves = 0;
    world.ops.afterMove = () => {
      moves += 1;
      if (moves === 2) world.hold.reason = 'read-only';
    };
    expect(await sort(world)).toMatchObject({ moved: 2, stoppedBy: 'hold' });
    world.hold.reason = null;
    expect(world.ops.pathOf(archive)).toBe(`${DOWNLOADS}\\c.zip`);
    expect(await undoLast(world)).toMatchObject({ ok: true, restored: 2, left: 0 });
    expect(world.ops.pathOf(doc)).toBe(`${DOWNLOADS}\\a.pdf`);
    expect(world.ops.pathOf(image)).toBe(`${DOWNLOADS}\\b.png`);
    expect(world.changes.lastChange()).toBeNull();
  });

  it('lets go of a file that is not there any more, and the change before it can be taken back next', async () => {
    const world = changesWorld();
    world.ops.file(`${DOWNLOADS}\\first.pdf`, KB, NOW - DAY);
    await sort(world);
    const first = world.changes.lastChange();
    world.clock.now += 1000;
    world.ops.file(`${DOWNLOADS}\\second.pdf`, KB, NOW - DAY);
    world.ops.file(`${DOWNLOADS}\\third.png`, KB, NOW - DAY);
    await sort(world);
    // The user deleted a file that was sorted, and then asks for the sorting to be undone.
    world.ops.remove(`${DOWNLOADS}\\Documents\\second.pdf`);
    expect(await undoLast(world)).toMatchObject({ ok: true, restored: 1, left: 1 });
    expect(world.changes.lastChange()).toEqual(first);
  });

  it('does not put back a file that was replaced by another of the same name, and lets go of it', async () => {
    const world = changesWorld();
    world.ops.file(`${DOWNLOADS}\\a.pdf`, KB, NOW - DAY);
    await sort(world);
    world.ops.remove(`${DOWNLOADS}\\Documents\\a.pdf`);
    const other = world.ops.file(`${DOWNLOADS}\\Documents\\a.pdf`, KB, NOW - DAY);
    expect(await undoLast(world)).toMatchObject({ ok: true, restored: 0, left: 1 });
    expect(world.ops.pathOf(other)).toBe(`${DOWNLOADS}\\Documents\\a.pdf`);
    expect(world.changes.lastChange()).toBeNull();
  });

  it.each([
    ['grew', 2 * KB, NOW - DAY],
    ['was saved again', KB, NOW],
  ])(
    'leaves a file that %s since it was moved where it is, as the question said, and lets go of it',
    async (_what, size, modifiedAt) => {
      const world = changesWorld();
      const ids = [
        world.ops.file(`${DOWNLOADS}\\a.pdf`, KB, NOW - DAY),
        world.ops.file(`${DOWNLOADS}\\b.png`, KB, NOW - DAY),
      ];
      await sort(world);
      world.ops.edit(`${DOWNLOADS}\\Documents\\a.pdf`, size, modifiedAt);
      const asked: string[] = [];
      world.ops.onCall = (call, path) => {
        if (call === 'move') asked.push(path);
      };
      expect(await undoLast(world)).toMatchObject({ ok: true, restored: 1, left: 1 });
      expect(asked).toEqual([`${DOWNLOADS}\\Images\\b.png`]);
      expect(world.ops.pathOf(ids[0] ?? '')).toBe(`${DOWNLOADS}\\Documents\\a.pdf`);
      expect(world.ops.pathOf(ids[1] ?? '')).toBe(`${DOWNLOADS}\\b.png`);
      expect(world.changes.lastChange()).toBeNull();
    },
  );

  it('keeps a file whose old place is taken, to be put back when the place is free', async () => {
    const world = changesWorld();
    const id = world.ops.file(`${DOWNLOADS}\\a.pdf`, KB, NOW - DAY);
    await sort(world);
    world.ops.file(`${DOWNLOADS}\\a.pdf`, 9 * KB, NOW);
    expect(await undoLast(world)).toMatchObject({ ok: true, restored: 0, left: 1 });
    expect(world.changes.lastChange()).toMatchObject({ files: 1 });
    world.ops.remove(`${DOWNLOADS}\\a.pdf`);
    expect(await undoLast(world)).toMatchObject({ ok: true, restored: 1, left: 0 });
    expect(world.ops.pathOf(id)).toBe(`${DOWNLOADS}\\a.pdf`);
    expect(world.changes.lastChange()).toBeNull();
  });

  it('knows a file that was only given letters of another case and was put back before the undo was cut off', async () => {
    const world = changesWorld();
    const id = world.ops.file(`${DOWNLOADS}\\Report.PDF`, KB, NOW - DAY);
    await world.journal.begin(
      written([moveOf(id, `${DOWNLOADS}\\Report.PDF`, `${DOWNLOADS}\\report.pdf`)], {
        kind: 'rename',
      }),
    );
    const before = world.ops.log.length;
    expect(await undoLast(world)).toEqual({ ok: true, restored: 0, left: 0, stoppedBy: null });
    expect(world.ops.log).toHaveLength(before);
    expect(world.changes.lastChange()).toBeNull();
  });

  it('does not look for a file under a name that Windows would take for a device', async () => {
    const world = changesWorld();
    const id = world.ops.file(`${DOWNLOADS}\\a.pdf`, KB, NOW - DAY);
    const asked: string[] = [];
    world.ops.onCall = (call, path) => {
      if (call === 'facts') asked.push(path);
    };
    await world.journal.begin(
      written([moveOf(id, `${DOWNLOADS}\\CON`, `${DOWNLOADS}\\Documents\\a.pdf`)]),
    );
    expect(await undoLast(world)).toMatchObject({ ok: true, restored: 0 });
    expect(asked).not.toContain(`${DOWNLOADS}\\CON`);
  });

  it('counts a move that was written down, whose file is nowhere, as one that stayed, and lets go of it', async () => {
    const world = changesWorld();
    const there = world.ops.file(`${DOWNLOADS}\\Documents\\b.pdf`, KB, NOW - DAY);
    await world.journal.begin(
      written([
        moveOf(there, `${DOWNLOADS}\\b.pdf`, `${DOWNLOADS}\\Documents\\b.pdf`),
        moveOf('nowhere', `${DOWNLOADS}\\a.pdf`, `${DOWNLOADS}\\Documents\\a.pdf`, 'planned'),
      ]),
    );
    // It may have been made and the file taken away since: that the files are where they were is not said.
    expect(await undoLast(world)).toEqual({ ok: true, restored: 1, left: 1, stoppedBy: null });
    expect(world.changes.lastChange()).toBeNull();
  });

  it('counts a move that was written down, whose file was edited where it was put, as one that stayed', async () => {
    const world = changesWorld();
    const id = world.ops.file(`${DOWNLOADS}\\Documents\\a.pdf`, 5 * KB, NOW);
    await world.journal.begin(
      written([moveOf(id, `${DOWNLOADS}\\a.pdf`, `${DOWNLOADS}\\Documents\\a.pdf`, 'planned')]),
    );
    expect(await undoLast(world)).toEqual({ ok: true, restored: 0, left: 1, stoppedBy: null });
    expect(world.ops.pathOf(id)).toBe(`${DOWNLOADS}\\Documents\\a.pdf`);
    expect(world.changes.lastChange()).toBeNull();
  });

  it('knows a file that was put back and edited, though the folder that it was sorted into is gone', async () => {
    const world = changesWorld();
    const id = world.ops.file(`${DOWNLOADS}\\a.pdf`, 5 * KB, NOW);
    await world.journal.begin(
      written([moveOf(id, `${DOWNLOADS}\\a.pdf`, `${DOWNLOADS}\\Documents\\a.pdf`)]),
    );
    expect(await undoLast(world)).toEqual({ ok: true, restored: 0, left: 0, stoppedBy: null });
    expect(world.changes.lastChange()).toBeNull();
  });

  it('lets go of nothing when what is there cannot be read for a moment, and puts the file back when it can', async () => {
    const world = changesWorld();
    const id = world.ops.file(`${DOWNLOADS}\\a.pdf`, KB, NOW - DAY);
    await sort(world);
    world.ops.unknown.add(world.ops.key(`${DOWNLOADS}\\Documents\\a.pdf`));
    expect(await undoLast(world)).toMatchObject({ ok: true, restored: 0, left: 1 });
    expect(world.changes.lastChange()).toMatchObject({ files: 1 });
    world.ops.unknown.clear();
    expect(await undoLast(world)).toMatchObject({ ok: true, restored: 1, left: 0 });
    expect(world.ops.pathOf(id)).toBe(`${DOWNLOADS}\\a.pdf`);
    expect(world.changes.lastChange()).toBeNull();
  });

  it('lets go of nothing when the old place cannot be read for a moment, and knows the file there when it can', async () => {
    const world = changesWorld();
    const id = world.ops.file(`${DOWNLOADS}\\a.pdf`, KB, NOW - DAY);
    world.ops.folder(`${DOWNLOADS}\\Documents`);
    await world.journal.begin(
      written([moveOf(id, `${DOWNLOADS}\\a.pdf`, `${DOWNLOADS}\\Documents\\a.pdf`)]),
    );
    world.ops.unknown.add(world.ops.key(`${DOWNLOADS}\\a.pdf`));
    expect(await undoLast(world)).toMatchObject({ ok: true, restored: 0, left: 1 });
    expect(world.changes.lastChange()).not.toBeNull();
    world.ops.unknown.clear();
    expect(await undoLast(world)).toEqual({ ok: true, restored: 0, left: 0, stoppedBy: null });
    expect(world.changes.lastChange()).toBeNull();
  });

  it('keeps a renaming that only changed letters when the folder cannot be listed for a moment, and puts the letters back when it can', async () => {
    const world = changesWorld();
    const id = world.ops.file(`${DOWNLOADS}\\Report.PDF`, KB, NOW - DAY);
    const planned = await world.changes.planRename(
      { folder: 'downloads', selection: EVERY_FILE, steps: [{ op: 'case', to: 'lower' }] },
      'user',
      world.signal,
    );
    if (!planned.ok) throw new Error(`no plan: ${planned.reason}`);
    await world.changes.apply(planned.plan.id, 'user', world.signal);
    world.ops.unreadable.add(world.ops.key(DOWNLOADS));
    expect(await undoLast(world)).toMatchObject({ ok: true, restored: 0, left: 1 });
    world.ops.unreadable.clear();
    expect(world.ops.pathOf(id)).toBe(`${DOWNLOADS}\\report.pdf`);
    expect(await undoLast(world)).toMatchObject({ ok: true, restored: 1 });
    expect(world.ops.pathOf(id)).toBe(`${DOWNLOADS}\\Report.PDF`);
  });

  it('writes in the record what came of each move: put back or found put back, or never made', async () => {
    const world = changesWorld();
    const back = world.ops.file(`${DOWNLOADS}\\a.pdf`, KB, NOW - DAY);
    const never = world.ops.file(`${DOWNLOADS}\\b.png`, KB, NOW - DAY);
    const sorted = world.ops.file(`${DOWNLOADS}\\Documents\\c.pdf`, KB, NOW - DAY);
    await world.journal.begin(
      written([
        moveOf(back, `${DOWNLOADS}\\a.pdf`, `${DOWNLOADS}\\Documents\\a.pdf`),
        moveOf(never, `${DOWNLOADS}\\b.png`, `${DOWNLOADS}\\Images\\b.png`, 'planned'),
        moveOf(sorted, `${DOWNLOADS}\\c.pdf`, `${DOWNLOADS}\\Documents\\c.pdf`),
      ]),
    );
    await undoLast(world);
    const states = world.storage.state.file.batches[0]?.moves.map(
      (move) => `${move.from.split('\\').at(-1) ?? ''}:${move.state}`,
    );
    expect(states).toEqual(['a.pdf:undone', 'b.png:skipped', 'c.pdf:undone']);
  });

  it('knows a file that is at its old place already, though it was edited since', async () => {
    const world = changesWorld();
    const id = world.ops.file(`${DOWNLOADS}\\a.pdf`, 5 * KB, NOW);
    world.ops.folder(`${DOWNLOADS}\\Documents`);
    await world.journal.begin(
      written([moveOf(id, `${DOWNLOADS}\\a.pdf`, `${DOWNLOADS}\\Documents\\a.pdf`)]),
    );
    expect(await undoLast(world)).toEqual({ ok: true, restored: 0, left: 0, stoppedBy: null });
    expect(world.changes.lastChange()).toBeNull();
  });

  it('does not take another file at the old place for the one that was moved, and lets go of the one that is nowhere', async () => {
    const world = changesWorld();
    world.ops.folder(`${DOWNLOADS}\\Documents`);
    const other = world.ops.file(`${DOWNLOADS}\\a.pdf`, 3 * KB, NOW);
    await world.journal.begin(
      written([moveOf('lost', `${DOWNLOADS}\\a.pdf`, `${DOWNLOADS}\\Documents\\a.pdf`)]),
    );
    expect(await undoLast(world)).toEqual({ ok: true, restored: 0, left: 1, stoppedBy: null });
    expect(world.ops.pathOf(other)).toBe(`${DOWNLOADS}\\a.pdf`);
    expect(world.changes.lastChange()).toBeNull();
  });

  it('lets go of a file that was given other letters and was renamed again since, and says that it stayed', async () => {
    const world = changesWorld();
    const id = world.ops.file(`${DOWNLOADS}\\REPORT.pdf`, KB, NOW - DAY);
    await world.journal.begin(
      written([moveOf(id, `${DOWNLOADS}\\Report.PDF`, `${DOWNLOADS}\\report.pdf`)], {
        kind: 'rename',
      }),
    );
    expect(await undoLast(world)).toEqual({ ok: true, restored: 0, left: 1, stoppedBy: null });
    expect(world.changes.lastChange()).toBeNull();
  });

  it('keeps a move whose folder is not what it was, for when it is, and says that the file stayed', async () => {
    const ops = new Relinked();
    const world = changesWorld({ ops });
    ops.file(`${DOWNLOADS}\\a.pdf`, KB, NOW - DAY);
    await sort(world);
    ops.junction(`${DOWNLOADS}\\Documents`, `${OWN_DATA}\\Documents`);
    expect(await undoLast(world)).toMatchObject({ ok: true, restored: 0, left: 1 });
    expect(world.changes.lastChange()).toMatchObject({ files: 1 });
  });

  it('does not look for a file at its old place when the sorted folder has become one that is protected', async () => {
    const world = changesWorld();
    world.ops.file(`${DOWNLOADS}\\a.pdf`, KB, NOW - DAY);
    world.ops.file(`${DOWNLOADS}\\b.png`, KB, NOW - DAY);
    await sort(world);
    const looked: string[] = [];
    world.ops.afterMove = () => {
      world.ops.afterMove = null;
      world.protectedList.push(DOWNLOADS);
      world.ops.onCall = (call, path) => {
        if (call === 'facts') looked.push(path);
      };
    };
    // The last file of the record goes back first; then the folder is protected, and the file before it is neither looked for nor moved.
    expect(await undoLast(world)).toMatchObject({ ok: true, restored: 1, left: 1 });
    expect(looked).not.toContain(`${DOWNLOADS}\\a.pdf`);
  });

  // c-wire 221905 F1 (P2): a file that stays in the record for another try is not told as one that is finished with.
  it('says of a file that could not be read that it stays for now and that "undo" again will look, apart from one that is gone', async () => {
    const world = changesWorld();
    world.ops.file(`${DOWNLOADS}\\a.pdf`, KB, NOW - DAY);
    world.ops.file(`${DOWNLOADS}\\b.pdf`, KB, NOW - DAY);
    await sort(world);
    world.ops.unknown.add(world.ops.key(`${DOWNLOADS}\\Documents\\a.pdf`));
    world.ops.remove(`${DOWNLOADS}\\Documents\\b.pdf`);
    const result = await undoLast(world);
    expect(result).toEqual({ ok: true, restored: 0, left: 2, kept: 1, stoppedBy: null });
    expect((undoneCard(runContext(), result) as StatusCard).detail).toBe(
      '1 file stayed where it is: changed since, or not there any more. 1 file stayed where it is for now: I could not read or move it, or the old place is taken. Say "undo" again to try once more.',
    );
    expect(world.changes.lastChange()).toMatchObject({ files: 1 });
    world.ops.unknown.clear();
    expect(await undoLast(world)).toEqual({ ok: true, restored: 1, left: 0, stoppedBy: null });
  });

  it('writes what was forgotten only once, when the next change writes the whole record after a write that failed', async () => {
    const world = changesWorld();
    world.ops.file(`${DOWNLOADS}\\old.pdf`, KB, NOW - DAY);
    await sort(world);
    world.clock.now += 31 * DAY;
    world.storage.state.failFlush = true;
    expect(await world.journal.expire()).toBe(false);
    world.storage.state.failFlush = false;
    world.ops.file(`${DOWNLOADS}\\new.pdf`, KB, world.clock.now - DAY);
    await sort(world);
    const flushes = world.storage.state.flushes;
    expect(await world.journal.expire()).toBe(true);
    expect(world.storage.state.flushes).toBe(flushes);
  });
});

describe('clearing away the old records while the program runs', () => {
  /** The tools of this PC as the program puts them together, over a record in memory that holds what a test puts in it, and a timer that a test fires. */
  function composed(stored: UndoBatch[] = []) {
    const held = memoryStorage();
    held.state.file = { version: 1, batches: stored };
    const clock = { now: NOW };
    const ops = new FakeOps();
    const timers: { ms: number; run: () => void; stopped: boolean }[] = [];
    let counter = 0;
    const hive = createHiveTools({
      files: fakeSearchPort({ roots: [DOCUMENTS, DOWNLOADS, PICTURES] }).port,
      settings: () => SettingsSchema.parse({ tools: { fileChanges: true } }),
      changes: changesDeps({
        ops,
        storage: held.storage,
        now: () => clock.now,
        newId: () => {
          counter += 1;
          return `id-${String(counter)}`;
        },
        every: (ms, run) => {
          const timer = { ms, run, stopped: false };
          timers.push(timer);
          return () => {
            timer.stopped = true;
          };
        },
      }),
    });
    return { held, clock, ops, timers, hive };
  }

  it('clears away what is older than it is kept as the program begins, with nothing changed', () => {
    const old = written([moveOf('x', `${DOWNLOADS}\\a.pdf`, `${DOWNLOADS}\\Documents\\a.pdf`)], {
      id: 'old',
      at: NOW - 31 * DAY,
    });
    const recent = written(oneMove(), { id: 'recent', at: NOW - DAY });
    const { held, hive } = composed([old, recent]);
    expect(held.state.file.batches.map((batch) => batch.id)).toEqual(['recent']);
    expect(held.state.flushes).toBe(1);
    expect(hive.services.changes?.lastChange()).toMatchObject({ id: 'recent', files: 1 });
  });

  it('writes nothing as the program begins when there is nothing that is old', () => {
    const { held } = composed([written(oneMove(), { id: 'recent', at: NOW - DAY })]);
    expect(held.state.flushes).toBe(0);
  });

  it('clears away what has grown old since, every few hours, whether or not a file is changed', async () => {
    const { held, clock, ops, timers, hive } = composed();
    expect(timers.map((timer) => timer.ms)).toEqual([EXPIRE_EVERY_MS]);
    const changes = hive.services.changes;
    if (changes === undefined) throw new Error('no service');
    ops.file(`${DOWNLOADS}\\private-report.pdf`, KB, NOW - DAY);
    const planned = await changes.plan(
      { folder: 'downloads', strategy: 'kind' },
      'user',
      new AbortController().signal,
    );
    if (!planned.ok) throw new Error('no plan');
    await changes.apply(planned.plan.id, 'user', new AbortController().signal);
    expect(held.state.file.batches).toHaveLength(1);
    clock.now += 29 * DAY;
    timers[0]?.run();
    expect(held.state.file.batches).toHaveLength(1);
    clock.now += 2 * DAY;
    timers[0]?.run();
    expect(held.state.file.batches).toEqual([]);
    expect(JSON.stringify(held.state.file)).not.toContain('private-report');
  });

  it('stops the timer when the program ends', () => {
    const { timers, hive } = composed();
    expect(timers[0]?.stopped).toBe(false);
    hive.dispose();
    expect(timers[0]?.stopped).toBe(true);
  });
});

describe('the record on the disk, when there is nothing to clear away', () => {
  /** The record as the program keeps it, in a file of its own in a folder that is taken away after. */
  async function onDisk(run: (store: JsonStore<JournalFile>, path: string) => Promise<void>) {
    const folder = mkdtempSync(join(tmpdir(), 'bk-journal-'));
    const path = join(folder, 'file-changes.json');
    const store = new JsonStore<JournalFile>({
      filePath: path,
      defaults: emptyJournal,
      parse: parseJournalFile,
    });
    try {
      await run(store, path);
    } finally {
      await store.flush();
      rmSync(folder, { recursive: true, force: true });
    }
  }

  it('is not made by the clearing at the start when no change was ever made', async () => {
    await onDisk(async (store, path) => {
      const update = vi.spyOn(store, 'update');
      const journal = createUndoJournal({ storage: store, isPrivate: () => false, now: () => NOW });
      expect(await journal.expire()).toBe(true);
      await store.flush();
      expect(update).not.toHaveBeenCalled();
      expect(existsSync(path)).toBe(false);
    });
  });

  it('is not given to the store again when nothing in it is old or of no use, and is when something is', async () => {
    await onDisk(async (store) => {
      const journal = createUndoJournal({ storage: store, isPrivate: () => false, now: () => NOW });
      await journal.begin(written(oneMove(), { id: 'recent', at: NOW - DAY }));
      const update = vi.spyOn(store, 'update');
      expect(await journal.expire()).toBe(true);
      expect(update).not.toHaveBeenCalled();
      const later = createUndoJournal({
        storage: store,
        isPrivate: () => false,
        now: () => NOW + 31 * DAY,
      });
      expect(await later.expire()).toBe(true);
      expect(update).toHaveBeenCalledTimes(1);
      expect(store.get().batches).toEqual([]);
    });
  });
});
