import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const vosk = vi.hoisted(() => ({
  /** Every model that the module made, with the call that ends it. */
  made: [] as Array<{ url: string; terminate: ReturnType<typeof vi.fn> }>,
}));

vi.mock('vosk-browser', () => ({
  createModel: (url: string) => {
    const model = { url, terminate: vi.fn() };
    vosk.made.push(model);
    return Promise.resolve(model);
  },
}));

const { ModelHost, MODEL_IDLE_RELEASE_MS } = await import('@renderer/lib/voice/recognizer');

const THREE_MINUTES = 3 * 60 * 1000;

beforeEach(() => {
  vi.useFakeTimers();
  vosk.made.length = 0;
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the offline model of the bar is given back after the idle minutes that the documents promise', () => {
  it('keeps the model for three minutes after the last use, and lets it go at three', async () => {
    const host = new ModelHost();
    await host.load('app://models/small');
    expect(host.isLoaded).toBe(true);
    host.scheduleRelease();
    vi.advanceTimersByTime(THREE_MINUTES - 1);
    expect(host.isLoaded).toBe(true);
    expect(vosk.made[0]?.terminate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(host.isLoaded).toBe(false);
    expect(vosk.made[0]?.terminate).toHaveBeenCalledOnce();
  });

  it('is three minutes in the constant too, as README.md and PRIVACY.md say', () => {
    expect(MODEL_IDLE_RELEASE_MS).toBe(THREE_MINUTES);
  });

  it('does not give the model back while it is used again: a load cancels the release, and the next release counts from the last use', async () => {
    const host = new ModelHost();
    await host.load('app://models/small');
    host.scheduleRelease();
    vi.advanceTimersByTime(THREE_MINUTES - 1000);
    await host.load('app://models/small');
    vi.advanceTimersByTime(THREE_MINUTES);
    // The release that was set before the second use never came: the second use cancelled it.
    expect(host.isLoaded).toBe(true);
    host.scheduleRelease();
    vi.advanceTimersByTime(THREE_MINUTES - 1);
    expect(host.isLoaded).toBe(true);
    vi.advanceTimersByTime(1);
    expect(host.isLoaded).toBe(false);
    expect(vosk.made).toHaveLength(1);
  });

  it('counts from the last time that it was scheduled, and not from the first', async () => {
    const host = new ModelHost();
    await host.load('app://models/small');
    host.scheduleRelease();
    vi.advanceTimersByTime(THREE_MINUTES - 1000);
    host.scheduleRelease();
    vi.advanceTimersByTime(THREE_MINUTES - 1);
    expect(host.isLoaded).toBe(true);
    vi.advanceTimersByTime(1);
    expect(host.isLoaded).toBe(false);
  });

  it('lets the wake word keep its own model for as long as it asks: an explicit delay is the delay', async () => {
    const host = new ModelHost();
    await host.load('app://models/wake');
    host.scheduleRelease(15 * 60 * 1000);
    vi.advanceTimersByTime(THREE_MINUTES * 4);
    expect(host.isLoaded).toBe(true);
    vi.advanceTimersByTime(15 * 60 * 1000 - THREE_MINUTES * 4);
    expect(host.isLoaded).toBe(false);
  });

  it('loads the model again after it was given back', async () => {
    const host = new ModelHost();
    await host.load('app://models/small');
    host.scheduleRelease();
    vi.advanceTimersByTime(THREE_MINUTES);
    expect(host.isLoaded).toBe(false);
    await host.load('app://models/small');
    expect(host.isLoaded).toBe(true);
    expect(vosk.made).toHaveLength(2);
  });
});
