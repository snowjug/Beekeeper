import { describe, expect, it } from 'vitest';
import {
  createUndoJournal,
  KEEP_MS,
  MAX_BATCHES,
  parseJournalFile,
  type UndoJournal,
} from '@main/hive/tools/files/changes/journal';
import type { JournalFile, UndoBatch } from '@main/hive/tools/files/changes/types';
import { memoryStorage } from '../../support/memoryJournal';

const DAY = 24 * 60 * 60 * 1000;

const batch = (id: string, at: number, over: Partial<UndoBatch> = {}): UndoBatch => ({
  id,
  at,
  kind: 'organize',
  root: 'C:\\Users\\me\\Downloads',
  rootReal: 'C:\\Users\\me\\Downloads',
  madeFolders: [],
  moves: [
    {
      from: 'C:\\Users\\me\\Downloads\\a.pdf',
      to: 'C:\\Users\\me\\Downloads\\Documents\\a.pdf',
      was: { id: 'v:1', sizeBytes: 1, modifiedAt: 1 },
      state: 'moved',
    },
  ],
  state: 'done',
  ...over,
});

function setup(options: { isPrivate?: () => boolean; now?: number } = {}) {
  const held = memoryStorage();
  const clock = { now: options.now ?? 100 * DAY };
  const journal = createUndoJournal({
    storage: held.storage,
    isPrivate: options.isPrivate ?? (() => false),
    now: () => clock.now,
  });
  return { ...held, clock, journal };
}

describe('the record that lets a change be undone', () => {
  it('is written whole before anything is done, and says whether it is on the disk', async () => {
    const { journal, state } = setup();
    const planned = batch('b1', 100 * DAY, { state: 'applying' });
    expect(await journal.begin(planned)).toBe(true);
    expect(state.file.batches).toEqual([planned]);
    expect(state.flushes).toBe(1);
  });

  it('says no when it could not be written, so that nothing is moved', async () => {
    const { journal, state } = setup();
    state.failFlush = true;
    expect(await journal.begin(batch('b1', 100 * DAY))).toBe(false);
    state.failFlush = false;
    state.throwOnUpdate = true;
    expect(await journal.begin(batch('b2', 100 * DAY))).toBe(false);
  });

  it('keeps what the change came to in the same record, and not a second one', async () => {
    const { journal, state } = setup();
    const first = batch('b1', 100 * DAY, { state: 'applying' });
    await journal.begin(first);
    await journal.save({ ...first, state: 'done' });
    expect(state.file.batches).toHaveLength(1);
    expect(state.file.batches[0]?.state).toBe('done');
  });

  it('does not share what it holds with whoever changes the batch afterwards', async () => {
    const { journal, state } = setup();
    const live = batch('b1', 100 * DAY);
    await journal.begin(live);
    const first = live.moves[0];
    if (first === undefined) throw new Error('no move');
    first.state = 'failed';
    expect(state.file.batches[0]?.moves[0]?.state).toBe('moved');
    const latest = journal.latest();
    if (latest?.moves[0] === undefined) throw new Error('no batch');
    latest.moves[0].state = 'undone';
    expect(state.file.batches[0]?.moves[0]?.state).toBe('moved');
  });

  it('gives the newest batch that has something to take back', async () => {
    const { journal } = setup();
    await journal.begin(batch('old', 90 * DAY));
    await journal.begin(batch('new', 99 * DAY));
    await journal.begin(batch('undone', 99.5 * DAY, { state: 'undone' }));
    expect(journal.latest()?.id).toBe('new');
  });

  it('has nothing to give when nothing was moved or everything was taken back', async () => {
    const { journal } = setup();
    expect(journal.latest()).toBeNull();
    await journal.begin(
      batch('b1', 99 * DAY, {
        moves: [
          { from: 'a', to: 'b', was: { id: 'v:1', sizeBytes: 1, modifiedAt: 1 }, state: 'skipped' },
        ],
      }),
    );
    expect(journal.latest()).toBeNull();
  });

  it('keeps a batch that was cut off, and one that was taken back in part', async () => {
    const { journal } = setup();
    await journal.begin(batch('cut', 98 * DAY, { state: 'applying' }));
    expect(journal.latest()?.id).toBe('cut');
    await journal.begin(batch('part', 99 * DAY, { state: 'partly-undone' }));
    expect(journal.latest()?.id).toBe('part');
  });

  it(`keeps ${String(MAX_BATCHES)} batches at most, the newest, and none older than thirty days`, async () => {
    const { journal, state, clock } = setup();
    for (let n = 0; n < MAX_BATCHES + 5; n += 1) {
      clock.now = 100 * DAY + n * 1000;
      await journal.begin(batch(`b${String(n)}`, clock.now));
    }
    expect(state.file.batches).toHaveLength(MAX_BATCHES);
    expect(state.file.batches[0]?.id).toBe('b5');
    clock.now = 100 * DAY + KEEP_MS + 100 * 1000;
    await journal.begin(batch('late', clock.now));
    expect(state.file.batches.map((entry) => entry.id)).toEqual(['late']);
  });

  it('keeps twenty batches and thirty days, whatever the constants say', async () => {
    const { journal, state, clock } = setup();
    for (let n = 0; n < 21; n += 1) {
      clock.now = 100 * DAY + n * 1000;
      await journal.begin(batch(`b${String(n)}`, clock.now));
    }
    expect(state.file.batches).toHaveLength(20);
    expect(state.file.batches[0]?.id).toBe('b1');

    // A batch of 30 days and a second ago is gone, and one of a second less than 30 days is kept.
    const fresh = setup();
    await fresh.journal.begin(batch('old', 100 * DAY));
    fresh.clock.now = 100 * DAY + 30 * DAY - 1000;
    await fresh.journal.begin(batch('edge', fresh.clock.now));
    expect(fresh.state.file.batches.map((entry) => entry.id)).toEqual(['old', 'edge']);
    fresh.clock.now = 100 * DAY + 30 * DAY + 1000;
    await fresh.journal.begin(batch('new', fresh.clock.now));
    expect(fresh.state.file.batches.map((entry) => entry.id)).toEqual(['edge', 'new']);
  });
});

describe('what is carried on of the records of a renaming that are pushed out', () => {
  const ROOT = 'C:\\Users\\me\\Downloads';
  const renaming = (id: string, at: number, more: boolean, file: string): UndoBatch =>
    batch(id, at, {
      kind: 'rename',
      asked: { request: 'r', next: 1, more },
      moves: [
        {
          from: `${ROOT}\\a.txt`,
          to: `${ROOT}\\x-a.txt`,
          was: { id: file, sizeBytes: 1, modifiedAt: 1 },
          state: 'moved',
        },
      ],
    });
  async function pushOut(journal: UndoJournal): Promise<void> {
    for (let n = 1; n <= MAX_BATCHES; n += 1) {
      await journal.save(batch(`b${String(n)}`, 100 * DAY + 10 + n));
    }
  }

  it('is their new names and files, kept as long as a record is', async () => {
    const { journal, state, clock } = setup();
    await journal.save(renaming('r1', 100 * DAY, true, 'v:9'));
    await pushOut(journal);
    expect(state.file.batches.map((entry) => entry.id)).not.toContain('r1');
    state.file = parseJournalFile(JSON.parse(JSON.stringify(state.file)));
    expect([...journal.doneBefore(ROOT, 'r').ids]).toEqual(['v:9']);
    expect([...journal.doneBefore(ROOT, 'r').names.keys()]).toEqual(['x-a.txt']);
    clock.now = 100 * DAY + KEEP_MS + 1;
    expect(journal.doneBefore(ROOT, 'r').ids.size).toBe(0);
    expect(await journal.expire()).toBe(true);
    expect(state.file.carried).toBeUndefined();
  });

  it('ends with a renaming that did all that was left, though it is pushed out too', async () => {
    const { journal, state } = setup();
    await journal.save(renaming('r1', 100 * DAY, true, 'v:9'));
    await journal.save(renaming('r2', 100 * DAY + 1, false, 'v:8'));
    await pushOut(journal);
    expect(state.file.carried).toBeUndefined();
    expect(journal.doneBefore(ROOT, 'r').ids.size).toBe(0);
  });
});

describe('a private session', () => {
  it('writes nothing to the disk, and still can take the change back', async () => {
    const privateSession = { on: true };
    const { journal, state } = setup({ isPrivate: () => privateSession.on });
    const live = batch('b1', 100 * DAY, { state: 'applying' });
    expect(await journal.begin(live)).toBe(true);
    await journal.save({ ...live, state: 'done' });
    expect(state.file.batches).toEqual([]);
    expect(state.flushes).toBe(0);
    expect(journal.latest()).toMatchObject({ id: 'b1', state: 'done' });
    // The session ends: what it kept is gone, and the next batch goes to the disk again.
    journal.endPrivateSession();
    privateSession.on = false;
    expect(journal.latest()).toBeNull();
    await journal.begin(batch('b2', 100 * DAY));
    expect(state.file.batches.map((entry) => entry.id)).toEqual(['b2']);
  });

  it('keeps writing a batch that was begun in a private session to memory, whatever the mode is now', async () => {
    const privateSession = { on: true };
    const { journal, state } = setup({ isPrivate: () => privateSession.on });
    const live = batch('b1', 100 * DAY, { state: 'applying' });
    await journal.begin(live);
    privateSession.on = false;
    await journal.save({ ...live, state: 'done' });
    expect(state.file.batches).toEqual([]);
  });

  it('does not put a batch of the disk into memory when a session is private later', async () => {
    const privateSession = { on: false };
    const { journal, state } = setup({ isPrivate: () => privateSession.on });
    const live = batch('b1', 100 * DAY, { state: 'applying' });
    await journal.begin(live);
    privateSession.on = true;
    await journal.save({ ...live, state: 'done' });
    expect(state.file.batches[0]?.state).toBe('done');
  });

  it('drops what a batch of a private session that has ended says afterwards, and neither writes it to the disk nor keeps it for an undo', async () => {
    const privateSession = { on: true };
    const { journal, state } = setup({ isPrivate: () => privateSession.on });
    const live = batch('b1', 100 * DAY, { state: 'applying' });
    await journal.begin(live);
    // The session ends while the files are still being moved: what the change comes to afterwards is nobody's record.
    journal.endPrivateSession();
    privateSession.on = false;
    expect(await journal.save({ ...live, state: 'done' })).toBe(true);
    expect(await journal.save({ ...live, state: 'partly-undone' })).toBe(true);
    expect(state.file.batches).toEqual([]);
    expect(state.flushes).toBe(0);
    expect(journal.latest()).toBeNull();
    // A batch of the session that comes next is written as any other, and is not mistaken for the one that ended.
    await journal.begin(batch('b2', 100 * DAY));
    expect(state.file.batches.map((entry) => entry.id)).toEqual(['b2']);
    expect(journal.latest()?.id).toBe('b2');
  });
});

describe('the document of the record', () => {
  it('is read back as it was written', () => {
    const file: JournalFile = { version: 1, batches: [batch('b1', 5)] };
    expect(parseJournalFile(JSON.parse(JSON.stringify(file)))).toEqual(file);
  });

  it('is read back for a renaming as well as for a sorting', () => {
    const file: JournalFile = {
      version: 1,
      batches: [batch('b1', 5, { kind: 'rename' }), batch('b2', 6, { kind: 'organize' })],
    };
    expect(parseJournalFile(JSON.parse(JSON.stringify(file)))).toEqual(file);
  });

  it.each([
    ['another version', { version: 2, batches: [] }],
    ['a batch without moves', { version: 1, batches: [{ id: 'b', at: 1 }] }],
    [
      'a state that nobody writes',
      { version: 1, batches: [batch('b', 1, { state: 'lost' as never })] },
    ],
    [
      'a kind of change that nobody makes',
      { version: 1, batches: [batch('b', 1, { kind: 'delete' as never })] },
    ],
    ['not an object', 'text'],
  ])('is refused when it is %s, which a store takes for a bad file', (_name, raw) => {
    expect(() => parseJournalFile(raw)).toThrow();
  });
});
