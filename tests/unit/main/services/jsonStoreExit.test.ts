import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as NodeFs from 'node:fs';
import type { Logger } from '@shared/logger';

// c-adv 021346 F1, F2 and F3 (P0), and c-win 013146 F1 (P1): what a store does at the end of the process (it writes its document whole, and an older write that is under
// way cannot replace it) and at the start of it (a file that a program has open is not taken for a bad one, and never ends the start).

const fault = vi.hoisted(() => ({
  /** `writeFileSync` leaves the first byte of the document and then fails, as a disk that fills up does. */
  full: false,
  /** `readFileSync`, `renameSync` and `rmSync` of a file whose path ends with `ending` fail, as for a file that a program has open, this many times each. */
  locked: { ending: '', reads: 0, renames: 0, removals: 0 },
}));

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

const { JsonStore } = await import('@main/services/jsonStore');

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'beekeeper-store-exit-'));
  fault.full = false;
  fault.locked = { ending: '', reads: 0, renames: 0, removals: 0 };
});

afterEach(() => {
  fault.full = false;
  fault.locked = { ending: '', reads: 0, renames: 0, removals: 0 };
  rmSync(dir, { recursive: true, force: true });
});

/** A logger whose calls are counted. */
const spyLogger = () => ({
  debug: vi.fn<Logger['debug']>(),
  info: vi.fn<Logger['info']>(),
  warn: vi.fn<Logger['warn']>(),
  error: vi.fn<Logger['error']>(),
});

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
