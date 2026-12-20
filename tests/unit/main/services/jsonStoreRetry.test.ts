import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as NodeFs from 'node:fs';

const fs = vi.hoisted(() => ({
  /** Every call of writeFile, and whether the next one is let through. */
  writes: [] as string[],
  broken: true,
}));

// Only the asynchronous half of the file system is faked: what a store writes goes through `writeFile` and `rename`.
vi.mock('node:fs/promises', () => ({
  writeFile: (path: string) => {
    fs.writes.push(path);
    return fs.broken
      ? Promise.reject(Object.assign(new Error('the disk would not take it'), { code: 'EIO' }))
      : Promise.resolve();
  },
  rename: () => Promise.resolve(),
}));
vi.mock('node:fs', async (original) => ({
  ...(await original<typeof NodeFs>()),
  mkdirSync: () => undefined,
  existsSync: () => false,
}));

const { JsonStore } = await import('@main/services/jsonStore');

beforeEach(() => {
  vi.useFakeTimers();
  fs.writes.length = 0;
  fs.broken = true;
});

afterEach(() => {
  vi.useRealTimers();
});

const RETRY = 20_000;
const DEBOUNCE = 200;

describe('JsonStore: how long a write that failed waits to be tried again', () => {
  function started() {
    const store = new JsonStore<string[]>({
      filePath: '/nowhere/a.json',
      defaults: () => [],
      debounceMs: DEBOUNCE,
      retryMs: RETRY,
    });
    store.set(['one']);
    return store;
  }

  it('tries again after the time that it was given, and each try is later than the one before, up to a minute', async () => {
    started();
    await vi.advanceTimersByTimeAsync(DEBOUNCE);
    expect(fs.writes).toHaveLength(1);
    // The first try again is after the time that was given: not before it.
    await vi.advanceTimersByTimeAsync(RETRY - 1);
    expect(fs.writes).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fs.writes).toHaveLength(2);
    // The next is twice as late.
    await vi.advanceTimersByTimeAsync(2 * RETRY - 1);
    expect(fs.writes).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(fs.writes).toHaveLength(3);
    // And the one after that would be four times as late, which is over a minute: it is a minute.
    await vi.advanceTimersByTimeAsync(60_000 - 1);
    expect(fs.writes).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(fs.writes).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fs.writes).toHaveLength(5);
  });

  it('stops trying once a write is made, and starts again from the first wait if one fails after that', async () => {
    const store = started();
    await vi.advanceTimersByTimeAsync(DEBOUNCE + RETRY);
    expect(fs.writes).toHaveLength(2);
    fs.broken = false;
    await vi.advanceTimersByTimeAsync(2 * RETRY);
    expect(fs.writes).toHaveLength(3);
    // Nothing is waiting any more: no write is tried again.
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(fs.writes).toHaveLength(3);
    fs.broken = true;
    store.set(['two']);
    await vi.advanceTimersByTimeAsync(DEBOUNCE);
    expect(fs.writes).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(RETRY - 1);
    expect(fs.writes).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(1);
    expect(fs.writes).toHaveLength(5);
  });

  it('writes nothing, and does not wait for anything, for a store that has nothing waiting', async () => {
    const store = new JsonStore<string[]>({
      filePath: '/nowhere/b.json',
      defaults: () => [],
      debounceMs: DEBOUNCE,
      retryMs: RETRY,
    });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(fs.writes).toHaveLength(0);
    expect(await store.flush()).toBe(true);
  });
});
