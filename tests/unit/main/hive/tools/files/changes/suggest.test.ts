import { describe, expect, it } from 'vitest';
import { suggestWay, type Suggestion } from '@main/hive/tools/files/changes/suggest';
import type { FolderSurvey, WaySummary } from '@main/hive/tools/files/changes/survey';
import type { Strategy } from '@main/hive/tools/files/changes/organize';
import { changesWorld, DAY, DOWNLOADS, KB, NOW, OCTOBER } from '../../support/changesHarness';

const folders = (counts: readonly number[], names = 'abcdefgh') =>
  counts.map((count, index) => ({ name: names.charAt(index), count }));

const way = (strategy: Strategy, counts: readonly number[]): WaySummary => ({
  strategy,
  folders: folders(counts),
});

/** A survey that has a number of files of each kind, and of each month. */
function survey(
  kinds: readonly number[],
  months: readonly number[],
  over: Partial<FolderSurvey> = {},
): FolderSurvey {
  const files = kinds.reduce((sum, count) => sum + count, 0);
  return {
    root: DOWNLOADS,
    files,
    left: {},
    ways: [way('kind', kinds), way('month', months)],
    ruled: 0,
    capped: false,
    moveCap: 500,
    ...over,
  };
}

describe('the way of sorting that is suggested', () => {
  it.each<[string, FolderSurvey, Partial<Suggestion>]>([
    [
      'the rules of the user place some files, whatever else there is',
      survey([13], [13], { ruled: 1 }),
      { strategy: 'rules', why: 'rules', placed: 1 },
    ],
    [
      'all of one kind and one month: nothing tells them apart',
      survey([13], [13]),
      { strategy: null, why: 'one-place' },
    ],
    ['one file', survey([1], [1]), { strategy: null, why: 'one-place' }],
    [
      'all of one kind, from several months: by month',
      survey([9], [5, 4]),
      { strategy: 'month', why: 'one-kind', folder: 'a', months: 2 },
    ],
    [
      'four in five of one kind over three months: by month',
      survey([8, 2], [4, 4, 2]),
      { strategy: 'month', why: 'mostly-one-kind', count: 8, months: 3 },
    ],
    [
      'just under four in five of one kind: by kind',
      survey([79, 21], [50, 30, 20]),
      { strategy: 'kind', why: 'kinds', kinds: 2 },
    ],
    [
      'mostly one kind, but only over two months: by kind',
      survey([9, 1], [5, 5]),
      { strategy: 'kind', why: 'kinds', kinds: 2 },
    ],
    [
      'of several kinds and of one month: by kind',
      survey([5, 5], [10]),
      { strategy: 'kind', why: 'kinds', kinds: 2 },
    ],
    [
      'a hundred files of three kinds over six months: by both',
      survey([40, 30, 30], [20, 20, 15, 15, 15, 15]),
      { strategy: 'kind-and-month', why: 'many', kinds: 3, months: 6 },
    ],
    [
      'one file short of a hundred: by kind',
      survey([39, 30, 30], [20, 20, 15, 15, 15, 14]),
      { strategy: 'kind', why: 'kinds' },
    ],
    [
      'five months are not enough for both: by kind',
      survey([40, 30, 30], [20, 20, 20, 20, 20]),
      { strategy: 'kind', why: 'kinds' },
    ],
    [
      'two kinds are not enough for both: by kind',
      survey([60, 40], [20, 20, 15, 15, 15, 15]),
      { strategy: 'kind', why: 'kinds' },
    ],
  ])('%s', (_what, found, expected) => {
    expect(suggestWay(found)).toMatchObject(expected);
  });
});

describe('a look at a folder for a suggestion', () => {
  const put = (world: ReturnType<typeof changesWorld>, name: string, at = NOW - 3 * DAY): string =>
    world.ops.file(`${DOWNLOADS}\\${name}`, KB, at);

  it('counts, for each way of sorting, the files that would go to each folder, the fullest first, and leaves what a sorting leaves', async () => {
    const world = changesWorld();
    put(world, 'a.pdf');
    put(world, 'b.pdf');
    put(world, 'c.jpg', OCTOBER);
    put(world, 'd.jpg');
    put(world, 'e.jpg');
    put(world, '.hidden.pdf');
    put(world, 'now.pdf', NOW);
    world.ops.folder(`${DOWNLOADS}\\Old stuff`);
    const looked = await world.changes.survey('downloads', world.signal);
    if (!looked.ok) throw new Error(looked.reason);
    expect(looked.survey.files).toBe(5);
    expect(looked.survey.left).toEqual({ hidden: 1, recent: 1, folder: 1 });
    expect(looked.survey.ways.map(({ strategy }) => strategy)).toEqual([
      'kind',
      'month',
      'kind-and-month',
    ]);
    expect(looked.survey.ways[0]?.folders).toEqual([
      { name: 'Images', count: 3 },
      { name: 'Documents', count: 2 },
    ]);
    expect(looked.survey.ways[1]?.folders).toEqual([
      { name: '2026-11', count: 4 },
      { name: '2026-10', count: 1 },
    ]);
    expect(looked.survey.ways[2]?.folders).toEqual([
      { name: 'Documents\\2026-11', count: 2 },
      { name: 'Images\\2026-11', count: 2 },
      { name: 'Images\\2026-10', count: 1 },
    ]);
    expect(looked.survey.capped).toBe(false);
    // Nothing on the disk was changed, and no plan was kept.
    expect(world.ops.log).toEqual([]);
    expect(world.plans.peek('id-1', 'user')).toBeNull();
  });

  it('counts the files that the rules of the user place, for Downloads and only there', async () => {
    const world = changesWorld({
      rules: [{ folder: 'Invoices', extensions: [], nameContains: ['invoice'] }],
    });
    put(world, 'Invoice 1.pdf');
    put(world, 'invoice 2.pdf');
    put(world, 'photo.jpg');
    const looked = await world.changes.survey('downloads', world.signal);
    if (!looked.ok) throw new Error(looked.reason);
    expect(looked.survey.ruled).toBe(2);
    expect(looked.survey.ways[0]).toEqual({
      strategy: 'rules',
      folders: [
        { name: 'Invoices', count: 2 },
        { name: 'Images', count: 1 },
      ],
    });
    world.ops.file(`C:\\Users\\me\\Pictures\\invoice.pdf`, KB, NOW - DAY);
    const elsewhere = await world.changes.survey('pictures', world.signal);
    if (!elsewhere.ok) throw new Error(elsewhere.reason);
    expect(elsewhere.survey.ruled).toBe(0);
    expect(elsewhere.survey.ways.map(({ strategy }) => strategy)).toEqual([
      'kind',
      'month',
      'kind-and-month',
    ]);
  });

  it('says that a sorting does not move all at once when there are more files than one moves', async () => {
    const world = changesWorld({ limits: { moves: 2 } });
    for (const name of ['a.pdf', 'b.pdf', 'c.pdf']) put(world, name);
    const looked = await world.changes.survey('downloads', world.signal);
    expect(looked.ok && looked.survey).toMatchObject({ files: 3, capped: true, moveCap: 2 });
  });

  it('is made while read-only mode is on, and not while sorting is off or files may not be used', async () => {
    const world = changesWorld();
    put(world, 'a.pdf');
    world.hold.reason = 'read-only';
    expect((await world.changes.survey('downloads', world.signal)).ok).toBe(true);
    for (const held of ['off', 'denied'] as const) {
      world.hold.reason = held;
      expect(await world.changes.survey('downloads', world.signal)).toEqual({
        ok: false,
        reason: 'held',
        held,
      });
    }
  });

  it('is refused for a folder that is not one of the user, one that Guardian protects and one on a network drive, and ends at a stop', async () => {
    const world = changesWorld();
    put(world, 'a.pdf');
    expect(await world.changes.survey('music', world.signal)).toEqual({
      ok: false,
      reason: 'no-such-folder',
    });
    world.protectedList.push(DOWNLOADS);
    expect(await world.changes.survey('downloads', world.signal)).toEqual({
      ok: false,
      reason: 'protected',
    });
    world.protectedList.length = 1;
    world.ops.remote.add('c:');
    expect(await world.changes.survey('downloads', world.signal)).toEqual({
      ok: false,
      reason: 'not-local',
    });
    world.ops.remote.clear();
    const stop = new AbortController();
    stop.abort();
    expect(await world.changes.survey('downloads', stop.signal)).toEqual({
      ok: false,
      reason: 'stopped',
    });
    world.ops.unreadable.add(world.ops.key(DOWNLOADS));
    expect(await world.changes.survey('downloads', world.signal)).toEqual({
      ok: false,
      reason: 'unreadable',
    });
  });
});
