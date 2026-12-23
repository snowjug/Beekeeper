import { describe, expect, it, vi } from 'vitest';
import {
  SealedFile,
  SealedRejected,
  type SealedCodec,
  type SealedFileApi,
  type SealedLoad,
} from '@main/hive/extras/sealed/file';
import { SealedStore, type Change } from '@main/hive/extras/sealed/store';
import { MemoryWriteError } from '@main/memory/ports';
import { Draws, FakeCipher, FakeFiles, flush, gate } from '../support/fakes';

interface Counts {
  n: number;
  names: string[];
}

const EMPTY: Counts = { n: 0, names: [] };

const codec: SealedCodec<Counts> = {
  magic: 'BKTST',
  version: 1,
  maxBytes: 2_000,
  parse(raw) {
    if (typeof raw !== 'object' || raw === null) return null;
    const { n, names } = raw as { n?: unknown; names?: unknown };
    if (typeof n !== 'number' || !Number.isInteger(n) || !Array.isArray(names)) return null;
    return { n, names: names.map(String) };
  },
};

/** The change that counts one more, and says what the count is. */
const bump: Change<Counts, number> = (current) => ({
  kind: 'write',
  next: { ...current, n: current.n + 1 },
  result: current.n + 1,
});

/** A sealed file that is a value in memory, which a test can make fail, make slow, or leave in doubt. */
class FakeSealed implements SealedFileApi<Counts> {
  stored: Counts | null = null;
  load_: SealedLoad<Counts> | null = null;
  loads = 0;
  commits: Counts[] = [];
  freshened = 0;
  fail: 'none' | 'io' | 'unknown-outcome' | 'invalid' | 'full' = 'none';
  failStartFresh = false;
  active = 0;
  mostActive = 0;
  held: Promise<void> | null = null;
  beforeReplace: (() => void) | null = null;
  stale = false;
  retries = 0;

  load(): SealedLoad<Counts> {
    this.loads += 1;
    if (this.load_ !== null) return this.load_;
    return this.stored === null
      ? { state: 'absent' }
      : { state: 'ready', value: structuredClone(this.stored) };
  }

  async commit(value: Counts, mayReplace?: () => boolean): Promise<void> {
    this.active += 1;
    this.mostActive = Math.max(this.mostActive, this.active);
    try {
      if (this.fail === 'invalid') throw new SealedRejected('invalid');
      if (this.fail === 'full') throw new SealedRejected('full');
      this.commits.push(structuredClone(value));
      if (this.held !== null) await this.held;
      if (this.fail === 'io') throw new MemoryWriteError('io', 'disk full');
      this.beforeReplace?.();
      if (mayReplace?.() === false) throw new MemoryWriteError('refused', 'not put in place');
      this.stored = structuredClone(value);
      this.load_ = null;
      if (this.fail === 'unknown-outcome') throw new MemoryWriteError('unknown-outcome', 'maybe');
    } finally {
      this.active -= 1;
    }
  }

  startFresh(): void {
    if (this.failStartFresh) throw new MemoryWriteError('io', 'cannot move');
    this.freshened += 1;
    this.stored = null;
    this.load_ = null;
  }

  leftover(): boolean {
    return this.stale;
  }

  retryCleanup(): void {
    this.retries += 1;
  }
}

interface World {
  file: FakeSealed;
  store: SealedStore<Counts>;
  mode: { enabled: boolean; isPrivate: boolean };
  notices: number[];
}

function setup(options: { changed?: () => void } = {}): World {
  const file = new FakeSealed();
  const mode = { enabled: true, isPrivate: false };
  const notices: number[] = [];
  const store: SealedStore<Counts> = new SealedStore({
    file,
    empty: () => structuredClone(EMPTY),
    enabled: () => mode.enabled,
    isPrivate: () => mode.isPrivate,
    changed: () => {
      notices.push(store.view().value.n);
      options.changed?.();
    },
  });
  return { file, store, mode, notices };
}

const REFUSALS = ['locked', 'damaged', 'unavailable'] as const;

describe('SealedStore: what it holds', () => {
  it('has nothing, and has not written anything, until something is recorded', () => {
    const { store, file } = setup();
    expect(store.view()).toEqual({
      state: 'absent',
      enabled: true,
      private: false,
      value: EMPTY,
      problem: null,
    });
    expect(file.commits).toEqual([]);
  });

  it('records one change at a time, from the document as the one before it left it, and says what each came to', async () => {
    const { store, file, notices } = setup();
    const results = await Promise.all([store.record(bump), store.record(bump), store.record(bump)]);
    expect(results).toEqual([
      { ok: true, result: 1 },
      { ok: true, result: 2 },
      { ok: true, result: 3 },
    ]);
    expect(file.mostActive).toBe(1);
    expect(file.stored).toEqual({ n: 3, names: [] });
    expect(notices).toEqual([1, 2, 3]);
    expect(store.view().value.n).toBe(3);
  });

  it('writes nothing, and tells nobody, for a change that finds nothing to change', async () => {
    const { store, file, notices } = setup();
    const result = await store.record(() => ({ kind: 'same', result: 'nothing' }));
    expect(result).toEqual({ ok: true, result: 'nothing' });
    expect(file.commits).toEqual([]);
    expect(notices).toEqual([]);
  });

  it('refuses with the reason that a change gives, and changes nothing', async () => {
    const { store, file } = setup();
    expect(await store.record(() => ({ kind: 'refuse', reason: 'full' }))).toEqual({
      ok: false,
      reason: 'full',
    });
    expect(await store.edit(() => ({ kind: 'refuse', reason: 'not-found' }))).toEqual({
      ok: false,
      reason: 'not-found',
    });
    expect(file.commits).toEqual([]);
  });

  it('refuses a change that throws, as one that is invalid, and goes on with the ones behind it', async () => {
    const { store, file } = setup();
    const failing = store.record((): never => {
      throw new Error('a fault of the one who wrote the change');
    });
    const after = store.record(bump);
    expect(await failing).toEqual({ ok: false, reason: 'invalid' });
    expect(await after).toEqual({ ok: true, result: 1 });
    expect(file.stored?.n).toBe(1);
  });

  it('does not record while the switch is off or a private session is on, and the page may still edit when the switch is off', async () => {
    const { store, file, mode } = setup();
    mode.enabled = false;
    expect(await store.record(bump)).toEqual({ ok: false, reason: 'off' });
    expect(await store.edit(bump)).toEqual({ ok: true, result: 1 });
    mode.enabled = true;
    mode.isPrivate = true;
    expect(await store.record(bump)).toEqual({ ok: false, reason: 'private' });
    expect(await store.edit(bump)).toEqual({ ok: false, reason: 'private' });
    expect(await store.forgetAll()).toEqual({ ok: false, reason: 'private' });
    expect(file.commits).toHaveLength(1);
  });

  it('puts nothing in place when a private session began while the write waited, and says that it is private', async () => {
    const { store, file, mode, notices } = setup();
    const hold = gate();
    file.held = hold.promise;
    const waiting = store.record(bump);
    await flush();
    mode.isPrivate = true;
    hold.open();
    expect(await waiting).toEqual({ ok: false, reason: 'private' });
    expect(file.stored).toBeNull();
    expect(notices).toEqual([]);
    mode.isPrivate = false;
    expect(store.view().value).toEqual(EMPTY);
  });

  it('puts nothing in place when the switch was turned off while the write waited, and says that it is off', async () => {
    const { store, file, mode } = setup();
    const hold = gate();
    file.held = hold.promise;
    const waiting = store.record(bump);
    await flush();
    mode.enabled = false;
    hold.open();
    expect(await waiting).toEqual({ ok: false, reason: 'off' });
    expect(file.stored).toBeNull();
  });

  it('is as it was when a write fails, and tells the page, once, that the last change could not be kept (c-wire F2, c-adv F4)', async () => {
    const { store, file, notices } = setup();
    await store.record(bump);
    expect(store.view().problem).toBeNull();
    file.fail = 'io';
    expect(await store.record(bump)).toEqual({ ok: false, reason: 'write-failed' });
    expect(store.view().value.n).toBe(1);
    expect(store.view().problem).toBe('write-failed');
    // The document is as it was, and the page was told of the problem and not of a change of the document.
    expect(notices).toEqual([1, 1]);
    // Another failure is the same problem: it is not told again.
    expect(await store.record(bump)).toEqual({ ok: false, reason: 'write-failed' });
    expect(notices).toEqual([1, 1]);
  });

  it('says to the log each time that a change could not be kept, with nothing of the change', async () => {
    const failed = vi.fn();
    const file = new FakeSealed();
    const store = new SealedStore<Counts>({
      file,
      empty: () => structuredClone(EMPTY),
      enabled: () => true,
      isPrivate: () => false,
      failed,
    });
    file.fail = 'io';
    await store.record(bump);
    await store.edit(bump);
    file.fail = 'invalid';
    await store.record(bump);
    expect(failed.mock.calls).toEqual([['write-failed'], ['write-failed'], ['write-failed']]);
  });

  it('keeps nothing said of a change that fails to be told: a log that throws does not change what the change answers', async () => {
    const file = new FakeSealed();
    const store = new SealedStore<Counts>({
      file,
      empty: () => structuredClone(EMPTY),
      enabled: () => true,
      isPrivate: () => false,
      failed: () => {
        throw new Error('the log is gone');
      },
    });
    file.fail = 'io';
    expect(await store.record(bump)).toEqual({ ok: false, reason: 'write-failed' });
  });

  it('clears the problem when a change is kept, and tells the page', async () => {
    const { store, file, notices } = setup();
    file.fail = 'io';
    await store.record(bump);
    expect(store.view().problem).toBe('write-failed');
    notices.length = 0;
    file.fail = 'none';
    expect(await store.record(bump)).toEqual({ ok: true, result: 1 });
    expect(store.view().problem).toBeNull();
    expect(notices).toEqual([1]);
  });

  it('is not a problem when the switch, the private session or an older ticket refuses: that is no failure of the disk', async () => {
    const { store, file, mode } = setup();
    mode.enabled = false;
    expect(await store.record(bump)).toEqual({ ok: false, reason: 'off' });
    mode.enabled = true;
    mode.isPrivate = true;
    expect(await store.record(bump)).toEqual({ ok: false, reason: 'private' });
    mode.isPrivate = false;
    const ticket = store.epoch;
    store.modeChanged();
    expect(await store.record(bump, ticket)).toEqual({ ok: false, reason: 'stale' });
    expect(store.view().problem).toBeNull();
    expect(file.commits).toEqual([]);
  });

  it('says that it is not known when the file may or may not have been replaced, and clears it when a change is kept', async () => {
    const { store, file } = setup();
    file.fail = 'unknown-outcome';
    await store.record(bump);
    expect(store.view().problem).toBe('unknown-outcome');
    file.fail = 'none';
    await store.record(bump);
    expect(store.view().problem).toBeNull();
  });

  it('clears the problem when a document that cannot be had is begun again', async () => {
    const file = new FakeSealed();
    // A page that does not look at the document when it is told: the file is read again at the next use.
    const store = new SealedStore<Counts>({
      file,
      empty: () => structuredClone(EMPTY),
      enabled: () => true,
      isPrivate: () => false,
      changed: () => undefined,
    });
    file.fail = 'unknown-outcome';
    await store.record(bump);
    file.fail = 'none';
    // What the file holds now cannot be had.
    file.load_ = { state: 'damaged', reason: 'tag' };
    expect(await store.startFresh()).toEqual({ ok: true, result: undefined });
    expect(store.view().problem).toBeNull();
  });

  it('says that it is not sure, tells the page, and reads the file again, when the file may or may not have been replaced', async () => {
    const { store, file, notices } = setup();
    await store.record(bump);
    notices.length = 0;
    file.fail = 'unknown-outcome';
    const loads = file.loads;
    expect(await store.record(bump)).toEqual({ ok: false, reason: 'unknown-outcome' });
    // The page was told, and what it asks then is read from the file: the file did take the new document.
    expect(notices).toEqual([2]);
    expect(file.loads).toBeGreaterThan(loads);
    file.fail = 'none';
    expect(store.view().value.n).toBe(2);
  });

  it('refuses before the disk is touched a document that the file will not seal, and says why', async () => {
    const { store, file } = setup();
    file.fail = 'invalid';
    expect(await store.record(bump)).toEqual({ ok: false, reason: 'invalid' });
    file.fail = 'full';
    expect(await store.record(bump)).toEqual({ ok: false, reason: 'full' });
    expect(store.view().value).toEqual(EMPTY);
  });

  it.each(REFUSALS)(
    'refuses every change of a document that is %s, and shows it empty',
    async (state) => {
      const { store, file } = setup();
      file.load_ = state === 'damaged' ? { state, reason: 'tag' } : { state };
      expect(store.view()).toMatchObject({ state, value: EMPTY });
      expect(await store.record(bump)).toEqual({ ok: false, reason: state });
      expect(await store.edit(bump)).toEqual({ ok: false, reason: state });
      expect(await store.forgetAll()).toEqual({ ok: false, reason: state });
      expect(file.commits).toEqual([]);
    },
  );

  it('reads an unavailable file again at the next look', () => {
    const { store, file } = setup();
    file.load_ = { state: 'unavailable' };
    expect(store.view().state).toBe('unavailable');
    file.load_ = null;
    file.stored = { n: 4, names: [] };
    expect(store.view()).toMatchObject({ state: 'ready', value: { n: 4 } });
  });

  it('tries again to remove a leftover at every look at a document that it already holds', () => {
    const { store, file } = setup();
    store.view();
    const before = file.retries;
    store.view();
    store.view();
    expect(file.retries).toBe(before + 2);
  });

  it('says in its answer that an older copy of the file stands', async () => {
    const { store, file } = setup();
    file.stale = true;
    expect(await store.record(bump)).toEqual({ ok: true, result: 1, leftover: true });
    expect(store.leftover()).toBe(true);
  });
});

describe('SealedStore: forgetting', () => {
  it('has nothing to forget in a document that was never written, and makes no file for it', async () => {
    const { store, file } = setup();
    expect(await store.forgetAll()).toEqual({ ok: true, result: undefined });
    expect(file.commits).toEqual([]);
  });

  it('puts the document with nothing in it in place of the file, and that is what is held', async () => {
    const { store, file } = setup();
    await store.record(bump);
    expect(await store.forgetAll()).toEqual({ ok: true, result: undefined });
    expect(file.stored).toEqual(EMPTY);
    expect(store.view().value).toEqual(EMPTY);
  });

  it('forgets what was recorded before it was asked, and is not undone by what was recorded after it was queued', async () => {
    const { store, file } = setup();
    const hold = gate();
    file.held = hold.promise;
    const before = store.record(bump);
    const forget = store.forgetAll();
    const after = store.record(bump);
    hold.open();
    await Promise.all([before, forget, after]);
    // Each ran in its turn: the first was forgotten, and the last is the only thing kept.
    expect(file.stored).toEqual({ n: 1, names: [] });
  });

  it('may forget while the switch is off: the page is the user', async () => {
    const { store, mode } = setup();
    await store.record(bump);
    mode.enabled = false;
    expect(await store.forgetAll()).toEqual({ ok: true, result: undefined });
    expect(store.view().value).toEqual(EMPTY);
  });
});

describe('SealedStore: starting again', () => {
  it('puts the files of a document that cannot be had aside, and begins with nothing', async () => {
    const { store, file, notices } = setup();
    file.load_ = { state: 'locked' };
    expect(await store.startFresh()).toEqual({ ok: true, result: undefined });
    expect(file.freshened).toBe(1);
    expect(store.view().state).toBe('absent');
    expect(notices).toHaveLength(1);
  });

  it('does not put aside the files of a document that is ready or absent, or in a private session', async () => {
    const { store, file, mode } = setup();
    expect(await store.startFresh()).toEqual({ ok: false, reason: 'invalid' });
    await store.record(bump);
    expect(await store.startFresh()).toEqual({ ok: false, reason: 'invalid' });
    file.load_ = { state: 'damaged', reason: 'schema' };
    store.modeChanged();
    mode.isPrivate = true;
    expect(await store.startFresh()).toEqual({ ok: false, reason: 'private' });
    expect(file.freshened).toBe(0);
  });

  it('says that it could not, and goes on as it was, when the files cannot be put aside', async () => {
    const { store, file } = setup();
    file.load_ = { state: 'damaged', reason: 'tag' };
    file.failStartFresh = true;
    expect(await store.startFresh()).toEqual({ ok: false, reason: 'write-failed' });
    expect(store.view().state).toBe('damaged');
  });
});

describe('SealedStore: the epoch, which says that what was begun is not recorded any more', () => {
  it('does not move for an ordinary change, and moves for a change of the switch or of the private session that it sees', async () => {
    const { store, mode } = setup();
    const first = store.epoch;
    await store.record(bump);
    await store.record(bump);
    expect(store.epoch).toBe(first);
    mode.isPrivate = true;
    const second = store.epoch;
    expect(second).toBeGreaterThan(first);
    expect(store.epoch).toBe(second);
    mode.isPrivate = false;
    mode.enabled = false;
    expect(store.epoch).toBeGreaterThan(second);
  });

  it('counts a change that was undone before it was looked at, when it is told of it', () => {
    const { store } = setup();
    const before = store.epoch;
    store.modeChanged();
    store.modeChanged();
    expect(store.epoch).toBe(before + 2);
  });

  it('refuses as stale a record whose ticket is from before a private session began and ended', async () => {
    const { store, file, mode } = setup();
    const ticket = store.epoch;
    // The session began and ended between the two looks: nothing in the mode shows it, and whoever changes the mode says so.
    mode.isPrivate = true;
    store.modeChanged();
    mode.isPrivate = false;
    store.modeChanged();
    expect(await store.record(bump, ticket)).toEqual({ ok: false, reason: 'stale' });
    expect(file.commits).toEqual([]);
    // A ticket taken after it is good.
    expect(await store.record(bump, store.epoch)).toEqual({ ok: true, result: 1 });
  });

  it('refuses as stale a record that was asked for before an erase was asked for, though the erase has not had its turn', async () => {
    const { store, file } = setup();
    await store.record(bump);
    const hold = gate();
    file.held = hold.promise;
    const ticket = store.epoch;
    const blocker = store.record(bump);
    await flush();
    const waiting = store.record(bump, ticket);
    const erase = store.forgetAll();
    hold.open();
    await blocker;
    expect(await waiting).toEqual({ ok: false, reason: 'stale' });
    await erase;
    expect(file.stored).toEqual(EMPTY);
  });

  it('refuses as stale a record whose ticket stopped being good while the write waited, right before the file is put in place', async () => {
    const { store, file, mode } = setup();
    const ticket = store.epoch;
    const hold = gate();
    file.held = hold.promise;
    const waiting = store.record(bump, ticket);
    await flush();
    // The switch was turned off and on again: it is on, and it is not what the record was begun under.
    mode.enabled = false;
    store.modeChanged();
    mode.enabled = true;
    store.modeChanged();
    hold.open();
    expect(await waiting).toEqual({ ok: false, reason: 'stale' });
    expect(file.stored).toBeNull();
  });

  it('asks the extra word of the one who records, at its turn and right before the file is put in place, and refuses as stale when it says no (c-cor F2)', async () => {
    const { store, file } = setup();
    const word = { good: true };
    // At its turn.
    word.good = false;
    expect(await store.record(bump, undefined, () => word.good)).toEqual({
      ok: false,
      reason: 'stale',
    });
    expect(file.stored).toBeNull();
    // While the write waits.
    word.good = true;
    const hold = gate();
    file.held = hold.promise;
    const waiting = store.record(bump, undefined, () => word.good);
    await flush();
    word.good = false;
    hold.open();
    expect(await waiting).toEqual({ ok: false, reason: 'stale' });
    expect(file.stored).toBeNull();
    // And when it says yes, it is made as it always was.
    file.held = null;
    word.good = true;
    expect(await store.record(bump, undefined, () => word.good)).toEqual({ ok: true, result: 1 });
  });

  it('does not refuse a record that has no ticket for anything but the mode', async () => {
    const { store } = setup();
    store.modeChanged();
    expect(await store.record(bump)).toEqual({ ok: true, result: 1 });
  });
});

describe('SealedStore: forgetting a part, which voids what was begun before it as forgetting all does', () => {
  const forgetNames: Change<Counts, string> = (current) => ({
    kind: 'write',
    next: { ...current, names: [] },
    result: 'forgotten',
  });

  it('moves the epoch when it is asked for, and an ordinary edit of the user does not', async () => {
    const { store } = setup();
    const ticket = store.epoch;
    await store.edit(bump);
    expect(store.epoch).toBe(ticket);
    const forgetting = store.forgetSome(forgetNames);
    expect(store.epoch).toBeGreaterThan(ticket);
    await forgetting;
  });

  it('refuses as stale a record that was asked for before it, though it has not had its turn, and then does what it was asked', async () => {
    const { store, file } = setup();
    await store.record((current) => ({
      kind: 'write',
      next: { n: current.n + 1, names: ['kept'] },
      result: 1,
    }));
    const hold = gate();
    file.held = hold.promise;
    const ticket = store.epoch;
    const blocker = store.record(bump);
    await flush();
    const waiting = store.record(bump, ticket);
    const forgetting = store.forgetSome(forgetNames);
    hold.open();
    await blocker;
    expect(await waiting).toEqual({ ok: false, reason: 'stale' });
    expect(await forgetting).toEqual({ ok: true, result: 'forgotten' });
    expect(file.stored).toEqual({ n: 2, names: [] });
  });

  it('is refused in a private session as an edit is, and is made while the switch is off', async () => {
    const { store, file, mode } = setup();
    await store.record(bump);
    mode.isPrivate = true;
    expect(await store.forgetSome(forgetNames)).toEqual({ ok: false, reason: 'private' });
    mode.isPrivate = false;
    mode.enabled = false;
    expect(await store.forgetSome(forgetNames)).toEqual({ ok: true, result: 'forgotten' });
    expect(file.stored).toEqual({ n: 1, names: [] });
  });
});

describe('SealedStore: a request of the user belongs to the moment that it is asked for (c-adv 230132 F1)', () => {
  /** Holds the file, so that what is asked for next waits for a write that is not over. */
  async function behindAWrite(earlierIs: 'record' | 'edit' = 'record') {
    const world = setup();
    const hold = gate();
    world.file.held = hold.promise;
    const earlier = earlierIs === 'record' ? world.store.record(bump) : world.store.edit(bump);
    await flush();
    return { ...world, hold, earlier };
  }

  it('refuses an edit that is asked for in a private session as it is asked for, and not when its turn comes, which may be after the session has ended', async () => {
    const { store, file, mode, hold, earlier } = await behindAWrite();
    mode.isPrivate = true;
    store.modeChanged();
    const asked = store.edit(bump);
    mode.isPrivate = false;
    store.modeChanged();
    hold.open();
    await earlier;
    expect(await asked).toEqual({ ok: false, reason: 'private' });
    // Only the write that was ahead of it is in the file.
    expect(file.stored).toEqual({ n: 1, names: [] });
    expect(file.commits).toHaveLength(1);
  });

  it('refuses a forget of a part that is asked for in a private session as it is asked for, and erases nothing later', async () => {
    const { store, file, mode, hold, earlier } = await behindAWrite();
    mode.isPrivate = true;
    store.modeChanged();
    const asked = store.forgetSome((current) => ({
      kind: 'write',
      next: { ...current, names: [] },
      result: 'forgotten',
    }));
    mode.isPrivate = false;
    store.modeChanged();
    hold.open();
    await earlier;
    expect(await asked).toEqual({ ok: false, reason: 'private' });
    expect(file.commits).toHaveLength(1);
  });

  it.each([
    ['forgets everything', (store: SealedStore<Counts>) => store.forgetAll()],
    ['starts afresh', (store: SealedStore<Counts>) => store.startFresh()],
  ])(
    'refuses a request that %s when it is asked for in a private session, as it is asked for',
    async (_what, ask) => {
      const { store, file, mode, hold, earlier } = await behindAWrite();
      mode.isPrivate = true;
      store.modeChanged();
      const asked = ask(store);
      mode.isPrivate = false;
      store.modeChanged();
      hold.open();
      await earlier;
      expect(await asked).toEqual({ ok: false, reason: 'private' });
      expect(file.stored).toEqual({ n: 1, names: [] });
      expect(file.freshened).toBe(0);
    },
  );

  it('refuses as stale an edit that was asked for before a private session began and ended while it waited', async () => {
    const { store, file, mode, hold, earlier } = await behindAWrite();
    const asked = store.edit(bump);
    mode.isPrivate = true;
    store.modeChanged();
    mode.isPrivate = false;
    store.modeChanged();
    hold.open();
    await earlier;
    expect(await asked).toEqual({ ok: false, reason: 'stale' });
    expect(file.stored).toEqual({ n: 1, names: [] });
  });

  it('refuses an edit, right before the file is put in place, when a private session began while it was written', async () => {
    const { store, file, mode } = setup();
    const hold = gate();
    file.held = hold.promise;
    const asked = store.edit(bump);
    await flush();
    mode.isPrivate = true;
    store.modeChanged();
    hold.open();
    expect(await asked).toEqual({ ok: false, reason: 'private' });
    expect(file.stored).toBeNull();
  });

  it('says that an edit is stale, and not that learning is off, when a private session came and went while it was written with the switch off', async () => {
    const { store, file, mode } = setup();
    mode.enabled = false;
    const hold = gate();
    file.held = hold.promise;
    const asked = store.edit(bump);
    await flush();
    mode.isPrivate = true;
    store.modeChanged();
    mode.isPrivate = false;
    store.modeChanged();
    hold.open();
    expect(await asked).toEqual({ ok: false, reason: 'stale' });
    expect(file.stored).toBeNull();
  });

  it('keeps an edit that waited while the switch was turned off and on, and an edit that is asked for with the switch off: the page may change what is no longer used', async () => {
    const { store, file, mode, hold, earlier } = await behindAWrite('edit');
    const waiting = store.edit(bump);
    mode.enabled = false;
    store.modeChanged();
    hold.open();
    await earlier;
    expect(await waiting).toEqual({ ok: true, result: 2 });
    // Asked with the switch off, and nothing changing while it waits.
    expect(await store.edit(bump)).toEqual({ ok: true, result: 3 });
    mode.enabled = true;
    store.modeChanged();
    expect(await store.edit(bump)).toEqual({ ok: true, result: 4 });
    expect(file.stored).toEqual({ n: 4, names: [] });
  });

  it('sees a private session that was not told of when it is looked at, and refuses as stale an edit that was asked for before it and put in place after it', async () => {
    const { store, file, mode, hold, earlier } = await behindAWrite();
    const asked = store.edit(bump);
    // Nobody says that the session began or ended: the document is looked at while it lasts, and again after it.
    mode.isPrivate = true;
    expect(store.view().private).toBe(true);
    mode.isPrivate = false;
    expect(store.view().private).toBe(false);
    hold.open();
    await earlier;
    expect(await asked).toEqual({ ok: false, reason: 'stale' });
    expect(file.stored).toEqual({ n: 1, names: [] });
  });

  it('does not call an edit stale for a private session that was over before it was asked for, though the end of it was not told of: the session was seen, and so was its end', async () => {
    const { store, file, mode } = setup();
    mode.isPrivate = true;
    expect(store.view().private).toBe(true);
    mode.isPrivate = false;
    const hold = gate();
    file.held = hold.promise;
    const asked = store.edit(bump);
    await flush();
    hold.open();
    expect(await asked).toEqual({ ok: true, result: 1 });
  });

  it('counts the changes of the switch alone as no private session: what was asked for under a switch that was turned is not refused for it', async () => {
    const { store, file, mode } = setup();
    const hold = gate();
    file.held = hold.promise;
    const asked = store.edit(bump);
    await flush();
    for (const enabled of [false, true, false, true]) {
      mode.enabled = enabled;
      store.modeChanged();
    }
    hold.open();
    expect(await asked).toEqual({ ok: true, result: 1 });
  });
});

describe('SealedStore: purging, which a private session does not keep from happening', () => {
  it('takes what is kept out in a private session and while the switch is off, as the program asks', async () => {
    const { store, file, mode } = setup();
    await store.record(bump);
    mode.isPrivate = true;
    mode.enabled = false;
    expect(await store.purge()).toEqual({ ok: true, result: undefined });
    expect(file.stored).toEqual(EMPTY);
  });

  it('moves the epoch when it is asked for, so that what was begun before it is not recorded after it', async () => {
    const { store } = setup();
    const ticket = store.epoch;
    const purge = store.purge();
    expect(store.epoch).toBeGreaterThan(ticket);
    await purge;
    expect(await store.record(bump, ticket)).toEqual({ ok: false, reason: 'stale' });
  });

  it('has nothing to purge in a document that was never written, and cannot purge one that is locked', async () => {
    const never = setup();
    expect(await never.store.purge()).toEqual({ ok: true, result: undefined });
    expect(never.file.commits).toEqual([]);
    const { store, file } = setup();
    file.load_ = { state: 'locked' };
    expect(await store.purge()).toEqual({ ok: false, reason: 'locked' });
    expect(file.commits).toEqual([]);
  });

  it('removes the files after the write that is under way, in a private session too, and reads them anew', async () => {
    const { store, file, mode } = setup();
    let release = (): void => undefined;
    file.held = new Promise((resolve) => (release = resolve));
    const written = store.record(bump);
    await flush();
    const removed = store.destroy(() => (file.stored = null));
    release();
    expect(await written).toEqual({ ok: true, result: 1 });
    expect(await removed).toEqual({ ok: true, result: undefined });
    expect(file.stored).toBeNull();
    expect(store.view().state).toBe('absent');

    mode.isPrivate = true;
    file.stored = { n: 7, names: [] };
    const ticket = store.epoch;
    expect(await store.destroy(() => (file.stored = null))).toEqual({
      ok: true,
      result: undefined,
    });
    expect(file.stored).toBeNull();
    expect(store.epoch).toBeGreaterThan(ticket);
    const failed = await store.destroy(() => {
      throw new Error('EPERM');
    });
    expect(failed).toEqual({ ok: false, reason: 'write-failed' });
  });
});

describe('SealedStore: the end of the program', () => {
  it('resolves when what was asked for has been made, whatever came of it', async () => {
    const { store, file } = setup();
    const hold = gate();
    file.held = hold.promise;
    const first = store.record(bump);
    const failing = store.record((): never => {
      throw new Error('a fault');
    });
    let idle = false;
    const done = store.idle().then(() => {
      idle = true;
    });
    await flush();
    expect(idle).toBe(false);
    hold.open();
    await Promise.all([first, failing, done]);
    expect(idle).toBe(true);
    expect(file.stored?.n).toBe(1);
  });
});

describe('SealedStore: the page is told', () => {
  it('is not stopped by a page that cannot be told', async () => {
    const changed = vi.fn(() => {
      throw new Error('the window is gone');
    });
    const file = new FakeSealed();
    const store = new SealedStore({
      file,
      empty: () => EMPTY,
      enabled: () => true,
      isPrivate: () => false,
      changed,
    });
    expect(await store.record(bump)).toEqual({ ok: true, result: 1 });
    expect(changed).toHaveBeenCalledTimes(1);
  });
});

describe('SealedStore over the sealed file and the folder', () => {
  function whole(): {
    store: SealedStore<Counts>;
    files: FakeFiles;
    mode: { enabled: boolean; isPrivate: boolean };
  } {
    const files = new FakeFiles();
    const file = new SealedFile({
      codec,
      files,
      cipher: new FakeCipher(),
      random: new Draws(3).random,
    });
    const mode = { enabled: true, isPrivate: false };
    const store = new SealedStore({
      file,
      empty: () => structuredClone(EMPTY),
      enabled: () => mode.enabled,
      isPrivate: () => mode.isPrivate,
    });
    return { store, files, mode };
  }

  it('makes no file for a user who records nothing, and one pair of files for one who does', async () => {
    const { store, files } = whole();
    store.view();
    await store.forgetAll();
    expect(files.stored.size).toBe(0);
    await store.record(bump);
    expect([...files.stored.keys()].sort()).toEqual(['memory.bin', 'memory.key']);
  });

  it('writes no file at all, not even the key, when a private session began while the first write waited', async () => {
    const { store, files, mode } = whole();
    const hold = gate();
    files.plan('memory.key', { wait: hold.promise });
    const waiting = store.record(bump);
    await flush();
    mode.isPrivate = true;
    hold.open();
    expect(await waiting).toEqual({ ok: false, reason: 'private' });
    expect(files.stored.size).toBe(0);
  });

  it('touches no file for an edit that was asked for before a private session that began and ended while an earlier write waited: it is stale at its turn, before anything is sealed or written', async () => {
    const { store, files, mode } = whole();
    const hold = gate();
    files.plan('memory.key', { wait: hold.promise });
    const earlier = store.record(bump);
    await flush();
    const asked = store.edit(bump);
    mode.isPrivate = true;
    store.modeChanged();
    mode.isPrivate = false;
    store.modeChanged();
    hold.open();
    expect(await earlier).toEqual({ ok: true, result: 1 });
    const written = files.writes().length;
    expect(await asked).toEqual({ ok: false, reason: 'stale' });
    expect(files.writes()).toHaveLength(written);
    expect(store.view().value.n).toBe(1);
  });

  it('refuses, as invalid, a change that makes a document that the kind does not read, and keeps what it had', async () => {
    const { store } = whole();
    await store.record(bump);
    const bad: Change<Counts, void> = () => ({
      kind: 'write',
      next: { n: 1.5, names: [] },
      result: undefined,
    });
    expect(await store.record(bad)).toEqual({ ok: false, reason: 'invalid' });
    expect(store.view().value.n).toBe(1);
  });

  it('refuses, as full, a change that makes more than the kind may hold', async () => {
    const { store } = whole();
    const big: Change<Counts, void> = () => ({
      kind: 'write',
      next: { n: 1, names: ['x'.repeat(3_000)] },
      result: undefined,
    });
    expect(await store.record(big)).toEqual({ ok: false, reason: 'full' });
  });
});
