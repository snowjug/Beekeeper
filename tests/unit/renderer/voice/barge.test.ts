import { describe, expect, it } from 'vitest';
import { ReferenceRing } from '@renderer/lib/voice/barge';

const RATE = 16_000;
const perMs = RATE / 1000;

/** A clip whose samples are 1, 2, 3 ... `length`, so that a wrong place or a wrong length shows in the values. */
function counting(length: number, from = 1): Float32Array {
  return Float32Array.from({ length }, (_unused, index) => from + index);
}

function sum(samples: Float32Array | null): number {
  return samples === null ? -1 : samples.reduce((total, value) => total + value, 0);
}

describe('ReferenceRing: what was played, where it was played', () => {
  it('gives back exactly what was pushed, from where it started', () => {
    const ring = new ReferenceRing();
    const clip = counting(1600);
    ring.push(clip, 1000, RATE);
    expect(ring.slice(1000, 100)).toEqual(clip);
    expect(ring.slice(1050, 50)).toEqual(clip.slice(800));
  });

  it('puts a clip at the time it started: what comes before is silence', () => {
    const ring = new ReferenceRing();
    ring.push(counting(160), 100, RATE);
    const span = ring.slice(90, 40);
    expect(span?.length).toBe(640);
    expect(span?.subarray(0, 160).every((value) => value === 0)).toBe(true);
    expect(span?.subarray(160, 320)).toEqual(counting(160));
    expect(span?.subarray(320).every((value) => value === 0)).toBe(true);
  });

  it('keeps the gap between two clips silent: it is not a continuation of the first', () => {
    const ring = new ReferenceRing();
    ring.push(counting(800, 1), 0, RATE);
    ring.push(counting(800, 1001), 200, RATE);
    const span = ring.slice(0, 250);
    expect(span?.subarray(0, 800)).toEqual(counting(800, 1));
    expect(span?.subarray(800, 3200).every((value) => value === 0)).toBe(true);
    expect(span?.subarray(3200, 4000)).toEqual(counting(800, 1001));
    // The span that lies wholly in the gap has nothing in it.
    expect(ring.slice(55, 140)).toBeNull();
  });

  it('answers null when nothing at all was played in the span, and the whole span when some was', () => {
    const ring = new ReferenceRing();
    expect(ring.slice(0, 100)).toBeNull();
    ring.push(counting(160), 500, RATE);
    expect(ring.slice(0, 100)).toBeNull();
    expect(ring.slice(600, 100)).toBeNull();
    expect(ring.slice(495, 100)?.length).toBe(1600);
    expect(ring.slice(509, 100)?.length).toBe(1600);
  });

  it('tells silence that was played from nothing played', () => {
    const ring = new ReferenceRing();
    ring.push(new Float32Array(320), 0, RATE);
    const silence = ring.slice(0, 20);
    expect(silence).not.toBeNull();
    expect(sum(silence)).toBe(0);
    expect(ring.slice(100, 20)).toBeNull();
  });

  it('answers a span of exactly the length asked for, whatever the rate', () => {
    const ring = new ReferenceRing({ sampleRate: 8000 });
    ring.push(counting(100), 0, 8000);
    expect(ring.slice(0, 100)?.length).toBe(800);
    expect(ring.slice(0, 12.5)?.length).toBe(100);
    expect(ring.slice(0, 0)).toBeNull();
    expect(ring.slice(0, -5)).toBeNull();
    expect(ring.slice(0, Number.NaN)).toBeNull();
  });

  it("places a clip that began before the clock's zero, and rounds the start and the length to the nearest sample", () => {
    const ring = new ReferenceRing();
    ring.push(counting(160), -50, RATE);
    expect(ring.slice(-50, 10)).toEqual(counting(160));
    const other = new ReferenceRing();
    other.push(counting(4), 10.05, RATE);
    expect(other.slice(10.05, 0.25)).toEqual(counting(4));
    expect(other.slice(10.05, 0.3)?.length).toBe(5);
  });

  it('puts a later clip over a time that is already there', () => {
    const ring = new ReferenceRing();
    ring.push(counting(1600, 1), 0, RATE);
    ring.push(counting(160, 5001), 50, RATE);
    const span = ring.slice(0, 100);
    expect(span?.subarray(0, 800)).toEqual(counting(800, 1));
    expect(span?.subarray(800, 960)).toEqual(counting(160, 5001));
    expect(span?.subarray(960)).toEqual(counting(640, 961));
  });
});

describe('ReferenceRing: another rate is resampled by linear interpolation', () => {
  it('doubles a clip at half the rate, with the values between the samples in between', () => {
    const ring = new ReferenceRing();
    ring.push(Float32Array.of(0, 1, 0, 1), 0, 8000);
    expect([...(ring.slice(0, 0.5) ?? [])]).toEqual([0, 0.5, 1, 0.5, 0, 0.5, 1, 1]);
  });

  it('keeps the length in time of a clip at a higher rate, and the values on the line it makes', () => {
    const ring = new ReferenceRing();
    const clip = Float32Array.from({ length: 4410 }, (_unused, index) => index / 4410);
    ring.push(clip, 200, 44_100);
    const span = ring.slice(200, 100);
    expect(span?.length).toBe(1600);
    expect(span?.[0]).toBeCloseTo(0, 6);
    expect(span?.[800]).toBeCloseTo(0.5, 3);
    expect(span?.[1599]).toBeCloseTo(1599 / 1600, 3);
    // It ends where it should: nothing was played after it.
    expect(ring.slice(300, 1)).toBeNull();
  });

  it('does not let a clip at another rate move later ones: they stay where they were put', () => {
    const ring = new ReferenceRing();
    ring.push(new Float32Array(2400).fill(1), 0, 24_000);
    ring.push(new Float32Array(1600).fill(2), 100, RATE);
    expect(ring.slice(0, 100)?.every((value) => value === 1)).toBe(true);
    expect(ring.slice(100, 100)?.every((value) => value === 2)).toBe(true);
  });
});

describe('ReferenceRing: bounded', () => {
  it('keeps three seconds at most, whatever it is asked to keep', () => {
    expect(new ReferenceRing().capacity).toBe(48_000);
    expect(new ReferenceRing({ capacityMs: 60_000 }).capacity).toBe(48_000);
    expect(new ReferenceRing({ capacityMs: 500 }).capacity).toBe(8000);
    expect(() => new ReferenceRing({ sampleRate: 0 })).toThrow(RangeError);
  });

  it('holds the same bytes after ten seconds of audio as before it, and only the last three seconds', () => {
    const ring = new ReferenceRing();
    const before = ring.memoryBytes();
    for (let index = 0; index < 100; index += 1)
      ring.push(counting(1600, index * 1600 + 1), index * 100, RATE);
    expect(ring.memoryBytes()).toBe(before);
    expect(ring.slice(0, 6900)).toBeNull();
    const kept = ring.slice(7000, 3000);
    expect(kept?.[0]).toBe(7000 * perMs + 1);
    expect(kept?.[47_999]).toBe(10_000 * perMs);
    expect(ring.slice(6900, 100)).toBeNull();
  });

  it('reads right across the end of the ring, where it begins again', () => {
    const ring = new ReferenceRing({ capacityMs: 1000 });
    for (let index = 0; index < 25; index += 1)
      ring.push(counting(1600, index * 1600 + 1), index * 100, RATE);
    expect(ring.slice(1700, 800)).toEqual(counting(12_800, 1700 * perMs + 1));
  });

  it('does not let audio from before the window come back in a gap: nothing of it is read as new', () => {
    const ring = new ReferenceRing();
    ring.push(new Float32Array(16_000).fill(1), 0, RATE);
    ring.push(new Float32Array(8000).fill(2), 3500, RATE);
    const window = ring.slice(1000, 3000);
    expect(window?.subarray(0, 40_000).every((value) => value === 0)).toBe(true);
    expect(window?.subarray(40_000).every((value) => value === 2)).toBe(true);
    expect(ring.slice(1000, 2000)).toBeNull();
  });

  it('drops what a clip has before the oldest second kept, and a clip that is older than all of it', () => {
    const ring = new ReferenceRing({ capacityMs: 1000 });
    ring.push(counting(32_000, 1), 2000, RATE);
    expect(ring.slice(2000, 1000)).toBeNull();
    expect(ring.slice(3000, 1000)?.[0]).toBe(16_001);
    ring.push(counting(1600, 9001), 0, RATE);
    expect(ring.slice(0, 1000)).toBeNull();
    expect(ring.slice(3000, 1000)?.[0]).toBe(16_001);
  });

  it('puts a clip that is late, but still in the window, where it belongs', () => {
    const ring = new ReferenceRing();
    ring.push(counting(1600, 1), 1000, RATE);
    ring.push(counting(1600, 5001), 800, RATE);
    expect(ring.slice(800, 100)).toEqual(counting(1600, 5001));
    expect(ring.slice(1000, 100)).toEqual(counting(1600, 1));
  });
});

describe('ReferenceRing: clear and bad input', () => {
  it('forgets everything on clear, and takes a clip from any time afterwards', () => {
    const ring = new ReferenceRing();
    ring.push(counting(1600), 5000, RATE);
    ring.clear();
    expect(ring.slice(5000, 100)).toBeNull();
    ring.push(counting(1600, 7001), 100, RATE);
    expect(ring.slice(100, 100)).toEqual(counting(1600, 7001));
    expect(ring.slice(5000, 100)).toBeNull();
  });

  it('puts a sample that is not a number in as silence, and ignores a clip that cannot be placed', () => {
    const ring = new ReferenceRing();
    ring.push(Float32Array.of(1, Number.NaN, Number.POSITIVE_INFINITY, 4), 0, RATE);
    expect([...(ring.slice(0, 0.25) ?? [])]).toEqual([1, 0, 0, 4]);
    const other = new ReferenceRing();
    other.push(counting(10), Number.NaN, RATE);
    other.push(counting(10), 0, 0);
    other.push(counting(10), 0, Number.NaN);
    other.push(new Float32Array(0), 0, RATE);
    expect(other.slice(0, 100)).toBeNull();
  });

  it('fills a buffer that the caller owns and says whether anything was played in the span', () => {
    const ring = new ReferenceRing();
    ring.push(counting(160), 0, RATE);
    const buffer = new Float32Array(320).fill(9);
    expect(ring.sliceInto(buffer, 0)).toBe(true);
    expect(buffer.subarray(0, 160)).toEqual(counting(160));
    expect(buffer.subarray(160).every((value) => value === 0)).toBe(true);
    expect(ring.sliceInto(buffer, 1000)).toBe(false);
    expect(buffer.every((value) => value === 0)).toBe(true);
  });
});
