import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  holdQuit,
  holdQuitForStores,
  storeAtQuit,
  STORES_QUIT_WAIT_MS,
  type QuittingStore,
} from '@main/hive/extras/quit';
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

/** The screen engine as the quit sees it: it holds the quit and runs `quit` when it is over, or it does not hold at all. */
function engine(held: boolean) {
  const over = gate();
  return {
    over,
    hold: vi.fn((quit: () => void): boolean => {
      if (held) void over.promise.finally(quit);
      return held;
    }),
  };
}

describe('holdQuit: the screen engine first, and what the sealed documents hold back after it', () => {
  it('holds the quit for a store that still writes when the engine is over first, and runs it when the store is over', async () => {
    const quit = vi.fn();
    const screen = engine(true);
    const writing = gate();
    const held = holdQuit({
      engine: screen.hold,
      stores: [store(true, writing.promise)],
      quit,
      logger: createFakeLogger(),
    });
    expect(held).toBe(true);
    screen.over.open();
    // The engine is over, and the document is still being written: the quit is not run yet.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(quit).not.toHaveBeenCalled();
    writing.open();
    await vi.waitFor(() => expect(quit).toHaveBeenCalledTimes(1));
  });

  it('asks the stores again when the engine is over: a change that was asked for while it ended is waited for', async () => {
    const quit = vi.fn();
    const screen = engine(true);
    let busy = false;
    const writing = gate();
    const late: QuittingStore = { busy: () => busy, idle: () => writing.promise };
    holdQuit({ engine: screen.hold, stores: [late], quit, logger: createFakeLogger() });
    busy = true;
    screen.over.open();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(quit).not.toHaveBeenCalled();
    writing.open();
    await vi.waitFor(() => expect(quit).toHaveBeenCalledTimes(1));
  });

  it('runs the quit when the engine is over and no store holds anything back', async () => {
    const quit = vi.fn();
    const screen = engine(true);
    expect(
      holdQuit({ engine: screen.hold, stores: [store(false)], quit, logger: createFakeLogger() }),
    ).toBe(true);
    expect(quit).not.toHaveBeenCalled();
    screen.over.open();
    await vi.waitFor(() => expect(quit).toHaveBeenCalledTimes(1));
  });

  it('holds the quit only for the stores when the engine holds nothing, and does not hold at all when nothing holds anything back', async () => {
    const quit = vi.fn();
    const writing = gate();
    expect(
      holdQuit({
        engine: engine(false).hold,
        stores: [store(true, writing.promise)],
        quit,
        logger: createFakeLogger(),
      }),
    ).toBe(true);
    writing.open();
    await vi.waitFor(() => expect(quit).toHaveBeenCalledTimes(1));

    const nothing = vi.fn();
    expect(
      holdQuit({
        engine: engine(false).hold,
        stores: [store(false)],
        quit: nothing,
        logger: createFakeLogger(),
      }),
    ).toBe(false);
    expect(nothing).not.toHaveBeenCalled();
  });

  it('goes on after the time that a store may be waited for, also after the engine', async () => {
    vi.useFakeTimers();
    const quit = vi.fn();
    const screen = engine(true);
    const never = new Promise<void>(() => undefined);
    holdQuit({
      engine: screen.hold,
      stores: [store(true, never)],
      quit,
      logger: createFakeLogger(),
    });
    screen.over.open();
    await vi.advanceTimersByTimeAsync(STORES_QUIT_WAIT_MS - 1);
    expect(quit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);
    expect(quit).toHaveBeenCalledTimes(1);
  });
});

describe('storeAtQuit: the document, and the task that the stop of the quit ends', () => {
  it('is held back while a task goes on though the document is not written yet, and is over when the task and then the document are', async () => {
    const task = gate();
    const writing = gate();
    let active = true;
    const learned: QuittingStore = { busy: () => false, idle: () => writing.promise };
    const at = storeAtQuit(learned, { active: () => active, idle: () => task.promise });
    expect(at.busy()).toBe(true);

    let over = false;
    void at.idle().then(() => {
      over = true;
    });
    // The task ends and asks for the record of how it ended: that is what the document is waited for.
    active = false;
    task.open();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(over).toBe(false);
    writing.open();
    await vi.waitFor(() => expect(over).toBe(true));
    expect(at.busy()).toBe(false);
  });

  it('is held back by the document alone when no task goes on', () => {
    const idle = Promise.resolve();
    expect(storeAtQuit(store(true), { active: () => false, idle: () => idle }).busy()).toBe(true);
    expect(storeAtQuit(store(false), { active: () => false, idle: () => idle }).busy()).toBe(false);
  });
});
