import { describe, expect, it, vi } from 'vitest';
import {
  MEMORY_LIMITS,
  MemoryFileSchema,
  type MemoryItem,
  type MemoryRefusal,
} from '@shared/memory/types';
import {
  MemoryWriteError,
  type MemoryFileApi,
  type MemoryLoad,
} from '../../../../src/main/memory/ports';
import { MemoryStore } from '../../../../src/main/memory/store';

/** A sealed file that is a list in memory, which a test can make fail, make slow, or leave in doubt. */
class FakeFile implements MemoryFileApi {
  /** What the file holds on disk. */
  stored: MemoryItem[] | null = null;
  /** What `load` says when it is not what the file holds. */
  load_: MemoryLoad | null = null;
  loads = 0;
  commits: MemoryItem[][] = [];
  freshened = 0;
  /** How a commit goes: after how long, and whether it fails (before the file is replaced), or fails with the file replaced. */
  delay = 0;
  fail: 'none' | 'io' | 'sealing' | 'unknown-outcome' = 'none';
  /** The fate of the next commits, one for each, before `fail` is looked at: a request that is queued is made after the test went on. */
  script: Array<'none' | 'io' | 'sealing' | 'unknown-outcome'> = [];
  failStartFresh = false;
  /** What the commit in flight saw of the world when it began: how many were in flight at once, at most. */
  active = 0;
  mostActive = 0;
  /** A hook that runs as a commit begins. */
  onCommit: (() => void) | null = null;
  /** A commit that begins waits for this to be settled before the file is replaced: a change that is queued behind it waits too. */
  held: Promise<void> | null = null;

  load(): MemoryLoad {
    this.loads += 1;
    if (this.load_ !== null) return this.load_;
    return this.stored === null ? { state: 'absent' } : { state: 'ready', items: [...this.stored] };
  }

  async commit(items: readonly MemoryItem[]): Promise<void> {
    this.active += 1;
    this.mostActive = Math.max(this.mostActive, this.active);
    try {
      this.onCommit?.();
      this.commits.push([...items]);
      const fate = this.script.shift() ?? this.fail;
      if (this.held !== null) await this.held;
      if (this.delay > 0) await new Promise((resolve) => setTimeout(resolve, this.delay));
      if (fate === 'io') throw new MemoryWriteError('io', 'disk full');
      if (fate === 'sealing') throw new MemoryWriteError('sealing', 'no sealing');
      this.stored = [...items];
      this.load_ = null;
      if (fate === 'unknown-outcome') throw new MemoryWriteError('unknown-outcome', 'maybe');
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
}

interface World {
  file: FakeFile;
  store: MemoryStore;
  mode: { enabled: boolean; isPrivate: boolean };
  clock: { at: number };
  /** How many times the store said that the memory changed, and what the memory held when it said so. */
  changes: string[][];
}

function setup(options: { changed?: () => void } = {}): World {
  const file = new FakeFile();
  const mode = { enabled: true, isPrivate: false };
  const clock = { at: 1_000 };
  const changes: string[][] = [];
  let ids = 0;
  const store: MemoryStore = new MemoryStore({
    file,
    newId: () => `memory-${String((ids += 1)).padStart(6, '0')}`,
    now: () => clock.at,
    enabled: () => mode.enabled,
    isPrivate: () => mode.isPrivate,
    changed: () => {
      changes.push(store.view().items.map((item) => item.text));
      options.changed?.();
    },
  });
  return { file, store, mode, clock, changes };
}

const REFUSALS = ['locked', 'damaged', 'unavailable'] as const;

describe('MemoryStore: what it holds', () => {
  it('has nothing, and has not been written, until something is remembered', () => {
    const { store, file } = setup();
    expect(store.view()).toEqual({
      state: 'absent',
      enabled: true,
      private: false,
      items: [],
      snapshot: expect.stringMatching(/^[0-9a-f]{32}$/) as string,
    });
    expect(file.commits).toEqual([]);
  });

  it('reads the file once, and not at every look', () => {
    const { store, file } = setup();
    store.view();
    store.view();
    expect(file.loads).toBe(1);
  });

  it('says what the switch and the private session say without opening the memory: the file is not read (c-cor 183241 F4)', () => {
    const { store, file, mode } = setup();
    expect(store.mode()).toEqual({ enabled: true, private: false });
    mode.enabled = false;
    mode.isPrivate = true;
    expect(store.mode()).toEqual({ enabled: false, private: true });
    expect(file.loads).toBe(0);
    store.view();
    expect(file.loads).toBe(1);
  });

  it('shows what the file holds, in the order that it was kept, and a copy of it', () => {
    const { store, file } = setup();
    file.stored = [
      { id: 'memory-aaaa', version: 1, kind: 'fact', text: 'one', createdAt: 1, updatedAt: 1 },
      { id: 'memory-bbbb', version: 2, kind: 'note', text: 'two', createdAt: 2, updatedAt: 3 },
    ];
    const view = store.view();
    expect(view.state).toBe('ready');
    expect(view.items.map((item) => item.text)).toEqual(['one', 'two']);
    view.items.pop();
    expect(store.view().items).toHaveLength(2);
  });

  it.each(['locked', 'damaged', 'unavailable'] as const)(
    'shows no memories at all when the file is %s',
    (state) => {
      const { store, file } = setup();
      file.load_ = state === 'damaged' ? { state, reason: 'tag' } : { state };
      expect(store.view()).toMatchObject({ state, items: [] });
    },
  );

  it('reads a file that could not be read again the next time: it may be free by then', () => {
    const { store, file } = setup();
    file.load_ = { state: 'unavailable' };
    expect(store.view().state).toBe('unavailable');
    file.load_ = null;
    expect(store.view().state).toBe('absent');
    expect(file.loads).toBe(2);
  });

  it('says what the switch and the private session are, and lists the memory whichever they are', async () => {
    const { store, mode } = setup();
    await store.remember('I prefer Edge');
    mode.enabled = false;
    mode.isPrivate = true;
    expect(store.view()).toMatchObject({ enabled: false, private: true });
    expect(store.view().items).toHaveLength(1);
  });
});

describe('MemoryStore: remembering', () => {
  it('keeps a thing as a fact of version 1, made at the time of the request, and answers after the file holds it', async () => {
    const { store, file, clock } = setup();
    clock.at = 123_456;
    const result = await store.remember('my cat is Mo');
    expect(result).toEqual({
      ok: true,
      item: {
        id: 'memory-000001',
        version: 1,
        kind: 'fact',
        text: 'my cat is Mo',
        createdAt: 123_456,
        updatedAt: 123_456,
      },
    });
    expect(file.stored).toEqual([(result as { item: MemoryItem }).item]);
    expect(store.view().items).toEqual(file.stored);
  });

  it('keeps the kind that it is told, and each one after the others', async () => {
    const { store } = setup();
    await store.remember('one', 'preference');
    await store.remember('two', 'note');
    expect(store.view().items.map((item) => [item.text, item.kind])).toEqual([
      ['one', 'preference'],
      ['two', 'note'],
    ]);
  });

  it('keeps a typed memory with its key and its value, in a file that the schema accepts', async () => {
    const { store, file } = setup();
    const result = await store.remember('my browser is Edge', 'preference', {
      key: 'default_browser',
      value: 'Edge',
    });
    expect(result).toMatchObject({
      ok: true,
      item: { kind: 'preference', key: 'default_browser', value: 'Edge' },
    });
    expect(store.view().items[0]).toMatchObject({ key: 'default_browser', value: 'Edge' });
    expect(MemoryFileSchema.safeParse({ version: 1, items: file.stored }).success).toBe(true);
  });

  it('keeps a thing that is not typed with no key and no value', async () => {
    const { store } = setup();
    await store.remember('my cat is Mo');
    expect(Object.keys(store.view().items[0] ?? {}).sort()).toEqual([
      'createdAt',
      'id',
      'kind',
      'text',
      'updatedAt',
      'version',
    ]);
  });

  // p5-code-review P1: the assistant looks at what is kept before it asks the store, and two requests that are made together both look before
  // either is kept. A key has one value: it is looked at again here, when the turn of the change comes.
  describe('a typed memory holds its key', () => {
    const EDGE = { key: 'default_browser', value: 'Edge' };
    const CHROME = { key: 'default_browser', value: 'Chrome' };

    it('keeps a typed memory when no memory has its key, and a memory in words and one of another key beside it', async () => {
      const { store } = setup();
      expect((await store.remember('my browser is Edge', 'preference', EDGE)).ok).toBe(true);
      expect((await store.remember('my cat is Mo')).ok).toBe(true);
      expect(
        (await store.remember('my editor is Vim', 'preference', { key: 'editor', value: 'Vim' }))
          .ok,
      ).toBe(true);
      expect(store.view().items.map((item) => item.text)).toEqual([
        'my browser is Edge',
        'my cat is Mo',
        'my editor is Vim',
      ]);
    });

    it.each([
      ['the same value', EDGE],
      ['another value', CHROME],
    ])(
      'keeps nothing, and says that the key is held, when a memory has it with %s',
      async (_what, typed) => {
        const { store, file } = setup();
        await store.remember('my browser is Edge', 'preference', EDGE);
        file.commits = [];
        expect(await store.remember(`my browser is ${typed.value}`, 'preference', typed)).toEqual({
          ok: false,
          reason: 'held',
        });
        expect(file.commits).toEqual([]);
        expect(store.view().items).toHaveLength(1);
      },
    );

    it('keeps it again once what held the key is forgotten', async () => {
      const { store } = setup();
      const first = await store.remember('my browser is Edge', 'preference', EDGE);
      await store.forget(first.ok ? first.item.id : '', 1);
      expect((await store.remember('my browser is Chrome', 'preference', CHROME)).ok).toBe(true);
    });

    it('looks when its turn comes, and not when it was asked for: of two that are asked for together the first is kept and the second is held', async () => {
      const { store } = setup();
      const edge = store.remember('my browser is Edge', 'preference', EDGE);
      const chrome = store.remember('my browser is Chrome', 'preference', CHROME);
      expect((await edge).ok).toBe(true);
      expect(await chrome).toEqual({ ok: false, reason: 'held' });
      expect(store.view().items.map((item) => item.text)).toEqual(['my browser is Edge']);
    });
  });

  it.each([
    ['a key with a capital', { key: 'Default_browser', value: 'Edge' }],
    ['an empty key', { key: '', value: 'Edge' }],
    ['a key that begins with a digit', { key: '1browser', value: 'Edge' }],
    ['a key of more than 64 characters', { key: `a${'b'.repeat(64)}`, value: 'Edge' }],
    ['an empty value', { key: 'default_browser', value: '' }],
    ['a value of two lines', { key: 'default_browser', value: 'Ed\nge' }],
    ['a value with a space at its end', { key: 'default_browser', value: 'Edge ' }],
    ['a value of more than 120 characters', { key: 'default_browser', value: 'E'.repeat(121) }],
  ])('does not keep a typed memory with %s, and writes nothing', async (_what, typed) => {
    const { store, file } = setup();
    expect(await store.remember('my browser is Edge', 'preference', typed)).toEqual({
      ok: false,
      reason: 'invalid',
    });
    expect(file.commits).toEqual([]);
  });

  it('writes a file that the schema of the file accepts', async () => {
    const { store, file } = setup();
    await store.remember('one');
    await store.remember('two');
    expect(MemoryFileSchema.safeParse({ version: 1, items: file.stored }).success).toBe(true);
  });

  it.each([
    ['nothing', ''],
    ['a blank', ' '],
    ['a space at the start', ' a'],
    ['a space at the end', 'a '],
    ['two lines', 'a\nb'],
    ['a tab', 'a\tb'],
    ['a line separator', 'a\u2028b'],
    ['more than 300 characters', 'a'.repeat(MEMORY_LIMITS.textChars + 1)],
  ])('does not keep %s: it is not one line of text', async (_what, text) => {
    const { store, file } = setup();
    expect(await store.remember(text)).toEqual({ ok: false, reason: 'invalid' });
    expect(file.commits).toEqual([]);
  });

  it('keeps a text of exactly 300 characters', async () => {
    const { store } = setup();
    expect(await store.remember('a'.repeat(MEMORY_LIMITS.textChars))).toMatchObject({ ok: true });
  });

  it('counts the characters that the user counts: 300 emoji are kept, 301 are not (an emoji takes two units of a string)', async () => {
    const { store, file } = setup();
    expect(await store.remember('\u{1F41D}'.repeat(MEMORY_LIMITS.textChars))).toMatchObject({
      ok: true,
    });
    expect(await store.remember('\u{1F41D}'.repeat(MEMORY_LIMITS.textChars + 1))).toEqual({
      ok: false,
      reason: 'invalid',
    });
    expect(file.commits).toHaveLength(1);
  });

  it('keeps nothing when the switch is off, whatever else is true, and does not touch the file', async () => {
    const { store, file, mode } = setup();
    mode.enabled = false;
    expect(await store.remember('one')).toEqual({ ok: false, reason: 'off' });
    expect(file.commits).toEqual([]);
    expect(file.loads).toBe(0);
  });

  it('keeps nothing in a private session', async () => {
    const { store, file, mode } = setup();
    mode.isPrivate = true;
    expect(await store.remember('one')).toEqual({ ok: false, reason: 'private' });
    expect(file.commits).toEqual([]);
  });

  it.each(REFUSALS)(
    'keeps nothing when the file is %s, and writes nothing over it',
    async (state) => {
      const { store, file } = setup();
      file.load_ = state === 'damaged' ? { state, reason: 'tag' } : { state };
      expect(await store.remember('one')).toEqual({ ok: false, reason: state });
      expect(file.commits).toEqual([]);
    },
  );

  it('keeps the 500th thing and no more than 500, and says that it is full', async () => {
    const { store, file } = setup();
    file.stored = Array.from({ length: MEMORY_LIMITS.items - 1 }, (_, at) => ({
      id: `memory-${String(at).padStart(6, '0')}x`,
      version: 1,
      kind: 'fact' as const,
      text: `thing ${at}`,
      createdAt: at,
      updatedAt: at,
    }));
    expect(await store.remember('the last that fits')).toMatchObject({ ok: true });
    expect(store.view().items).toHaveLength(MEMORY_LIMITS.items);
    file.commits = [];
    expect(await store.remember('one more')).toEqual({ ok: false, reason: 'full' });
    expect(file.commits).toEqual([]);
  });

  it('says that it is full when the file would be larger than it may be, though there are fewer than 500', async () => {
    const { store, file } = setup();
    // Each takes three bytes a character in the file: 300 of them, about 900 bytes, so some 280 fill 256 KB.
    const long = '\u0915'.repeat(MEMORY_LIMITS.textChars);
    let kept = 0;
    for (; kept < MEMORY_LIMITS.items; kept += 1) {
      const result = await store.remember(long);
      if (!result.ok) {
        expect(result.reason).toBe('full');
        break;
      }
    }
    expect(kept).toBeGreaterThan(200);
    expect(kept).toBeLessThan(MEMORY_LIMITS.items);
    expect(
      new TextEncoder().encode(JSON.stringify({ version: 1, items: file.stored })).length,
    ).toBeLessThanOrEqual(MEMORY_LIMITS.fileBytes);
  });

  it('says that it is full for a typed thing too, when the file would be larger than it may be', async () => {
    const { store, file } = setup();
    const long = '\u0915'.repeat(MEMORY_LIMITS.textChars);
    for (const text of [long, 'x']) {
      for (let at = 0; at < MEMORY_LIMITS.items; at += 1) {
        if (!(await store.remember(text)).ok) break;
      }
    }
    file.commits = [];
    expect(
      await store.remember('my browser is Edge', 'preference', {
        key: 'default_browser',
        value: 'Edge',
      }),
    ).toEqual({ ok: false, reason: 'full' });
    expect(file.commits).toEqual([]);
  });

  it('gives each thing an id of its own', async () => {
    const { store } = setup();
    await store.remember('one');
    await store.remember('two');
    const ids = store.view().items.map((item) => item.id);
    expect(new Set(ids).size).toBe(2);
  });

  it('does not keep a thing under an id that another has, and says that it could not', async () => {
    const file = new FakeFile();
    const store = new MemoryStore({
      file,
      newId: () => 'memory-same-id',
      now: () => 1,
      enabled: () => true,
      isPrivate: () => false,
    });
    expect(await store.remember('one')).toMatchObject({ ok: true });
    expect(await store.remember('two')).toEqual({ ok: false, reason: 'write-failed' });
    expect(store.view().items).toHaveLength(1);
  });

  it('asks for another id when the one that it was given is taken, and keeps the thing under that', async () => {
    const file = new FakeFile();
    const ids = ['memory-same-id', 'memory-same-id', 'memory-other-id'];
    const store = new MemoryStore({
      file,
      newId: () => ids.shift() ?? 'memory-spare-id',
      now: () => 1,
      enabled: () => true,
      isPrivate: () => false,
    });
    await store.remember('one');
    expect(await store.remember('two')).toMatchObject({
      ok: true,
      item: { id: 'memory-other-id' },
    });
    expect(store.view().items.map((item) => item.id)).toEqual([
      'memory-same-id',
      'memory-other-id',
    ]);
  });

  it.each(['io', 'sealing'] as const)(
    'says that it could not save, and shows the memory as it was, when the file fails: %s',
    async (fail) => {
      const { store, file } = setup();
      await store.remember('one');
      file.fail = fail;
      expect(await store.remember('two')).toEqual({ ok: false, reason: 'write-failed' });
      expect(store.view().items.map((item) => item.text)).toEqual(['one']);
      file.fail = 'none';
      expect(await store.remember('three')).toMatchObject({ ok: true });
      expect(store.view().items.map((item) => item.text)).toEqual(['one', 'three']);
    },
  );

  it('does not say that it saved, or that it did not, when the file may have been replaced: it reads the file again', async () => {
    const { store, file } = setup();
    await store.remember('one');
    file.fail = 'unknown-outcome';
    expect(await store.remember('two')).toEqual({ ok: false, reason: 'unknown-outcome' });
    file.fail = 'none';
    // The file was replaced: what it holds is what the memory is.
    expect(store.view().items.map((item) => item.text)).toEqual(['one', 'two']);
  });
});

describe('MemoryStore: forgetting', () => {
  async function withThree() {
    const world = setup();
    const kept: MemoryItem[] = [];
    for (const text of ['one', 'two', 'three']) {
      const result = await world.store.remember(text);
      if (result.ok) kept.push(result.item);
    }
    world.file.commits = [];
    return { ...world, kept };
  }

  it('forgets the one that is named by its id and the version that was seen, and answers after the file holds the rest', async () => {
    const { store, file, kept } = await withThree();
    const [, second] = kept;
    expect(await store.forget(second?.id ?? '', 1)).toEqual({ ok: true });
    expect(file.stored?.map((item) => item.text)).toEqual(['one', 'three']);
    expect(store.view().items.map((item) => item.text)).toEqual(['one', 'three']);
  });

  it('says that a memory that is gone is not found, and does not write', async () => {
    const { store, file } = await withThree();
    expect(await store.forget('memory-nothing', 1)).toEqual({ ok: false, reason: 'not-found' });
    expect(file.commits).toEqual([]);
  });

  it('does not forget a memory whose version is not the one that was seen', async () => {
    const { store, file, kept } = await withThree();
    const [first] = kept;
    expect(await store.forget(first?.id ?? '', 2)).toEqual({ ok: false, reason: 'stale' });
    expect(file.commits).toEqual([]);
    expect(store.view().items).toHaveLength(3);
  });

  it('forgets nothing in a private session', async () => {
    const { store, file, mode, kept } = await withThree();
    mode.isPrivate = true;
    expect(await store.forget(kept[0]?.id ?? '', 1)).toEqual({ ok: false, reason: 'private' });
    expect(await store.forgetAll()).toEqual({ ok: false, reason: 'private' });
    expect(file.commits).toEqual([]);
  });

  it('forgets when the switch is off: the page may delete what the assistant no longer uses', async () => {
    const { store, mode, kept } = await withThree();
    mode.enabled = false;
    expect(await store.forget(kept[0]?.id ?? '', 1)).toEqual({ ok: true });
    expect(await store.forgetAll()).toEqual({ ok: true });
    expect(store.view().items).toEqual([]);
  });

  it.each(REFUSALS)('forgets nothing when the file is %s', async (state) => {
    const { store, file } = setup();
    file.load_ = state === 'damaged' ? { state, reason: 'tag' } : { state };
    expect(await store.forget('memory-aaaa', 1)).toEqual({ ok: false, reason: state });
    expect(await store.forgetAll()).toEqual({ ok: false, reason: state });
    expect(file.commits).toEqual([]);
  });

  it('keeps what it was told to forget when the file cannot be written, and says so', async () => {
    const { store, file, kept } = await withThree();
    file.fail = 'io';
    expect(await store.forget(kept[0]?.id ?? '', 1)).toEqual({ ok: false, reason: 'write-failed' });
    expect(store.view().items).toHaveLength(3);
    expect(file.stored).toHaveLength(3);
  });

  it('says that it is not sure when the file may have been replaced, and then shows what the file holds', async () => {
    const { store, file, kept } = await withThree();
    file.fail = 'unknown-outcome';
    expect(await store.forget(kept[0]?.id ?? '', 1)).toEqual({
      ok: false,
      reason: 'unknown-outcome',
    });
    file.fail = 'none';
    expect(store.view().items.map((item) => item.text)).toEqual(['two', 'three']);
  });

  it('forgets all of them in one write', async () => {
    const { store, file } = await withThree();
    expect(await store.forgetAll()).toEqual({ ok: true });
    expect(file.commits).toEqual([[]]);
    expect(store.view().items).toEqual([]);
  });

  it('has nothing to forget when it is empty, and makes no file for that', async () => {
    const { store, file } = setup();
    expect(await store.forgetAll()).toEqual({ ok: true });
    expect(file.commits).toEqual([]);
  });

  // p5-code-review P0 #5: the page asks to forget all of the list that the user confirmed, and what was kept after that list was shown is not that
  // list. The snapshot is what the memory holds as a digest, taken when the memory is shown, and it is looked at when the turn of the change comes.
  describe('forgetting all of it as it was shown', () => {
    async function waitingForThree() {
      const world = await withThree();
      let open: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        open = resolve;
      });
      return {
        ...world,
        hold: () => {
          world.file.held = gate;
        },
        release: () => {
          world.file.held = null;
          open();
        },
      };
    }

    it('gives a snapshot that is a digest of what is kept, the same for the same memories and another for any other, with no word of them in it', async () => {
      const { store, kept } = await withThree();
      const shown = store.view().snapshot;
      expect(shown).toMatch(/^[0-9a-f]{32}$/);
      expect(store.view().snapshot).toBe(shown);
      for (const item of kept) expect(shown).not.toContain(item.text);

      await store.remember('four');
      const four = store.view().snapshot;
      expect(four).not.toBe(shown);
      await store.forget(kept[0]?.id ?? '', 1);
      expect(store.view().snapshot).not.toBe(four);
      expect(store.view().snapshot).not.toBe(shown);
    });

    it('gives the same snapshot for no memory at all, whether it was never written or was emptied', async () => {
      const never = setup();
      const emptied = await withThree();
      await emptied.store.forgetAll();
      expect(emptied.store.view().snapshot).toBe(never.store.view().snapshot);
    });

    it('forgets all of it when the snapshot is the one of the memory as it stands', async () => {
      const { store, file } = await withThree();
      expect(await store.forgetAll(store.view().snapshot)).toEqual({ ok: true });
      expect(file.commits).toEqual([[]]);
      expect(store.view().items).toEqual([]);
    });

    it.each([
      [
        'a thing was kept',
        (store: MemoryStore, _kept: MemoryItem[]) => store.remember('four').then(() => undefined),
      ],
      [
        'a thing was forgotten',
        (store: MemoryStore, kept: MemoryItem[]) =>
          store.forget(kept[0]?.id ?? '', 1).then(() => undefined),
      ],
    ])(
      'forgets nothing, and says that it changed, when %s after the snapshot was taken',
      async (_what, change) => {
        const { store, file, kept } = await withThree();
        const shown = store.view().snapshot;
        await change(store, kept);
        file.commits = [];
        const before = store.view().items.map((item) => item.text);
        expect(await store.forgetAll(shown)).toEqual({ ok: false, reason: 'stale' });
        expect(file.commits).toEqual([]);
        expect(store.view().items.map((item) => item.text)).toEqual(before);
      },
    );

    it('looks at the snapshot when the turn of the change comes, and not when it was asked for: what is kept behind a change that waits is not forgotten unseen', async () => {
      const { store, file, hold, release } = await waitingForThree();
      const shown = store.view().snapshot;
      hold();
      const remembering = store.remember('four');
      const forgetting = store.forgetAll(shown);
      release();
      expect((await remembering).ok).toBe(true);
      expect(await forgetting).toEqual({ ok: false, reason: 'stale' });
      expect(store.view().items.map((item) => item.text)).toEqual(['one', 'two', 'three', 'four']);
      expect(file.commits.at(-1)).toHaveLength(4);
    });

    it('is refused for the state of the memory before it is looked at: a private session, a memory that cannot be opened', async () => {
      const world = await withThree();
      const shown = world.store.view().snapshot;
      world.mode.isPrivate = true;
      expect(await world.store.forgetAll(shown)).toEqual({ ok: false, reason: 'private' });
      world.mode.isPrivate = false;
      world.file.load_ = { state: 'locked' };
      const locked = new MemoryStore({
        file: world.file,
        newId: () => 'memory-999999',
        now: () => 1,
        enabled: () => true,
        isPrivate: () => false,
      });
      expect(await locked.forgetAll(shown)).toEqual({ ok: false, reason: 'locked' });
    });
  });

  it('says the number of the generation before the file is changed, so that what was made from the memory is stale by then', async () => {
    const { store, file, kept } = await withThree();
    const before = store.generation;
    let seen = -1;
    file.onCommit = () => {
      seen = store.generation;
    };
    await store.forget(kept[0]?.id ?? '', 1);
    expect(seen).toBe(before + 1);
  });
});

describe('MemoryStore: starting fresh', () => {
  it.each([
    ['locked', { state: 'locked' }],
    ['damaged', { state: 'damaged', reason: 'tag' }],
  ] as const)(
    'puts the files of a memory that is %s aside, and begins again',
    async (_state, load) => {
      const { store, file } = setup();
      file.load_ = load;
      store.view();
      expect(await store.startFresh()).toEqual({ ok: true });
      expect(file.freshened).toBe(1);
      expect(store.view()).toMatchObject({ state: 'absent', items: [] });
      expect(await store.remember('one')).toMatchObject({ ok: true });
    },
  );

  it.each<[string, MemoryLoad]>([
    ['a memory that is ready', { state: 'ready', items: [] }],
    ['a memory that is not there', { state: 'absent' }],
    ['a memory that cannot be reached for now', { state: 'unavailable' }],
  ])('does not put the files aside of %s', async (_what, load) => {
    const { store, file } = setup();
    file.load_ = load;
    expect(await store.startFresh()).toEqual({ ok: false, reason: 'invalid' });
    expect(file.freshened).toBe(0);
  });

  it('does not start fresh in a private session', async () => {
    const { store, file, mode } = setup();
    file.load_ = { state: 'locked' };
    mode.isPrivate = true;
    expect(await store.startFresh()).toEqual({ ok: false, reason: 'private' });
    expect(file.freshened).toBe(0);
  });

  it('says that it could not, and leaves the memory as it was, when the files cannot be put aside', async () => {
    const { store, file } = setup();
    file.load_ = { state: 'locked' };
    file.failStartFresh = true;
    expect(await store.startFresh()).toEqual({ ok: false, reason: 'write-failed' });
    expect(store.view().state).toBe('locked');
  });

  it('makes what was begun before it stale', async () => {
    const { store, file } = setup();
    file.load_ = { state: 'locked' };
    const before = store.generation;
    await store.startFresh();
    expect(store.generation).toBe(before + 1);
  });
});

describe('MemoryStore: one change at a time', () => {
  it('makes the changes of the requests one after the other, each from the memory as the one before it left it', async () => {
    const { store, file } = setup();
    file.delay = 5;
    const results = await Promise.all([
      store.remember('one'),
      store.remember('two'),
      store.remember('three'),
    ]);
    expect(results.every((result) => result.ok)).toBe(true);
    expect(file.mostActive).toBe(1);
    expect(store.view().items.map((item) => item.text)).toEqual(['one', 'two', 'three']);
    expect(file.stored?.map((item) => item.text)).toEqual(['one', 'two', 'three']);
  });

  it('does not bring back what was forgotten by a change that was made from the memory as it was: nothing is lost or revived', async () => {
    const { store, file } = setup();
    const first = await store.remember('one');
    file.delay = 5;
    const id = first.ok ? first.item.id : '';
    const [forgot, kept] = await Promise.all([store.forget(id, 1), store.remember('two')]);
    expect(forgot).toEqual({ ok: true });
    expect(kept).toMatchObject({ ok: true });
    expect(store.view().items.map((item) => item.text)).toEqual(['two']);
    expect(file.stored?.map((item) => item.text)).toEqual(['two']);
  });

  it('does not let a change that fails keep the ones after it from being made', async () => {
    const { store, file } = setup();
    file.script = ['io'];
    const failing = store.remember('one');
    const next = store.remember('two');
    expect(await failing).toEqual({ ok: false, reason: 'write-failed' });
    expect(await next).toMatchObject({ ok: true });
    expect(store.view().items.map((item) => item.text)).toEqual(['two']);
  });

  it('does not let a change that throws keep the ones after it from being made either', async () => {
    const file = new FakeFile();
    let asked = 0;
    const store = new MemoryStore({
      file,
      newId: () => {
        asked += 1;
        if (asked === 1) throw new Error('no random numbers');
        return `memory-${asked}-id`;
      },
      now: () => 1,
      enabled: () => true,
      isPrivate: () => false,
    });
    const throwing = store.remember('one');
    const next = store.remember('two');
    await expect(throwing).rejects.toThrow('no random numbers');
    expect(await next).toMatchObject({ ok: true });
    expect(store.view().items.map((item) => item.text)).toEqual(['two']);
  });

  it('looks at the switch and at the private session when a change is made, and not when it was asked for', async () => {
    const { store, file, mode } = setup();
    file.delay = 5;
    const slow = store.remember('one');
    const waiting = store.remember('two');
    // The first is in its commit by now, and the second waits for it.
    await new Promise((resolve) => setTimeout(resolve, 1));
    mode.enabled = false;
    expect(await slow).toMatchObject({ ok: true });
    expect(await waiting).toEqual({ ok: false, reason: 'off' });
    expect(file.stored?.map((item) => item.text)).toEqual(['one']);
  });
});

describe('MemoryStore: saying that the memory changed', () => {
  it('says so once for each thing that was kept or forgotten, when the file already holds it', async () => {
    const { store, changes } = setup();
    const first = await store.remember('one');
    await store.remember('two');
    expect(changes).toEqual([['one'], ['one', 'two']]);
    await store.forget(first.ok ? first.item.id : '', 1);
    expect(changes.at(-1)).toEqual(['two']);
    await store.forgetAll();
    expect(changes.at(-1)).toEqual([]);
    expect(changes).toHaveLength(4);
  });

  it('says nothing for a request that was refused or that failed, since nothing changed', async () => {
    const { store, file, mode, changes } = setup();
    await store.remember('one');
    changes.length = 0;
    expect(await store.forget('memory-nothing', 1)).toMatchObject({ ok: false });
    expect(await store.remember('a\nb')).toMatchObject({ ok: false });
    file.script = ['io'];
    expect(await store.remember('two')).toMatchObject({ ok: false });
    mode.isPrivate = true;
    expect(await store.remember('three')).toMatchObject({ ok: false });
    expect(await store.forgetAll()).toMatchObject({ ok: false });
    expect(changes).toEqual([]);
  });

  it('says nothing for a forget of all of it when there was nothing to forget', async () => {
    const { store, changes } = setup();
    await store.forgetAll();
    expect(changes).toEqual([]);
  });

  it('says so when the file may or may not have been replaced, with what the file holds', async () => {
    const { store, file, changes } = setup();
    file.script = ['unknown-outcome'];
    expect(await store.remember('one')).toEqual({ ok: false, reason: 'unknown-outcome' });
    expect(changes).toEqual([['one']]);
  });

  it('says so when a memory that could not be opened is started again', async () => {
    const { store, file, changes } = setup();
    file.load_ = { state: 'locked' };
    store.view();
    expect(await store.startFresh()).toEqual({ ok: true });
    expect(changes).toEqual([[]]);
  });

  it('does not let a notice that throws take the answer with it, or keep the changes after it from being made', async () => {
    const { store } = setup({
      changed: () => {
        throw new Error('the window is gone');
      },
    });
    expect(await store.remember('one')).toMatchObject({ ok: true });
    expect(await store.remember('two')).toMatchObject({ ok: true });
    expect(store.view().items).toHaveLength(2);
  });
});

describe('MemoryStore: a change that someone else may stop is looked at again when its turn comes', () => {
  /** The file holds every commit that begins until the test lets it go. */
  function holdCommits(file: FakeFile): () => void {
    let release: () => void = () => undefined;
    file.held = new Promise<void>((resolve) => {
      release = resolve;
    });
    return release;
  }

  it('does not write a thing whose guard says no by the time the change before it is over, though it said yes when it was asked for', async () => {
    const { store, file, changes } = setup();
    const release = holdCommits(file);
    let veto: MemoryRefusal | null = null;
    const asked = vi.fn(() => veto);
    const first = store.remember('one');
    const second = store.remember('two', 'fact', undefined, asked);
    // The first is held in the file, and the second is queued behind it: the guard has not been asked yet.
    await Promise.resolve();
    expect(asked).not.toHaveBeenCalled();
    veto = 'read-only';
    release();
    expect(await first).toMatchObject({ ok: true });
    expect(await second).toEqual({ ok: false, reason: 'read-only' });
    expect(asked).toHaveBeenCalledOnce();
    expect(file.commits).toHaveLength(1);
    expect(file.stored?.map((item) => item.text)).toEqual(['one']);
    expect(store.view().items.map((item) => item.text)).toEqual(['one']);
    // Only the change that was made was told to the page.
    expect(changes).toEqual([['one']]);
  });

  it('makes the change when the guard says yes at its turn, as it would with no guard', async () => {
    const { store, file } = setup();
    const release = holdCommits(file);
    const first = store.remember('one');
    const second = store.remember('two', 'fact', undefined, () => null);
    release();
    await first;
    expect(await second).toMatchObject({ ok: true, item: { text: 'two' } });
    expect(file.stored?.map((item) => item.text)).toEqual(['one', 'two']);
  });

  it('does not forget a thing whose guard says no at its turn, and leaves it as it was and the page not told', async () => {
    const { store, file, changes } = setup();
    const kept = await store.remember('one');
    if (!kept.ok) throw new Error('not kept');
    const before = store.generation;
    const release = holdCommits(file);
    let veto: MemoryRefusal | null = null;
    const blocker = store.remember('two');
    const forgetting = store.forget(kept.item.id, kept.item.version, () => veto);
    veto = 'read-only';
    release();
    await blocker;
    expect(await forgetting).toEqual({ ok: false, reason: 'read-only' });
    expect(store.view().items.map((item) => item.text)).toEqual(['one', 'two']);
    expect(file.commits).toHaveLength(2);
    // What was forgotten is what moves the generation, and nothing was: only the thing that was kept after it.
    expect(store.generation).toBe(before);
    expect(changes).toEqual([['one'], ['one', 'two']]);
  });

  it('is asked before the switch, a private session and the memory that is locked, so that read-only mode is what is told first', async () => {
    const { store, file, mode } = setup();
    mode.enabled = false;
    mode.isPrivate = true;
    file.load_ = { state: 'locked' };
    expect(await store.remember('one', 'fact', undefined, () => 'read-only')).toEqual({
      ok: false,
      reason: 'read-only',
    });
    expect(await store.forget('memory-aaaa', 1, () => 'read-only')).toEqual({
      ok: false,
      reason: 'read-only',
    });
    // The file is not even read for a change that is stopped: nothing of it is asked.
    expect(file.loads).toBe(0);
  });

  it('asks nothing of a change that has no guard: the page, which is the user, is not stopped by what stops the assistant', async () => {
    const { store, file } = setup();
    const release = holdCommits(file);
    const first = store.remember('one');
    const second = store.remember('two');
    release();
    await first;
    expect(await second).toMatchObject({ ok: true });
  });
});

describe('MemoryStore: the generation', () => {
  it('goes up at every forget, forget all and start fresh, and at no remember or look', async () => {
    const { store } = setup();
    const start = store.generation;
    const first = await store.remember('one');
    await store.remember('two');
    store.view();
    expect(store.generation).toBe(start);
    await store.forget(first.ok ? first.item.id : '', 1);
    expect(store.generation).toBe(start + 1);
    await store.forgetAll();
    expect(store.generation).toBe(start + 2);
  });

  it('goes up when the switch is turned, and when a private session begins or ends', () => {
    const { store, mode } = setup();
    const start = store.generation;
    mode.enabled = false;
    expect(store.generation).toBe(start + 1);
    mode.isPrivate = true;
    expect(store.generation).toBe(start + 2);
    mode.isPrivate = false;
    mode.enabled = true;
    expect(store.generation).toBe(start + 3);
    expect(store.generation).toBe(start + 3);
  });

  it('does not go up for a forget that was refused', async () => {
    const { store } = setup();
    const start = store.generation;
    await store.forget('memory-nothing', 1);
    expect(store.generation).toBe(start);
  });
});

// p5-code-review P0 #2: a forget that waits behind another change has not been made, and what it is about is not used meanwhile. The epoch goes up
// when a forget is asked for, which the generation does not (it goes up when the turn of the forget comes), so that a block that was made before is
// told from one that was made after; and what is asked to be forgotten is left out of what is given for use.
describe('MemoryStore: a forget that waits', () => {
  async function waiting() {
    const world = setup();
    const kept: MemoryItem[] = [];
    for (const text of ['one', 'two']) {
      const result = await world.store.remember(text);
      if (result.ok) kept.push(result.item);
    }
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    return {
      ...world,
      kept,
      hold: () => {
        world.file.held = gate;
      },
      release: () => {
        world.file.held = null;
        open();
      },
    };
  }
  const textsOf = (view: { items: readonly MemoryItem[] }): string[] =>
    view.items.map((item) => item.text);

  it('goes up the moment that a forget, or a forget of all of it, is asked for, and not only when its turn comes, as the generation does', async () => {
    const { store, kept, hold, release } = await waiting();
    const epoch = store.epoch;
    const generation = store.generation;
    hold();
    const forgetting = store.forget(kept[0]?.id ?? '', 1);
    expect(store.epoch).toBe(epoch + 1);
    expect(store.generation).toBe(generation);
    const forgettingAll = store.forgetAll();
    expect(store.epoch).toBe(epoch + 2);
    release();
    await Promise.all([forgetting, forgettingAll]);
    expect(store.generation).toBe(generation + 2);
  });

  it('goes up for a forget that is refused too, which it cannot know yet, and with the generation', async () => {
    const { store, mode } = await waiting();
    const epoch = store.epoch;
    await store.forget('memory-nothing', 1);
    expect(store.epoch).toBe(epoch + 1);
    mode.enabled = false;
    expect(store.epoch).toBe(epoch + 2);
  });

  it('leaves out of what is given for use the memory whose forget is asked for, though the memory still holds it, and puts it back when the forget was refused', async () => {
    const { store, file, kept, hold, release } = await waiting();
    file.script = ['io'];
    hold();
    const forgetting = store.forget(kept[0]?.id ?? '', 1);
    expect(textsOf(store.view())).toEqual(['one', 'two']);
    expect(textsOf(store.forUse())).toEqual(['two']);
    release();
    expect(await forgetting).toEqual({ ok: false, reason: 'write-failed' });
    expect(textsOf(store.forUse())).toEqual(['one', 'two']);
  });

  it('gives nothing for use while the forget of all of it waits, and gives what is left when it was refused', async () => {
    const { store, file, hold, release } = await waiting();
    file.script = ['io'];
    hold();
    const forgetting = store.forgetAll();
    expect(store.forUse().items).toEqual([]);
    expect(textsOf(store.view())).toEqual(['one', 'two']);
    release();
    expect(await forgetting).toEqual({ ok: false, reason: 'write-failed' });
    expect(textsOf(store.forUse())).toEqual(['one', 'two']);
  });

  it('keeps a memory out of what is given for use until the last of the forgets that were asked for it is over', async () => {
    const { store, file, kept } = await waiting();
    file.script = ['io', 'none'];
    let commits = 0;
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    // The second forget reaches the file after the first was refused, and waits there.
    file.onCommit = () => {
      commits += 1;
      if (commits === 2) file.held = gate;
    };
    const id = kept[0]?.id ?? '';
    const first = store.forget(id, 1);
    const second = store.forget(id, 1);
    expect(await first).toEqual({ ok: false, reason: 'write-failed' });
    await vi.waitFor(() => expect(commits).toBe(2));
    expect(textsOf(store.forUse())).toEqual(['two']);
    open();
    expect(await second).toEqual({ ok: true });
    expect(textsOf(store.forUse())).toEqual(['two']);
    expect(textsOf(store.view())).toEqual(['two']);
  });

  it('shows what the state is, the switch and the private session as the memory does, and the memory itself when nothing waits', async () => {
    const { store } = await waiting();
    expect(store.forUse()).toEqual(store.view());
  });
});

/** A generator of numbers from a seed, so that a failure can be run again. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

describe('MemoryStore: a run of changes that go wrong now and then, against a list kept by hand', () => {
  it.each([1, 2, 3, 4, 5, 6])(
    'keeps the file and the memory the list that was kept by hand: seed %i',
    async (seed) => {
      const random = seeded(seed);
      const { store, file } = setup();
      let model: string[] = [];
      const steps: string[] = [];
      try {
        for (let step = 0; step < 120; step += 1) {
          const roll = random();
          file.fail = random() < 0.15 ? (random() < 0.5 ? 'io' : 'unknown-outcome') : 'none';
          const ids = store.view().items;
          if (roll < 0.55) {
            const text = `thing ${step}`;
            steps.push(`remember ${text} fail=${file.fail}`);
            const result = await store.remember(text);
            if (result.ok) model = [...model, text];
            else if (result.reason === 'unknown-outcome') model = [...model, text];
          } else if (roll < 0.9 && ids.length > 0) {
            const target = ids[Math.floor(random() * ids.length)];
            steps.push(`forget ${target?.text ?? ''} fail=${file.fail}`);
            const result = await store.forget(target?.id ?? '', target?.version ?? 0);
            if (result.ok || (!result.ok && result.reason === 'unknown-outcome')) {
              model = model.filter((text) => text !== target?.text);
            }
          } else {
            steps.push(`forgetAll fail=${file.fail}`);
            const result = await store.forgetAll();
            if (result.ok || (!result.ok && result.reason === 'unknown-outcome')) model = [];
          }
          file.fail = 'none';
          expect(store.view().items.map((item) => item.text)).toEqual(model);
          expect((file.stored ?? []).map((item) => item.text)).toEqual(model);
          const ours = store.view().items.map((item) => item.id);
          expect(new Set(ours).size).toBe(ours.length);
        }
      } catch (error) {
        throw new Error(`seed ${seed}, after: ${steps.slice(-6).join(' | ')}`, { cause: error });
      }
    },
  );
});
