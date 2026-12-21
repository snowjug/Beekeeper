import { describe, expect, it } from 'vitest';
import { SettingsSchema } from '@shared/settings';
import { createHiveTools } from '@main/hive/tools/compose';
import { createUndoJournal } from '@main/hive/tools/files/changes/journal';
import type { UndoBatch } from '@main/hive/tools/files/changes/types';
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

describe('a sorting that is under way when the private session that it was asked in ends', () => {
  async function planFor(world: ChangesWorld) {
    const result = await world.changes.plan(
      { folder: 'downloads', strategy: 'kind' },
      'user',
      world.signal,
    );
    if (!result.ok) throw new Error(`no plan: ${result.reason}`);
    return result.plan;
  }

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
