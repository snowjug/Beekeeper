import { afterEach, describe, expect, it, vi } from 'vitest';
import { holdQuitForStores, STORES_QUIT_WAIT_MS, type QuittingStore } from '@main/hive/extras/quit';
import { createFakeLogger } from '../../commands/helpers';
import { gate } from './support/fakes';

afterEach(() => {
  vi.useRealTimers();
});

function store(busy: boolean, idle: Promise<void> = Promise.resolve()): QuittingStore {
  return { busy: () => busy, idle: () => idle };
}

describe('holdQuitForStores', () => {
  it('does not hold the quit when nothing is waiting, and does not run it', () => {
    const quit = vi.fn();
    expect(holdQuitForStores([store(false), store(false)], quit, createFakeLogger())).toBe(false);
    expect(holdQuitForStores([], quit, createFakeLogger())).toBe(false);
    expect(quit).not.toHaveBeenCalled();
  });

  it('holds the quit until what was asked for is over, and then runs it once', async () => {
    const quit = vi.fn();
    const writing = gate();
    expect(
      holdQuitForStores([store(true, writing.promise), store(false)], quit, createFakeLogger()),
    ).toBe(true);
    await Promise.resolve();
    expect(quit).not.toHaveBeenCalled();
    writing.open();
    await vi.waitFor(() => expect(quit).toHaveBeenCalledTimes(1));
  });

  it('goes on after the time that it may wait, though a store is not over', async () => {
    vi.useFakeTimers();
    const quit = vi.fn();
    const never = new Promise<void>(() => undefined);
    expect(holdQuitForStores([store(true, never)], quit, createFakeLogger())).toBe(true);
    await vi.advanceTimersByTimeAsync(STORES_QUIT_WAIT_MS - 1);
    expect(quit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);
    expect(quit).toHaveBeenCalledTimes(1);
  });

  it('goes on, and says so in the log, when a store fails to say that it is over', async () => {
    const quit = vi.fn();
    const logger = createFakeLogger();
    expect(
      holdQuitForStores([store(true, Promise.reject(new Error('the disk is gone')))], quit, logger),
    ).toBe(true);
    await vi.waitFor(() => expect(quit).toHaveBeenCalledTimes(1));
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });
});
