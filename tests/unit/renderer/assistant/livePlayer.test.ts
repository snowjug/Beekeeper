/**
 * The player of a live conversation (LV-02) on a fake audio context: pieces are scheduled one after another, what was
 * played is told per answer, and a muted answer stops.
 */
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { createLivePlayer, MAX_UNPLAYED_SECONDS, REPORT_MS } from '@renderer/assistant/live/player';

interface Source {
  buffer: { duration: number } | null;
  connect: () => void;
  disconnect: () => void;
  start: Mock<(when: number) => void>;
  stop: Mock<() => void>;
}

function setup() {
  const sources: Source[] = [];
  const context = {
    currentTime: 1,
    state: 'running',
    destination: {},
    resume: vi.fn(() => Promise.resolve()),
    close: vi.fn(() => Promise.resolve()),
    createBuffer: (_channels: number, length: number, rate: number) => {
      const data = new Float32Array(length);
      return { duration: length / rate, getChannelData: () => data };
    },
    createBufferSource: () => {
      const source: Source = {
        buffer: null,
        connect: () => undefined,
        disconnect: () => undefined,
        start: vi.fn<(when: number) => void>(),
        stop: vi.fn<() => void>(),
      };
      sources.push(source);
      return source;
    },
  };
  let now = 5_000;
  const played: Array<[string, number]> = [];
  const references: Array<[number, number]> = [];
  const createContext = vi.fn(() => context as unknown as AudioContext);
  const player = createLivePlayer({
    createContext,
    now: () => now,
    onPlayed: (responseId, ms) => played.push([responseId, ms]),
    onReference: (samples, startMs) => references.push([samples.length, Math.round(startMs)]),
  });
  /** Time passes on both clocks. */
  const pass = (ms: number): void => {
    for (let elapsed = 0; elapsed < ms; elapsed += REPORT_MS) {
      context.currentTime += REPORT_MS / 1000;
      now += REPORT_MS;
      vi.advanceTimersByTime(REPORT_MS);
    }
  };
  const piece = (ms: number): Int16Array => new Int16Array((ms * 24_000) / 1000).fill(16_384);
  return {
    player,
    context,
    sources,
    played,
    references,
    createContext,
    pass,
    piece,
    now: () => now,
    /** Time passes on the clock of the page alone: the audio does not move. */
    wait: (ms: number) => (now += ms),
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('playing a live answer', () => {
  it('counts what waits as audible while the audio does not run, and times what is heard from when it does', async () => {
    const w = setup();
    let resume = (): void => undefined;
    w.context.state = 'suspended';
    w.context.resume = vi.fn(
      () =>
        new Promise<void>((resolved) => {
          resume = () => {
            w.context.state = 'running';
            resolved();
          };
        }),
    );
    w.player.enqueue('r1', w.piece(1_000));
    // Two seconds go by before the sound starts.
    w.wait(2_000);
    expect(w.player.audibleUntil()).toBeGreaterThan(w.now());
    expect(w.references).toEqual([]);
    resume();
    await vi.advanceTimersByTimeAsync(0);
    expect(w.references).toEqual([[24_000, w.now() + 50]]);
    // And while it stops again in the middle.
    w.pass(300);
    w.wait(5_000);
    expect(w.player.audibleUntil()).toBeGreaterThan(w.now());
    w.pass(1_000);
    expect(w.player.audibleUntil()).toBeLessThan(w.now());
  });

  it('tells what waited once the audio runs, however it came to run, and nothing of what was muted', async () => {
    const w = setup();
    // Held by the system: resume does nothing, so only the next tick sees that it runs again.
    w.context.state = 'interrupted';
    w.player.enqueue('r1', w.piece(200));
    w.context.state = 'running';
    w.pass(100);
    expect(w.references).toHaveLength(1);

    let resume = (): void => undefined;
    w.context.state = 'suspended';
    w.context.resume = vi.fn(
      () =>
        new Promise<void>((resolved) => {
          resume = () => {
            w.context.state = 'running';
            resolved();
          };
        }),
    );
    w.player.enqueue('r2', w.piece(200));
    w.player.mute('r2');
    resume();
    await vi.advanceTimersByTimeAsync(0);
    expect(w.references).toHaveLength(1);
  });

  it('schedules piece after piece, a little ahead, and says when the sound ends', () => {
    const w = setup();
    w.player.enqueue('r1', w.piece(200));
    w.player.enqueue('r1', w.piece(300));
    expect(w.createContext).toHaveBeenCalledOnce();
    expect(w.sources.map((source) => source.start.mock.calls[0]?.[0])).toEqual([1.05, 1.25]);
    expect(w.references).toEqual([
      [4_800, 5_050],
      [7_200, 5_250],
    ]);
    expect(Math.round(w.player.audibleUntil())).toBe(5_550);
    expect(w.sources[0]?.buffer?.duration).toBeCloseTo(0.2);
  });

  it('tells how much of each answer was played, and all of it exactly once it is over', () => {
    const w = setup();
    w.player.enqueue('r1', w.piece(200));
    w.player.enqueue('r2', w.piece(100));
    w.pass(100);
    expect(w.played).toEqual([['r1', 50]]);
    w.pass(200);
    expect(w.played.at(-1)).toEqual(['r2', 50]);
    expect(w.played.filter(([id]) => id === 'r1').at(-1)).toEqual(['r1', 200]);
    w.pass(100);
    expect(w.played.at(-1)).toEqual(['r2', 100]);
    const count = w.played.length;
    w.pass(500);
    expect(w.played).toHaveLength(count);
  });

  it('says nothing again while the sound does not move', () => {
    const w = setup();
    w.player.enqueue('r1', w.piece(500));
    w.pass(200);
    const count = w.played.length;
    // A context that is held (the audio clock stands still) while the page goes on.
    vi.advanceTimersByTime(5 * REPORT_MS);
    expect(w.played).toHaveLength(count);
  });

  it('rounds a whole answer up, never short of what was handed over', () => {
    const w = setup();
    w.player.enqueue('r1', new Int16Array(1_001));
    w.pass(200);
    expect(w.played.at(-1)).toEqual(['r1', 42]);
  });

  it('stops a muted answer at once and takes nothing more of it, and leaves the others', () => {
    const w = setup();
    w.player.enqueue('r1', w.piece(500));
    w.player.enqueue('r2', w.piece(100));
    w.player.mute('r1');
    expect(w.sources[0]?.stop).toHaveBeenCalled();
    expect(w.sources[1]?.stop).not.toHaveBeenCalled();
    w.player.enqueue('r1', w.piece(100));
    expect(w.sources).toHaveLength(2);
    w.pass(100);
    expect(w.played.map(([id]) => id)).toEqual([]);
    w.pass(600);
    expect(w.played.map(([id]) => id)).not.toContain('r1');
    w.player.mute('r2');
    expect(w.player.audibleUntil()).toBeLessThanOrEqual(w.now());
  });

  it('leaves what is heard as it is when nothing of a muted answer waits', () => {
    const w = setup();
    w.player.enqueue('r1', w.piece(500));
    const until = w.player.audibleUntil();
    w.pass(1_000);
    // An answer of which nothing came is muted: no new echo is waited for.
    w.player.mute('r2');
    expect(w.player.audibleUntil()).toBeCloseTo(until, 6);
  });

  it('takes no more while too much waits to be played', () => {
    const w = setup();
    for (let n = 0; n <= MAX_UNPLAYED_SECONDS; n += 1) w.player.enqueue('r1', w.piece(1_000));
    w.player.enqueue('r1', w.piece(1_000));
    expect(w.sources).toHaveLength(MAX_UNPLAYED_SECONDS);
  });

  it('stops everything when it is closed, and starts anew after', () => {
    const w = setup();
    w.player.enqueue('r1', w.piece(500));
    w.player.close();
    expect(w.sources[0]?.stop).toHaveBeenCalled();
    expect(w.context.close).toHaveBeenCalled();
    w.pass(600);
    expect(w.played).toEqual([]);
    w.player.enqueue('r2', w.piece(100));
    expect(w.createContext).toHaveBeenCalledTimes(2);
  });
});
