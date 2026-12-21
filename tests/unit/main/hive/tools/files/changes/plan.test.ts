import { describe, expect, it } from 'vitest';
import {
  changesWorld,
  DAY,
  DOCUMENTS,
  DOWNLOADS,
  KB,
  messyDownloads,
  NOW,
  OCTOBER,
  OWN_DATA,
  PICTURES,
} from '../../support/changesHarness';

const request = (strategy: 'kind' | 'month' | 'kind-and-month' = 'kind') => ({
  folder: 'downloads',
  strategy,
});

async function planned(
  world = changesWorld(),
  strategy: 'kind' | 'month' | 'kind-and-month' = 'kind',
) {
  const result = await world.changes.plan(request(strategy), 'user', world.signal);
  if (!result.ok) throw new Error(`no plan: ${result.reason}`);
  return { ...world, plan: result.plan };
}

describe('making a plan for a folder', () => {
  it('says which folder each file would go to, and changes nothing', async () => {
    const world = changesWorld();
    messyDownloads(world.ops);
    const { plan } = await planned(world);
    expect(
      plan.moves.map((move) => `${move.from.split('\\').pop() ?? ''} > ${move.folder}`).sort(),
    ).toEqual([
      'Q3 report.docx > Documents',
      'backup.zip > Archives',
      'budget.xlsx > Spreadsheets',
      'cat.png > Images',
      'holiday.jpg > Images',
      'mystery.xyz > Other',
      'setup.exe > Installers',
    ]);
    expect(plan.folders.map((folder) => `${folder.name}:${String(folder.count)}`).sort()).toEqual([
      'Archives:1',
      'Documents:1',
      'Images:2',
      'Installers:1',
      'Other:1',
      'Spreadsheets:1',
    ]);
    expect(plan.strategy).toBe('by kind of file');
    expect(plan.root).toBe(DOWNLOADS);
    expect(plan.rootReal).toBe(DOWNLOADS);
    expect(plan.looked).toBe(7);
    expect(plan.capped).toBe(false);
    expect(world.ops.log).toEqual([]);
  });

  it('puts each file under the path that is its folder and its name, inside the folder that is sorted', async () => {
    const world = changesWorld();
    messyDownloads(world.ops);
    const { plan } = await planned(world);
    for (const move of plan.moves) {
      expect(move.to.startsWith(`${DOWNLOADS}\\`)).toBe(true);
      expect(move.to).toBe(`${DOWNLOADS}\\${move.folder}\\${move.from.split('\\').pop() ?? ''}`);
      expect(move.from.split('\\').length).toBe(DOWNLOADS.split('\\').length + 1);
    }
  });

  it('knows the folder by its name in any case, and refuses one that is not a folder of the user', async () => {
    const world = changesWorld();
    messyDownloads(world.ops);
    expect(
      (await world.changes.plan({ folder: 'DOWNLOADS', strategy: 'kind' }, 'u', world.signal)).ok,
    ).toBe(true);
    for (const folder of ['Windows', 'C:\\Windows', '..', '', 'Downloads\\Images', 'music']) {
      expect(await world.changes.plan({ folder, strategy: 'kind' }, 'u', world.signal)).toEqual({
        ok: false,
        reason: 'no-such-folder',
      });
    }
  });

  it('refuses while something holds changes back, and does not even look at the disk', async () => {
    const world = changesWorld();
    messyDownloads(world.ops);
    world.hold.reason = 'denied';
    let looked = 0;
    world.ops.onCall = () => {
      looked += 1;
    };
    expect(await world.changes.plan(request(), 'u', world.signal)).toEqual({
      ok: false,
      reason: 'held',
      held: 'denied',
    });
    expect(looked).toBe(0);
  });

  it('refuses a folder that Guardian protects, by its name and by where it really is', async () => {
    const named = changesWorld({ roots: [OWN_DATA] });
    named.ops.file(`${OWN_DATA}\\secrets.json`, KB, NOW - DAY);
    expect(
      await named.changes.plan({ folder: 'Beekeeper', strategy: 'kind' }, 'u', named.signal),
    ).toEqual({
      ok: false,
      reason: 'protected',
    });

    const linked = changesWorld({ roots: [DOWNLOADS] });
    linked.ops.file(`${OWN_DATA}\\secrets.json`, KB, NOW - DAY);
    linked.ops.link(DOWNLOADS, OWN_DATA);
    expect(await linked.changes.plan(request(), 'u', linked.signal)).toEqual({
      ok: false,
      reason: 'protected',
    });
  });

  it('refuses a drive that is not of this PC, and a folder that cannot be read', async () => {
    const share = changesWorld({ roots: ['E:\\Documents'] });
    share.ops.file('E:\\Documents\\a.pdf', KB, NOW - DAY);
    share.ops.remote.add('e:');
    expect(
      await share.changes.plan({ folder: 'documents', strategy: 'kind' }, 'u', share.signal),
    ).toEqual({
      ok: false,
      reason: 'not-local',
    });

    const closed = changesWorld();
    messyDownloads(closed.ops);
    closed.ops.unreadable.add(closed.ops.key(DOWNLOADS));
    expect(await closed.changes.plan(request(), 'u', closed.signal)).toEqual({
      ok: false,
      reason: 'unreadable',
    });

    const gone = changesWorld();
    expect(await gone.changes.plan(request(), 'u', gone.signal)).toEqual({
      ok: false,
      reason: 'unreadable',
    });
  });

  it('leaves what is not an ordinary finished file, and counts each reason', async () => {
    const world = changesWorld();
    const { ops } = world;
    ops.file(`${DOWNLOADS}\\fine.pdf`, KB, NOW - DAY);
    ops.folder(`${DOWNLOADS}\\Projects`);
    ops.link(`${DOWNLOADS}\\shortcut.txt`, DOCUMENTS);
    ops.file(`${DOWNLOADS}\\.profile`, KB, NOW - DAY);
    ops.file(`${DOWNLOADS}\\seen-by-nobody.pdf`, KB, NOW - DAY, { hidden: true });
    ops.file(`${DOWNLOADS}\\movie.mp4.crdownload`, KB, NOW - DAY);
    ops.file(`${DOWNLOADS}\\cloud.docx`, KB, NOW - DAY, { placeholder: true });
    ops.file(`${DOWNLOADS}\\twice.docx`, KB, NOW - DAY, { links: 2 });
    ops.file(`${DOWNLOADS}\\just-now.pdf`, KB, NOW - 5000);
    ops.file(`${DOWNLOADS}\\nul.txt`, KB, NOW - DAY);
    const { plan } = await planned(world);
    expect(plan.moves.map((move) => move.from)).toEqual([`${DOWNLOADS}\\fine.pdf`]);
    expect(plan.skippedCount).toEqual({
      folder: 1,
      link: 1,
      hidden: 2,
      downloading: 1,
      placeholder: 1,
      linked: 1,
      recent: 1,
      name: 1,
    });
    expect(plan.skipped.map((skip) => skip.name)).toContain('Projects');
  });

  it('does not take a name that a folder of its own already has: the file is called "(2)"', async () => {
    const world = changesWorld();
    world.ops.file(`${DOWNLOADS}\\Documents\\report.pdf`, KB, OCTOBER);
    world.ops.file(`${DOWNLOADS}\\Documents\\report (2).pdf`, KB, OCTOBER);
    world.ops.file(`${DOWNLOADS}\\REPORT.pdf`, 2 * KB, NOW - DAY);
    const { plan } = await planned(world);
    expect(plan.moves.map((move) => move.to)).toEqual([`${DOWNLOADS}\\Documents\\REPORT (3).pdf`]);
    expect(plan.folders).toEqual([{ name: 'Documents', exists: true, count: 1 }]);
  });

  it('leaves the files for a folder that a file or a link is in the way of', async () => {
    const world = changesWorld();
    world.ops.file(`${DOWNLOADS}\\Documents`, KB, NOW - DAY);
    world.ops.file(`${DOWNLOADS}\\report.docx`, KB, NOW - DAY);
    world.ops.file(`${DOWNLOADS}\\pic.png`, KB, NOW - DAY);
    world.ops.link(`${DOWNLOADS}\\Images`, PICTURES);
    world.ops.file(`${DOWNLOADS}\\song.mp3`, KB, NOW - DAY);
    const { plan } = await planned(world);
    // `Documents` is a file that has no kind that a folder is made for, so it goes to "Other"; the others find their place taken.
    expect(plan.moves.map((move) => move.from.split('\\').pop())).toEqual([
      'Documents',
      'song.mp3',
    ]);
    expect(
      plan.skipped
        .filter((skip) => skip.why === 'place')
        .map((skip) => skip.name)
        .sort(),
    ).toEqual(['pic.png', 'report.docx']);
  });

  it('sorts by month, and by kind and then month, in folders that the code names', async () => {
    const world = changesWorld();
    messyDownloads(world.ops);
    const byMonth = await planned(world, 'month');
    expect(byMonth.plan.folders.map((folder) => folder.name).sort()).toEqual([
      '2026-10',
      '2026-11',
    ]);
    const both = await planned(world, 'kind-and-month');
    const holiday = both.plan.moves.find((move) => move.from.endsWith('holiday.jpg'));
    expect(holiday?.to).toBe(`${DOWNLOADS}\\Images\\2026-10\\holiday.jpg`);
    expect(holiday?.folder).toBe('Images\\2026-10');
  });

  it('does not make a folder of the name of the folder that it sorts', async () => {
    const world = changesWorld();
    world.ops.file(`${DOCUMENTS}\\report.docx`, KB, NOW - DAY);
    const result = await world.changes.plan(
      { folder: 'documents', strategy: 'kind' },
      'u',
      world.signal,
    );
    expect(result.ok && result.plan.moves[0]?.to).toBe(
      `${DOCUMENTS}\\Documents (sorted)\\report.docx`,
    );
  });

  it('makes a plan of no more than the most that a plan holds, and says that there is more', async () => {
    const world = changesWorld({ limits: { moves: 3 } });
    messyDownloads(world.ops);
    const { plan } = await planned(world);
    expect(plan.moves).toHaveLength(3);
    expect(plan.capped).toBe(true);
  });

  it('looks at no more of a big folder than it may, the first by name, and says so', async () => {
    const world = changesWorld({ limits: { looked: 4 } });
    messyDownloads(world.ops);
    const { plan } = await planned(world);
    expect(plan.looked).toBe(4);
    expect(plan.capped).toBe(true);
    expect(plan.moves.map((move) => move.from.split('\\').pop())).toEqual([
      'backup.zip',
      'budget.xlsx',
      'cat.png',
      'holiday.jpg',
    ]);
  });

  it('keeps a plan that moves something for its owner, and none that moves nothing', async () => {
    const world = changesWorld();
    world.ops.file(`${DOWNLOADS}\\a.pdf`, KB, NOW - DAY);
    const { plan } = await planned(world);
    expect(world.changes.peek(plan.id, 'user')?.id).toBe(plan.id);
    expect(world.changes.peek(plan.id, 'someone else')).toBeNull();

    const empty = changesWorld();
    empty.ops.folder(`${DOWNLOADS}\\Projects`);
    const result = await empty.changes.plan(request(), 'user', empty.signal);
    expect(result.ok && result.plan.moves).toEqual([]);
    expect(result.ok && empty.changes.peek(result.plan.id, 'user')).toBeNull();
  });

  it('stops when it is stopped, before and while it looks', async () => {
    const world = changesWorld();
    messyDownloads(world.ops);
    const stopped = new AbortController();
    stopped.abort();
    expect(await world.changes.plan(request(), 'u', stopped.signal)).toEqual({
      ok: false,
      reason: 'stopped',
    });

    const midway = new AbortController();
    let facts = 0;
    world.ops.onCall = (call) => {
      if (call === 'facts' && (facts += 1) === 3) midway.abort();
    };
    expect(await world.changes.plan(request(), 'u', midway.signal)).toEqual({
      ok: false,
      reason: 'stopped',
    });
    // The stop is seen before the next file is looked at, and not at the end.
    expect(facts).toBe(3);
  });

  it('never throws what a disk throws', async () => {
    const world = changesWorld();
    messyDownloads(world.ops);
    world.ops.onCall = (call) => {
      if (call === 'facts') throw new Error('the disk fell off the table');
    };
    const result = await world.changes.plan(request(), 'u', world.signal);
    expect(result).toMatchObject({
      ok: false,
      reason: 'unreadable',
      message: 'the disk fell off the table',
    });
  });

  it('leaves the files for a folder that exists and cannot be listed, since what is in it is not known', async () => {
    const world = changesWorld();
    world.ops.file(`${DOWNLOADS}\\Documents\\old.pdf`, KB, OCTOBER);
    world.ops.file(`${DOWNLOADS}\\report.docx`, KB, NOW - DAY);
    world.ops.file(`${DOWNLOADS}\\song.mp3`, KB, NOW - DAY);
    world.ops.unreadable.add(world.ops.key(`${DOWNLOADS}\\Documents`));
    const { plan } = await planned(world);
    expect(plan.moves.map((move) => move.from.split('\\').pop())).toEqual(['song.mp3']);
    expect(plan.skipped).toEqual(expect.arrayContaining([{ name: 'report.docx', why: 'place' }]));
  });

  it('takes a name that a folder that is there has for taken whatever the case of its letters, as Windows does not tell cases apart', async () => {
    const world = changesWorld();
    world.ops.file(`${DOWNLOADS}\\Documents\\Report.PDF`, KB, OCTOBER);
    world.ops.file(`${DOWNLOADS}\\report.pdf`, KB, NOW - DAY);
    const { plan } = await planned(world);
    expect(plan.moves.map((move) => move.to)).toEqual([`${DOWNLOADS}\\Documents\\report (2).pdf`]);
  });

  it('holds at most 500 files in a plan, and looks at no more than 5000 entries of a folder', async () => {
    const big = changesWorld();
    for (let n = 0; n < 501; n += 1)
      big.ops.file(`${DOWNLOADS}\\f${String(n).padStart(4, '0')}.txt`, KB, NOW - DAY);
    const first = await planned(big);
    expect(first.plan.moves).toHaveLength(500);
    expect(first.plan.capped).toBe(true);
    expect(first.plan.looked).toBe(501);

    const huge = changesWorld();
    for (let n = 0; n < 5001; n += 1)
      huge.ops.folder(`${DOWNLOADS}\\d${String(n).padStart(4, '0')}`);
    const second = await planned(huge);
    expect(second.plan.looked).toBe(5000);
    expect(second.plan.capped).toBe(true);
  });
});
