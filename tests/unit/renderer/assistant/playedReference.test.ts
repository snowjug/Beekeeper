import { describe, expect, it } from 'vitest';
import { PlayedReference, type PlayedSink } from '@renderer/assistant/voice/playedReference';

const RATE = 16_000;
const WINDOW_MS = 3_000;

interface Pushed {
  samples: Float32Array;
  startMs: number;
  rate: number;
}

/**
 * What the ring that holds what was played does with it, in the part that matters here: it keeps the three seconds that end
 * where the newest sample that it was given ends, and what is older than that is gone, whichever clip it was in. It answers
 * null for a span in which nothing that it still holds was played.
 */
class WindowedSink implements PlayedSink {
  readonly pushed: Pushed[] = [];
  cleared = 0;
  private newestEnd = Number.NEGATIVE_INFINITY;

  push(samples: Float32Array, startMs: number, rate: number): void {
    this.pushed.push({ samples, startMs, rate });
    this.newestEnd = Math.max(this.newestEnd, startMs + (samples.length / rate) * 1000);
  }

  slice(fromMs: number, lengthMs: number): Float32Array | null {
    const oldest = this.newestEnd - WINDOW_MS;
    const held = this.pushed.some((clip) => {
      const end = clip.startMs + (clip.samples.length / clip.rate) * 1000;
      return Math.max(clip.startMs, oldest) < fromMs + lengthMs && end > Math.max(fromMs, oldest);
    });
    return held ? new Float32Array((lengthMs * RATE) / 1000) : null;
  }

  clear(): void {
    this.cleared += 1;
    this.pushed.length = 0;
    this.newestEnd = Number.NEGATIVE_INFINITY;
  }
}

const clip = (seconds: number, value = 0.5): Float32Array =>
  new Float32Array(seconds * RATE).fill(value);

function setup() {
  const sink = new WindowedSink();
  return { sink, reference: new PlayedReference(sink) };
}

describe('what was played, for the judge of a voice over it', () => {
  it('has a reference for every span of a long clip that was scheduled in one piece: the ring forgets what is three seconds older than the newest sample it was given', () => {
    const { reference } = setup();
    // The player tells a clip when it is scheduled, and the sentence is played from there: 8 s from 1 s on.
    reference.add(clip(8), RATE, 1_000, 1);

    const missing: number[] = [];
    // The microphone asks for each frame as it arrives, 100 ms after the one before.
    for (let from = 1_000; from < 9_000; from += 100) {
      if (reference.slice(from, 100) === null) missing.push(from);
    }
    expect(missing).toEqual([]);
  });

  it('does not give the ring a clip until the microphone is at it, and then gives it pieces of one second at the most, each at the time it sounds', () => {
    const { sink, reference } = setup();
    reference.add(clip(3.5), RATE, 5_000, 1);
    expect(sink.pushed).toEqual([]);

    reference.slice(4_000, 100);
    expect(sink.pushed).toEqual([]);

    reference.slice(4_950, 100);
    expect(sink.pushed.map((piece) => [piece.startMs, piece.samples.length])).toEqual([
      [5_000, RATE],
    ]);

    reference.slice(6_900, 100);
    expect(sink.pushed.map((piece) => piece.startMs)).toEqual([5_000, 6_000, 7_000]);

    reference.slice(8_400, 100);
    // The last piece is what is left of the clip: half a second.
    expect(sink.pushed.map((piece) => [piece.startMs, piece.samples.length])).toEqual([
      [5_000, RATE],
      [6_000, RATE],
      [7_000, RATE],
      [8_000, RATE / 2],
    ]);
    expect(sink.pushed.every((piece) => piece.rate === RATE)).toBe(true);
  });

  it('gives each piece once, whatever is asked for again', () => {
    const { sink, reference } = setup();
    reference.add(clip(2), RATE, 1_000, 1);

    for (let at = 0; at < 5; at += 1) reference.slice(1_500, 100);
    reference.slice(2_900, 100);
    for (let at = 0; at < 5; at += 1) reference.slice(2_900, 100);

    expect(sink.pushed.map((piece) => piece.startMs)).toEqual([1_000, 2_000]);
  });

  it('gives the ring the sound as it is played, with the volume, and cuts a clip at a whole second of its own rate', () => {
    const { sink, reference } = setup();
    const samples = Float32Array.from({ length: 36_000 }, (_, index) =>
      index % 2 === 0 ? 0.5 : -0.5,
    );
    reference.add(samples, 24_000, 2_000, 0.5);

    reference.slice(3_900, 100);

    expect(sink.pushed).toHaveLength(2);
    expect(sink.pushed[0]).toMatchObject({ startMs: 2_000, rate: 24_000 });
    expect(sink.pushed[0]?.samples).toHaveLength(24_000);
    expect(sink.pushed[0]?.samples.slice(0, 4)).toEqual(
      Float32Array.from([0.25, -0.25, 0.25, -0.25]),
    );
    expect(sink.pushed[1]).toMatchObject({ startMs: 3_000, rate: 24_000 });
    expect(sink.pushed[1]?.samples).toHaveLength(12_000);
  });

  it('does not change the sound that the player holds: the volume is applied to what the ring is given, not to the clip', () => {
    const { reference } = setup();
    const samples = clip(1, 0.75);
    reference.add(samples, RATE, 0, 0.5);

    reference.slice(0, 100);

    expect(samples[0]).toBe(0.75);
  });

  it('keeps clips apart, and gives nothing for the silence between them', () => {
    const { sink, reference } = setup();
    reference.add(clip(1, 0.25), RATE, 1_000, 1);
    reference.add(clip(1, 0.5), RATE, 4_000, 1);

    reference.slice(1_900, 100);
    expect(sink.pushed.map((piece) => [piece.startMs, piece.samples[0]])).toEqual([[1_000, 0.25]]);

    // Between them nothing is played, and nothing of the second is due yet.
    reference.slice(3_000, 100);
    expect(sink.pushed).toHaveLength(1);

    reference.slice(3_900, 100);
    expect(sink.pushed.map((piece) => [piece.startMs, piece.samples[0]])).toEqual([
      [1_000, 0.25],
      [4_000, 0.5],
    ]);
  });

  it('gives what is due of a clip that is late, from its beginning, in order', () => {
    const { sink, reference } = setup();
    reference.add(clip(2.5), RATE, 100, 1);

    reference.slice(2_300, 100);

    expect(sink.pushed.map((piece) => piece.startMs)).toEqual([100, 1_100, 2_100]);
  });

  it('answers with what the ring says of the span, and nothing else', () => {
    const { reference, sink } = setup();
    expect(reference.slice(0, 100)).toBeNull();
    reference.add(clip(1), RATE, 0, 1);
    expect(reference.slice(0, 100)).toEqual(new Float32Array(1_600));
    expect(sink.pushed).toHaveLength(1);
  });

  it('forgets what was scheduled and never played, and the ring too, when it is cleared', () => {
    const { sink, reference } = setup();
    reference.add(clip(4), RATE, 1_000, 1);
    reference.slice(1_000, 100);
    expect(sink.pushed).toHaveLength(1);

    reference.clear();
    expect(sink.cleared).toBe(1);

    reference.slice(4_000, 100);
    expect(sink.pushed).toEqual([]);
  });

  it('keeps what was cleared out of what comes after it', () => {
    const { sink, reference } = setup();
    reference.add(clip(1, 0.125), RATE, 0, 1);
    reference.clear();
    reference.add(clip(1, 0.875), RATE, 10_000, 1);

    reference.slice(0, 100);
    reference.slice(10_000, 100);

    expect(sink.pushed.map((piece) => [piece.startMs, piece.samples[0]])).toEqual([
      [10_000, 0.875],
    ]);
  });

  const garbage: Array<[string, Float32Array, number, number, number]> = [
    ['no sound', new Float32Array(0), RATE, 0, 1],
    ['a start that is not a number', clip(1), RATE, Number.NaN, 1],
    ['a start that is infinite', clip(1), RATE, Number.POSITIVE_INFINITY, 1],
    ['a rate of nothing', clip(1), 0, 0, 1],
    ['a rate that is not a number', clip(1), Number.NaN, 0, 1],
    ['a volume that is not a number', clip(1), RATE, 0, Number.NaN],
  ];

  it.each(garbage)(
    'keeps nothing of %s, and is not troubled by it',
    (_label, samples, rate, startMs, level) => {
      const { sink, reference } = setup();
      expect(() => reference.add(samples, rate, startMs, level)).not.toThrow();
      reference.slice(0, 100);
      reference.slice(5_000, 100);
      expect(sink.pushed).toEqual([]);
    },
  );

  it('keeps no more than two minutes of what was scheduled and is not yet played: a clip beyond that has no reference, and so no cut is judged by it', () => {
    const { sink, reference } = setup();
    reference.add(clip(60, 0.125), RATE, 0, 1);
    reference.add(clip(60, 0.25), RATE, 60_000, 1);
    reference.add(clip(1, 0.375), RATE, 120_000, 1);

    reference.slice(120_100, 100);

    expect(sink.pushed.map((piece) => piece.samples[0])).toContain(0.25);
    expect(sink.pushed.map((piece) => piece.samples[0])).not.toContain(0.375);
  });

  // c-adv 144719 F4: a short clip that was handed over takes no room, and gives none.
  it('counts nothing for a clip that was handed over whole, however short: a consumed clip does not widen the bound', () => {
    const { sink, reference } = setup();
    reference.add(clip(0.1, 0.125), RATE, 0, 1);
    reference.slice(0, 100);
    reference.add(clip(120.5, 0.25), RATE, 1_000, 1);

    reference.slice(1_000, 100);

    expect(sink.pushed.map((piece) => piece.samples[0])).toEqual([0.125]);
  });

  it('counts only what is still to be handed over against that bound: what the microphone has passed makes room', () => {
    const { sink, reference } = setup();
    reference.add(clip(100, 0.125), RATE, 0, 1);
    reference.slice(99_000, 100);
    reference.add(clip(100, 0.25), RATE, 100_000, 1);

    reference.slice(199_000, 100);

    expect(sink.pushed.some((piece) => piece.samples[0] === 0.25)).toBe(true);
  });
});
