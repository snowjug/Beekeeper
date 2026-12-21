import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as NodeFs from 'node:fs';
import type * as NodeFsPromises from 'node:fs/promises';
import type { Logger } from '@shared/logger';

// c-adv 021346 F1, F2 and F3 (P0), and c-win 013146 F1 (P1): what a store does at the end of the process (it writes its document whole, and an older write that is under
// way cannot replace it) and at the start of it (a file that a program has open is not taken for a bad one, and never ends the start).

const fault = vi.hoisted(() => {
  /** The asynchronous `rename` and `writeFile` that wait, after they said that they were called. */
  const held: Record<'rename' | 'write', null | { entered: () => void; gate: Promise<void> }> = {
    rename: null,
    write: null,
  };
  return {
    /** `writeFileSync` leaves the first byte of the document and then fails, as a disk that fills up does. */
    full: false,
    /** `readFileSync`, `renameSync` and `rmSync` of a file whose path ends with `ending` fail, as for a file that a program has open, this many times each. */
    locked: { ending: '', reads: 0, renames: 0, removals: 0 },
    held,
  };
});

const inUse = (): Error =>
  Object.assign(new Error('the process cannot access the file because it is in use'), {
    code: 'EBUSY',
  });

/** Whether a call is one that the lock keeps out, and counts it. */
function keptOut(path: unknown, call: 'reads' | 'renames' | 'removals'): boolean {
  const { locked } = fault;
  if (locked.ending === '' || typeof path !== 'string' || !path.endsWith(locked.ending)) {
    return false;
  }
  if (locked[call] <= 0) return false;
  locked[call] -= 1;
  return true;
}

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof NodeFs>();
  return {
    ...fs,
    writeFileSync: (...args: Parameters<typeof fs.writeFileSync>) => {
      if (!fault.full) return fs.writeFileSync(...args);
      fs.writeFileSync(args[0], '{');
      throw Object.assign(new Error('the disk is full'), { code: 'ENOSPC' });
    },
    readFileSync: (...args: Parameters<typeof fs.readFileSync>) => {
      if (keptOut(args[0], 'reads')) throw inUse();
      return fs.readFileSync(...args);
    },
    renameSync: (...args: Parameters<typeof fs.renameSync>) => {
      if (keptOut(args[0], 'renames')) throw inUse();
      return fs.renameSync(...args);
    },
    rmSync: (...args: Parameters<typeof fs.rmSync>) => {
      if (keptOut(args[0], 'removals')) throw inUse();
      return fs.rmSync(...args);
    },
  };
});

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof NodeFsPromises>();
  const waiting = async (call: 'rename' | 'write'): Promise<void> => {
    const held = fault.held[call];
    if (held === null) return;
    held.entered();
    await held.gate;
  };
  return {
    ...fs,
    writeFile: async (...args: Parameters<typeof fs.writeFile>) => {
      await waiting('write');
      return fs.writeFile(...args);
    },
    rename: async (...args: Parameters<typeof fs.rename>) => {
      await waiting('rename');
      return fs.rename(...args);
    },
  };
});

const { JsonStore } = await import('@main/services/jsonStore');
const { StoreLockedError } = await import('@shared/storeLocked');

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'beekeeper-store-exit-'));
  fault.full = false;
  fault.locked = { ending: '', reads: 0, renames: 0, removals: 0 };
  fault.held = { rename: null, write: null };
});

afterEach(() => {
  fault.full = false;
  fault.locked = { ending: '', reads: 0, renames: 0, removals: 0 };
  fault.held = { rename: null, write: null };
  rmSync(dir, { recursive: true, force: true });
});

/** A logger whose calls are counted. */
const spyLogger = () => ({
  debug: vi.fn<Logger['debug']>(),
  info: vi.fn<Logger['info']>(),
  warn: vi.fn<Logger['warn']>(),
  error: vi.fn<Logger['error']>(),
});

/** Makes the next `rename` or `writeFile` of the asynchronous half wait until it is released. */
function hold(call: 'rename' | 'write') {
  let entered!: () => void;
  const inside = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  fault.held[call] = { entered, gate };
  return {
    inside,
    release: () => {
      fault.held[call] = null;
      release();
    },
  };
}

describe('JsonStore: the write at the end of the process leaves the file whole', () => {
  it('leaves the file that was there as it was when the disk fills up after the write began, and writes the change at the next end of the process (c-adv 021346 F1)', () => {
    const filePath = join(dir, 'notes.json');
    const before = JSON.stringify({ notes: ['irreplaceable user note'] });
    writeFileSync(filePath, before);
    const logger = spyLogger();
    const store = new JsonStore({
      filePath,
      defaults: () => ({ notes: [] as string[] }),
      logger,
    });
    store.set({ notes: ['irreplaceable user note', 'new note'] });
    fault.full = true;
    store.flushSync();
    fault.full = false;
    expect(logger.error).toHaveBeenCalledOnce();
    expect(readFileSync(filePath, 'utf8')).toBe(before);
    // What the failed write began is not left in the folder, and the change is still waiting: it is written when there is room.
    expect(readdirSync(dir)).toEqual(['notes.json']);
    store.flushSync();
    expect(JSON.parse(readFileSync(filePath, 'utf8'))).toEqual({
      notes: ['irreplaceable user note', 'new note'],
    });
    expect(readdirSync(dir)).toEqual(['notes.json']);
  });

  it('puts the file in place when a program has the old one open for a moment: the rename is tried again', () => {
    const filePath = join(dir, 'notes.json');
    writeFileSync(filePath, JSON.stringify({ notes: [] }));
    const store = new JsonStore({
      filePath,
      defaults: () => ({ notes: [] as string[] }),
      logger: spyLogger(),
    });
    store.set({ notes: ['one'] });
    fault.locked = { ending: '.exit.tmp', reads: 0, renames: 2, removals: 0 };
    store.flushSync();
    expect(JSON.parse(readFileSync(filePath, 'utf8'))).toEqual({ notes: ['one'] });
    expect(readdirSync(dir)).toEqual(['notes.json']);
  });

  it('leaves the file as it was, and no temporary file, when it cannot be put in place for good', () => {
    const filePath = join(dir, 'notes.json');
    const before = JSON.stringify({ notes: [] });
    writeFileSync(filePath, before);
    const logger = spyLogger();
    const store = new JsonStore({
      filePath,
      defaults: () => ({ notes: [] as string[] }),
      logger,
    });
    store.set({ notes: ['one'] });
    fault.locked = { ending: '.exit.tmp', reads: 0, renames: 1000, removals: 0 };
    store.flushSync();
    expect(logger.error).toHaveBeenCalledOnce();
    expect(readFileSync(filePath, 'utf8')).toBe(before);
    expect(readdirSync(dir)).toEqual(['notes.json']);
  });
});

describe('JsonStore: an older write that is under way does not replace the write at the end of the process', () => {
  it('does not put an older snapshot in place after the end of the process wrote the newer one, when the older one was waiting to be renamed (c-adv 021346 F2, c-win 013146 F1)', async () => {
    const filePath = join(dir, 'settings.json');
    const logger = spyLogger();
    const store = new JsonStore({ filePath, defaults: () => ({ value: 'initial' }), logger });
    const held = hold('rename');
    store.set({ value: 'old' });
    const pending = store.flush();
    await held.inside;
    store.set({ value: 'new' });
    store.flushSync();
    expect(JSON.parse(readFileSync(filePath, 'utf8'))).toEqual({ value: 'new' });
    held.release();
    // What the older write was asked for is on disk (in the newer one), and it is not told as a failure.
    expect(await pending).toBe(true);
    expect(JSON.parse(readFileSync(filePath, 'utf8'))).toEqual({ value: 'new' });
    expect(logger.error).not.toHaveBeenCalled();
    expect(readdirSync(dir)).toEqual(['settings.json']);
  });

  it('does not put an older snapshot in place when it was still being written to its temporary file when the end of the process came', async () => {
    const filePath = join(dir, 'settings.json');
    const logger = spyLogger();
    const store = new JsonStore({ filePath, defaults: () => ({ value: 'initial' }), logger });
    const held = hold('write');
    store.set({ value: 'old' });
    const pending = store.flush();
    await held.inside;
    store.set({ value: 'new' });
    store.flushSync();
    held.release();
    expect(await pending).toBe(true);
    expect(JSON.parse(readFileSync(filePath, 'utf8'))).toEqual({ value: 'new' });
    expect(logger.error).not.toHaveBeenCalled();
    // The temporary file that the older write made is not left behind.
    expect(readdirSync(dir)).toEqual(['settings.json']);
  });

  it('goes on writing as before after the end of the process was written: a change that comes later is written by the next write', async () => {
    const filePath = join(dir, 'settings.json');
    const store = new JsonStore({ filePath, defaults: () => ({ value: 'initial' }) });
    store.set({ value: 'one' });
    store.flushSync();
    store.set({ value: 'two' });
    expect(await store.flush()).toBe(true);
    expect(JSON.parse(readFileSync(filePath, 'utf8'))).toEqual({ value: 'two' });
    expect(readdirSync(dir)).toEqual(['settings.json']);
  });

  // c-cor 032508 F3 (P1): a rename that is under way cannot be taken back. When the end of the process could not take the temporary file of the older write away (a program has it
  // open), the older value is put in place after the newer one, and the store took the file for the newer one and never wrote it again.
  it('writes the newer value again when the rename of the older one took place after the end of the process wrote it, and could not be stopped', async () => {
    const filePath = join(dir, 'settings.json');
    const logger = spyLogger();
    const store = new JsonStore({ filePath, defaults: () => ({ value: 'initial' }), logger });
    const held = hold('rename');
    store.set({ value: 'old' });
    const pending = store.flush();
    await held.inside;
    store.set({ value: 'new' });
    // A program has the temporary file of the older write open: the end of the process cannot take it away.
    fault.locked = { ending: 'settings.json.tmp', reads: 0, renames: 0, removals: 1 };
    store.flushSync();
    expect(JSON.parse(readFileSync(filePath, 'utf8'))).toEqual({ value: 'new' });
    held.release();
    expect(await pending).toBe(true);
    // The older rename took place after it, and the newer value is on the file again.
    expect(JSON.parse(readFileSync(filePath, 'utf8'))).toEqual({ value: 'new' });
    expect(readdirSync(dir)).toEqual(['settings.json']);
    expect(logger.error).not.toHaveBeenCalled();
    // What the store knows is on the file is what is: nothing is written again at the next end of the process.
    const before = readFileSync(filePath, 'utf8');
    store.flushSync();
    expect(readFileSync(filePath, 'utf8')).toBe(before);
  });

  it('leaves a change that came in while a write was under way to its own write, and does not write it at once', async () => {
    const filePath = join(dir, 'settings.json');
    const store = new JsonStore({
      filePath,
      defaults: () => ({ value: 'initial' }),
      debounceMs: 60_000,
    });
    const held = hold('rename');
    store.set({ value: 'one' });
    const pending = store.flush();
    await held.inside;
    store.set({ value: 'two' });
    held.release();
    expect(await pending).toBe(true);
    // The first write was for the first value: the second waits for its own (the delay of the store is a minute here), and is not written by the end of the first.
    expect(JSON.parse(readFileSync(filePath, 'utf8'))).toEqual({ value: 'one' });
    expect(await store.flush()).toBe(true);
    expect(JSON.parse(readFileSync(filePath, 'utf8'))).toEqual({ value: 'two' });
  });
});

describe('JsonStore: a file that a program has open is not a bad file, and does not end the start', () => {
  const SAVED = JSON.stringify({ enabled: true });

  function saved() {
    const filePath = join(dir, 'settings.json');
    writeFileSync(filePath, SAVED);
    return filePath;
  }
  const defaults = (): { enabled: boolean } => ({ enabled: false });
  type Holder = { get(): { enabled: boolean } };

  it('starts on the safe value and leaves the file where it is when it cannot be read, put aside or removed (c-adv 021346 F3)', () => {
    const filePath = saved();
    fault.locked = { ending: 'settings.json', reads: 1000, renames: 1000, removals: 1000 };
    const logger = spyLogger();
    let store: Holder | undefined;
    expect(() => {
      store = new JsonStore({ filePath, defaults, logger });
    }).not.toThrow();
    // The file is still held: what the document is, is what stands for it, and it is not the saved one.
    expect(store?.get()).toEqual({ enabled: false });
    expect(logger.error).toHaveBeenCalled();
    fault.locked = { ending: '', reads: 0, renames: 0, removals: 0 };
    expect(readFileSync(filePath, 'utf8')).toBe(SAVED);
    expect(readdirSync(dir)).toEqual(['settings.json']);
  });

  it('reads the file when the program lets go of it after a moment, and does not put it aside', () => {
    const filePath = saved();
    fault.locked = { ending: 'settings.json', reads: 2, renames: 0, removals: 0 };
    const store = new JsonStore({ filePath, defaults, logger: spyLogger() });
    expect(store.get()).toEqual({ enabled: true });
    expect(readdirSync(dir)).toEqual(['settings.json']);
  });

  // c-adv 095539 F1 [P0]: a lock that lasted a moment at the start made the document the defaults for the whole session: the restrictions that the user had kept were off, a note was said to be
  // saved and was not, and what was spent was forgotten. The file is read again when the document is asked for, and until it can be read the document is the safe one and cannot be changed.
  describe('a file that is read again when the program lets go of it', () => {
    type Doc = { enabled: boolean; safe?: boolean };
    const safe = (): Doc => ({ enabled: false, safe: true });
    const locked = (options: Partial<{ debounceMs: number }> = {}) => {
      const filePath = saved();
      fault.locked = { ending: 'settings.json', reads: 1000, renames: 0, removals: 0 };
      const logger = spyLogger();
      const store = new JsonStore<Doc>({ filePath, defaults, locked: safe, logger, ...options });
      const unlock = (): void => {
        fault.locked = { ending: '', reads: 0, renames: 0, removals: 0 };
      };
      return { store, filePath, logger, unlock };
    };

    it('is the safe value while the file cannot be read, and is not ready', () => {
      const { store } = locked();
      expect(store.get()).toEqual({ enabled: false, safe: true });
      expect(store.isReady()).toBe(false);
    });

    it('is the document that the file holds as soon as the file can be read, with nothing of the safe value in it', () => {
      const { store, unlock, filePath } = locked();
      unlock();

      expect(store.get()).toEqual({ enabled: true });
      expect(store.isReady()).toBe(true);
      expect(readFileSync(filePath, 'utf8')).toBe(SAVED);
      expect(readdirSync(dir)).toEqual(['settings.json']);
    });

    it('says what it read, and what stood for it, to the one who asked to be told, once', () => {
      const { store, unlock } = locked();
      const told: unknown[] = [];
      store.onRecovered((value, previous) => told.push([value, previous]));
      unlock();

      store.get();
      store.get();
      store.isReady();

      expect(told).toEqual([[{ enabled: true }, { enabled: false, safe: true }]]);
    });

    it('goes on with a listener that fails, and with the ones that come after it', () => {
      const { store, unlock, logger } = locked();
      const told: string[] = [];
      store.onRecovered(() => {
        throw new Error('listener failed');
      });
      store.onRecovered(() => told.push('second'));
      unlock();

      expect(store.get()).toEqual({ enabled: true });
      expect(told).toEqual(['second']);
      expect(logger.error).toHaveBeenCalledTimes(2);
    });

    it('refuses a change while the file cannot be read, with an error that says nothing of the file, and writes nothing', async () => {
      const { store, filePath, unlock } = locked({ debounceMs: 1 });

      expect(() => store.set({ enabled: false })).toThrow(StoreLockedError);
      expect(() => store.update((doc) => ({ ...doc, enabled: false }))).toThrow(StoreLockedError);
      try {
        store.set({ enabled: false });
      } catch (error) {
        expect((error as Error).message).not.toMatch(/settings|json|\\|\//i);
      }
      expect(await store.flush()).toBe(false);
      store.flushSync();
      await new Promise((resolve) => setTimeout(resolve, 20));
      // The program lets go of the file only for this look at it.
      unlock();
      expect(readFileSync(filePath, 'utf8')).toBe(SAVED);
      expect(readdirSync(dir)).toEqual(['settings.json']);
    });

    it('makes a change on the document that the file holds once it can be read, and writes it: nothing that was kept is lost', async () => {
      const { store, unlock, filePath } = locked({ debounceMs: 1 });
      unlock();

      store.update((doc) => ({ ...doc, enabled: false, extra: 1 }) as Doc);
      expect(await store.flush()).toBe(true);

      expect(JSON.parse(readFileSync(filePath, 'utf8'))).toEqual({ enabled: false, extra: 1 });
    });

    it('does not put a document that was made from the safe value over a file that can be read by now: the change is refused, and the next look at the document finds the file', async () => {
      const clock = vi.spyOn(Date, 'now');
      try {
        clock.mockReturnValue(1_000_000);
        const { store, unlock, filePath } = locked({ debounceMs: 1 });
        const stale = store.get();
        expect(stale).toEqual({ enabled: false, safe: true });

        // The program lets go of the file, and the next try is due, between the look at the document and the change that is made from what it showed.
        unlock();
        clock.mockReturnValue(1_000_300);
        expect(() => store.set({ ...stale, enabled: true, safe: false })).toThrow(StoreLockedError);
        expect(await store.flush()).toBe(false);
        expect(readFileSync(filePath, 'utf8')).toBe(SAVED);

        expect(store.get()).toEqual({ enabled: true });
        expect(store.isReady()).toBe(true);
      } finally {
        clock.mockRestore();
      }
    });

    it('does not read the file again within a quarter of a second of the last try, and reads it again after it', () => {
      const clock = vi.spyOn(Date, 'now');
      try {
        clock.mockReturnValue(1_000_000);
        const { store, unlock } = locked();
        const reads = (): number => fault.locked.reads;
        const afterStart = reads();

        store.get();
        expect(reads()).toBe(afterStart - 1);
        store.get();
        store.isReady();
        clock.mockReturnValue(1_000_200);
        store.get();
        expect(reads()).toBe(afterStart - 1);

        clock.mockReturnValue(1_000_300);
        store.get();
        expect(reads()).toBe(afterStart - 2);

        unlock();
        clock.mockReturnValue(1_000_700);
        expect(store.get()).toEqual({ enabled: true });
      } finally {
        clock.mockRestore();
      }
    });

    it('puts aside a file that it reads and cannot take for the document, as it does at the start, and goes on with the defaults', () => {
      const { store, unlock, filePath } = locked();
      writeFileSync(filePath, '{ not json');
      unlock();

      expect(store.get()).toEqual({ enabled: false });
      expect(readdirSync(dir).some((name) => name.startsWith('settings.json.corrupt-'))).toBe(true);
    });
  });

  it('starts on the defaults when a bad file cannot be put aside or removed either, and says so in the log', () => {
    const filePath = join(dir, 'settings.json');
    writeFileSync(filePath, '{ not json');
    fault.locked = { ending: 'settings.json', reads: 0, renames: 1000, removals: 1000 };
    const logger = spyLogger();
    let store: Holder | undefined;
    expect(() => {
      store = new JsonStore({ filePath, defaults, logger });
    }).not.toThrow();
    expect(store?.get()).toEqual({ enabled: false });
    expect(logger.warn).toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalled();
    expect(existsSync(filePath)).toBe(true);
  });

  it('still puts a bad file aside and starts fresh when it can', () => {
    const filePath = join(dir, 'settings.json');
    writeFileSync(filePath, '{ not json');
    const store = new JsonStore({ filePath, defaults, logger: spyLogger() });
    expect(store.get()).toEqual({ enabled: false });
    expect(existsSync(filePath)).toBe(false);
    expect(readdirSync(dir).some((name) => name.startsWith('settings.json.corrupt-'))).toBe(true);
  });
});
