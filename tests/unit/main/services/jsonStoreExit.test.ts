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

  it('starts on the defaults and leaves the file where it is when it cannot be read, put aside or removed (c-adv 021346 F3)', () => {
    const filePath = saved();
    fault.locked = { ending: 'settings.json', reads: 1000, renames: 1000, removals: 1000 };
    const logger = spyLogger();
    let store: Holder | undefined;
    expect(() => {
      store = new JsonStore({ filePath, defaults, logger });
    }).not.toThrow();
    fault.locked = { ending: '', reads: 0, renames: 0, removals: 0 };
    expect(store?.get()).toEqual({ enabled: false });
    expect(logger.error).toHaveBeenCalled();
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

  it('does not write over a file that it could not read, when it is changed, flushed, or the process ends: the next start reads it', async () => {
    const filePath = saved();
    fault.locked = { ending: 'settings.json', reads: 1000, renames: 0, removals: 0 };
    const store = new JsonStore({ filePath, defaults, logger: spyLogger(), debounceMs: 1 });
    fault.locked = { ending: '', reads: 0, renames: 0, removals: 0 };
    store.set({ enabled: false });
    expect(await store.flush()).toBe(false);
    store.flushSync();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(readFileSync(filePath, 'utf8')).toBe(SAVED);
    expect(readdirSync(dir)).toEqual(['settings.json']);
    // The next start reads what is there.
    expect(new JsonStore({ filePath, defaults, logger: spyLogger() }).get()).toEqual({
      enabled: true,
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
