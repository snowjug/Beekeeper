/**
 * The player of a live conversation (LV-02) on a fake audio context: pieces are scheduled one after another, what was
 * played is told per answer, and a muted answer stops.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createLivePlayer,
  MAX_STALL_MS,
  MAX_UNPLAYED_SECONDS,
  REPORT_MS,
} from '@renderer/assistant/live/player';
import { ECHO_TAIL_MS } from '@renderer/assistant/live/loop';
import { PlayedReference } from '@renderer/assistant/voice/playedReference';
import { ReferenceRing } from '@renderer/lib/voice/barge';
import { fakeAudioContext } from './voiceSupport';

function setup() {
  const { context, sources } = fakeAudioContext();
  let now = 5_000;
  const played: Array<[string, number]> = [];
  const references: Array<[number, number]> = [];
  /** What the detector of a voice over the answer would be given. */
  const ring = new PlayedReference(new ReferenceRing({ sampleRate: 24_000 }));
  const forget = vi.fn(() => ring.clear());
  const createContext = vi.fn(() => context as unknown as AudioContext);
  const player = createLivePlayer({
    createContext,
    now: () => now,
    onPlayed: (responseId, ms) => played.push([responseId, ms]),
    onReference: (samples, startMs) => {
      references.push([samples.length, Math.round(startMs)]);
      ring.add(samples, 24_000, startMs, 1);
    },
    onForget: forget,
  });
  /** Time passes on both clocks. */
  const pass = (ms: number): void => {
    for (let elapsed = 0; elapsed < ms; elapsed += REPORT_MS) {
      context.currentTime += REPORT_MS / 1000;
      now += REPORT_MS;
      vi.advanceTimersByTime(REPORT_MS);
    }
  };
  const piece = (ms: number, level = 16_384): Int16Array =>
    new Int16Array((ms * 24_000) / 1000).fill(level);
  return {
    player,
    context,
    sources,
    played,
    references,
    ring,
    forget,
    createContext,
    pass,
    piece,
    now: () => now,
    /** Time passes on the clock of the page alone: the audio does not move. */
    wait: (ms: number) => (now += ms),
    /** The same, while the timers of the page go on running. */
    stall: (ms: number): void => {
      for (let elapsed = 0; elapsed < ms; elapsed += REPORT_MS) {
        now += REPORT_MS;
        vi.advanceTimersByTime(REPORT_MS);
      }
    },
    /** The first sample that the detector would be given for the last 100 ms, if any. */
    heard: (): number | undefined => ring.slice(now - 100, 100)?.[0],
    /** The audio stops before it has run, and never comes to it. */
    neverRuns: (): void => {
      context.state = 'suspended';
      context.resume = vi.fn(() => new Promise<void>(() => undefined));
    },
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

  it('keeps the echo tail after muting an answer that was being heard', () => {
    const w = setup();
    w.player.enqueue('r1', w.piece(2_000));
    w.pass(1_000);
    // Between two ticks: the cut is at the time of the cut, not of the last tick.
    w.context.currentTime += 0.05;
    w.wait(50);
    w.player.mute('r1');
    const cut = w.now();
    expect(w.player.audibleUntil()).toBeCloseTo(cut, 6);
    // The cut stays where it was: the end of what was heard does not move on with the time.
    w.pass(1_000);
    expect(w.player.audibleUntil()).toBeCloseTo(cut, 6);
  });

  it('waits for no echo of an answer cut before any of it was heard, however long the audio stands still', () => {
    const w = setup();
    w.neverRuns();
    w.context.currentTime = 0;
    w.player.enqueue('r1', w.piece(1_000));
    w.player.mute('r1');
    w.wait(1_000);
    expect(w.player.audibleUntil() + ECHO_TAIL_MS).toBeLessThan(w.now());

    // Nor when the audio runs, and the cut comes in the moment before it was to begin.
    const running = setup();
    running.player.enqueue('r1', running.piece(1_000));
    running.context.currentTime += 0.02;
    running.wait(20);
    running.player.mute('r1');
    expect(running.player.audibleUntil() + ECHO_TAIL_MS).toBeLessThan(running.now());
  });

  it('keeps the end of what was heard where it was when the audio stops moving after it', () => {
    const w = setup();
    w.player.enqueue('r1', w.piece(200));
    w.pass(300);
    const end = w.player.audibleUntil();
    expect(end).toBeCloseTo(5_250, 6);
    w.context.state = 'interrupted';
    w.wait(5_000);
    expect(w.player.audibleUntil()).toBeCloseTo(end, 6);

    // It also holds when the audio stops after the end and before anyone looks.
    const w2 = setup();
    w2.player.enqueue('r1', w2.piece(200));
    w2.context.currentTime = 1.4;
    w2.context.state = 'interrupted';
    w2.wait(1_400);
    expect(w2.player.audibleUntil()).toBeCloseTo(5_250, 6);
  });

  it('takes an answer that is muted while the audio stands still to have ended where it was last heard', () => {
    const w = setup();
    w.player.enqueue('r1', w.piece(2_000));
    w.pass(1_000);
    const stopped = w.now();
    w.context.state = 'interrupted';
    w.stall(5_000);
    w.player.mute('r1');
    expect(w.player.audibleUntil()).toBeCloseTo(stopped, 6);
  });

  it('tells again what waits, at its new time, when the audio goes on after an interruption', () => {
    const w = setup();
    w.player.enqueue('r1', w.piece(2_000));
    w.pass(500);
    expect(w.heard()).toBeCloseTo(0.5);
    w.context.state = 'interrupted';
    w.stall(5_000);
    w.context.state = 'running';
    w.pass(100);
    expect(w.forget).toHaveBeenCalledOnce();
    expect(w.player.audibleUntil()).toBeGreaterThan(w.now());
    expect(w.heard()).toBeCloseTo(0.5);
    // What is told anew ends when the answer does.
    const [length, start] = w.references.at(-1) ?? [0, 0];
    expect(start + (length * 1000) / 24_000).toBeCloseTo(w.player.audibleUntil(), 0);
    expect(w.references).toHaveLength(2);
  });

  it.each([
    { gap: 50, again: 0 },
    { gap: 150, again: 1 },
  ])('tells again after a gap of $gap ms between the clocks: $again times', ({ gap, again }) => {
    const w = setup();
    w.player.enqueue('r1', w.piece(2_000));
    w.pass(500);
    w.wait(gap);
    w.pass(100);
    expect(w.forget).toHaveBeenCalledTimes(again);
    expect(w.references).toHaveLength(1 + again);
  });

  it('tells again what still waits once whoever listens has forgotten it, and nothing of what was muted', () => {
    const w = setup();
    w.player.enqueue('r1', w.piece(500));
    w.player.enqueue('r2', w.piece(500, 8_192));
    w.pass(100);
    w.player.mute('r1');
    w.ring.clear();
    w.player.retell();
    expect(w.references).toHaveLength(3);
    expect(w.references.at(-1)).toEqual([12_000, 5_550]);
    w.pass(600);
    expect(w.heard()).toBeCloseTo(0.25);
  });

  it('tells again the frame of the microphone that is being judged, with what waits', () => {
    const w = setup();
    w.player.enqueue('r1', w.piece(2_000));
    w.pass(500);
    w.ring.clear();
    w.player.retell();
    expect(w.heard()).toBeCloseTo(0.5);
  });

  it('stops counting what waits once the audio has stood still too long, until it moves again', () => {
    const w = setup();
    w.neverRuns();
    w.player.enqueue('r1', w.piece(1_000));
    w.wait(MAX_STALL_MS);
    expect(w.player.audibleUntil()).toBeGreaterThan(w.now());
    w.wait(1);
    expect(w.player.audibleUntil() + ECHO_TAIL_MS).toBeLessThan(w.now());
    // It runs again: what waits is heard from now, at once.
    w.context.state = 'running';
    expect(w.player.audibleUntil()).toBeCloseTo(w.now() + 1_050, 6);
    // And it stands still while it says that it runs: the same, until it moves.
    w.wait(MAX_STALL_MS + 1);
    expect(w.player.audibleUntil() + ECHO_TAIL_MS).toBeLessThan(w.now());
    w.context.currentTime += 0.1;
    expect(w.player.audibleUntil()).toBeCloseTo(w.now() + 950, 6);
  });

  it('counts a piece that comes after a long silence while the audio stands still', () => {
    const w = setup();
    w.player.enqueue('r1', w.piece(200));
    w.pass(500);
    // The loop asks with every frame of the microphone, up to the moment the audio is held.
    w.player.audibleUntil();
    w.neverRuns();
    w.wait(60_000);
    w.player.enqueue('r2', w.piece(200));
    expect(w.player.audibleUntil()).toBeGreaterThan(w.now());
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
