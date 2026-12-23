import { describe, expect, it, vi } from 'vitest';
import {
  MEMORY_LIMITS,
  MemoryFileSchema,
  type MemoryItem,
  type MemoryRefusal,
} from '@shared/memory/types';
import { parseMemoryRequest } from '../../../../src/main/memory/grammar';
import {
  MemoryWriteError,
  type MemoryFileApi,
  type MemoryLoad,
} from '../../../../src/main/memory/ports';
import { MemoryStore } from '../../../../src/main/memory/store';
import { BROWSER_KEY, preferredBrowser, typedMemoryOf } from '../../../../src/main/memory/typed';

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
  /** A hook that runs right before the file would be put in place, after whatever the commit waited for. */
  beforeReplace: (() => void) | null = null;
  /** A hook that runs right after the file was put in place. */
  afterReplace: (() => void) | null = null;
  /** A commit that begins waits for this to be settled before the file is replaced: a change that is queued behind it waits too. */
  held: Promise<void> | null = null;

  load(): MemoryLoad {
    this.loads += 1;
    if (this.load_ !== null) return this.load_;
    return this.stored === null ? { state: 'absent' } : { state: 'ready', items: [...this.stored] };
  }

  async commit(items: readonly MemoryItem[], mayReplace?: () => boolean): Promise<void> {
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
      // As the file does: right before the file is put in place the one who changes the memory is asked, and a no puts nothing in place.
      this.beforeReplace?.();
      if (mayReplace?.() === false) throw new MemoryWriteError('refused', 'not put in place');
      this.stored = [...items];
      this.afterReplace?.();
      this.load_ = null;
      if (this.staleAfterCommit !== null) this.stale = this.staleAfterCommit;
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

  /** What `leftover` says: an older copy of the file that could not be removed from the disk yet. */
  stale = false;
  /** When it is set, what a commit leaves of it: the look through the folder that a write makes may remove it, or may not. */
  staleAfterCommit: boolean | null = null;

  leftover(): boolean {
    return this.stale;
  }

  /** How many times a look at a memory that is kept asked for what a write that was cut off left behind to be tried again. */
  retries = 0;

  retryCleanup(): void {
    this.retries += 1;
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
      [
        'the words of a thing were edited',
        (store: MemoryStore, kept: MemoryItem[]) =>
          store.edit(kept[0]?.id ?? '', 1, 'another thing').then(() => undefined),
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

    it('is the same list after an edit that changed nothing, as no version moved: what the user confirmed can still be forgotten', async () => {
      const { store, file, kept } = await withThree();
      const shown = store.view().snapshot;
      expect(await store.edit(kept[0]?.id ?? '', 1, 'one')).toMatchObject({ ok: true });
      expect(store.view().snapshot).toBe(shown);
      expect(await store.forgetAll(shown)).toEqual({ ok: true });
      expect(file.commits.at(-1)).toEqual([]);
    });

    it('looks at the snapshot when the edit that came behind it is over: an edit that waits for its turn is not forgotten unseen', async () => {
      const { store, file, hold, release, kept } = await waitingForThree();
      const shown = store.view().snapshot;
      hold();
      const editing = store.edit(kept[0]?.id ?? '', 1, 'another thing');
      const forgetting = store.forgetAll(shown);
      release();
      expect((await editing).ok).toBe(true);
      expect(await forgetting).toEqual({ ok: false, reason: 'stale' });
      expect(store.view().items.map((item) => item.text)).toEqual([
        'another thing',
        'two',
        'three',
      ]);
      expect(file.commits.at(-1)).toHaveLength(3);
    });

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

/** Keeps these things, one after the other, and leaves the file and the notices as they were before any of it was asked. */
async function keep(world: World, ...texts: string[]): Promise<MemoryItem[]> {
  const kept: MemoryItem[] = [];
  for (const text of texts) {
    const result = await world.store.remember(text);
    if (!result.ok) throw new Error(`not kept: ${text}`);
    kept.push(result.item);
  }
  world.file.commits = [];
  world.changes.length = 0;
  return kept;
}

const idOf = (item: MemoryItem | undefined): string => item?.id ?? '';
const textsOf = (store: MemoryStore): string[] => store.view().items.map((item) => item.text);

// p5 delta code review, #6 (P1): a private session keeps nothing and forgets nothing, and the check was made when the turn of a change came, before the file was staged. A write whose
// rename is tried again while a program has the old file open can take more than a second, and a private session that began meanwhile saw the file replaced. The store asks the file
// to ask it again right before the file is put in place, and a change that is refused then is a change of nothing: the memory is as it was, and nobody is told that it changed.
describe('MemoryStore: a private session that begins while the file is being written', () => {
  async function withTwo() {
    const world = setup();
    const kept = await keep(world, 'one', 'two');
    return { ...world, kept };
  }
  const changes: Array<[string, (store: MemoryStore, kept: MemoryItem[]) => Promise<unknown>]> = [
    ['remember', (store) => store.remember('three')],
    ['forget', (store, kept) => store.forget(idOf(kept[0]), 1)],
    ['forget all', (store) => store.forgetAll()],
    ['edit', (store, kept) => store.edit(idOf(kept[0]), 1, 'one, edited')],
  ];

  it.each(changes)(
    'refuses %s as private and leaves the memory as it was, when the session begins right before the file is put in place',
    async (_what, change) => {
      const { store, file, mode, kept, changes: told } = await withTwo();
      const before = textsOf(store);
      file.beforeReplace = () => {
        mode.isPrivate = true;
      };
      expect(await change(store, kept)).toEqual({ ok: false, reason: 'private' });
      expect(file.stored?.map((item) => item.text)).toEqual(before);
      expect(textsOf(store)).toEqual(before);
      expect(told).toHaveLength(0);
    },
  );

  it.each(changes)(
    'puts the file in place as it did for %s when no session begins',
    async (_what, change) => {
      const { store, file, kept } = await withTwo();
      const answer = await change(store, kept);
      expect(answer).toMatchObject({ ok: true });
      expect(file.commits).toHaveLength(1);
    },
  );

  it('asks whether the session is on at the moment that it is asked, and not when the change began', async () => {
    const { store, file, mode, kept } = await withTwo();
    const answers: boolean[] = [];
    const commit = file.commit.bind(file);
    file.commit = (items, mayReplace) =>
      commit(items, () => {
        const answer = mayReplace?.() ?? true;
        answers.push(answer);
        return answer;
      });
    await store.forget(idOf(kept[0]), 1);
    file.beforeReplace = () => {
      mode.isPrivate = true;
    };
    await store.forget(idOf(kept[1]), 1);
    expect(answers).toEqual([true, false]);
  });
});

// p5-code-review P1 (CR5-7), the second half: an older copy of the file (a temporary file of a write that was cut off, sealed with the key that is still in place) that could not be removed
// is said in the answer to a change that takes something out of the memory: a forget, forgetting all, an edit. None of them is refused for it (a file that another program holds for good
// would stop every forget), and a change that only adds (remember) says nothing of it, nor does one that changed nothing or was refused.
describe('MemoryStore: an older copy of the file that could not be removed', () => {
  async function withTwo() {
    const world = setup();
    const kept = await keep(world, 'one', 'two');
    return { ...world, kept };
  }

  it('is said in the answer to a forget, which is made all the same', async () => {
    const { store, file, kept } = await withTwo();
    file.stale = true;
    expect(await store.forget(idOf(kept[0]), 1)).toEqual({ ok: true, leftover: true });
    expect(file.stored?.map((item) => item.text)).toEqual(['two']);
  });

  it('is said in the answer to forgetting all, which is made all the same', async () => {
    const { store, file } = await withTwo();
    file.stale = true;
    expect(await store.forgetAll()).toEqual({ ok: true, leftover: true });
    expect(file.stored).toEqual([]);
  });

  it('is said in the answer to an edit, with the memory as it is now', async () => {
    const { store, file, kept } = await withTwo();
    file.stale = true;
    expect(await store.edit(idOf(kept[0]), 1, 'one, edited')).toMatchObject({
      ok: true,
      item: { text: 'one, edited', version: 2 },
      leftover: true,
    });
    expect(file.stored?.map((item) => item.text)).toEqual(['one, edited', 'two']);
  });

  it('is not said when there is none: the answers are as they were', async () => {
    const { store, kept } = await withTwo();
    expect(await store.forget(idOf(kept[0]), 1)).toEqual({ ok: true });
    expect(await store.forgetAll()).toEqual({ ok: true });
  });

  it('is not said by a file that cannot tell whether one stands: it is as if there were none', async () => {
    const { store, file, kept } = await withTwo();
    file.stale = true;
    // A file that has no way to say it (the method is optional in the port).
    Object.assign(file, { leftover: undefined });
    expect(await store.forget(idOf(kept[0]), 1)).toEqual({ ok: true });
    expect(await store.forgetAll()).toEqual({ ok: true });
  });

  it('is not said of remembering, which takes nothing out of the memory', async () => {
    const { store, file } = await withTwo();
    file.stale = true;
    const result = await store.remember('three');
    expect(result.ok).toBe(true);
    expect('leftover' in result).toBe(false);
  });

  it('is not said of an edit that changes nothing, or of a change that was refused or that failed', async () => {
    const { store, file, kept } = await withTwo();
    file.stale = true;
    expect(await store.edit(idOf(kept[0]), 1, 'one')).toEqual({ ok: true, item: kept[0] });
    expect(await store.forget(idOf(kept[0]), 7)).toEqual({ ok: false, reason: 'stale' });
    file.fail = 'io';
    expect(await store.forget(idOf(kept[0]), 1)).toEqual({ ok: false, reason: 'write-failed' });
    expect(await store.forgetAll()).toEqual({ ok: false, reason: 'write-failed' });
  });

  it('is asked after the file was written, and not before: what the write removed is not said, and what it could not remove is', async () => {
    const { store, file, kept } = await withTwo();
    file.stale = true;
    file.staleAfterCommit = false;
    expect(await store.forget(idOf(kept[0]), 1)).toEqual({ ok: true });
    file.staleAfterCommit = true;
    expect(await store.forget(idOf(kept[1]), 1)).toEqual({ ok: true, leftover: true });
  });

  it('is said of a forget that was queued behind another change, as of one that was not', async () => {
    const { store, file, kept } = await withTwo();
    file.stale = true;
    let release: () => void = () => undefined;
    file.held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const edit = store.edit(idOf(kept[0]), 1, 'one, edited');
    const forget = store.forget(idOf(kept[1]), 1);
    release();
    expect(await edit).toMatchObject({ ok: true, leftover: true });
    expect(await forget).toEqual({ ok: true, leftover: true });
  });

  // c-cor 014445 F4 and c-wire 024704 F3 (P1): what the file held is kept, and a look at a memory that is kept does not read the file again; the removal of the older copy is asked
  // to be tried again at every such look all the same, which is what "at every look" says, and it is not asked for when the file is read for the look (it tries it itself then).
  it('asks the file to try the removal again at every look at a memory that it holds, and not when the look reads the file', () => {
    const { store, file } = setup();
    store.view();
    expect(file.loads).toBe(1);
    expect(file.retries).toBe(0);
    store.view();
    store.forUse();
    expect(file.loads).toBe(1);
    expect(file.retries).toBe(2);
  });

  it('asks it also of the look that a change is made from', async () => {
    const { store, file, kept } = await withTwo();
    const before = file.retries;
    expect(await store.forget(idOf(kept[0]), 1)).toEqual({ ok: true });
    expect(file.retries).toBeGreaterThan(before);
  });

  it('asks again of a memory that could not be read before it is read again, as it reads the file then', () => {
    const { store, file } = setup();
    file.load_ = { state: 'unavailable' };
    store.view();
    expect(file.loads).toBe(1);
    store.view();
    expect(file.loads).toBe(2);
    expect(file.retries).toBe(0);
  });

  it('does not make the memory change, or read again, for it: what is shown after the retry is what was shown before', () => {
    const { store, file } = setup();
    file.stored = [
      { id: 'memory-1', version: 1, kind: 'fact', text: 'one', createdAt: 1, updatedAt: 1 },
    ];
    const first = store.view();
    const generation = store.generation;
    const second = store.view();
    expect(second).toEqual(first);
    expect(store.generation).toBe(generation);
    expect(file.loads).toBe(1);
  });

  it('asks nothing of a file that has no way to try again (the method is optional in the port)', () => {
    const { store, file } = setup();
    Object.assign(file, { retryCleanup: undefined });
    store.view();
    expect(() => store.view()).not.toThrow();
  });
});

describe('MemoryStore: editing', () => {
  async function withThree() {
    const world = setup();
    const kept = await keep(world, 'one', 'two', 'three');
    return { ...world, kept };
  }

  it('puts new words in place of the words of the one that is named by its id and the version that was seen, and answers after the file holds them', async () => {
    const { store, file, clock, kept } = await withThree();
    clock.at = 5_000;
    const second = kept[1];
    expect(await store.edit(idOf(second), 1, 'two, edited')).toEqual({
      ok: true,
      item: {
        id: idOf(second),
        version: 2,
        kind: 'fact',
        text: 'two, edited',
        createdAt: 1_000,
        updatedAt: 5_000,
      },
    });
    // The place of the memory in the list is its own, and the file holds what the memory shows.
    expect(file.stored?.map((item) => item.text)).toEqual(['one', 'two, edited', 'three']);
    expect(store.view().items).toEqual(file.stored);
    expect(file.commits).toHaveLength(1);
    expect(MemoryFileSchema.safeParse({ version: 1, items: file.stored }).success).toBe(true);
  });

  it.each(['preference', 'fact', 'note'] as const)(
    'keeps the kind that the memory has: %s',
    async (kind) => {
      const world = setup();
      const result = await world.store.remember('one', kind);
      if (!result.ok) throw new Error('not kept');
      expect(await world.store.edit(result.item.id, 1, 'edited')).toMatchObject({
        ok: true,
        item: { kind, text: 'edited' },
      });
    },
  );

  it('goes up one version at every edit, so that the version that was seen is the one that is asked for', async () => {
    const { store, kept } = await withThree();
    const id = idOf(kept[0]);
    expect(await store.edit(id, 1, 'first edit')).toMatchObject({ ok: true, item: { version: 2 } });
    expect(await store.edit(id, 2, 'second edit')).toMatchObject({
      ok: true,
      item: { version: 3 },
    });
    expect(await store.edit(id, 2, 'late edit')).toEqual({ ok: false, reason: 'stale' });
    expect(store.view().items[0]).toMatchObject({ text: 'second edit', version: 3 });
  });

  it('does not change a memory whose version is not the one that was seen', async () => {
    const { store, file, kept } = await withThree();
    const id = idOf(kept[0]);
    for (const version of [0, 2, 99]) {
      expect(await store.edit(id, version, 'edited')).toEqual({ ok: false, reason: 'stale' });
    }
    expect(file.commits).toEqual([]);
    expect(textsOf(store)).toEqual(['one', 'two', 'three']);
  });

  it('says that a memory that is gone is not found, and writes nothing', async () => {
    const { store, file, kept } = await withThree();
    expect(await store.edit('memory-nothing', 1, 'edited')).toEqual({
      ok: false,
      reason: 'not-found',
    });
    expect(await store.forget(idOf(kept[0]), 1)).toEqual({ ok: true });
    file.commits = [];
    expect(await store.edit(idOf(kept[0]), 1, 'edited')).toEqual({
      ok: false,
      reason: 'not-found',
    });
    expect(file.commits).toEqual([]);
  });

  it('has nothing to edit when the memory is not there at all, and makes no file for that', async () => {
    const { store, file } = setup();
    expect(await store.edit('memory-aaaa', 1, 'edited')).toEqual({
      ok: false,
      reason: 'not-found',
    });
    expect(file.commits).toEqual([]);
  });

  it('edits when the switch is off: the page may change what the assistant no longer uses, as it may forget it', async () => {
    const { store, mode, file, kept } = await withThree();
    mode.enabled = false;
    expect(await store.edit(idOf(kept[0]), 1, 'edited')).toMatchObject({
      ok: true,
      item: { text: 'edited' },
    });
    expect(file.stored?.[0]?.text).toBe('edited');
  });

  it('edits nothing in a private session, which changes nothing at all', async () => {
    const { store, mode, file, kept, changes } = await withThree();
    mode.isPrivate = true;
    const before = store.generation;
    expect(await store.edit(idOf(kept[0]), 1, 'edited')).toEqual({ ok: false, reason: 'private' });
    expect(file.commits).toEqual([]);
    expect(changes).toEqual([]);
    expect(store.generation).toBe(before);
  });

  it('tells a private session before it looks at the file, as a forget does', async () => {
    const { store, file, mode } = setup();
    mode.isPrivate = true;
    file.load_ = { state: 'locked' };
    expect(await store.edit('memory-aaaa', 1, 'edited')).toEqual({ ok: false, reason: 'private' });
    expect(file.loads).toBe(0);
  });

  it.each(REFUSALS)(
    'edits nothing when the file is %s, and writes nothing over it',
    async (state) => {
      const { store, file } = setup();
      file.load_ = state === 'damaged' ? { state, reason: 'tag' } : { state };
      expect(await store.edit('memory-aaaa', 1, 'edited')).toEqual({ ok: false, reason: state });
      expect(file.commits).toEqual([]);
    },
  );
});

describe('MemoryStore: editing, the words of it', () => {
  async function withOne() {
    const world = setup();
    const kept = await keep(world, 'my cat is Mo');
    return { ...world, id: idOf(kept[0]) };
  }

  // What is said to remember is cleaned before it gets to the memory (what is not seen, the forms of letters, the blanks); the words of an
  // edit have no grammar in front of them, so the memory cleans them the same way, and what it keeps is what it shows.
  it.each([
    ['spaces at the ends', '  my cat is Maya  ', 'my cat is Maya'],
    ['a run of blanks inside', 'my   cat is    Maya', 'my cat is Maya'],
    ['a tab', 'my cat\tis Maya', 'my cat is Maya'],
    ['what is not seen', 'my\u200b cat is Ma\u202eya', 'my cat is Maya'],
    ['a control character that is no line break', 'my cat is\u0007 Maya', 'my cat is Maya'],
    ['letters that are forms of others', '\uff2d\uff59 cat is Maya', 'My cat is Maya'],
    ['the letters of Turkish', 'Kap\u0131 \u0130stanbul', 'Kap\u0131 \u0130stanbul'],
    ['exactly 300 characters', 'a'.repeat(MEMORY_LIMITS.textChars), 'a'.repeat(300)],
    [
      'exactly 300 emoji, which the user counts as 300 characters (an emoji takes two units of a string)',
      '\u{1F41D}'.repeat(MEMORY_LIMITS.textChars),
      '\u{1F41D}'.repeat(300),
    ],
    [
      'a word that has the name of a secret inside it',
      'Pinterest is blocked at work',
      'Pinterest is blocked at work',
    ],
  ])('keeps the words that it is given with %s, as they are shown', async (_what, said, kept) => {
    const { store, id, file } = await withOne();
    expect(await store.edit(id, 1, said)).toMatchObject({ ok: true, item: { text: kept } });
    expect(file.stored?.[0]?.text).toBe(kept);
  });

  it.each([
    ['nothing', ''],
    ['only blanks', ' \t  '],
    ['only what is not seen', '\u200b\u200d\u202e'],
    ['two lines', 'one\ntwo'],
    ['two lines that a carriage return and a line feed end', 'one\r\ntwo'],
    ['a carriage return', 'one\rtwo'],
    ['a line separator', 'one\u2028two'],
    ['a paragraph separator', 'one\u2029two'],
    ['more than 300 characters', 'a'.repeat(MEMORY_LIMITS.textChars + 1)],
    ['more than 300 emoji', '\u{1F41D}'.repeat(MEMORY_LIMITS.textChars + 1)],
    ['more than 300 characters once the letters are written plainly', '\ufdfa'.repeat(20)],
  ])('does not keep %s: it is not one line of 300 characters at most', async (_what, said) => {
    const { store, id, file, changes } = await withOne();
    const before = store.generation;
    expect(await store.edit(id, 1, said)).toEqual({ ok: false, reason: 'invalid' });
    expect(file.commits).toEqual([]);
    expect(changes).toEqual([]);
    expect(store.generation).toBe(before);
    expect(store.view().items[0]).toMatchObject({ text: 'my cat is Mo', version: 1 });
  });

  const TOKEN = ['sk', 'abcdefghijklmnopqrstuvwxyz123456'].join('-');
  const SECRET_WORDS = [
    'my password is hunter2',
    'the PIN of my card is 4821',
    'my api key is 12345',
    'the wifi passcode is open sesame',
    'my one time code is 99',
    'the secret of the house is the cellar',
    `${TOKEN} is my thing`,
    'the recovery phrase is in the drawer',
    'my p\u00e1ssword is hunter2',
    'my p\u0131n is 4821',
    'my P\u0130N is 4821',
    'my key is AK\u0130AIOSFODNN7EXAMPLE',
    'api_key=0123456789abcdef',
    // c-cor 014445 F3, the code review and the security review of the phase 5 delta: the key of a network, a licence or a machine is a credential for an edit as it is for
    // what is said to remember (`CREDENTIAL_KEY`).
    'my office Wi-Fi key is DummyAccessWord987',
    'the wifi network key is 12345',
    'my license key is ABCD-1234',
    'my licence key is ABCD-1234',
    'my product key is on the box',
    'my SSH key is in the vault',
    'my encryption key is in the safe',
    'my w\u00ef-f\u00ef k\u00e9y is on the router',
  ];
  const PLAIN_WORDS = [
    'I go to the spinning class on Friday',
    'Pinterest is blocked at work',
    'my cat is Maya',
    'I prefer Edge',
    'my house key is under the mat',
    'I lost my car key',
    'the piano keys are sticky',
    'key lime pie is my favourite',
    'the security keypad is broken',
  ];

  it.each(SECRET_WORDS)(
    'does not keep words that name a secret or look like one, says so in a refusal of its own, and does not repeat them: %j',
    async (said) => {
      const { store, id, file, changes } = await withOne();
      const before = store.generation;
      const result = await store.edit(id, 1, said);
      expect(result).toEqual({ ok: false, reason: 'secret' });
      expect(JSON.stringify(result)).not.toMatch(/hunter|4821|12345|sesame|abcdefghij|0123456789/);
      expect(file.commits).toEqual([]);
      expect(changes).toEqual([]);
      expect(store.generation).toBe(before);
      expect(store.view().items[0]?.text).toBe('my cat is Mo');
    },
  );

  it('tells a secret as what is said to remember tells it: the same words, the same answer', async () => {
    for (const words of [...SECRET_WORDS, ...PLAIN_WORDS]) {
      const said = parseMemoryRequest(`remember that ${words}`);
      const grammarSaysSecret = said?.type === 'not-understood' && said.why === 'secret';
      const { store, id } = await withOne();
      const result = await store.edit(id, 1, words);
      expect(!result.ok && result.reason === 'secret', words).toBe(grammarSaysSecret);
    }
  });

  it('tells it for the secret and not for how it was written, when both are wrong', async () => {
    const { store, id } = await withOne();
    expect(await store.edit(id, 1, 'my password is hunter2\nthen open notepad')).toEqual({
      ok: false,
      reason: 'secret',
    });
    expect(await store.edit(id, 1, `${'a'.repeat(300)} password`)).toEqual({
      ok: false,
      reason: 'secret',
    });
  });

  it('keeps words that only have the name of a secret inside a word', async () => {
    const { store, id } = await withOne();
    expect(await store.edit(id, 1, 'I go to the spinning class on Friday')).toMatchObject({
      ok: true,
    });
  });

  it('changes nothing when the words are the words that the memory has: it answers with the memory as it is, writes nothing and moves no version', async () => {
    const { store, file, changes, kept } = await twoAndOne();
    const before = store.generation;
    const second = kept[1];
    expect(await store.edit(idOf(second), 1, 'two')).toEqual({ ok: true, item: second });
    expect(file.commits).toEqual([]);
    expect(changes).toEqual([]);
    expect(store.generation).toBe(before);
    expect(store.view().items[1]).toMatchObject({ text: 'two', version: 1 });
    // The page that saves twice is answered twice, and the version that it saw is still the version.
    expect(await store.edit(idOf(second), 1, 'two')).toEqual({ ok: true, item: second });
  });

  it('sees the words as the same when they differ only in what is cleaned off', async () => {
    const { store, file, kept } = await twoAndOne();
    expect(await store.edit(idOf(kept[1]), 1, '  two \u200b ')).toEqual({
      ok: true,
      item: kept[1],
    });
    expect(file.commits).toEqual([]);
  });

  it('tells a memory that is gone, or edited since, before it looks at the words', async () => {
    const { store, kept } = await twoAndOne();
    expect(await store.edit('memory-nothing', 1, 'my password is hunter2')).toEqual({
      ok: false,
      reason: 'not-found',
    });
    expect(await store.edit(idOf(kept[0]), 9, 'a\nb')).toEqual({ ok: false, reason: 'stale' });
  });

  async function twoAndOne() {
    const world = setup();
    const kept = await keep(world, 'one', 'two', 'three');
    return { ...world, kept };
  }
});

describe('MemoryStore: editing a typed memory', () => {
  async function withBrowser(words = 'I prefer Edge', value = 'Edge') {
    const world = setup();
    const result = await world.store.remember(words, 'preference', { key: BROWSER_KEY, value });
    if (!result.ok) throw new Error('not kept');
    world.file.commits = [];
    world.changes.length = 0;
    return { ...world, id: result.item.id };
  }
  const keys = (item: MemoryItem | undefined): string[] => Object.keys(item ?? {}).sort();
  const UNTYPED = ['createdAt', 'id', 'kind', 'text', 'updatedAt', 'version'];

  it('recomputes the value of a typed memory when its new words still state it: what is read is what the words say', async () => {
    const { store, id, file } = await withBrowser();
    expect(preferredBrowser(store.view())).toEqual({ state: 'known', browser: 'Edge' });
    expect(await store.edit(id, 1, 'my browser is Chrome')).toMatchObject({
      ok: true,
      item: { kind: 'preference', key: BROWSER_KEY, value: 'Chrome', text: 'my browser is Chrome' },
    });
    expect(preferredBrowser(store.view())).toEqual({ state: 'known', browser: 'Chrome' });
    expect(file.stored?.[0]).toMatchObject({ key: BROWSER_KEY, value: 'Chrome' });
    expect(file.commits).toHaveLength(1);
  });

  it('keeps the pair when the new words state the same thing in other words', async () => {
    const { store, id } = await withBrowser();
    expect(await store.edit(id, 1, 'use Edge as my browser')).toMatchObject({
      ok: true,
      item: { key: BROWSER_KEY, value: 'Edge', text: 'use Edge as my browser' },
    });
    expect(preferredBrowser(store.view())).toEqual({ state: 'known', browser: 'Edge' });
  });

  // c-cor 014445 F5, the code review of the phase 5 delta: the words of an edit end as a sentence ends, and what they state is read as it is when it is said to remember; the
  // words that are kept are the words that were written.
  it.each(['my browser is Chrome.', 'My browser is Chrome!', 'my browser is Chrome...'])(
    'reads the browser that the new words state when they end as a sentence does, and keeps the words as they were written: %j',
    async (said) => {
      const { store, id, file } = await withBrowser();
      expect(await store.edit(id, 1, said)).toMatchObject({
        ok: true,
        item: { key: BROWSER_KEY, value: 'Chrome', text: said },
      });
      expect(preferredBrowser(store.view())).toEqual({ state: 'known', browser: 'Chrome' });
      expect(file.stored?.[0]).toMatchObject({ key: BROWSER_KEY, value: 'Chrome', text: said });
    },
  );

  it.each([
    ['words that say something else', 'my cat is Mo'],
    ['a negation', 'I do not prefer Edge'],
    ['two browsers', 'I prefer Edge or Chrome'],
    ['a condition', 'on Mondays I prefer Edge'],
    ['a browser that is not known', 'I prefer Netscape'],
    ['a statement that is not one of the plain forms', 'Edge, mostly'],
  ])(
    'clears the key and the value of a typed memory in the same commit when its new words are %s: it is not read as the browser any more',
    async (_what, said) => {
      const { store, id, file } = await withBrowser();
      const result = await store.edit(id, 1, said);
      expect(result).toMatchObject({ ok: true, item: { text: said, version: 2 } });
      expect(result.ok && keys(result.item)).toEqual(UNTYPED);
      expect(keys(file.stored?.[0])).toEqual(UNTYPED);
      // One commit, and the key is not in another: what the file holds is what the words say.
      expect(file.commits).toHaveLength(1);
      expect(keys(file.commits[0]?.[0])).toEqual(UNTYPED);
      expect(preferredBrowser(store.view())).toEqual({ state: 'unknown' });
    },
  );

  it('clears a key that the code does not know, whatever the new words say', async () => {
    const { store, file } = setup();
    file.stored = [
      {
        id: 'memory-aaaa',
        version: 1,
        kind: 'preference',
        text: 'I prefer Edge',
        key: 'some_other_key',
        value: 'Edge',
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    const result = await store.edit('memory-aaaa', 1, 'I prefer Chrome');
    expect(result.ok && keys(result.item)).toEqual(UNTYPED);
    expect(keys(file.stored?.[0])).toEqual(UNTYPED);
  });

  it('does not make a memory that was not typed a typed one, whatever its new words say: it is typed only by what the user said to remember', async () => {
    const world = setup();
    const kept = await keep(world, 'my cat is Mo');
    const result = await world.store.edit(idOf(kept[0]), 1, 'I prefer Edge');
    expect(result.ok && keys(result.item)).toEqual(UNTYPED);
    expect(preferredBrowser(world.store.view())).toEqual({ state: 'unknown' });
  });

  it('says what a typed memory is as the code reads its words, for every pair that it keeps', async () => {
    const { store, id } = await withBrowser();
    for (const said of ['my browser is Firefox', 'Brave is my browser', 'i prefer opera']) {
      const result = await store.edit(id, store.view().items[0]?.version ?? 0, said);
      const item = result.ok ? result.item : undefined;
      const typed = typedMemoryOf(said);
      expect(item?.key, said).toBe(typed?.key);
      expect(item?.value, said).toBe(typed?.value);
    }
  });
});

describe('MemoryStore: editing, when it goes wrong', () => {
  async function withThree() {
    const world = setup();
    const kept = await keep(world, 'one', 'two', 'three');
    return { ...world, kept };
  }

  it.each(['io', 'sealing'] as const)(
    'says that it could not save, and shows the old words, when the file fails: %s',
    async (fail) => {
      const { store, file, kept, changes } = await withThree();
      const id = idOf(kept[0]);
      file.fail = fail;
      expect(await store.edit(id, 1, 'edited')).toEqual({ ok: false, reason: 'write-failed' });
      expect(store.view().items.map((item) => item.text)).toEqual(['one', 'two', 'three']);
      expect(file.stored?.map((item) => item.text)).toEqual(['one', 'two', 'three']);
      expect(store.view().items[0]?.version).toBe(1);
      expect(changes).toEqual([]);
      file.fail = 'none';
      // The attempt that failed took no version: the one that was seen is still the one.
      expect(await store.edit(id, 1, 'edited')).toMatchObject({ ok: true, item: { version: 2 } });
    },
  );

  it('does not say that it saved, or that it did not, when the file may have been replaced: it reads the file again, and tells the page once', async () => {
    const { store, file, kept, changes } = await withThree();
    const id = idOf(kept[0]);
    file.fail = 'unknown-outcome';
    expect(await store.edit(id, 1, 'edited')).toEqual({ ok: false, reason: 'unknown-outcome' });
    file.fail = 'none';
    // The file was replaced: what it holds is what the memory is.
    expect(store.view().items.map((item) => item.text)).toEqual(['edited', 'two', 'three']);
    expect(store.view().items[0]?.version).toBe(2);
    expect(changes).toEqual([['edited', 'two', 'three']]);
    expect(await store.edit(id, 1, 'again')).toEqual({ ok: false, reason: 'stale' });
    expect(await store.edit(id, 2, 'again')).toMatchObject({ ok: true, item: { version: 3 } });
  });

  it('says the number of the generation before the file is changed, so that what was made from the old words is stale by then, and tells the page only after', async () => {
    const { store, file, kept, changes } = await withThree();
    const before = store.generation;
    let seen = -1;
    let told = -1;
    file.onCommit = () => {
      seen = store.generation;
      told = changes.length;
    };
    await store.edit(idOf(kept[0]), 1, 'edited');
    expect(seen).toBe(before + 1);
    expect(told).toBe(0);
    expect(changes).toHaveLength(1);
    expect(store.generation).toBe(before + 1);
  });

  // The file is as large as it may be: long letters (three bytes each) and four short things that make it exact.
  const jsonBytes = (items: readonly MemoryItem[]): number =>
    new TextEncoder().encode(JSON.stringify({ version: 1, items })).length;
  const itemOf = (at: number, text: string): MemoryItem => ({
    id: `memory-${String(at).padStart(6, '0')}`,
    version: 1,
    kind: 'fact',
    text,
    createdAt: 1_000,
    updatedAt: 1_000,
  });
  function atTheBrim(): { items: MemoryItem[]; shorts: MemoryItem[] } {
    const long = '\u0915'.repeat(MEMORY_LIMITS.textChars);
    const items: MemoryItem[] = [];
    while (jsonBytes([...items, itemOf(items.length, long)]) <= MEMORY_LIMITS.fileBytes - 1_500) {
      items.push(itemOf(items.length, long));
    }
    // What one short thing takes besides its words, and how many of them make up what is left.
    const fixed = jsonBytes([itemOf(0, 'x'), itemOf(1, 'x')]) - jsonBytes([itemOf(0, 'x')]) - 1;
    const left = MEMORY_LIMITS.fileBytes - jsonBytes(items);
    const count = Math.ceil(left / (fixed + 299));
    const total = left - count * fixed;
    const shorts = Array.from({ length: count }, (_, at) =>
      itemOf(
        items.length + at,
        'y'.repeat(Math.floor(total / count) + (at < total % count ? 1 : 0)),
      ),
    );
    items.push(...shorts);
    if (jsonBytes(items) !== MEMORY_LIMITS.fileBytes) throw new Error('the file is not exact');
    return { items, shorts };
  }

  it('edits to words of the same size when the file is as large as it may be: it is not larger, so it is not full', async () => {
    const { store, file } = setup();
    const { items, shorts } = atTheBrim();
    file.stored = items;
    const target = shorts[0];
    const same = 'z'.repeat(target?.text.length ?? 1);
    expect(await store.edit(idOf(target), 1, same)).toMatchObject({ ok: true });
    expect(jsonBytes(file.stored ?? [])).toBe(MEMORY_LIMITS.fileBytes);
  });

  it('edits to shorter words when the file is as large as it may be', async () => {
    const { store, file } = setup();
    const { items, shorts } = atTheBrim();
    file.stored = items;
    expect(await store.edit(idOf(shorts[0]), 1, 'z')).toMatchObject({ ok: true });
  });

  it('says that it is full when the edit would make the file larger than it may be, by one byte, and writes nothing', async () => {
    const { store, file, changes } = setup();
    const { items, shorts } = atTheBrim();
    file.stored = items;
    const target = shorts[0];
    const before = store.generation;
    expect(await store.edit(idOf(target), 1, 'z'.repeat((target?.text.length ?? 0) + 1))).toEqual({
      ok: false,
      reason: 'full',
    });
    expect(file.commits).toEqual([]);
    expect(changes).toEqual([]);
    expect(store.generation).toBe(before);
  });

  it('counts the bytes of the file and not the letters of the words: as many letters of three bytes each are more than the file may hold', async () => {
    const { store, file } = setup();
    const { items, shorts } = atTheBrim();
    file.stored = items;
    const target = shorts[0];
    expect(await store.edit(idOf(target), 1, '\u0915'.repeat(target?.text.length ?? 1))).toEqual({
      ok: false,
      reason: 'full',
    });
  });

  it('says that it cannot go on when the version of the memory is the largest that the file takes, and writes nothing', async () => {
    const { store, file } = setup();
    file.stored = [{ ...itemOf(1, 'one'), version: 1_000_000 }];
    expect(await store.edit('memory-000001', 1_000_000, 'edited')).toEqual({
      ok: false,
      reason: 'invalid',
    });
    expect(file.commits).toEqual([]);
  });
});

describe('MemoryStore: editing, one change at a time', () => {
  async function withThree() {
    const world = setup();
    const kept = await keep(world, 'one', 'two', 'three');
    return { ...world, kept };
  }
  /** Every commit that begins is held in the file until the test lets it go. */
  function holdCommits(file: FakeFile): () => void {
    let release: () => void = () => undefined;
    file.held = new Promise<void>((resolve) => {
      release = resolve;
    });
    return release;
  }
  const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

  it('makes two edits of the same memory one after the other, each from the memory as the one before it left it: the second is stale', async () => {
    const { store, file, kept } = await withThree();
    file.delay = 5;
    const id = idOf(kept[0]);
    const [first, second] = await Promise.all([
      store.edit(id, 1, 'first'),
      store.edit(id, 1, 'second'),
    ]);
    expect(first).toMatchObject({ ok: true, item: { version: 2, text: 'first' } });
    expect(second).toEqual({ ok: false, reason: 'stale' });
    expect(file.mostActive).toBe(1);
    expect(file.stored?.[0]?.text).toBe('first');
  });

  it('holds a write with two edits queued behind it, and makes them in order, telling the page after each file', async () => {
    const { store, file, kept, changes } = await withThree();
    const release = holdCommits(file);
    const first = store.edit(idOf(kept[0]), 1, 'A');
    const second = store.edit(idOf(kept[1]), 1, 'B');
    const third = store.edit(idOf(kept[0]), 1, 'late');
    await flush();
    // Only the first is in the file, which holds it; nothing of the others, and nobody was told.
    expect(file.commits).toHaveLength(1);
    expect(changes).toEqual([]);
    release();
    expect(await first).toMatchObject({ ok: true, item: { text: 'A', version: 2 } });
    expect(await second).toMatchObject({ ok: true, item: { text: 'B', version: 2 } });
    expect(await third).toEqual({ ok: false, reason: 'stale' });
    expect(file.stored?.map((item) => item.text)).toEqual(['A', 'B', 'three']);
    expect(changes).toEqual([
      ['A', 'two', 'three'],
      ['A', 'B', 'three'],
    ]);
    expect(file.mostActive).toBe(1);
  });

  it('does not bring back what was forgotten by an edit that was queued behind its forget', async () => {
    const { store, file, kept } = await withThree();
    file.delay = 5;
    const id = idOf(kept[0]);
    const [forgot, edited] = await Promise.all([store.forget(id, 1), store.edit(id, 1, 'edited')]);
    expect(forgot).toEqual({ ok: true });
    expect(edited).toEqual({ ok: false, reason: 'not-found' });
    expect(file.stored?.map((item) => item.text)).toEqual(['two', 'three']);
  });

  it('does not forget what was edited before it from the version that was seen: that forget is stale, and the edited memory stays', async () => {
    const { store, file, kept } = await withThree();
    file.delay = 5;
    const id = idOf(kept[0]);
    const [edited, forgot] = await Promise.all([store.edit(id, 1, 'edited'), store.forget(id, 1)]);
    expect(edited).toMatchObject({ ok: true });
    expect(forgot).toEqual({ ok: false, reason: 'stale' });
    expect(file.stored?.map((item) => item.text)).toEqual(['edited', 'two', 'three']);
  });

  it('does not let an edit that fails keep the ones after it from being made', async () => {
    const { store, file, kept } = await withThree();
    file.script = ['io'];
    const failing = store.edit(idOf(kept[0]), 1, 'first');
    const next = store.edit(idOf(kept[1]), 1, 'second');
    expect(await failing).toEqual({ ok: false, reason: 'write-failed' });
    expect(await next).toMatchObject({ ok: true });
    expect(file.stored?.map((item) => item.text)).toEqual(['one', 'second', 'three']);
  });

  it('looks at the private session when its turn comes, and not when it was asked for', async () => {
    const { store, file, mode, kept } = await withThree();
    const release = holdCommits(file);
    const slow = store.remember('four');
    const waiting = store.edit(idOf(kept[0]), 1, 'edited');
    await flush();
    // The session begins when the file of the one that is under way has been put in place, and before the turn of the one that waits behind it.
    file.afterReplace = () => {
      mode.isPrivate = true;
    };
    release();
    expect(await slow).toMatchObject({ ok: true });
    expect(await waiting).toEqual({ ok: false, reason: 'private' });
    expect(file.stored?.map((item) => item.text)).toEqual(['one', 'two', 'three', 'four']);
  });

  // p5 delta code review, #6: the same session, begun before the file of the one that is under way is put in place, is refused for that one too (see 'a private session that begins
  // while the file is being written'): a change that was not put in place is not one that the one who waits behind it has to wait for.
  it('refuses the one that is under way as well when the session begins before its file is put in place', async () => {
    const { store, file, mode, kept } = await withThree();
    const release = holdCommits(file);
    const slow = store.remember('four');
    const waiting = store.edit(idOf(kept[0]), 1, 'edited');
    await flush();
    mode.isPrivate = true;
    release();
    expect(await slow).toEqual({ ok: false, reason: 'private' });
    expect(await waiting).toEqual({ ok: false, reason: 'private' });
    expect(file.stored?.map((item) => item.text)).toEqual(['one', 'two', 'three']);
  });
});

describe('MemoryStore: saying that the memory changed, for an edit', () => {
  it('says so once for an edit, when the file already holds it, with the memory as it is', async () => {
    const world = setup();
    const kept = await keep(world, 'one', 'two');
    await world.store.edit(idOf(kept[1]), 1, 'two, edited');
    expect(world.changes).toEqual([['one', 'two, edited']]);
  });

  it('says nothing for an edit that was refused, that failed before the file was replaced, or that changed nothing', async () => {
    const world = setup();
    const { store, file, mode, changes } = world;
    const kept = await keep(world, 'one');
    const id = idOf(kept[0]);
    expect(await store.edit(id, 9, 'x')).toMatchObject({ ok: false });
    expect(await store.edit('memory-nothing', 1, 'x')).toMatchObject({ ok: false });
    expect(await store.edit(id, 1, 'a\nb')).toMatchObject({ ok: false });
    expect(await store.edit(id, 1, 'my password is x')).toMatchObject({ ok: false });
    expect(await store.edit(id, 1, 'one')).toMatchObject({ ok: true });
    file.script = ['io'];
    expect(await store.edit(id, 1, 'two')).toMatchObject({ ok: false });
    mode.isPrivate = true;
    expect(await store.edit(id, 1, 'two')).toMatchObject({ ok: false });
    expect(changes).toEqual([]);
  });

  it('does not let a notice that throws take the answer with it, or keep the changes after it from being made', async () => {
    const { store } = setup({
      changed: () => {
        throw new Error('the window is gone');
      },
    });
    const first = await store.remember('one');
    if (!first.ok) throw new Error('not kept');
    expect(await store.edit(first.item.id, 1, 'two')).toMatchObject({ ok: true });
    expect(await store.edit(first.item.id, 2, 'three')).toMatchObject({ ok: true });
    expect(store.view().items[0]?.text).toBe('three');
  });
});

describe('MemoryStore: the generation, for an edit', () => {
  it('goes up once at an edit, and not at a look', async () => {
    const world = setup();
    const kept = await keep(world, 'one', 'two');
    const start = world.store.generation;
    await world.store.edit(idOf(kept[0]), 1, 'edited');
    world.store.view();
    expect(world.store.generation).toBe(start + 1);
  });

  it('does not go up for an edit that was refused, or that changed nothing', async () => {
    const world = setup();
    const kept = await keep(world, 'one');
    const id = idOf(kept[0]);
    const start = world.store.generation;
    await world.store.edit(id, 2, 'x');
    await world.store.edit('memory-nothing', 1, 'x');
    await world.store.edit(id, 1, '');
    await world.store.edit(id, 1, 'my password is x');
    await world.store.edit(id, 1, 'one');
    expect(world.store.generation).toBe(start);
  });
});

describe('MemoryStore: a run of changes with edits, against a list kept by hand', () => {
  it.each([1, 2, 3, 4, 5, 6])(
    'keeps the file and the memory the list that was kept by hand, and the pairs that code reads true to their words: seed %i',
    async (seed) => {
      const random = seeded(seed);
      const pick = <Item>(items: readonly Item[]): Item =>
        items[Math.floor(random() * items.length)] as Item;
      const { store, file, changes } = setup();
      let model: Array<{ text: string; version: number }> = [];
      const typedIds = new Set<string>();
      const highest = new Map<string, number>();
      const steps: string[] = [];
      let notices = 0;
      let expectedGeneration = store.generation;
      try {
        for (let step = 0; step < 150; step += 1) {
          const roll = random();
          file.fail = random() < 0.15 ? (random() < 0.5 ? 'io' : 'unknown-outcome') : 'none';
          const listed = store.view().items;
          const wrote = (reason: string | undefined): boolean =>
            reason === undefined || reason === 'unknown-outcome';
          if (roll < 0.3) {
            const typed = random() < 0.3;
            const said = typed ? pick(['I prefer Edge', 'my browser is Chrome']) : `thing ${step}`;
            steps.push(`remember ${said} fail=${file.fail}`);
            const pair = typed ? typedMemoryOf(said) : null;
            const result = await store.remember(
              said,
              typed ? 'preference' : 'fact',
              pair === null ? undefined : { key: pair.key, value: pair.value },
            );
            if (wrote(result.ok ? undefined : result.reason)) {
              model = [...model, { text: said, version: 1 }];
              notices += 1;
            }
          } else if (roll < 0.7 && listed.length > 0) {
            const at = Math.floor(random() * listed.length);
            const target = listed[at];
            if (target === undefined) continue;
            const current = model[at]?.text ?? '';
            const stale = random() < 0.15;
            const unknown = random() < 0.05;
            const attempt = pick([
              { said: `edited ${step}`, becomes: `edited ${step}` },
              { said: `  padded ${step}  `, becomes: `padded ${step}` },
              { said: `many    blanks ${step}`, becomes: `many blanks ${step}` },
              { said: `\uff2e\uff45\uff57 ${step}`, becomes: `New ${step}` },
              { said: 'I prefer Edge', becomes: 'I prefer Edge' },
              { said: 'my browser is Chrome', becomes: 'my browser is Chrome' },
              { said: 'my cat is Mo', becomes: 'my cat is Mo' },
              { said: current, becomes: current },
              { said: `bad\nlines ${step}`, becomes: 'invalid' },
              { said: '', becomes: 'invalid' },
              { said: 'x'.repeat(301), becomes: 'invalid' },
              { said: `my password is hunter${step}`, becomes: 'secret' },
            ]);
            const version = stale ? target.version + 1 : target.version;
            const id = unknown ? 'memory-nothing' : target.id;
            steps.push(`edit ${JSON.stringify(attempt.said)} fail=${file.fail} stale=${stale}`);
            const result = await store.edit(id, version, attempt.said);
            const reason = result.ok ? undefined : result.reason;
            if (unknown) {
              expect(reason).toBe('not-found');
            } else if (stale) {
              expect(reason).toBe('stale');
            } else if (attempt.becomes === 'invalid' || attempt.becomes === 'secret') {
              expect(reason).toBe(attempt.becomes);
            } else if (attempt.becomes === current) {
              expect(result.ok).toBe(true);
            } else {
              expectedGeneration += 1;
              if (file.fail === 'none') expect(result.ok).toBe(true);
              if (file.fail === 'io') expect(reason).toBe('write-failed');
              if (file.fail === 'unknown-outcome') expect(reason).toBe('unknown-outcome');
              if (wrote(reason)) {
                model = model.map((row, index) =>
                  index === at ? { text: attempt.becomes, version: row.version + 1 } : row,
                );
                notices += 1;
              }
            }
          } else if (roll < 0.9 && listed.length > 0) {
            const at = Math.floor(random() * listed.length);
            const target = listed[at];
            if (target === undefined) continue;
            steps.push(`forget ${target.text} fail=${file.fail}`);
            const result = await store.forget(target.id, target.version);
            expectedGeneration += 1;
            if (wrote(result.ok ? undefined : result.reason)) {
              model = model.filter((_row, index) => index !== at);
              notices += 1;
            }
          } else {
            steps.push(`forgetAll fail=${file.fail}`);
            const had = model.length > 0;
            const result = await store.forgetAll();
            expectedGeneration += 1;
            if (had && wrote(result.ok ? undefined : result.reason)) {
              model = [];
              notices += 1;
            }
          }
          file.fail = 'none';
          const now = store.view().items;
          expect(now.map((item) => [item.text, item.version])).toEqual(
            model.map((row) => [row.text, row.version]),
          );
          expect((file.stored ?? []).map((item) => [item.text, item.version])).toEqual(
            model.map((row) => [row.text, row.version]),
          );
          expect(MemoryFileSchema.safeParse({ version: 1, items: file.stored ?? [] }).success).toBe(
            true,
          );
          expect(new Set(now.map((item) => item.id)).size).toBe(now.length);
          for (const item of now) {
            // A thing that is new was kept in this step, and is typed only if it was kept so: no other thing is ever typed, and a
            // version only goes up.
            if (!highest.has(item.id) && item.key !== undefined) typedIds.add(item.id);
            expect(item.version).toBeGreaterThanOrEqual(highest.get(item.id) ?? 1);
            highest.set(item.id, item.version);
            if (item.key !== undefined) {
              expect(typedIds.has(item.id)).toBe(true);
              const said = typedMemoryOf(item.text);
              expect(said).toEqual({ key: item.key, value: item.value });
            }
          }
          expect(store.generation).toBe(expectedGeneration);
          expect(changes).toHaveLength(notices);
        }
      } catch (error) {
        throw new Error(`seed ${seed}, after: ${steps.slice(-6).join(' | ')}`, { cause: error });
      }
    },
  );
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

  // c-adv 021346 F6 (P1): the mode is looked at only when the memory is used, so a private session that began and ended (or the switch that was turned off and
  // on) between two looks left everything as it was seen, and what was begun before it (a list, the words that "forget that" is about) stayed good. Whoever
  // changes the mode says so, and every change that is told of counts, whether or not it was undone before the memory was looked at.
  it('goes up for every change of the switch or of the private session that is told of, also for one that was undone before the memory was looked at', () => {
    const { store, mode } = setup();
    const start = store.generation;
    mode.isPrivate = true;
    store.modeChanged();
    mode.isPrivate = false;
    store.modeChanged();
    expect(store.generation).toBe(start + 2);
    mode.enabled = false;
    store.modeChanged();
    mode.enabled = true;
    store.modeChanged();
    expect(store.generation).toBe(start + 4);
    expect(store.epoch).toBe(start + 4);
  });

  it('counts a change that is told of once, and not again when the memory is looked at after it', () => {
    const { store, mode } = setup();
    const start = store.generation;
    mode.isPrivate = true;
    store.modeChanged();
    expect(store.generation).toBe(start + 1);
    store.view();
    store.mode();
    expect(store.generation).toBe(start + 1);
    // What is not told of is seen as before, against what was seen last.
    mode.isPrivate = false;
    expect(store.generation).toBe(start + 2);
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

// An edit that waits behind another change (a file that is held, an antivirus that has it open) has not been made either, and the memory that it is
// about is not used meanwhile, as one whose forget waits is not: its old words are what the user asked to change, and its new ones are not yet kept.
// The epoch goes up when the edit is asked for, so that a block that was made from the old words is not good from then on; and the memory is used
// again when the edit is over, with its new words if it was made and with its old ones if it was not.
describe('MemoryStore: an edit that waits', () => {
  async function waiting() {
    const world = setup();
    const kept = await keep(world, 'one', 'two');
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    return {
      ...world,
      kept,
      id: idOf(kept[0]),
      hold: () => {
        world.file.held = gate;
      },
      release: () => {
        world.file.held = null;
        open();
      },
    };
  }
  const usedTexts = (store: MemoryStore): string[] => store.forUse().items.map((item) => item.text);

  it('goes up the moment that an edit is asked for, and not only when its turn comes, as the generation does', async () => {
    const { store, id, hold, release } = await waiting();
    const epoch = store.epoch;
    const generation = store.generation;
    hold();
    const editing = store.edit(id, 1, 'one, edited');
    expect(store.epoch).toBe(epoch + 1);
    expect(store.generation).toBe(generation);
    release();
    expect(await editing).toMatchObject({ ok: true });
    expect(store.generation).toBe(generation + 1);
  });

  it('goes up for an edit that is refused too, which it cannot know yet, and not with the generation', async () => {
    const { store } = await waiting();
    const epoch = store.epoch;
    const generation = store.generation;
    expect(await store.edit('memory-nothing', 1, 'x')).toEqual({ ok: false, reason: 'not-found' });
    expect(store.epoch).toBe(epoch + 1);
    expect(store.generation).toBe(generation);
  });

  it('leaves out of what is given for use the memory whose edit is asked for, though the memory still holds its words for the page, and gives it with its new words when the edit was made', async () => {
    const { store, id, hold, release } = await waiting();
    hold();
    const editing = store.edit(id, 1, 'one, edited');
    expect(textsOf(store)).toEqual(['one', 'two']);
    expect(usedTexts(store)).toEqual(['two']);
    release();
    expect(await editing).toMatchObject({ ok: true, item: { text: 'one, edited', version: 2 } });
    expect(usedTexts(store)).toEqual(['one, edited', 'two']);
    expect(store.forUse()).toEqual(store.view());
  });

  it('leaves it out while the edit waits for its turn behind another change, and not only while the file is written', async () => {
    const { store, id, hold, release } = await waiting();
    hold();
    const ahead = store.remember('three');
    const editing = store.edit(id, 1, 'one, edited');
    expect(usedTexts(store)).toEqual(['two']);
    release();
    expect(await ahead).toMatchObject({ ok: true });
    expect(await editing).toMatchObject({ ok: true });
    expect(usedTexts(store)).toEqual(['one, edited', 'two', 'three']);
  });

  it('leaves out the memory that is being edited, and no other', async () => {
    const { store, kept, hold, release } = await waiting();
    hold();
    const editing = store.edit(idOf(kept[1]), 1, 'two, edited');
    expect(usedTexts(store)).toEqual(['one']);
    release();
    await editing;
    expect(usedTexts(store)).toEqual(['one', 'two, edited']);
  });

  // The edits wait behind a write that is held, which is why they are refused or made only after the file is let go.
  it.each([
    ['its version is not the one that was seen', 9, 'one, edited'],
    ['its words are not one line', 1, 'one\ntwo'],
    ['its words look like a secret', 1, 'my password is hunter2'],
  ])(
    'gives the memory back, with its old words, when the edit is refused because %s',
    async (_why, version, words) => {
      const { store, id, hold, release } = await waiting();
      hold();
      const ahead = store.remember('three');
      const editing = store.edit(id, version, words);
      expect(usedTexts(store)).toEqual(['two']);
      release();
      await ahead;
      expect(await editing).toMatchObject({ ok: false });
      expect(usedTexts(store)).toEqual(['one', 'two', 'three']);
      expect(store.forUse()).toEqual(store.view());
    },
  );

  it('gives the memory back, with its old words, when the edit is refused in a private session', async () => {
    const { store, file, id, mode, hold, release } = await waiting();
    hold();
    const ahead = store.remember('three');
    await vi.waitFor(() => expect(file.commits).toHaveLength(1));
    const editing = store.edit(id, 1, 'one, edited');
    // The session begins when the file of the one that is under way has been put in place, and before the turn of the edit.
    file.afterReplace = () => {
      mode.isPrivate = true;
    };
    expect(usedTexts(store)).toEqual(['two']);
    release();
    await ahead;
    expect(await editing).toEqual({ ok: false, reason: 'private' });
    expect(usedTexts(store)).toEqual(['one', 'two', 'three']);
  });

  it('gives the memory back, with its old words, when the file could not be written', async () => {
    const { store, file, id, hold, release } = await waiting();
    file.script = ['io'];
    hold();
    const editing = store.edit(id, 1, 'one, edited');
    expect(usedTexts(store)).toEqual(['two']);
    release();
    expect(await editing).toEqual({ ok: false, reason: 'write-failed' });
    expect(usedTexts(store)).toEqual(['one', 'two']);
    expect(store.view().items[0]).toMatchObject({ text: 'one', version: 1 });
  });

  it('uses what the file holds when it is not known whether the file was replaced', async () => {
    const { store, file, id, hold, release } = await waiting();
    file.script = ['unknown-outcome'];
    hold();
    const editing = store.edit(id, 1, 'one, edited');
    expect(usedTexts(store)).toEqual(['two']);
    release();
    expect(await editing).toEqual({ ok: false, reason: 'unknown-outcome' });
    expect(usedTexts(store)).toEqual(['one, edited', 'two']);
    expect(store.forUse()).toEqual(store.view());
  });

  it('holds the memory out for an edit of the words that it has only while its turn is waited for, and gives it back as it was', async () => {
    const { store, kept, id, file, hold, release } = await waiting();
    hold();
    const ahead = store.remember('three');
    const editing = store.edit(id, 1, '  one ');
    expect(usedTexts(store)).toEqual(['two']);
    release();
    await ahead;
    expect(await editing).toEqual({ ok: true, item: kept[0] });
    // Nothing was written for it but the thing that was kept ahead of it, and nothing is held out any more.
    expect(file.commits).toHaveLength(1);
    expect(usedTexts(store)).toEqual(['one', 'two', 'three']);
    expect(store.forUse()).toEqual(store.view());
  });

  it('keeps a memory out of what is given for use until the last of the edits that were asked for it is over', async () => {
    const { store, file, id } = await waiting();
    file.script = ['io', 'none'];
    let commits = 0;
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    // The second edit reaches the file after the first was refused, and waits there.
    file.onCommit = () => {
      commits += 1;
      if (commits === 2) file.held = gate;
    };
    const first = store.edit(id, 1, 'first');
    const second = store.edit(id, 1, 'second');
    expect(await first).toEqual({ ok: false, reason: 'write-failed' });
    await vi.waitFor(() => expect(commits).toBe(2));
    expect(usedTexts(store)).toEqual(['two']);
    open();
    expect(await second).toMatchObject({ ok: true, item: { version: 2 } });
    expect(usedTexts(store)).toEqual(['second', 'two']);
  });

  it('leaves nothing held out when a forget and an edit of the same memory both waited, and one was made and the other was refused', async () => {
    const { store, file, id, hold, release } = await waiting();
    file.script = ['none', 'io'];
    hold();
    const forgetting = store.forget(id, 1);
    const editing = store.edit(id, 1, 'one, edited');
    expect(usedTexts(store)).toEqual(['two']);
    release();
    expect(await forgetting).toEqual({ ok: true });
    expect(await editing).toEqual({ ok: false, reason: 'not-found' });
    expect(usedTexts(store)).toEqual(['two']);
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
