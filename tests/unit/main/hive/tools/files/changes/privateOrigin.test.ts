import { describe, expect, it, vi } from 'vitest';
import type { AuditRecord } from '@shared/guardian/audit';
import type { RenameRequest } from '@shared/hive/tools/fileRename';
import { SettingsSchema } from '@shared/settings';
import { organizeFilesCommand } from '@main/commands/tools/organizeFiles';
import { createHiveTools } from '@main/hive/tools/compose';
import { fileChangesAudit } from '@main/hive/tools/files/changes/auditNotes';
import { createUndoJournal } from '@main/hive/tools/files/changes/journal';
import type { UndoBatch } from '@main/hive/tools/files/changes/types';
import { ConfirmationServiceImpl } from '@main/services/confirmation';
import { createFakeServices, runContext } from '../../../../commands/helpers';
import {
  changesDeps,
  changesWorld,
  DAY,
  DOCUMENTS,
  DOWNLOADS,
  KB,
  NOW,
  PICTURES,
  type ChangesWorld,
} from '../../support/changesHarness';
import { FakeOps } from '../../support/fakeOps';
import { fakeSearchPort } from '../../support/fakeSearchPort';
import { memoryStorage } from '../../support/memoryJournal';

const batch = (id: string): UndoBatch => ({
  id,
  at: NOW,
  kind: 'organize',
  root: DOWNLOADS,
  rootReal: DOWNLOADS,
  madeFolders: [],
  moves: [
    {
      from: `${DOWNLOADS}\\private-report.pdf`,
      to: `${DOWNLOADS}\\Documents\\private-report.pdf`,
      was: { id: 'vol1:1', sizeBytes: KB, modifiedAt: NOW - DAY },
      state: 'planned',
    },
  ],
  state: 'applying',
});

describe('a change that was admitted in a private session', () => {
  function journalWorld() {
    const held = memoryStorage();
    const session = { on: true };
    const journal = createUndoJournal({
      storage: held.storage,
      isPrivate: () => session.on,
      now: () => NOW,
    });
    return { held, session, journal };
  }

  it('is kept in memory when it is begun while the session goes on', async () => {
    const { held, journal } = journalWorld();
    const origin = journal.origin();
    expect(await journal.begin(batch('b1'), origin)).toBe(true);
    expect(held.state.file.batches).toEqual([]);
    expect(held.state.flushes).toBe(0);
    expect(journal.latest()?.id).toBe('b1');
  });

  it('is not begun at all when the session has ended since: it is no record of the next session, and nothing of it is written or kept', async () => {
    const { held, session, journal } = journalWorld();
    const origin = journal.origin();
    journal.endPrivateSession();
    session.on = false;
    expect(await journal.begin(batch('b1'), origin)).toBe(false);
    expect(held.state.file.batches).toEqual([]);
    expect(held.state.flushes).toBe(0);
    expect(journal.latest()).toBeNull();
    // Not even when another private session has begun by then.
    session.on = true;
    expect(await journal.begin(batch('b2'), origin)).toBe(false);
    expect(journal.latest()).toBeNull();
  });

  it('does not stop a change that was admitted outside a private session, even if one began and ended while it was being looked at', async () => {
    const { held, session, journal } = journalWorld();
    session.on = false;
    const origin = journal.origin();
    session.on = true;
    journal.endPrivateSession();
    session.on = false;
    expect(await journal.begin(batch('b1'), origin)).toBe(true);
    expect(held.state.file.batches.map((entry) => entry.id)).toEqual(['b1']);
  });

  it('is kept in memory too when it was admitted outside a private session and one has begun by the time it is begun', async () => {
    const { held, session, journal } = journalWorld();
    session.on = false;
    const origin = journal.origin();
    session.on = true;
    expect(await journal.begin(batch('b1'), origin)).toBe(true);
    expect(held.state.file.batches).toEqual([]);
    expect(journal.latest()?.id).toBe('b1');
  });

  it('is kept in memory when the mode is off again but nobody has told the journal that the session ended', async () => {
    const { held, session, journal } = journalWorld();
    const origin = journal.origin();
    session.on = false;
    expect(await journal.begin(batch('b1'), origin)).toBe(true);
    expect(held.state.file.batches).toEqual([]);
    expect(held.state.flushes).toBe(0);
    expect(journal.latest()?.id).toBe('b1');
  });

  it('is begun when it was admitted in a private session that came after another that had ended', async () => {
    const { held, journal } = journalWorld();
    journal.endPrivateSession();
    const origin = journal.origin();
    expect(await journal.begin(batch('b1'), origin)).toBe(true);
    expect(held.state.file.batches).toEqual([]);
    expect(journal.latest()?.id).toBe('b1');
  });
});

async function planFor(world: ChangesWorld) {
  const result = await world.changes.plan(
    { folder: 'downloads', strategy: 'kind' },
    'user',
    world.signal,
  );
  if (!result.ok) throw new Error(`no plan: ${result.reason}`);
  return result.plan;
}

describe('a sorting that is under way when the private session that it was asked in ends', () => {
  it('moves nothing and writes nothing when the session ends while the files are looked at, before the record is begun', async () => {
    const world = changesWorld();
    const source = `${DOWNLOADS}\\private-report.pdf`;
    const id = world.ops.file(source, KB, NOW - DAY);
    world.privateSession.on = true;
    const plan = await planFor(world);
    let ended = false;
    world.ops.onCall = (call, path) => {
      if (call === 'facts' && path === source && !ended) {
        ended = true;
        world.privateSession.on = false;
        world.journal.endPrivateSession();
      }
    };
    const result = await world.changes.apply(plan.id, 'user', world.signal);
    expect(ended).toBe(true);
    expect(result).toEqual({ ok: false, reason: 'no-record' });
    expect(world.ops.pathOf(id)).toBe(source);
    expect(world.storage.state.file.batches).toEqual([]);
    expect(world.storage.state.flushes).toBe(0);
    expect(world.changes.lastChange()).toBeNull();
    // The sorting that comes next is written as any other.
    world.privateSession.on = false;
    const next = await planFor(world);
    expect(await world.changes.apply(next.id, 'user', world.signal)).toMatchObject({
      ok: true,
      moved: 1,
    });
    expect(world.storage.state.file.batches).toHaveLength(1);
  });

  it('moves nothing and writes nothing when the session ends while the folder is looked at, before any file is', async () => {
    const world = changesWorld();
    const source = `${DOWNLOADS}\\private-report.pdf`;
    const id = world.ops.file(source, KB, NOW - DAY);
    world.privateSession.on = true;
    const plan = await planFor(world);
    world.ops.onCall = (call, path) => {
      if (call === 'realpath' && path === DOWNLOADS) {
        world.ops.onCall = null;
        world.privateSession.on = false;
        world.journal.endPrivateSession();
      }
    };
    expect(await world.changes.apply(plan.id, 'user', world.signal)).toEqual({
      ok: false,
      reason: 'no-record',
    });
    expect(world.ops.pathOf(id)).toBe(source);
    expect(world.storage.state.file.batches).toEqual([]);
    expect(world.storage.state.flushes).toBe(0);
  });

  it('writes no name of a file to the disk when the session ends during the preflight, as the tools of this PC put the engine together', async () => {
    const ops = new FakeOps();
    const source = `${DOWNLOADS}\\private-report.pdf`;
    ops.file(source, KB, NOW - DAY);
    const held = memoryStorage();
    let isPrivate = true;
    let counter = 0;
    const hive = createHiveTools({
      files: fakeSearchPort({ roots: [DOCUMENTS, DOWNLOADS, PICTURES] }).port,
      settings: () => SettingsSchema.parse({ tools: { fileChanges: true } }),
      changes: changesDeps({
        ops,
        storage: held.storage,
        isPrivate: () => isPrivate,
        now: () => NOW,
        newId: () => {
          counter += 1;
          return `id-${String(counter)}`;
        },
      }),
    });
    const changes = hive.services.changes;
    if (changes === undefined) throw new Error('no service');
    const signal = new AbortController().signal;
    const planned = await changes.plan({ folder: 'downloads', strategy: 'kind' }, 'user', signal);
    if (!planned.ok) throw new Error(`no plan: ${planned.reason}`);
    ops.onCall = (call, path) => {
      if (call === 'facts' && path === source) {
        isPrivate = false;
        hive.endPrivateSession();
        ops.onCall = null;
      }
    };
    expect(await changes.apply(planned.plan.id, 'user', signal)).toEqual({
      ok: false,
      reason: 'no-record',
    });
    expect(isPrivate).toBe(false);
    expect(held.state.file.batches).toEqual([]);
    expect(held.state.flushes).toBe(0);
    expect(JSON.stringify(held.state.file)).not.toContain('private-report');
    expect(changes.lastChange()).toBeNull();
    expect(ops.has(source)).toBe(true);
  });
});

describe('what the audit log is told of a change that was asked for in a private session that ends', () => {
  /** The engine over a disk in memory whose notes go to the adapter of the audit log, as the app puts them together, and a list of what the adapter writes. */
  function audited() {
    const records: AuditRecord[] = [];
    const session = { world: null as ChangesWorld | null };
    const audit = fileChangesAudit({
      append: (record) => {
        records.push(record);
      },
      isPrivate: () => session.world?.privateSession.on === true,
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    const world = changesWorld({ audit });
    session.world = world;
    return { world, records };
  }

  const REDACTED = [
    { type: 'system', actor: 'user', kind: 'file.move' },
    { type: 'result', actor: 'user', kind: 'file.move', outcome: 'ok' },
  ];

  it('writes no word of the sorting when the session ends while the folder is looked at, in the note that begins it or in the one that ends it', async () => {
    const { world, records } = audited();
    world.ops.file(`${DOWNLOADS}\\private-report.pdf`, KB, NOW - DAY);
    world.privateSession.on = true;
    const plan = await planFor(world);
    world.ops.onCall = (call, path) => {
      if (call === 'realpath' && path === DOWNLOADS) {
        world.ops.onCall = null;
        world.privateSession.on = false;
        world.journal.endPrivateSession();
      }
    };
    expect(await world.changes.apply(plan.id, 'user', world.signal)).toEqual({
      ok: false,
      reason: 'no-record',
    });
    expect(records).toEqual(REDACTED);
    expect(JSON.stringify(records)).not.toMatch(/Downloads|Sorting|Moved|\d+ files?/);
  });

  it('writes no word of the putting back when the session ends while the folder is looked at', async () => {
    const { world, records } = audited();
    world.ops.file(`${DOWNLOADS}\\private-report.pdf`, KB, NOW - DAY);
    world.privateSession.on = true;
    const plan = await planFor(world);
    await world.changes.apply(plan.id, 'user', world.signal);
    const last = world.changes.lastChange();
    if (last === null) throw new Error('no change to take back');
    records.length = 0;
    world.ops.onCall = (call, path) => {
      if (call === 'realpath' && path === DOWNLOADS) {
        world.ops.onCall = null;
        world.privateSession.on = false;
        world.journal.endPrivateSession();
      }
    };
    await world.changes.undo(last.id, world.signal);
    expect(records).toEqual(REDACTED);
    expect(JSON.stringify(records)).not.toMatch(/Downloads|Putting|Put back|\d+ files?/);
  });

  it('writes the words of a sorting that was asked for outside a private session, as it always did', async () => {
    const { world, records } = audited();
    world.ops.file(`${DOWNLOADS}\\report.pdf`, KB, NOW - DAY);
    const plan = await planFor(world);
    expect(await world.changes.apply(plan.id, 'user', world.signal)).toMatchObject({ ok: true });
    expect(records.map((record) => record.note)).toEqual([
      'Sorting up to 1 file in Downloads',
      'Moved 1 file in Downloads',
    ]);
  });

  it('leaves out the words of a note that says that it comes from a private session, whatever the mode is now', () => {
    const records: AuditRecord[] = [];
    const audit = fileChangesAudit({
      append: (record) => {
        records.push(record);
      },
      isPrivate: () => false,
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    audit({
      what: 'organize',
      phase: 'begin',
      files: 3,
      folder: 'Downloads',
      by: 'user',
      private: true,
    });
    audit({
      what: 'organize',
      phase: 'end',
      files: 0,
      folder: 'Downloads',
      by: 'user',
      private: true,
    });
    expect(records).toEqual(REDACTED);
  });

  it('writes no word when a private session begins while the folder is looked at', async () => {
    const { world, records } = audited();
    world.ops.file(`${DOWNLOADS}\\report.pdf`, KB, NOW - DAY);
    const plan = await planFor(world);
    world.ops.onCall = (call, path) => {
      if (call === 'realpath' && path === DOWNLOADS) {
        world.ops.onCall = null;
        world.privateSession.on = true;
      }
    };
    await world.changes.apply(plan.id, 'user', world.signal);
    expect(records).toEqual(REDACTED);
  });
});

describe('a plan that is being made when the private session that it is made in ends', () => {
  const RENAME: RenameRequest = {
    folder: 'downloads',
    selection: { kinds: [], extensions: [], words: [] },
    steps: [{ op: 'prefix', text: 'x-' }],
  };

  /** The engine as the tools of this PC put it together, over a disk in memory, in a private session that a test ends. */
  function toolsWorld() {
    const ops = new FakeOps();
    const source = `${DOWNLOADS}\\private-report.pdf`;
    ops.file(source, KB, NOW - DAY);
    const held = memoryStorage();
    const session = { private: true };
    let counter = 0;
    const hive = createHiveTools({
      files: fakeSearchPort({ roots: [DOCUMENTS, DOWNLOADS, PICTURES] }).port,
      settings: () => SettingsSchema.parse({ tools: { fileChanges: true } }),
      changes: changesDeps({
        ops,
        storage: held.storage,
        isPrivate: () => session.private,
        now: () => NOW,
        newId: () => {
          counter += 1;
          return `id-${String(counter)}`;
        },
      }),
    });
    const changes = hive.services.changes;
    if (changes === undefined) throw new Error('no service');
    /** What the application does when the private session ends: the mode goes off, and the engine is told. */
    const endSession = (): void => {
      session.private = false;
      hive.endPrivateSession();
    };
    /** Ends the session as the folder is first listed, which is while the plan is being made. */
    const endWhileListing = (): void => {
      ops.onCall = (call) => {
        if (call !== 'names') return;
        ops.onCall = null;
        endSession();
      };
    };
    return { ops, source, held, session, hive, changes, endSession, endWhileListing };
  }

  const signal = new AbortController().signal;

  it('is not kept, and is not shown, when the session ends while the folder is looked at: nothing could be applied outside the session', async () => {
    const { ops, source, held, session, changes, endWhileListing } = toolsWorld();
    endWhileListing();
    const planned = await changes.plan({ folder: 'downloads', strategy: 'kind' }, 'user', signal);
    expect(session.private).toBe(false);
    expect(planned).toEqual({ ok: false, reason: 'session-ended' });
    // No plan is there to be applied, whatever it is asked for, and nothing was written.
    expect(await changes.apply('id-1', 'user', signal)).toMatchObject({
      ok: false,
      reason: 'missing',
    });
    expect(ops.has(source)).toBe(true);
    expect(held.state.file.batches).toEqual([]);
    expect(held.state.flushes).toBe(0);
    expect(changes.lastChange()).toBeNull();
  });

  it('is not kept either when it renames files', async () => {
    const { ops, source, held, changes, endWhileListing } = toolsWorld();
    endWhileListing();
    expect(await changes.planRename(RENAME, 'user', signal)).toEqual({
      ok: false,
      reason: 'session-ended',
    });
    expect(await changes.apply('id-1', 'user', signal)).toMatchObject({ reason: 'missing' });
    expect(ops.has(source)).toBe(true);
    expect(JSON.stringify(held.state.file)).not.toContain('private-report');
  });

  it('asks no question and shows no name of a file when the bar plans it, and writes none to the disk', async () => {
    const { held, endWhileListing, hive } = toolsWorld();
    endWhileListing();
    const services = createFakeServices([], { tools: hive.services });
    const result = await organizeFilesCommand.run(
      { folder: 'downloads', strategy: 'kind' },
      runContext({ services }),
    );
    expect(result.cards.some((card) => card.kind === 'confirm')).toBe(false);
    const asked = (services.confirm.request as unknown as { mock: { calls: unknown[] } }).mock.calls
      .length;
    expect(asked).toBe(0);
    expect(JSON.stringify(result)).not.toContain('private-report');
    expect(JSON.stringify(held.state.file)).not.toContain('private-report');
    expect(held.state.flushes).toBe(0);
  });

  it('is not kept when another private session has begun by the time that the first one has ended', async () => {
    const { session, changes, ops, endSession } = toolsWorld();
    ops.onCall = (call) => {
      if (call !== 'names') return;
      ops.onCall = null;
      endSession();
      session.private = true;
    };
    expect(await changes.plan({ folder: 'downloads', strategy: 'kind' }, 'user', signal)).toEqual({
      ok: false,
      reason: 'session-ended',
    });
  });

  it('is kept while the session goes on, and what is applied from it is kept in memory only', async () => {
    const { held, changes } = toolsWorld();
    const planned = await changes.plan({ folder: 'downloads', strategy: 'kind' }, 'user', signal);
    if (!planned.ok) throw new Error(`no plan: ${planned.reason}`);
    expect(await changes.apply(planned.plan.id, 'user', signal)).toMatchObject({
      ok: true,
      moved: 1,
    });
    expect(held.state.file.batches).toEqual([]);
    expect(held.state.flushes).toBe(0);
    expect(changes.lastChange()).toMatchObject({ files: 1 });
  });

  it('is kept when it was made outside a private session, even if one began and ended while it was made', async () => {
    const { session, changes, ops, endSession } = toolsWorld();
    session.private = false;
    ops.onCall = (call) => {
      if (call !== 'names') return;
      ops.onCall = null;
      session.private = true;
      endSession();
    };
    const planned = await changes.plan({ folder: 'downloads', strategy: 'kind' }, 'user', signal);
    expect(planned).toMatchObject({ ok: true });
  });

  it('is told, when the session ends while the files are moved, as a sorting that cannot be undone: the card has no button for it', async () => {
    const { ops, source, hive, endSession } = toolsWorld();
    const confirm = new ConfirmationServiceImpl({ setTimer: () => 0, clearTimer: () => {} });
    const services = createFakeServices([], { tools: hive.services, confirm });
    const asked = await organizeFilesCommand.run(
      { folder: 'downloads', strategy: 'kind' },
      runContext({ services }),
    );
    const question = asked.cards.find((card) => card.kind === 'confirm');
    if (question?.kind !== 'confirm') throw new Error('no question was asked');
    ops.onCall = (call) => {
      if (call !== 'move') return;
      ops.onCall = null;
      endSession();
    };
    const outcome = await confirm.confirm(question.confirmId);
    const card = outcome.status === 'executed' ? outcome.card : undefined;
    expect(ops.has(source)).toBe(false);
    expect(card).toMatchObject({ kind: 'status', tone: 'warning', title: 'Moved 1 file' });
    if (card?.kind !== 'status') throw new Error('no card');
    expect(card.detail).toContain('private session ended');
    expect(card.detail).toContain('cannot be undone');
    expect(card.detail).not.toContain('Say "undo"');
    expect(card.actions).toBeUndefined();
    expect(JSON.stringify(card)).not.toContain('private-report');
  });
});
