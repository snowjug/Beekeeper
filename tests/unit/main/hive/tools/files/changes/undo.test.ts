import { describe, expect, it } from 'vitest';
import type { FileFacts, UndoBatch } from '@main/hive/tools/files/changes/types';
import { FakeOps } from '../../support/fakeOps';
import {
  changesWorld,
  DOCUMENTS,
  DOWNLOADS,
  KB,
  messyDownloads,
  NOW,
  OWN_DATA,
  type ChangesWorld,
} from '../../support/changesHarness';

async function sorted(world: ChangesWorld) {
  const plan = await world.changes.plan(
    { folder: 'downloads', strategy: 'kind' },
    'user',
    world.signal,
  );
  if (!plan.ok) throw new Error(`no plan: ${plan.reason}`);
  const result = await world.changes.apply(plan.plan.id, 'user', world.signal);
  if (!result.ok) throw new Error(`no apply: ${result.reason}`);
  return result;
}

/** Takes back the last change: the one that a question would have been asked about, by its identity. */
const undoLast = (world: ChangesWorld, signal = world.signal) =>
  world.changes.undo(world.changes.lastChange()?.id ?? 'no change', signal);

describe('taking the last change back', () => {
  it('puts every file where it was, and takes away the folders that the change made', async () => {
    const world = changesWorld();
    const ids = messyDownloads(world.ops);
    const before = world.ops.paths();
    await sorted(world);
    expect(world.ops.paths()).not.toEqual(before);
    const result = await undoLast(world);
    expect(result).toEqual({ ok: true, restored: 7, left: 0, stoppedBy: null });
    expect(world.ops.paths()).toEqual(before);
    expect(world.ops.pathOf(ids['report'] ?? '')).toBe(`${DOWNLOADS}\\Q3 report.docx`);
    expect(world.audits.at(-1)).toEqual({
      what: 'undo',
      phase: 'end',
      files: 7,
      folder: 'Downloads',
      by: 'user',
    });
  });

  it('writes to the audit log that it is about to put files back, and moves nothing when that cannot be written', async () => {
    const world = changesWorld();
    messyDownloads(world.ops);
    await sorted(world);
    world.audits.length = 0;
    world.auditFails.on = true;
    const before = world.ops.paths();
    expect(await undoLast(world)).toEqual({ ok: false, reason: 'no-record' });
    expect(world.ops.paths()).toEqual(before);
    world.auditFails.on = false;
    expect(await undoLast(world)).toMatchObject({ ok: true, restored: 7 });
    expect(
      world.audits.map((entry) => `${entry.what}:${entry.phase}:${String(entry.files)}`),
    ).toEqual(['undo:begin:7', 'undo:end:7']);
  });

  it('has nothing to take back twice, and nothing before a change was made', async () => {
    const world = changesWorld();
    expect(await undoLast(world)).toEqual({ ok: false, reason: 'nothing' });
    expect(world.changes.lastChange()).toBeNull();
    messyDownloads(world.ops);
    await sorted(world);
    expect(world.changes.lastChange()).toMatchObject({ at: NOW, root: DOWNLOADS, files: 7 });
    expect(world.changes.lastChange()?.id).toEqual(expect.stringMatching(/\S/));
    expect(await undoLast(world)).toMatchObject({ ok: true });
    expect(world.changes.lastChange()).toBeNull();
    expect(await world.changes.undo('id-2', world.signal)).toEqual({
      ok: false,
      reason: 'nothing',
    });
  });

  it('puts back a file that was edited since, and does not put back one that is not the file that was moved', async () => {
    const world = changesWorld();
    const ids = messyDownloads(world.ops);
    await sorted(world);
    // The user edited the report, and deleted the budget and made another file of the same name.
    world.ops.edit(`${DOWNLOADS}\\Documents\\Q3 report.docx`, 999, NOW + 1000);
    world.ops.remove(`${DOWNLOADS}\\Spreadsheets\\budget.xlsx`);
    const other = world.ops.file(`${DOWNLOADS}\\Spreadsheets\\budget.xlsx`, KB, NOW);
    const result = await undoLast(world);
    expect(result).toMatchObject({ ok: true, restored: 6, left: 1 });
    expect(world.ops.pathOf(ids['report'] ?? '')).toBe(`${DOWNLOADS}\\Q3 report.docx`);
    expect(world.ops.pathOf(other)).toBe(`${DOWNLOADS}\\Spreadsheets\\budget.xlsx`);
    // The folder with a file in it is not taken away.
    expect(world.ops.has(`${DOWNLOADS}\\Spreadsheets`)).toBe(true);
    expect(world.ops.has(`${DOWNLOADS}\\Documents`)).toBe(false);
  });

  it('does not put a file where another file is now', async () => {
    const world = changesWorld();
    const ids = messyDownloads(world.ops);
    await sorted(world);
    const occupant = world.ops.file(`${DOWNLOADS}\\cat.png`, 7 * KB, NOW);
    const asked: string[] = [];
    world.ops.onCall = (call, path) => {
      if (call === 'move') asked.push(path);
    };
    const result = await undoLast(world);
    expect(result).toMatchObject({ ok: true, restored: 6, left: 1 });
    // It does not even ask for the move of a file to a place that is taken: the disk would refuse it, and the check is its own.
    expect(asked).not.toContain(`${DOWNLOADS}\\Images\\cat.png`);
    expect(asked).toHaveLength(6);
    expect(world.ops.pathOf(occupant)).toBe(`${DOWNLOADS}\\cat.png`);
    expect(world.ops.pathOf(ids['photo2'] ?? '')).toBe(`${DOWNLOADS}\\Images\\cat.png`);
  });

  it('keeps a folder that the user put something in', async () => {
    const world = changesWorld();
    messyDownloads(world.ops);
    await sorted(world);
    world.ops.file(`${DOWNLOADS}\\Archives\\mine.txt`, KB, NOW);
    await undoLast(world);
    expect(world.ops.has(`${DOWNLOADS}\\Archives\\mine.txt`)).toBe(true);
    expect(world.ops.has(`${DOWNLOADS}\\Archives`)).toBe(true);
    expect(world.ops.has(`${DOWNLOADS}\\Images`)).toBe(false);
  });

  it('is held back by what holds changes back, and is stopped between two files', async () => {
    const world = changesWorld();
    messyDownloads(world.ops);
    await sorted(world);
    world.hold.reason = 'off';
    const before = world.ops.log.length;
    expect(await undoLast(world)).toEqual({
      ok: false,
      reason: 'held',
      held: 'off',
    });
    expect(world.ops.log).toHaveLength(before);
    world.hold.reason = null;

    const stop = new AbortController();
    let moves = 0;
    world.ops.afterMove = () => {
      moves += 1;
      if (moves === 3) stop.abort();
    };
    const partly = await undoLast(world, stop.signal);
    expect(partly).toMatchObject({ ok: true, restored: 3, stoppedBy: 'stop' });
    expect(world.storage.state.file.batches[0]?.state).toBe('partly-undone');
    // What is left is put back by the next one.
    world.ops.afterMove = null;
    const rest = await undoLast(world);
    expect(rest).toMatchObject({ ok: true, restored: 4, stoppedBy: null });
    expect(world.changes.lastChange()).toBeNull();
  });

  it('is held back when the hold begins in the middle', async () => {
    const world = changesWorld();
    messyDownloads(world.ops);
    await sorted(world);
    let moves = 0;
    world.ops.afterMove = () => {
      moves += 1;
      if (moves === 2) world.hold.reason = 'read-only';
    };
    expect(await undoLast(world)).toMatchObject({
      ok: true,
      restored: 2,
      stoppedBy: 'hold',
    });
  });

  it("refuses a folder that is not the user's, is protected, is not of this PC or is not where it was", async () => {
    const stranger = changesWorld();
    messyDownloads(stranger.ops);
    await sorted(stranger);
    stranger.roots.splice(0, stranger.roots.length, DOCUMENTS);
    expect(await undoLast(stranger)).toEqual({
      ok: false,
      reason: 'not-a-folder',
    });

    const guarded = changesWorld();
    messyDownloads(guarded.ops);
    await sorted(guarded);
    guarded.protectedList.push(DOWNLOADS);
    expect(await undoLast(guarded)).toEqual({ ok: false, reason: 'protected' });

    const mapped = changesWorld();
    messyDownloads(mapped.ops);
    await sorted(mapped);
    mapped.ops.remote.add('c:');
    expect(await undoLast(mapped)).toEqual({ ok: false, reason: 'not-local' });

    class Moved extends FakeOps {
      away = false;
      override realpath(path: string): Promise<string | null> {
        return this.away && path === DOWNLOADS
          ? Promise.resolve('D:\\Elsewhere')
          : super.realpath(path);
      }
    }
    const moved = changesWorld({ ops: new Moved() });
    messyDownloads(moved.ops);
    await sorted(moved);
    (moved.ops as Moved).away = true;
    expect(await undoLast(moved)).toEqual({ ok: false, reason: 'moved' });
  });

  it('does nothing when it is stopped before it begins', async () => {
    const world = changesWorld();
    messyDownloads(world.ops);
    await sorted(world);
    const stop = new AbortController();
    stop.abort();
    const before = world.ops.log.length;
    expect(await undoLast(world, stop.signal)).toEqual({ ok: false, reason: 'stopped' });
    expect(world.ops.log).toHaveLength(before);
  });

  it('takes back a change that was cut off, as the disk says it was done', async () => {
    const world = changesWorld();
    const { ops } = world;
    const a = ops.file(`${DOWNLOADS}\\a.pdf`, KB, NOW - 1000);
    const b = ops.file(`${DOWNLOADS}\\b.pdf`, KB, NOW - 1000);
    const c = ops.file(`${DOWNLOADS}\\c.pdf`, KB, NOW - 1000);
    // The record was written before the first move and never finished: every move says "planned". The disk says that two were made.
    const cut: UndoBatch = {
      id: 'cut',
      at: NOW,
      kind: 'organize',
      root: DOWNLOADS,
      rootReal: DOWNLOADS,
      madeFolders: [`${DOWNLOADS}\\Documents`],
      moves: [a, b, c].map((id, n) => ({
        from: `${DOWNLOADS}\\${'abc'[n] ?? ''}.pdf`,
        to: `${DOWNLOADS}\\Documents\\${'abc'[n] ?? ''}.pdf`,
        was: { id, sizeBytes: KB, modifiedAt: NOW - 1000 },
        state: 'planned' as const,
      })),
      state: 'applying',
    };
    await world.journal.begin(cut);
    await ops.makeFolder(`${DOWNLOADS}\\Documents`);
    await ops.move(`${DOWNLOADS}\\a.pdf`, `${DOWNLOADS}\\Documents\\a.pdf`);
    await ops.move(`${DOWNLOADS}\\b.pdf`, `${DOWNLOADS}\\Documents\\b.pdf`);
    expect(world.changes.lastChange()).toMatchObject({ root: DOWNLOADS, files: 3 });
    const result = await undoLast(world);
    expect(result).toEqual({ ok: true, restored: 2, left: 0, stoppedBy: null });
    expect(ops.pathOf(a)).toBe(`${DOWNLOADS}\\a.pdf`);
    expect(ops.pathOf(b)).toBe(`${DOWNLOADS}\\b.pdf`);
    expect(ops.pathOf(c)).toBe(`${DOWNLOADS}\\c.pdf`);
    expect(ops.has(`${DOWNLOADS}\\Documents`)).toBe(false);
    expect(world.changes.lastChange()).toBeNull();
  });

  it('takes back what a private session did, from memory', async () => {
    const world = changesWorld();
    messyDownloads(world.ops);
    const before = world.ops.paths();
    world.privateSession.on = true;
    await sorted(world);
    expect(world.storage.state.file.batches).toEqual([]);
    expect(await undoLast(world)).toMatchObject({ ok: true, restored: 7 });
    expect(world.ops.paths()).toEqual(before);
    expect(world.storage.state.file.batches).toEqual([]);
  });

  it('never throws what a disk throws, and still writes what it did', async () => {
    const world = changesWorld();
    messyDownloads(world.ops);
    await sorted(world);
    let moves = 0;
    world.ops.afterMove = () => {
      moves += 1;
      if (moves === 2) {
        world.ops.onCall = (call) => {
          if (call === 'facts') throw new Error('the disk fell off the table');
        };
      }
    };
    expect(await undoLast(world)).toMatchObject({
      ok: false,
      reason: 'failed',
      message: 'the disk fell off the table',
    });
    expect(world.storage.state.file.batches[0]?.state).toBe('partly-undone');
  });
});

describe('a yes to putting a change back is for the change that it was asked about', () => {
  /** Downloads sorted twice: the older change moves seven files, the newer one a file that came after. */
  async function twoChanges(world: ChangesWorld) {
    messyDownloads(world.ops);
    await sorted(world);
    const older = world.changes.lastChange();
    world.ops.file(`${DOWNLOADS}\\new report.docx`, KB, NOW - 24 * 60 * 60 * 1000);
    await sorted(world);
    const newer = world.changes.lastChange();
    if (older === null || newer === null) throw new Error('no change was made');
    expect(newer.id).not.toBe(older.id);
    expect([older.files, newer.files]).toEqual([7, 1]);
    return { older, newer };
  }

  it('does not put back an older change when a second question about the newer one is answered after the first', async () => {
    const world = changesWorld();
    const { older, newer } = await twoChanges(world);
    // Two questions were asked, one after the other, and both were about the newer change.
    expect(await world.changes.undo(newer.id, world.signal)).toMatchObject({
      ok: true,
      restored: 1,
    });
    const before = world.ops.paths();
    const audits = world.audits.length;
    expect(await world.changes.undo(newer.id, world.signal)).toEqual({
      ok: false,
      reason: 'not-the-last',
    });
    // The older change is where it was, and nothing was written about it: nobody was asked.
    expect(world.ops.paths()).toEqual(before);
    expect(world.audits).toHaveLength(audits);
    expect(world.changes.lastChange()).toMatchObject({ id: older.id, files: 7 });
  });

  it('puts back the newer change once when both answers come together', async () => {
    const world = changesWorld();
    const { older, newer } = await twoChanges(world);
    const [one, two] = await Promise.all([
      world.changes.undo(newer.id, world.signal),
      world.changes.undo(newer.id, world.signal),
    ]);
    expect(one).toMatchObject({ ok: true, restored: 1 });
    expect(two).toEqual({ ok: false, reason: 'not-the-last' });
    expect(world.changes.lastChange()).toMatchObject({ id: older.id, files: 7 });
  });

  it('refuses a question about the older change while a newer one is the last, and changes nothing', async () => {
    const world = changesWorld();
    const { older, newer } = await twoChanges(world);
    const before = world.ops.paths();
    expect(await world.changes.undo(older.id, world.signal)).toEqual({
      ok: false,
      reason: 'not-the-last',
    });
    expect(await world.changes.undo('not a change', world.signal)).toEqual({
      ok: false,
      reason: 'not-the-last',
    });
    expect(world.ops.paths()).toEqual(before);
    expect(world.changes.lastChange()?.id).toBe(newer.id);
  });

  it('lets the question about a change that was put back in part finish it, since it is still the last', async () => {
    const world = changesWorld();
    messyDownloads(world.ops);
    await sorted(world);
    const asked = world.changes.lastChange();
    if (asked === null) throw new Error('no change was made');
    const stop = new AbortController();
    let moves = 0;
    world.ops.afterMove = () => {
      moves += 1;
      if (moves === 3) stop.abort();
    };
    expect(await world.changes.undo(asked.id, stop.signal)).toMatchObject({
      ok: true,
      restored: 3,
      stoppedBy: 'stop',
    });
    world.ops.afterMove = null;
    expect(world.changes.lastChange()?.id).toBe(asked.id);
    expect(await world.changes.undo(asked.id, world.signal)).toMatchObject({
      ok: true,
      restored: 4,
    });
  });
});

/**
 * A disk on which a folder can be made a link after the files were put in it: what is asked about the folder itself says that it is a link (or only where it really leads), while a
 * file at its old path is still found there, as Windows finds it through a junction.
 */
class Relinked extends FakeOps {
  private readonly asLink = new Set<string>();
  private readonly leads = new Map<string, string>();

  /** The folder is a link to `target` now. */
  junction(path: string, target: string): this {
    this.asLink.add(this.key(path));
    this.leads.set(this.key(path), target);
    return this;
  }

  /** The folder is still a folder, but where it really is has changed. */
  moveReally(path: string, real: string): this {
    this.leads.set(this.key(path), real);
    return this;
  }

  override async facts(path: string): Promise<FileFacts | null> {
    const found = await super.facts(path);
    return found !== null && this.asLink.has(this.key(path)) ? { ...found, kind: 'other' } : found;
  }

  override realpath(path: string): Promise<string | null> {
    const real = this.leads.get(this.key(path));
    return real === undefined ? super.realpath(path) : Promise.resolve(real);
  }
}

describe('putting back from a folder that is not what it was when the files were put in it', () => {
  async function world(strategy: 'kind' | 'kind-and-month' = 'kind') {
    const w = changesWorld({ ops: new Relinked() });
    const ops = w.ops as Relinked;
    messyDownloads(ops);
    const plan = await w.changes.plan({ folder: 'downloads', strategy }, 'user', w.signal);
    if (!plan.ok) throw new Error(`no plan: ${plan.reason}`);
    const done = await w.changes.apply(plan.plan.id, 'user', w.signal);
    if (!done.ok) throw new Error(`no apply: ${done.reason}`);
    const moved: string[] = [];
    ops.onCall = (call, path) => {
      if (call === 'move') moved.push(path);
    };
    return { w, ops, moved };
  }

  it.each<[string, (ops: Relinked) => void]>([
    [
      'a link now',
      (ops) => {
        ops.junction(`${DOWNLOADS}\\Images`, 'D:\\Elsewhere\\Images');
      },
    ],
    [
      'a folder that leads out of the folder that was sorted',
      (ops) => {
        ops.moveReally(`${DOWNLOADS}\\Images`, 'D:\\Elsewhere\\Images');
      },
    ],
    [
      'a folder that leads into a place that Guardian protects',
      (ops) => {
        ops.moveReally(`${DOWNLOADS}\\Images`, `${OWN_DATA}\\Images`);
      },
    ],
    [
      'a folder that leads into the folder that was sorted itself',
      (ops) => {
        ops.moveReally(`${DOWNLOADS}\\Images`, DOWNLOADS);
      },
    ],
  ])(
    'leaves the files of a folder that is %s where they are, and puts back the others',
    async (_what, change) => {
      const { w, ops, moved } = await world();
      change(ops);
      const result = await undoLast(w);
      expect(result).toMatchObject({ ok: true, restored: 5, left: 2 });
      // Nothing was read of those files and nothing was moved: not so much as asked.
      expect(moved.filter((path) => path.includes('\\Images\\'))).toEqual([]);
      expect(ops.has(`${DOWNLOADS}\\Images\\holiday.jpg`)).toBe(true);
      expect(ops.has(`${DOWNLOADS}\\holiday.jpg`)).toBe(false);
      expect(ops.has(`${DOWNLOADS}\\Q3 report.docx`)).toBe(true);
    },
  );

  it('leaves the files of a folder that Guardian protects, even one that is a folder of the folder that was sorted, and puts back the others', async () => {
    const { w, ops, moved } = await world();
    w.protectedList.push(`${DOWNLOADS}\\Images`);
    expect(await undoLast(w)).toMatchObject({ ok: true, restored: 5, left: 2 });
    expect(moved.filter((path) => path.includes('\\Images\\'))).toEqual([]);
    expect(ops.has(`${DOWNLOADS}\\Images\\holiday.jpg`)).toBe(true);
  });

  it('looks at each folder once, however many files are in it', async () => {
    const { w, ops } = await world();
    const asked: string[] = [];
    ops.onCall = (call, path) => {
      if (call === 'realpath') asked.push(path);
    };
    await undoLast(w);
    expect(asked.filter((path) => path === `${DOWNLOADS}\\Images`)).toHaveLength(1);
  });

  it('leaves the files of a folder that leads out, when only the folder above the one that they are in does (a sorting by kind and by month)', async () => {
    const { w, ops, moved } = await world('kind-and-month');
    ops.junction(`${DOWNLOADS}\\Images`, 'D:\\Elsewhere\\Images');
    const result = await undoLast(w);
    expect(result).toMatchObject({ ok: true, restored: 5, left: 2 });
    expect(moved.filter((path) => path.includes('\\Images\\'))).toEqual([]);
  });

  it('refuses a record that names a place outside the folder that was sorted, however it came to be one', async () => {
    const w = changesWorld();
    const { ops } = w;
    const a = ops.file(`${DOWNLOADS}\\Documents\\a.docx`, KB, NOW - 1000);
    const b = ops.file('C:\\Windows\\b.docx', KB, NOW - 1000);
    const c = ops.file(`${DOWNLOADS}\\Documents\\Deeper\\c.docx`, KB, NOW - 1000);
    const d = ops.file(`${DOWNLOADS}\\Documents\\d.docx`, KB, NOW - 1000);
    // A folder that is empty and is not in the folder that was sorted, which the record says that the sorting made.
    ops.folder(`${DOCUMENTS}\\Empty`);
    const move = (id: string, from: string, to: string) => ({
      from,
      to,
      was: { id, sizeBytes: KB, modifiedAt: NOW - 1000 },
      state: 'moved' as const,
    });
    const tampered: UndoBatch = {
      id: 'tampered',
      at: NOW,
      kind: 'organize',
      root: DOWNLOADS,
      rootReal: DOWNLOADS,
      madeFolders: [`${DOCUMENTS}\\Empty`],
      moves: [
        // goes back to somewhere that is not the folder that was sorted
        move(a, `${DOCUMENTS}\\a.docx`, `${DOWNLOADS}\\Documents\\a.docx`),
        // comes from outside of the folder that was sorted
        move(b, `${DOWNLOADS}\\b.docx`, 'C:\\Windows\\b.docx'),
        // goes back to a folder inside the folder that was sorted, and not to the folder itself
        move(
          c,
          `${DOWNLOADS}\\Documents\\Deeper\\up.docx`,
          `${DOWNLOADS}\\Documents\\Deeper\\c.docx`,
        ),
        // an honest one
        move(d, `${DOWNLOADS}\\d.docx`, `${DOWNLOADS}\\Documents\\d.docx`),
      ],
      state: 'done',
    };
    await w.journal.begin(tampered);
    const result = await undoLast(w);
    expect(result).toMatchObject({ ok: true, restored: 1, left: 3 });
    expect(ops.pathOf(d)).toBe(`${DOWNLOADS}\\d.docx`);
    expect(ops.pathOf(a)).toBe(`${DOWNLOADS}\\Documents\\a.docx`);
    expect(ops.pathOf(b)).toBe('C:\\Windows\\b.docx');
    expect(ops.pathOf(c)).toBe(`${DOWNLOADS}\\Documents\\Deeper\\c.docx`);
    // And what the record says that the sorting made is not taken away when it is not in the folder that was sorted.
    expect(ops.has(`${DOCUMENTS}\\Empty`)).toBe(true);
  });

  it('still puts back from a folder that is where it was, whichever way the folder that was sorted is spelled', async () => {
    const real = 'D:\\Data\\Downloads';
    class Aliased extends FakeOps {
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
    const w = changesWorld({ ops: new Aliased() });
    messyDownloads(w.ops);
    await sorted(w);
    expect(await undoLast(w)).toMatchObject({ ok: true, restored: 7, left: 0 });
  });
});
