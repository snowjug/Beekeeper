import { describe, expect, it } from 'vitest';
import type { StatusCard } from '@shared/cards';
import { EVERY_FILE } from '@shared/hive/tools/fileRename';
import { appliedCard, leftWords } from '@main/hive/tools/files/changes/present';
import { runContext } from '../../../../commands/helpers';
import {
  changesWorld,
  DAY,
  DOWNLOADS,
  KB,
  NOW,
  OCTOBER,
  OWN_DATA,
  type ChangesWorld,
} from '../../support/changesHarness';
import { Relinked } from '../../support/relinkedOps';

async function planFor(world: ChangesWorld, strategy: 'kind' | 'kind-and-month' = 'kind') {
  const result = await world.changes.plan({ folder: 'downloads', strategy }, 'user', world.signal);
  if (!result.ok) throw new Error(`no plan: ${result.reason}`);
  return result.plan;
}

describe('where the files of a sorting may go: the folders that are in the sorted folder, and never one that Guardian protects', () => {
  it('plans no move into a folder of the sorted folder that Guardian protects, whether the folder is there or not', async () => {
    const world = changesWorld();
    world.ops.file(`${DOWNLOADS}\\report.pdf`, KB, NOW - DAY);
    world.ops.file(`${DOWNLOADS}\\photo.png`, KB, NOW - DAY);
    world.ops.file(`${DOWNLOADS}\\song.mp3`, KB, NOW - DAY);
    world.ops.folder(`${DOWNLOADS}\\Documents`);
    world.protectedList.push(`${DOWNLOADS}\\Documents`, `${DOWNLOADS}\\Images`);
    const plan = await planFor(world);
    expect(plan.moves.map((move) => move.to)).toEqual([`${DOWNLOADS}\\Audio\\song.mp3`]);
    expect(plan.skipped).toEqual([
      { name: 'Documents', why: 'folder' },
      { name: 'photo.png', why: 'place' },
      { name: 'report.pdf', why: 'place' },
    ]);
    expect(plan.skippedCount).toEqual({ folder: 1, place: 2 });
    expect(plan.folders.map((folder) => folder.name)).toEqual(['Audio']);
  });

  it('does not list a folder that Guardian protects, nor one that is not a folder, nor one that is a link, to find out that no file may go into it', async () => {
    const world = changesWorld({
      ops: new Relinked(),
      rules: [
        { folder: 'Beekeeper data', extensions: ['pdf'], nameContains: [] },
        { folder: 'Linked', extensions: ['png'], nameContains: [] },
        { folder: 'Plain', extensions: ['mp3'], nameContains: [] },
      ],
    });
    const { ops } = world;
    ops.file(`${DOWNLOADS}\\report.pdf`, KB, NOW - DAY);
    ops.file(`${DOWNLOADS}\\photo.png`, KB, NOW - DAY);
    ops.file(`${DOWNLOADS}\\song.mp3`, KB, NOW - DAY);
    ops.file(`${DOWNLOADS}\\Beekeeper data\\private.txt`, KB, NOW - DAY);
    ops.file(`${DOWNLOADS}\\Linked\\elsewhere.txt`, KB, NOW - DAY);
    ops.file(`${DOWNLOADS}\\Plain\\old.mp3`, KB, NOW - DAY);
    world.protectedList.push(`${DOWNLOADS}\\Beekeeper data`);
    (ops as Relinked).junction(`${DOWNLOADS}\\Linked`, `${OWN_DATA}\\Linked`);
    const listed: string[] = [];
    ops.onCall = (call, path) => {
      if (call === 'names') listed.push(path);
    };
    const result = await world.changes.plan(
      { folder: 'downloads', strategy: 'rules' },
      'user',
      world.signal,
    );
    if (!result.ok) throw new Error(`no plan: ${result.reason}`);
    // Only the folder that files may go into is read (to give no name twice), and the sorted folder itself.
    expect(listed.sort()).toEqual([DOWNLOADS, `${DOWNLOADS}\\Plain`].sort());
    expect(result.plan.moves.map((move) => move.to)).toEqual([`${DOWNLOADS}\\Plain\\song.mp3`]);
  });

  it('plans no move into a folder inside a folder of the plan that Guardian protects', async () => {
    const world = changesWorld();
    world.ops.file(`${DOWNLOADS}\\report.pdf`, KB, OCTOBER);
    world.protectedList.push(`${DOWNLOADS}\\Documents\\2026-10`);
    const plan = await planFor(world, 'kind-and-month');
    expect(plan.moves).toEqual([]);
    expect(plan.skipped).toEqual([{ name: 'report.pdf', why: 'place' }]);
  });

  it('puts nothing in a folder that is protected after the plan was made, and does not even make it, nor look at the files again', async () => {
    const world = changesWorld();
    const source = `${DOWNLOADS}\\report.pdf`;
    const id = world.ops.file(source, KB, NOW - DAY);
    const plan = await planFor(world);
    world.protectedList.push(`${DOWNLOADS}\\Documents`);
    let looks = 0;
    world.ops.onCall = (call, path) => {
      if (call === 'facts' && path === source) looks += 1;
    };
    const result = await world.changes.apply(plan.id, 'user', world.signal);
    expect(result).toMatchObject({ ok: true, moved: 0, skipped: 1, stoppedBy: null });
    expect(world.ops.pathOf(id)).toBe(source);
    expect(world.ops.has(`${DOWNLOADS}\\Documents`)).toBe(false);
    expect(world.ops.log).toEqual([]);
    // Once, before the record was written: the folder was found to be no place for it after that.
    expect(looks).toBe(1);
  });

  it('puts nothing in a folder that is protected by where it really is, and leaves the file, when the folder was there already', async () => {
    const ops = new Relinked();
    const world = changesWorld({ ops });
    const source = `${DOWNLOADS}\\report.pdf`;
    const id = ops.file(source, KB, NOW - DAY);
    ops.folder(`${DOWNLOADS}\\Documents`);
    const plan = await planFor(world);
    expect(plan.moves).toHaveLength(1);
    // Between the plan and the move the folder is made to lead into a place that is protected.
    ops.moveReally(`${DOWNLOADS}\\Documents`, `${OWN_DATA}\\Documents`);
    const result = await world.changes.apply(plan.id, 'user', world.signal);
    expect(result).toMatchObject({ ok: true, moved: 0, skipped: 1 });
    expect(ops.pathOf(id)).toBe(source);
  });
});

describe('a folder that files would be lost to sight in: hidden, or only in the cloud', () => {
  it('takes no file, is not listed, and is said to be why', async () => {
    const world = changesWorld();
    world.ops.file(`${DOWNLOADS}\\report.pdf`, KB, NOW - DAY);
    world.ops.file(`${DOWNLOADS}\\photo.png`, KB, NOW - DAY);
    world.ops.file(`${DOWNLOADS}\\song.mp3`, KB, NOW - DAY);
    world.ops.folder(`${DOWNLOADS}\\Documents`);
    world.ops.folder(`${DOWNLOADS}\\Images`);
    world.ops.hiddenFolders.add(world.ops.key(`${DOWNLOADS}\\Documents`));
    world.ops.cloudFolders.add(world.ops.key(`${DOWNLOADS}\\Images`));
    const listed: string[] = [];
    world.ops.onCall = (call, path) => {
      if (call === 'names') listed.push(path);
    };
    const plan = await planFor(world);
    expect(plan.moves.map((move) => move.to)).toEqual([`${DOWNLOADS}\\Audio\\song.mp3`]);
    expect(plan.skippedCount).toEqual({ folder: 2, 'hidden-place': 2 });
    expect(leftWords(plan.skippedCount)).toBe(
      '2 folders, 2 files whose folders are hidden or only in the cloud',
    );
    expect(listed).toEqual([DOWNLOADS]);
  });

  it('takes no file when it was hidden after the plan was made, and says so, not that the file changed', async () => {
    const world = changesWorld();
    const id = world.ops.file(`${DOWNLOADS}\\report.pdf`, KB, NOW - DAY);
    world.ops.folder(`${DOWNLOADS}\\Documents`);
    const plan = await planFor(world);
    expect(plan.moves).toHaveLength(1);
    world.ops.hiddenFolders.add(world.ops.key(`${DOWNLOADS}\\Documents`));
    const outcome = await world.changes.apply(plan.id, 'user', world.signal);
    expect(outcome).toMatchObject({ moved: 0, skipped: 1, shut: 1 });
    expect(world.ops.pathOf(id)).toBe(`${DOWNLOADS}\\report.pdf`);
    const card = appliedCard(runContext(), outcome, 1, 'organize') as StatusCard;
    expect(card.detail).toContain(
      '1 file stayed: its folder cannot take files now (hidden, only in the cloud, a link, protected or gone).',
    );
    expect(card.detail).not.toContain('changed since');
  });

  it.each([1, 2, 3, 4, 5, 6])(
    'takes no file when a look finds that it was made a link to a protected place (its look %i of it)',
    async (at) => {
      const ops = new Relinked();
      const world = changesWorld({ ops });
      const source = `${DOWNLOADS}\\report.pdf`;
      const documents = `${DOWNLOADS}\\Documents`;
      const id = ops.file(source, KB, NOW - DAY);
      ops.folder(documents);
      const plan = await planFor(world);
      let looks = 0;
      let linked = false;
      ops.onCall = (call, path) => {
        if (call === 'facts' && path === documents && ++looks === at) {
          ops.junction(documents, `${OWN_DATA}\\Documents`);
          linked = true;
        }
      };
      const outcome = await world.changes.apply(plan.id, 'user', world.signal);
      expect(outcome).toMatchObject(linked ? { moved: 0 } : { moved: 1 });
      expect(ops.pathOf(id)).toBe(linked ? source : `${documents}\\report.pdf`);
    },
  );

  it('that is in one that was given up to the cloud after the plan is not made, and takes no file', async () => {
    const world = changesWorld();
    world.ops.file(`${DOWNLOADS}\\report.pdf`, KB, OCTOBER);
    world.ops.folder(`${DOWNLOADS}\\Documents`);
    const plan = await planFor(world, 'kind-and-month');
    world.ops.cloudFolders.add(world.ops.key(`${DOWNLOADS}\\Documents`));
    expect(await world.changes.apply(plan.id, 'user', world.signal)).toMatchObject({ moved: 0 });
    expect(world.ops.log).toEqual([]);
  });

  it('that is in one that was hidden after the plan is not made, and takes no file', async () => {
    const world = changesWorld();
    world.ops.file(`${DOWNLOADS}\\report.pdf`, KB, OCTOBER);
    world.ops.folder(`${DOWNLOADS}\\Documents`);
    const plan = await planFor(world, 'kind-and-month');
    world.ops.hiddenFolders.add(world.ops.key(`${DOWNLOADS}\\Documents`));
    const outcome = await world.changes.apply(plan.id, 'user', world.signal);
    expect(outcome).toMatchObject({ moved: 0, shut: 1 });
    expect(world.ops.log).toEqual([]);
  });

  it('that cannot be made takes no file, which is said to have failed and why, not to have changed', async () => {
    const world = changesWorld();
    world.ops.file(`${DOWNLOADS}\\report.pdf`, KB, NOW - DAY);
    world.ops.file(`${DOWNLOADS}\\photo.png`, KB, NOW - DAY);
    world.ops.noMkdir.add(world.ops.key(`${DOWNLOADS}\\Documents`));
    const plan = await planFor(world);
    const outcome = await world.changes.apply(plan.id, 'user', world.signal);
    expect(outcome).toMatchObject({ moved: 1, skipped: 0, failed: 1, unmade: 1 });
    const card = appliedCard(runContext(), outcome, plan.moves.length, 'organize') as StatusCard;
    expect(card.detail).toContain('1 file could not be moved: its folder could not be made.');
    expect(card.detail).not.toContain('changed since');
  });
});

// c-cor 155459 F5: a file that stayed because something else has its new name is not told as one that changed since the preview.
describe('a file whose new place was taken after the preview', () => {
  it('is said to have stayed for that, whether the place was taken before the record was written or as the file was moved', async () => {
    const world = changesWorld();
    world.ops.file(`${DOWNLOADS}\\a.pdf`, KB, NOW - DAY);
    world.ops.file(`${DOWNLOADS}\\b.pdf`, KB, NOW - DAY);
    world.ops.folder(`${DOWNLOADS}\\Documents`);
    const plan = await planFor(world);
    world.ops.file(`${DOWNLOADS}\\Documents\\a.pdf`, KB, NOW);
    world.ops.onCall = (call, path) => {
      if (call === 'move' && path === `${DOWNLOADS}\\b.pdf`) {
        world.ops.file(`${DOWNLOADS}\\Documents\\b.pdf`, KB, NOW);
      }
    };
    const outcome = await world.changes.apply(plan.id, 'user', world.signal);
    expect(outcome).toMatchObject({ ok: true, moved: 0, skipped: 2, taken: 2 });
    const card = appliedCard(runContext(), outcome, 2, 'organize') as StatusCard;
    expect(card.detail).toBe(
      '2 files stayed where they were: something in the folder that they would go to has their names now.',
    );
  });

  it('is said to have kept its name for that, in a renaming, apart from a file that changed', async () => {
    const world = changesWorld();
    world.ops.file(`${DOWNLOADS}\\a.txt`, KB, NOW - DAY);
    world.ops.file(`${DOWNLOADS}\\b.txt`, KB, NOW - DAY);
    const planned = await world.changes.planRename(
      { folder: 'downloads', selection: EVERY_FILE, steps: [{ op: 'prefix', text: 'x-' }] },
      'user',
      world.signal,
    );
    if (!planned.ok) throw new Error(planned.reason);
    world.ops.file(`${DOWNLOADS}\\x-a.txt`, KB, NOW);
    world.ops.edit(`${DOWNLOADS}\\b.txt`, 2 * KB, NOW);
    const outcome = await world.changes.apply(planned.plan.id, 'user', world.signal);
    expect(outcome).toMatchObject({ ok: true, moved: 0, skipped: 2, taken: 1 });
    const card = appliedCard(runContext(), outcome, 2, 'rename') as StatusCard;
    expect(card.detail).toBe(
      '1 file changed since the preview and kept its name. 1 file kept its name: the new name is taken now.',
    );
  });
});

describe('a folder that files go into, looked at before each of them and not only before the first', () => {
  it('looks at none of the files of a folder that is found to be a link when the folders are made, and moves none', async () => {
    const ops = new Relinked();
    const world = changesWorld({ ops });
    const a = ops.file(`${DOWNLOADS}\\a.jpg`, KB, NOW - DAY);
    const b = ops.file(`${DOWNLOADS}\\b.jpg`, KB, NOW - DAY);
    ops.folder(`${DOWNLOADS}\\Images`);
    const plan = await planFor(world);
    ops.junction(`${DOWNLOADS}\\Images`, `${OWN_DATA}\\Images`);
    const looks = new Map<string, number>();
    ops.onCall = (call, path) => {
      if (call === 'facts') looks.set(path, (looks.get(path) ?? 0) + 1);
    };
    const result = await world.changes.apply(plan.id, 'user', world.signal);
    expect(result).toMatchObject({ ok: true, moved: 0, skipped: 2 });
    expect(ops.pathOf(a)).toBe(`${DOWNLOADS}\\a.jpg`);
    expect(ops.pathOf(b)).toBe(`${DOWNLOADS}\\b.jpg`);
    // Once each, before the record was written: the folder was found to be no place for them after that, and they were not looked at again.
    expect(looks.get(`${DOWNLOADS}\\a.jpg`)).toBe(1);
    expect(looks.get(`${DOWNLOADS}\\b.jpg`)).toBe(1);
  });

  it.each<[string, (ops: Relinked) => void]>([
    [
      'a link now',
      (ops) => {
        ops.junction(`${DOWNLOADS}\\Images`, `${OWN_DATA}\\Images`);
      },
    ],
    [
      'moved into a place that Guardian protects, and still a folder by its own name',
      (ops) => {
        ops.moveReally(`${DOWNLOADS}\\Images`, `${OWN_DATA}\\Images`);
      },
    ],
    [
      'moved out of the sorted folder',
      (ops) => {
        ops.moveReally(`${DOWNLOADS}\\Images`, 'D:\\Elsewhere\\Images');
      },
    ],
    [
      'led to the sorted folder itself',
      (ops) => {
        ops.moveReally(`${DOWNLOADS}\\Images`, DOWNLOADS);
      },
    ],
  ])('sends no more files into it when it is %s after the first', async (_what, change) => {
    const ops = new Relinked();
    const world = changesWorld({ ops });
    const first = ops.file(`${DOWNLOADS}\\a.jpg`, KB, NOW - DAY);
    const second = ops.file(`${DOWNLOADS}\\b.jpg`, KB, NOW - DAY);
    const third = ops.file(`${DOWNLOADS}\\c.jpg`, KB, NOW - DAY);
    const plan = await planFor(world);
    ops.afterMove = () => {
      ops.afterMove = null;
      change(ops);
    };
    const moved: string[] = [];
    ops.onCall = (call, path) => {
      if (call === 'move') moved.push(path);
    };
    const result = await world.changes.apply(plan.id, 'user', world.signal);
    expect(result).toMatchObject({ ok: true, moved: 1, skipped: 2, stoppedBy: null });
    expect(ops.pathOf(first)).toBe(`${DOWNLOADS}\\Images\\a.jpg`);
    expect(ops.pathOf(second)).toBe(`${DOWNLOADS}\\b.jpg`);
    expect(ops.pathOf(third)).toBe(`${DOWNLOADS}\\c.jpg`);
    expect(moved).toEqual([`${DOWNLOADS}\\a.jpg`]);
    expect(world.storage.state.file.batches[0]?.moves.map((move) => move.state)).toEqual([
      'moved',
      'skipped',
      'skipped',
    ]);
  });
});
