/**
 * Letting the engine go: a while after the last task that worked the screen is over, never while one does, and
 * whatever the release itself does.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDLE_RELEASE_MS, IdleRelease } from '@main/hive/drive/idle';
import { createFakeLogger } from '../../commands/helpers';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function setup(options: { afterMs?: number; release?: () => void } = {}) {
  const released = vi.fn(options.release ?? (() => undefined));
  const logger = createFakeLogger();
  const idle = new IdleRelease({
    release: released,
    logger,
    ...(options.afterMs === undefined ? {} : { afterMs: options.afterMs }),
  });
  return { idle, released, logger };
}

describe('letting the engine go when nothing works the screen', () => {
  it('lets go a minute after the last task that worked the screen is over, once, and not before', async () => {
    const { idle, released } = setup();
    expect(IDLE_RELEASE_MS).toBe(60_000);
    idle.begin('task-1');
    idle.end('task-1');
    await vi.advanceTimersByTimeAsync(IDLE_RELEASE_MS - 1);
    expect(released).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(released).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10 * IDLE_RELEASE_MS);
    expect(released).toHaveBeenCalledTimes(1);
  });

  it('waits as long as it was told to', async () => {
    const { idle, released } = setup({ afterMs: 500 });
    idle.begin('task-1');
    idle.end('task-1');
    await vi.advanceTimersByTimeAsync(499);
    expect(released).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(released).toHaveBeenCalledTimes(1);
  });

  it('never lets go while a task works the screen, however long it takes', async () => {
    const { idle, released } = setup();
    idle.begin('task-1');
    await vi.advanceTimersByTimeAsync(10 * IDLE_RELEASE_MS);
    expect(released).not.toHaveBeenCalled();
    idle.end('task-1');
    await vi.advanceTimersByTimeAsync(IDLE_RELEASE_MS);
    expect(released).toHaveBeenCalledTimes(1);
  });

  it('keeps the engine when the next task begins to work the screen before the time is up, and counts again from its end', async () => {
    const { idle, released } = setup();
    idle.begin('task-1');
    idle.end('task-1');
    await vi.advanceTimersByTimeAsync(IDLE_RELEASE_MS / 2);
    idle.begin('task-2');
    await vi.advanceTimersByTimeAsync(IDLE_RELEASE_MS * 2);
    expect(released).not.toHaveBeenCalled();
    idle.end('task-2');
    await vi.advanceTimersByTimeAsync(IDLE_RELEASE_MS - 1);
    expect(released).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(released).toHaveBeenCalledTimes(1);
  });

  it('is not started by a task that never worked the screen', async () => {
    const { idle, released } = setup();
    idle.end('task-1');
    await vi.advanceTimersByTimeAsync(10 * IDLE_RELEASE_MS);
    expect(released).not.toHaveBeenCalled();
  });

  it('lets go only when every task that worked the screen is over', async () => {
    const { idle, released } = setup();
    idle.begin('task-1');
    idle.begin('task-2');
    idle.end('task-1');
    await vi.advanceTimersByTimeAsync(10 * IDLE_RELEASE_MS);
    expect(released).not.toHaveBeenCalled();
    idle.end('task-2');
    await vi.advanceTimersByTimeAsync(IDLE_RELEASE_MS);
    expect(released).toHaveBeenCalledTimes(1);
  });

  it('lets go again after the next task that worked the screen', async () => {
    const { idle, released } = setup();
    for (const task of ['task-1', 'task-2', 'task-3']) {
      idle.begin(task);
      idle.end(task);
      await vi.advanceTimersByTimeAsync(IDLE_RELEASE_MS);
    }
    expect(released).toHaveBeenCalledTimes(3);
  });

  it('does not let go after it was cancelled, as at the quit of the app', async () => {
    const { idle, released } = setup();
    idle.begin('task-1');
    idle.end('task-1');
    idle.cancel();
    await vi.advanceTimersByTimeAsync(10 * IDLE_RELEASE_MS);
    expect(released).not.toHaveBeenCalled();
  });

  it('says so and goes on when the release itself fails', async () => {
    let attempts = 0;
    const { idle, released, logger } = setup({
      release: () => {
        attempts += 1;
        if (attempts === 1) throw new Error('could not end it');
      },
    });
    idle.begin('task-1');
    idle.end('task-1');
    await vi.advanceTimersByTimeAsync(IDLE_RELEASE_MS);
    expect(logger.warn).toHaveBeenCalled();
    idle.begin('task-2');
    idle.end('task-2');
    await vi.advanceTimersByTimeAsync(IDLE_RELEASE_MS);
    expect(released).toHaveBeenCalledTimes(2);
  });
});
