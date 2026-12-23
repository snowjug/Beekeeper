import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sleep } from '@main/hive/drive/sleep';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('waiting for a time', () => {
  it('ends when the time is over, and not before', async () => {
    const done = vi.fn();
    void sleep(1000, new AbortController().signal).then(done);
    await vi.advanceTimersByTimeAsync(999);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('ends at once, without failing, when the task is stopped, and lets go of the signal', async () => {
    const controller = new AbortController();
    const removed = vi.spyOn(controller.signal, 'removeEventListener');
    const done = vi.fn();
    void sleep(60_000, controller.signal).then(done);
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toHaveBeenCalledTimes(1);
    expect(removed).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not wait at all for a task that was stopped already', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(sleep(60_000, controller.signal)).resolves.toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('lets go of the signal when the time is over, so nothing builds up on a long-lived one', async () => {
    const controller = new AbortController();
    const removed = vi.spyOn(controller.signal, 'removeEventListener');
    const waiting = sleep(100, controller.signal);
    await vi.advanceTimersByTimeAsync(101);
    await waiting;
    expect(removed).toHaveBeenCalledTimes(1);
  });
});
