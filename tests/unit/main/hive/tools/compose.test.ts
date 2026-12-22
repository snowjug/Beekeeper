import { describe, expect, it } from 'vitest';
import { SettingsSchema } from '@shared/settings';
import { createHiveTools } from '@main/hive/tools/compose';
import type { AuditNote } from '@main/hive/tools/files/changes/engine';
import {
  changesDeps,
  DAY,
  DOCUMENTS,
  DOWNLOADS,
  KB,
  messyDownloads,
  NOW,
  PICTURES,
} from './support/changesHarness';
import { FakeOps } from './support/fakeOps';
import { fakeSearchPort } from './support/fakeSearchPort';
import { memoryStorage } from './support/memoryJournal';

const signal = new AbortController().signal;

function composed(patch: Record<string, unknown>, changes = changesDeps()) {
  return createHiveTools({
    files: fakeSearchPort({ roots: [DOCUMENTS, DOWNLOADS, PICTURES] }).port,
    settings: () => SettingsSchema.parse(patch),
    changes,
  });
}

describe('finding and removing copies, as the tools of this PC put it together (TO-08)', () => {
  const copies = (trashed: string[], ops: FakeOps, content = 'twin') => ({
    hashes: { hash: () => Promise.resolve(content) },
    trash: {
      trash: (path: string) => {
        trashed.push(path);
        ops.log.push(`trash ${path}`);
        ops.remove(path);
        return Promise.resolve(true);
      },
    },
    isFixed: () => Promise.resolve(true),
  });

  it.each([
    [
      'off while its own switch is, whatever the sorting is set to',
      { tools: { fileChanges: true, files: true } },
      'off',
    ],
    [
      'held by the permission to use files',
      { tools: { duplicates: true }, guardian: { fileAccess: 'deny' } },
      'denied',
    ],
    [
      'held in read-only mode',
      { tools: { duplicates: true }, guardian: { readOnly: true } },
      'read-only',
    ],
    ['free with its switch on', { tools: { duplicates: true } }, null],
  ])('is %s', (_why, patch, expected) => {
    const ops = new FakeOps();
    const hive = composed(patch, changesDeps({ ops, copies: copies([], ops) }));
    expect(hive.services.duplicates?.unavailable()).toBe(expected);
    expect(hive.services.duplicates?.folders()).toEqual(['Documents', 'Downloads', 'Pictures']);
  });

  it('is not there without the ports that read files and reach the Recycle Bin', () => {
    expect(composed({ tools: { duplicates: true } }).services.duplicates).toBeUndefined();
  });

  it('waits for a sorting that runs, so that no two changes of files run at once', async () => {
    const ops = new FakeOps();
    ops.file(`${DOWNLOADS}\\a.pdf`, KB, NOW - DAY);
    ops.file(`${DOCUMENTS}\\twin.txt`, 4, NOW - DAY);
    ops.file(`${DOCUMENTS}\\twin (1).txt`, 4, NOW - DAY);
    const trashed: string[] = [];
    const hive = composed(
      { tools: { fileChanges: true, duplicates: true } },
      changesDeps({ ops, now: () => NOW, copies: copies(trashed, ops) }),
    );
    const { changes, duplicates } = hive.services;
    if (changes === undefined || duplicates === undefined) throw new Error('no services');
    const sorting = await changes.plan({ folder: 'downloads', strategy: 'kind' }, 'user', signal);
    if (!sorting.ok) throw new Error('no plan');
    const found = await duplicates.find(
      { folder: 'documents', kinds: [], keep: 'original', scope: 'copies' },
      'user',
      signal,
    );
    if (!found.ok) throw new Error(found.reason);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const move = ops.move.bind(ops);
    ops.move = async (from, to, proceed) => {
      await gate;
      return move(from, to, proceed);
    };
    const first = changes.apply(sorting.plan.id, 'user', signal);
    const second = duplicates.apply(found.plan.id, 'user', signal);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(trashed).toEqual([]);
    release();
    await Promise.all([first, second]);
    expect(trashed).toEqual([`${DOCUMENTS}\\twin (1).txt`]);
    expect(ops.log.at(-1)).toContain('trash ');
  });
});

describe('what holds the changes of files back, as the tools of this PC put it together', () => {
  it.each([
    [
      'the switch is off, whatever else there is',
      { tools: { fileChanges: false }, guardian: { fileAccess: 'deny', readOnly: true } },
      'off',
    ],
    [
      'the switch of the search is on, and not the one of the changes',
      { tools: { files: true } },
      'off',
    ],
    [
      'the permission to use files is off, and read-only mode is on',
      { tools: { fileChanges: true }, guardian: { fileAccess: 'deny', readOnly: true } },
      'denied',
    ],
    [
      'read-only mode is on',
      { tools: { fileChanges: true }, guardian: { readOnly: true } },
      'read-only',
    ],
    ['nothing holds them back', { tools: { fileChanges: true } }, null],
  ])('says so when %s', (_why, patch, expected) => {
    expect(composed(patch).services.changes?.unavailable()).toBe(expected);
  });

  it('looks at the settings again at every question, so that a switch takes effect at once', async () => {
    let patch: Record<string, unknown> = { tools: { fileChanges: false } };
    const ops = new FakeOps();
    messyDownloads(ops);
    const hive = createHiveTools({
      files: fakeSearchPort({ roots: [DOCUMENTS, DOWNLOADS, PICTURES] }).port,
      settings: () => SettingsSchema.parse(patch),
      changes: changesDeps({ ops, now: () => NOW }),
    });
    const changes = hive.services.changes;
    if (changes === undefined) throw new Error('no service');
    const request = { folder: 'downloads', strategy: 'kind' } as const;
    expect(await changes.plan(request, 'user', signal)).toEqual({
      ok: false,
      reason: 'held',
      held: 'off',
    });
    patch = { tools: { fileChanges: true } };
    expect(await changes.plan(request, 'user', signal)).toMatchObject({ ok: true });
  });

  it('names the folders that it sorts as the user knows them, from the folders of the file port', () => {
    expect(composed({}).services.changes?.folders()).toEqual([
      'Documents',
      'Downloads',
      'Pictures',
    ]);
    const oneDrive = createHiveTools({
      files: fakeSearchPort({ roots: ['C:\\Users\\me\\OneDrive\\Documents', DOWNLOADS] }).port,
      settings: () => SettingsSchema.parse({}),
      changes: changesDeps(),
    });
    expect(oneDrive.services.changes?.folders()).toEqual(['Documents', 'Downloads']);
  });

  it('sorts the folders of the file port and no other', async () => {
    const ops = new FakeOps();
    messyDownloads(ops);
    const hive = createHiveTools({
      files: fakeSearchPort({ roots: [DOCUMENTS] }).port,
      settings: () => SettingsSchema.parse({ tools: { fileChanges: true } }),
      changes: changesDeps({ ops }),
    });
    expect(
      await hive.services.changes?.plan({ folder: 'downloads', strategy: 'kind' }, 'user', signal),
    ).toEqual({ ok: false, reason: 'no-such-folder' });
  });

  it('hands the engine what the app gave it: the clock, the places that are protected and the audit log', async () => {
    const ops = new FakeOps();
    messyDownloads(ops);
    const notes: AuditNote[] = [];
    let writable = true;
    const audit = (note: AuditNote): boolean => {
      if (writable) notes.push(note);
      return writable;
    };
    const request = { folder: 'downloads', strategy: 'kind' } as const;
    const hive = composed(
      { tools: { fileChanges: true } },
      changesDeps({ ops, now: () => NOW, audit }),
    );
    const changes = hive.services.changes;
    if (changes === undefined) throw new Error('no service');

    const first = await changes.plan(request, 'user', signal);
    if (!first.ok) throw new Error('no plan');
    expect(first.plan.createdAt).toBe(NOW);
    writable = false;
    expect(await changes.apply(first.plan.id, 'user', signal)).toEqual({
      ok: false,
      reason: 'no-record',
    });
    expect(ops.log).toEqual([]);

    writable = true;
    const second = await changes.plan(request, 'user', signal);
    if (!second.ok) throw new Error('no plan');
    expect(await changes.apply(second.plan.id, 'user', signal)).toMatchObject({
      ok: true,
      moved: 7,
    });
    expect(notes.map((note) => `${note.what}:${note.phase}:${String(note.files)}`)).toEqual([
      'organize:begin:7',
      'organize:end:7',
    ]);

    const guarded = composed(
      { tools: { fileChanges: true } },
      changesDeps({ ops, now: () => NOW, protectedPaths: () => [DOWNLOADS] }),
    );
    expect(await guarded.services.changes?.plan(request, 'user', signal)).toEqual({
      ok: false,
      reason: 'protected',
    });
  });
});

describe('what the tools of this PC do when a private session ends', () => {
  it('forgets the record of what the session moved, and the plans that were waiting for a yes', async () => {
    const ops = new FakeOps();
    messyDownloads(ops);
    const held = memoryStorage();
    let isPrivate = true;
    const hive = composed(
      { tools: { fileChanges: true } },
      changesDeps({ ops, storage: held.storage, isPrivate: () => isPrivate, now: () => NOW }),
    );
    const changes = hive.services.changes;
    if (changes === undefined) throw new Error('no service');
    const request = { folder: 'downloads', strategy: 'kind' } as const;
    const first = await changes.plan(request, 'user', signal);
    if (!first.ok) throw new Error('no plan');
    expect(await changes.apply(first.plan.id, 'user', signal)).toMatchObject({
      ok: true,
      moved: 7,
    });
    // Everything was sorted: a file that is new gives the second plan something to keep.
    ops.file(`${DOWNLOADS}\\new report.docx`, KB, NOW - DAY);
    const next = await changes.plan(request, 'user', signal);
    if (!next.ok) throw new Error('no plan');
    expect(held.state.file.batches).toEqual([]);
    expect(changes.lastChange()).not.toBeNull();
    expect(changes.peek(next.plan.id, 'user')).not.toBeNull();

    isPrivate = false;
    hive.endPrivateSession();
    expect(changes.lastChange()).toBeNull();
    expect(changes.peek(next.plan.id, 'user')).toBeNull();
    expect(await changes.apply(next.plan.id, 'user', signal)).toEqual({
      ok: false,
      reason: 'missing',
    });
  });

  it('has nothing to forget, and no service to change files, when the app gives the engine no disk', () => {
    const hive = createHiveTools({
      files: fakeSearchPort().port,
      settings: () => SettingsSchema.parse({ tools: { files: true, fileChanges: true } }),
    });
    expect(hive.services.changes).toBeUndefined();
    expect(() => {
      hive.endPrivateSession();
    }).not.toThrow();
    // The search is not touched by that.
    expect(hive.family.tools.map((tool) => tool.name)).toContain('search_files');
    expect(hive.services.files.unavailable()).toBeNull();
  });
});

describe('the rules of the user for Downloads, as the tools of this PC put them together', () => {
  const invoices = { folder: 'Invoices', extensions: ['pdf'], nameContains: ['invoice'] };

  it('say whether there are any, from the settings as they are right now', () => {
    let patch: Record<string, unknown> = { tools: { fileChanges: true } };
    const hive = createHiveTools({
      files: fakeSearchPort().port,
      settings: () => SettingsSchema.parse(patch),
      changes: changesDeps(),
    });
    expect(hive.services.changes?.hasRules()).toBe(false);
    patch = { tools: { fileChanges: true, downloadRules: [invoices] } };
    expect(hive.services.changes?.hasRules()).toBe(true);
  });

  it('sort Downloads when a plan asks for them, as the settings have them at that moment', async () => {
    const ops = new FakeOps();
    ops.file(`${DOWNLOADS}\\Invoice March.pdf`, KB, NOW - DAY);
    ops.file(`${DOWNLOADS}\\report.pdf`, KB, NOW - DAY);
    let patch: Record<string, unknown> = { tools: { fileChanges: true } };
    const hive = createHiveTools({
      files: fakeSearchPort({ roots: [DOCUMENTS, DOWNLOADS, PICTURES] }).port,
      settings: () => SettingsSchema.parse(patch),
      changes: changesDeps({ ops, now: () => NOW }),
    });
    const changes = hive.services.changes;
    if (changes === undefined) throw new Error('no service');
    const request = { folder: 'downloads', strategy: 'rules' } as const;
    expect(await changes.plan(request, 'user', signal)).toEqual({ ok: false, reason: 'no-rules' });

    patch = { tools: { fileChanges: true, downloadRules: [invoices] } };
    const planned = await changes.plan(request, 'user', signal);
    if (!planned.ok) throw new Error('no plan');
    expect(planned.plan.moves.map((move) => move.folder).sort()).toEqual(['Documents', 'Invoices']);
  });
});
