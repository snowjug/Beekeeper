import { describe, expect, it } from 'vitest';
import { EVERY_FILE, type RenameRequest } from '@shared/hive/tools/fileRename';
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

const LONG_AGO = NOW - 3 * DAY;

/** Asks for the plan of a rename of Downloads, and says what came of it. */
async function planOf(
  world: ChangesWorld,
  steps: RenameRequest['steps'],
  selection: RenameRequest['selection'] = EVERY_FILE,
) {
  return world.changes.planRename({ folder: 'downloads', selection, steps }, 'user', world.signal);
}

async function plan(
  world: ChangesWorld,
  steps: RenameRequest['steps'],
  selection?: RenameRequest['selection'],
) {
  const result = await planOf(world, steps, selection);
  if (!result.ok) throw new Error(`no plan: ${result.reason}`);
  return result.plan;
}

const names = (moves: { from: string; to: string }[]): string[][] =>
  moves.map((move) => [move.from.split('\\').at(-1) ?? '', move.to.split('\\').at(-1) ?? '']);

function files(ops: FakeOps, ...list: string[]): void {
  for (const name of list) ops.file(`${DOWNLOADS}\\${name}`, KB, LONG_AGO);
}

describe('the plan that renames files', () => {
  it('says what each name would become, changes nothing on the disk, and keeps the plan for the one who asked', async () => {
    const world = changesWorld();
    files(world.ops, 'IMG_1.jpg', 'IMG_2.jpg', 'notes.txt');
    const made = await plan(world, [{ op: 'replace', find: 'IMG', with: 'Holiday' }]);
    expect(made).toMatchObject({
      kind: 'rename',
      strategy: '',
      folders: [],
      root: DOWNLOADS,
      steps: [{ op: 'replace', find: 'IMG', with: 'Holiday' }],
      looked: 3,
      capped: false,
      skippedCount: { unchanged: 1 },
    });
    expect(names(made.moves)).toEqual([
      ['IMG_1.jpg', 'Holiday_1.jpg'],
      ['IMG_2.jpg', 'Holiday_2.jpg'],
    ]);
    expect(made.moves.map((move) => move.folder)).toEqual(['', '']);
    expect(made.moves[0]?.was).toEqual({
      id: world.ops.idOf(`${DOWNLOADS}\\IMG_1.jpg`),
      sizeBytes: KB,
      modifiedAt: LONG_AGO,
    });
    expect(world.ops.log).toEqual([]);
    expect(world.changes.peek(made.id, 'user')).toBe(made);
    expect(world.changes.peek(made.id, 'someone else')).toBeNull();
  });

  it('keeps no plan that renames nothing, and says that the steps leave each file as it is', async () => {
    const world = changesWorld();
    files(world.ops, 'notes.txt');
    const result = await planOf(world, [{ op: 'replace', find: 'zzz', with: 'y' }]);
    expect(result).toMatchObject({ ok: true, plan: { moves: [], skippedCount: { unchanged: 1 } } });
    expect(result.ok && world.changes.peek(result.plan.id, 'user')).toBeNull();
  });

  it('takes the files that the selection says, and looks at no other', async () => {
    const world = changesWorld();
    files(world.ops, 'a.jpg', 'b.png', 'c.pdf', 'd.xyz', 'invoice.pdf');
    world.ops.folder(`${DOWNLOADS}\\folder.jpg`);
    const steps: RenameRequest['steps'] = [{ op: 'prefix', text: 'x-' }];

    const images = await plan(world, steps, { kinds: ['image'], extensions: [], words: [] });
    expect(names(images.moves)).toEqual([
      ['a.jpg', 'x-a.jpg'],
      ['b.png', 'x-b.png'],
    ]);
    // The folder that is called like an image is looked at, since it fits, and left.
    expect(images.skippedCount).toEqual({ folder: 1 });
    expect(images.looked).toBe(6);

    const odd = await plan(world, steps, { kinds: [], extensions: ['xyz'], words: [] });
    expect(names(odd.moves)).toEqual([['d.xyz', 'x-d.xyz']]);
    expect(odd.skippedCount).toEqual({});

    const invoices = await plan(world, steps, {
      kinds: ['document'],
      extensions: [],
      words: ['invoice'],
    });
    expect(names(invoices.moves)).toEqual([['invoice.pdf', 'x-invoice.pdf']]);
  });

  describe('what is left where it is', () => {
    it('leaves folders, links, hidden files, files that are being written or are only in the cloud, files with more than one name and files that changed a moment ago', async () => {
      const world = changesWorld();
      const { ops } = world;
      files(ops, 'good.txt');
      ops.folder(`${DOWNLOADS}\\a folder.txt`);
      ops.link(`${DOWNLOADS}\\a link.txt`, 'D:\\elsewhere');
      ops.file(`${DOWNLOADS}\\hidden.txt`, KB, LONG_AGO, { hidden: true });
      ops.file(`${DOWNLOADS}\\.dotfile.txt`, KB, LONG_AGO);
      ops.file(`${DOWNLOADS}\\video.mp4.crdownload`, KB, LONG_AGO);
      ops.file(`${DOWNLOADS}\\cloud.txt`, KB, LONG_AGO, { placeholder: true });
      ops.file(`${DOWNLOADS}\\two names.txt`, KB, LONG_AGO, { links: 2 });
      ops.file(`${DOWNLOADS}\\just now.txt`, KB, NOW - 5_000);
      const made = await plan(world, [{ op: 'prefix', text: 'x-' }]);
      expect(names(made.moves)).toEqual([['good.txt', 'x-good.txt']]);
      expect(made.skippedCount).toEqual({
        folder: 1,
        link: 1,
        hidden: 2,
        downloading: 1,
        placeholder: 1,
        linked: 1,
        recent: 1,
      });
    });

    it('leaves the files whose name Windows would refuse as it is now', async () => {
      const world = changesWorld();
      files(world.ops, 'good.txt', 'trailing dot.');
      const made = await plan(world, [{ op: 'prefix', text: 'x-' }]);
      expect(made.skipped).toContainEqual({ name: 'trailing dot.', why: 'name' });
      expect(names(made.moves)).toEqual([['good.txt', 'x-good.txt']]);
    });
  });

  describe('a name that is taken', () => {
    it('is not given to a file when another thing of the folder has it, in whatever case, and nothing is replaced', async () => {
      const world = changesWorld();
      files(world.ops, 'report draft.txt', 'REPORT.txt', 'other draft.txt');
      world.ops.folder(`${DOWNLOADS}\\other.txt`);
      const made = await plan(world, [{ op: 'replace', find: ' draft', with: '' }]);
      expect(made.moves).toEqual([]);
      expect(made.skipped).toContainEqual({ name: 'other draft.txt', why: 'taken' });
      expect(made.skipped).toContainEqual({ name: 'report draft.txt', why: 'taken' });
      expect(made.skippedCount).toEqual({ taken: 2, folder: 1, unchanged: 1 });
    });

    it('is not taken from a file that is given another name itself: which of them came first would matter', async () => {
      const world = changesWorld();
      files(world.ops, '1.txt', '2.txt');
      const made = await plan(world, [
        { op: 'replace', find: '2', with: '3' },
        { op: 'replace', find: '1', with: '2' },
      ]);
      expect(names(made.moves)).toEqual([['2.txt', '3.txt']]);
      expect(made.skipped).toEqual([{ name: '1.txt', why: 'taken' }]);
    });

    it('is given to the first of two files that come to it, and the other stays', async () => {
      const world = changesWorld();
      files(world.ops, 'cat.txt', 'dog.txt', 'emu.txt');
      const made = await plan(world, [
        { op: 'replace', find: 'cat', with: 'pet' },
        { op: 'replace', find: 'dog', with: 'pet' },
      ]);
      expect(names(made.moves)).toEqual([['cat.txt', 'pet.txt']]);
      expect(made.skipped).toEqual([
        { name: 'dog.txt', why: 'taken' },
        { name: 'emu.txt', why: 'unchanged' },
      ]);
    });

    it('is no reason to refuse a file that only has the letters of its own name in another case', async () => {
      const world = changesWorld();
      files(world.ops, 'photo.jpg', 'note.txt');
      const made = await plan(world, [{ op: 'case', to: 'upper' }]);
      expect(names(made.moves)).toEqual([
        ['note.txt', 'NOTE.TXT'],
        ['photo.jpg', 'PHOTO.JPG'],
      ]);
      expect(made.skippedCount).toEqual({});
    });
  });

  describe('the extension of a file', () => {
    it('stays as it is, whatever the steps would make of the name', async () => {
      const world = changesWorld();
      files(world.ops, 'report.pdf', 'notes', 'a.b.txt');
      const made = await plan(world, [{ op: 'suffix', text: '.exe' }]);
      // `.exe` is put before the extension that is there, and a file that has none would be given one.
      expect(names(made.moves)).toEqual([
        ['a.b.txt', 'a.b.exe.txt'],
        ['report.pdf', 'report.exe.pdf'],
      ]);
      expect(made.skipped).toEqual([{ name: 'notes', why: 'extension' }]);
      expect(made.skippedCount).toEqual({ extension: 1 });
    });

    it('is not made a name of its own by a step that takes the rest of the name away', async () => {
      const world = changesWorld();
      files(world.ops, 'report.docx', 'report');
      const made = await plan(world, [{ op: 'replace', find: 'report', with: '' }]);
      expect(made.moves).toEqual([]);
      expect(made.skipped).toEqual([
        { name: 'report', why: 'name' },
        { name: 'report.docx', why: 'name' },
      ]);
    });

    it('is only changed in case by the steps that change case', async () => {
      const world = changesWorld();
      files(world.ops, 'Photo.JPG');
      const lower = await plan(world, [{ op: 'case', to: 'lower' }]);
      expect(names(lower.moves)).toEqual([['Photo.JPG', 'photo.jpg']]);
      const title = await plan(world, [{ op: 'case', to: 'title' }]);
      expect(title.moves).toEqual([]);
      expect(title.skippedCount).toEqual({ unchanged: 1 });
    });
  });

  describe('a new name that is no name', () => {
    it('is left out when Windows would refuse it, take it for a device, or when it begins with a space or a dot', async () => {
      const world = changesWorld();
      files(world.ops, 'report.pdf');
      for (const steps of [
        [{ op: 'replace', find: 'report', with: 'con' }],
        [{ op: 'replace', find: 'report', with: 'aux ' }],
        [{ op: 'prefix', text: ' ' }],
        [{ op: 'prefix', text: '.' }],
      ] as RenameRequest['steps'][]) {
        const made = await plan(world, steps);
        expect(made.moves).toEqual([]);
        expect(made.skipped).toEqual([{ name: 'report.pdf', why: 'name' }]);
      }
    });

    it('is left out when it is longer than a name may be, or the path would be longer than the engine makes', async () => {
      const world = changesWorld();
      files(world.ops, `${'b'.repeat(228)}.txt`);
      const sixty = 'a'.repeat(60);
      const tooLongName = await plan(world, [
        { op: 'suffix', text: sixty },
        { op: 'suffix', text: sixty },
        { op: 'suffix', text: sixty },
        { op: 'suffix', text: sixty },
      ]);
      expect(tooLongName.skipped).toEqual([{ name: `${'b'.repeat(228)}.txt`, why: 'name' }]);
      // The name is not too long, and the path is: 21 characters of folder and 240 of name.
      const tooLongPath = await plan(world, [{ op: 'suffix', text: 'c'.repeat(8) }]);
      expect(tooLongPath.moves).toEqual([]);
      expect(tooLongPath.skipped).toEqual([{ name: `${'b'.repeat(228)}.txt`, why: 'name' }]);
    });

    it('is left out when a name that cannot be seen would be in it, since what is shown would not be the name that is made', async () => {
      const world = changesWorld();
      files(world.ops, 're\u200bport.pdf', 'plain.pdf');
      const made = await plan(world, [{ op: 'prefix', text: 'x-' }]);
      expect(names(made.moves)).toEqual([['plain.pdf', 'x-plain.pdf']]);
      expect(made.skipped).toEqual([{ name: 're\u200bport.pdf', why: 'name' }]);
    });
  });

  describe('numbering', () => {
    const numbering = (over: object = {}): RenameRequest['steps'] => [
      { op: 'number', start: 1, digits: 2, name: 'Trip', order: 'name', ...over },
    ];

    it('numbers the files in the order of their names, as a person puts them: 2 before 10', async () => {
      const world = changesWorld();
      files(world.ops, 'IMG_10.jpg', 'IMG_2.jpg', 'IMG_1.jpg');
      const made = await plan(world, numbering());
      expect(names(made.moves)).toEqual([
        ['IMG_1.jpg', 'Trip 01.jpg'],
        ['IMG_2.jpg', 'Trip 02.jpg'],
        ['IMG_10.jpg', 'Trip 03.jpg'],
      ]);
    });

    it('numbers the oldest first when it is told to', async () => {
      const world = changesWorld();
      world.ops.file(`${DOWNLOADS}\\a.jpg`, KB, LONG_AGO + 2 * DAY);
      world.ops.file(`${DOWNLOADS}\\b.jpg`, KB, LONG_AGO);
      world.ops.file(`${DOWNLOADS}\\c.jpg`, KB, LONG_AGO + DAY);
      const made = await plan(world, numbering({ order: 'date', start: 5, digits: 1 }));
      expect(names(made.moves)).toEqual([
        ['b.jpg', 'Trip 5.jpg'],
        ['c.jpg', 'Trip 6.jpg'],
        ['a.jpg', 'Trip 7.jpg'],
      ]);
    });

    it('does not count what is left where it is', async () => {
      const world = changesWorld();
      files(world.ops, 'a.jpg', 'c.jpg');
      world.ops.file(`${DOWNLOADS}\\b.jpg`, KB, LONG_AGO, { hidden: true });
      const made = await plan(world, numbering());
      expect(names(made.moves)).toEqual([
        ['a.jpg', 'Trip 01.jpg'],
        ['c.jpg', 'Trip 02.jpg'],
      ]);
    });

    it('leaves a file whose number is the name of a file that is not renamed, since nothing is taken from a file', async () => {
      const world = changesWorld();
      files(world.ops, 'Trip 01.jpg', 'IMG_1.jpg', 'IMG_2.jpg');
      const made = await plan(world, numbering(), { kinds: [], extensions: [], words: ['IMG'] });
      expect(names(made.moves)).toEqual([['IMG_2.jpg', 'Trip 02.jpg']]);
      expect(made.skipped).toEqual([{ name: 'IMG_1.jpg', why: 'taken' }]);
    });
  });

  it('plans no more than the most that one change renames, and says that there is more', async () => {
    const world = changesWorld({ limits: { moves: 2 } });
    files(world.ops, 'a.txt', 'b.txt', 'c.txt');
    const made = await plan(world, [{ op: 'prefix', text: 'x-' }]);
    expect(names(made.moves)).toEqual([
      ['a.txt', 'x-a.txt'],
      ['b.txt', 'x-b.txt'],
    ]);
    expect(made.capped).toBe(true);
  });

  it('looks at no more of the folder than the most that it looks at, in the order of the names, and says that there is more', async () => {
    const world = changesWorld({ limits: { looked: 2 } });
    files(world.ops, 'c.txt', 'b.txt', 'a.txt');
    const made = await plan(world, [{ op: 'prefix', text: 'x-' }]);
    expect(made.looked).toBe(2);
    expect(made.capped).toBe(true);
    expect(names(made.moves)).toEqual([
      ['a.txt', 'x-a.txt'],
      ['b.txt', 'x-b.txt'],
    ]);
  });

  // c-cor 203836 F2 (P1): the looks are spent on the files that are asked for, wherever their names sort.
  it('finds the files that are asked for though more names than it looks at sort before them', async () => {
    const world = changesWorld({ limits: { looked: 2 } });
    files(world.ops, 'a.txt', 'b.txt', 'c.txt', 'z.pdf');
    const made = await plan(world, [{ op: 'prefix', text: 'x-' }], {
      kinds: [],
      extensions: ['pdf'],
      words: [],
    });
    expect(names(made.moves)).toEqual([['z.pdf', 'x-z.pdf']]);
    expect(made).toMatchObject({ capped: false, looked: 4 });
  });

  it('says that there is no more when the folder has exactly what it looks at and what it renames', async () => {
    const world = changesWorld({ limits: { looked: 3, moves: 3 } });
    files(world.ops, 'a.txt', 'b.txt', 'c.txt');
    const made = await plan(world, [{ op: 'prefix', text: 'x-' }]);
    expect(made.looked).toBe(3);
    expect(made.capped).toBe(false);
    expect(made.moves).toHaveLength(3);
  });

  it('looks at no file when it was stopped already, and still says that it was stopped when the stop comes with the last file', async () => {
    const world = changesWorld();
    files(world.ops, 'a.txt', 'b.txt');
    const stopped = new AbortController();
    stopped.abort();
    let looks = 0;
    world.ops.onCall = (call) => {
      if (call === 'facts') looks += 1;
    };
    expect(
      await world.changes.planRename(
        { folder: 'downloads', selection: EVERY_FILE, steps: [{ op: 'prefix', text: 'x-' }] },
        'user',
        stopped.signal,
      ),
    ).toEqual({ ok: false, reason: 'stopped' });
    expect(looks).toBe(0);

    const late = changesWorld();
    files(late.ops, 'a.txt');
    const stop = new AbortController();
    late.ops.onCall = (call) => {
      if (call === 'facts') stop.abort();
    };
    expect(
      await late.changes.planRename(
        { folder: 'downloads', selection: EVERY_FILE, steps: [{ op: 'prefix', text: 'x-' }] },
        'user',
        stop.signal,
      ),
    ).toEqual({ ok: false, reason: 'stopped' });
  });
});

describe('when there is no plan that renames files', () => {
  const steps: RenameRequest['steps'] = [{ op: 'prefix', text: 'x-' }];

  it('says that nothing can be changed while something holds changes back, and looks at nothing', async () => {
    for (const reason of ['off', 'denied', 'read-only'] as const) {
      const world = changesWorld();
      files(world.ops, 'a.txt');
      world.hold.reason = reason;
      let looks = 0;
      world.ops.onCall = () => {
        looks += 1;
      };
      expect(await planOf(world, steps)).toEqual({ ok: false, reason: 'held', held: reason });
      expect(looks).toBe(0);
    }
  });

  it('refuses what the schema does not take, whoever sent it, before the disk is looked at', async () => {
    const world = changesWorld();
    files(world.ops, 'a.txt');
    let looks = 0;
    world.ops.onCall = () => {
      looks += 1;
    };
    const bad = [
      { folder: 'downloads', selection: EVERY_FILE, steps: [] },
      { folder: 'downloads', selection: EVERY_FILE, steps: [{ op: 'prefix', text: '..\\x' }] },
      { folder: 'downloads', selection: EVERY_FILE, steps: [{ op: 'run', command: 'calc' }] },
      { folder: 'downloads', selection: { kinds: [], extensions: ['.exe'], words: [] }, steps },
    ];
    for (const request of bad) {
      const result = await world.changes.planRename(request as never, 'user', world.signal);
      expect(result).toEqual({ ok: false, reason: 'bad-request' });
    }
    expect(looks).toBe(0);
  });

  it('says that the folder is not one of the folders of the user', async () => {
    const world = changesWorld();
    const result = await world.changes.planRename(
      { folder: 'windows', selection: EVERY_FILE, steps },
      'user',
      world.signal,
    );
    expect(result).toEqual({ ok: false, reason: 'no-such-folder' });
  });

  it('says that the folder cannot be changed when it is protected, or not on this PC, or cannot be read', async () => {
    const protectedWorld = changesWorld({ roots: [OWN_DATA, DOWNLOADS] });
    protectedWorld.ops.file(`${OWN_DATA}\\x.txt`, KB, LONG_AGO);
    const protectedResult = await protectedWorld.changes.planRename(
      { folder: 'beekeeper', selection: EVERY_FILE, steps },
      'user',
      protectedWorld.signal,
    );
    expect(protectedResult).toEqual({ ok: false, reason: 'protected' });

    const remote = changesWorld({ roots: ['E:\\Shared\\Downloads'] });
    remote.ops.file('E:\\Shared\\Downloads\\a.txt', KB, LONG_AGO);
    remote.ops.remote.add('e:');
    expect(
      await remote.changes.planRename(
        { folder: 'downloads', selection: EVERY_FILE, steps },
        'user',
        remote.signal,
      ),
    ).toEqual({ ok: false, reason: 'not-local' });

    const unreadable = changesWorld();
    files(unreadable.ops, 'a.txt');
    unreadable.ops.unreadable.add(unreadable.ops.key(DOWNLOADS));
    expect(await planOf(unreadable, steps)).toEqual({ ok: false, reason: 'unreadable' });
  });

  it('stops when it is stopped, and says that the folder could not be read when the disk throws', async () => {
    const stopped = changesWorld();
    files(stopped.ops, 'a.txt', 'b.txt');
    const controller = new AbortController();
    stopped.ops.onCall = (call) => {
      if (call === 'facts') controller.abort();
    };
    expect(
      await stopped.changes.planRename(
        { folder: 'downloads', selection: EVERY_FILE, steps },
        'user',
        controller.signal,
      ),
    ).toEqual({ ok: false, reason: 'stopped' });

    const broken = changesWorld();
    files(broken.ops, 'a.txt');
    broken.ops.onCall = (call, path) => {
      if (call === 'facts' && path.endsWith('a.txt'))
        throw new Error('the disk fell off the table');
    };
    expect(await planOf(broken, steps)).toEqual({
      ok: false,
      reason: 'unreadable',
      message: 'the disk fell off the table',
    });
  });
});
