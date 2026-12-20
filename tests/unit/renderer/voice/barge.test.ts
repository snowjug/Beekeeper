import { describe, expect, it } from 'vitest';
import { BargeDetector, ReferenceRing, type BargeVerdict } from '@renderer/lib/voice/barge';
import {
  Prng,
  RATE,
  echoOf,
  framesOf,
  mixed,
  roomOf,
  scenario,
  speechLike,
  whiteNoise,
} from '../../support/bargeFixtures';

const perMs = RATE / 1000;

// The tests of runs with a seed below end after 1,800,000 ms (30 minutes) at the latest. Each takes about a tenth of that on a PC that has
// nothing else to do, but a run of the whole suite with coverage (which slows the arithmetic of these tests by a great deal) on a machine that
// was busy with other work took 13 minutes for one of them, and a test that is ended by its time is no result.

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

// ---- BargeDetector ---------------------------------------------------------------------------------------------------

const FRAME = 1600;
const FRAME_MS = (FRAME / RATE) * 1000;

interface Played {
  reference: Float32Array;
  mic: Float32Array;
}

interface DriveOptions {
  detector?: BargeDetector;
  /** The rate of the capture; the frames are 1,600 samples at any rate, as the worklet makes them. */
  rate?: number;
  /** The delay that the wiring takes off the reference before it looks it up, ms. */
  assumedMs?: number;
  /** For how many frames what is played goes into the ring: after them nothing is played, and the reference is null. */
  playedFrames?: number;
  /** Goes on after a cut. */
  keepGoing?: boolean;
  /** Does not arm the detector. */
  unarmed?: boolean;
  /** Changes the frame of the microphone, or the reference of its span, at a given frame. */
  spoil?: (frame: Float32Array, kind: 'mic' | 'reference', index: number) => Float32Array;
}

/**
 * Feeds a run to a detector the way the wiring does: what is played goes into the ring as its frame begins, and each
 * microphone frame is given with the reference that the ring has for the same span.
 */
function drive(played: Played, options: DriveOptions = {}) {
  const rate = options.rate ?? RATE;
  const frameMs = (FRAME / rate) * 1000;
  const ring = new ReferenceRing({ sampleRate: rate });
  const detector = options.detector ?? new BargeDetector({ sampleRate: rate, frameMs });
  if (!options.unarmed) detector.arm();
  const buffer = new Float32Array(FRAME);
  const verdicts: BargeVerdict[] = [];
  const frames = Math.floor(played.mic.length / FRAME);
  const playing = options.playedFrames ?? frames;
  for (let index = 0; index < frames; index += 1) {
    const from = index * FRAME;
    if (index < playing) {
      ring.push(played.reference.subarray(from, from + FRAME), index * frameMs, rate);
    }
    const known = ring.sliceInto(buffer, index * frameMs - (options.assumedMs ?? 0));
    let reference: Float32Array | null = known ? buffer : null;
    let mic = played.mic.subarray(from, from + FRAME);
    if (options.spoil) {
      if (reference) reference = options.spoil(reference, 'reference', index);
      mic = options.spoil(mic, 'mic', index);
    }
    const verdict = detector.push(mic, reference);
    verdicts.push(verdict);
    if (verdict === 'cut' && !options.keepGoing) break;
  }
  return { verdicts, detector };
}

const count = (verdicts: readonly BargeVerdict[], which: BargeVerdict): number =>
  verdicts.filter((verdict) => verdict === which).length;

/** The seeds of the runs that did what they should not: what a failing test prints, so that the run can be made again. */
function failing(runs: number, from: number, body: (seed: number) => boolean): number[] {
  const seeds: number[] = [];
  for (let seed = from; seed < from + runs; seed += 1) if (body(seed)) seeds.push(seed);
  return seeds;
}

function voiceOnly(seed: number, seconds: number, rms: number): Played {
  const voice = speechLike(new Prng(seed), { seconds, rms, phrasing: 'run' });
  const noise = whiteNoise(new Prng(seed + 1), voice.length, 0.0003);
  return {
    reference: new Float32Array(voice.length),
    mic: mixed(voice.length, { signal: voice }, { signal: noise }),
  };
}

const logUniform = (seed: number, low: number, high: number): number =>
  Math.exp(new Prng(seed).range(Math.log(low), Math.log(high)));

describe('BargeDetector: it has to be armed, and gives one cut per arm', () => {
  it('says nothing until it is armed', () => {
    const scn = scenario(7, {
      seconds: 6,
      phrasing: 'run',
      gain: 0.6,
      near: { level: 3, atMs: 2000 },
    });
    const { verdicts, detector } = drive(scn, { unarmed: true, keepGoing: true });
    expect(detector.armed).toBe(false);
    expect(new Set(verdicts)).toEqual(new Set(['quiet']));
    expect(detector.learnt.lagMs).toBeNull();
  });

  it('cuts once, and then says nothing at all until it is armed again, however loud the voice goes on', () => {
    const scn = scenario(7, {
      seconds: 8,
      phrasing: 'run',
      gain: 0.6,
      near: { level: 3, atMs: 2500, seconds: 5 },
    });
    const first = drive(scn, { keepGoing: true });
    const cut = first.verdicts.indexOf('cut');
    expect(cut).toBeGreaterThan(24);
    expect(count(first.verdicts, 'cut')).toBe(1);
    expect(first.verdicts.slice(cut + 1).every((verdict) => verdict === 'quiet')).toBe(true);
    expect(first.detector.armed).toBe(false);
    // A reset does not give another cut: only arming does.
    first.detector.reset();
    expect(first.detector.armed).toBe(false);
    const again = first.detector.push(scn.mic.subarray(0, FRAME), scn.reference.subarray(0, FRAME));
    expect(again).toBe('quiet');
    const second = drive(scn, { detector: first.detector, keepGoing: true });
    expect(count(second.verdicts, 'cut')).toBe(1);
    expect(second.verdicts.indexOf('cut')).toBe(cut);
  });

  it('forgets what it learnt of the room on reset, and keeps it when it is armed again', () => {
    const scn = scenario(11, { seconds: 4, phrasing: 'run', gain: 0.5, delayMs: 120 });
    const { detector } = drive(scn, { keepGoing: true });
    const learnt = detector.learnt;
    expect(Math.abs((learnt.lagMs ?? 0) - 120)).toBeLessThan(1.5);
    expect(learnt.echoGain).toBeGreaterThan(0.25);
    expect(learnt.echoGain).toBeLessThan(1);
    expect(learnt.noiseRms).toBeGreaterThan(0);
    detector.arm();
    expect(detector.learnt).toEqual(learnt);
    detector.reset();
    expect(detector.learnt).toEqual({ lagMs: null, echoGain: 0, noiseRms: 0 });
  });

  it('begins the next answer afresh when it is armed again: its first half second is not judged, and nothing of the answer before it is carried over', () => {
    const detector = new BargeDetector();
    drive(scenario(63, { seconds: 4, phrasing: 'run', gain: 0.5 }), { detector, keepGoing: true });
    const next = scenario(64, {
      seconds: 3,
      phrasing: 'run',
      gain: 0.5,
      near: { level: 6, atMs: 0, seconds: 3 },
    });
    const { verdicts } = drive(next, { detector, keepGoing: true });
    expect(verdicts.slice(0, 4)).toEqual(['quiet', 'quiet', 'quiet', 'quiet']);
  });
});

describe('BargeDetector: no reference, no cut', () => {
  it('never says a word for a null reference, whatever the microphone holds', () => {
    const { verdicts } = drive(voiceOnly(1, 10, 0.05), { playedFrames: 0, keepGoing: true });
    expect(verdicts).toHaveLength(100);
    expect(new Set(verdicts)).toEqual(new Set(['quiet']));
  });

  it('never says a word for a reference that is silence, or near silence', () => {
    const loud = voiceOnly(2, 10, 0.08);
    expect(new Set(drive(loud, { keepGoing: true }).verdicts)).toEqual(new Set(['quiet']));
    const faint = { ...loud, reference: whiteNoise(new Prng(3), loud.mic.length, 0.0002) };
    expect(new Set(drive(faint, { keepGoing: true }).verdicts)).toEqual(new Set(['quiet']));
  });

  it('does not cut for a voice that begins when the answer has just ended: that is a request, not a barge-in', () => {
    const answer = scenario(5, { seconds: 3, phrasing: 'run', gain: 0.6 });
    const total = 8 * RATE;
    const voice = speechLike(new Prng(6), { seconds: 5, rms: answer.echoRms * 3, phrasing: 'run' });
    const mic = mixed(total, { signal: answer.mic }, { signal: voice, at: 3 * RATE });
    const reference = mixed(total, { signal: answer.reference });
    const ended = drive({ reference, mic }, { playedFrames: 30, keepGoing: true });
    expect(ended.verdicts.slice(30).every((verdict) => verdict === 'quiet')).toBe(true);
    // The same kind of voice over an answer that goes on is a cut.
    const over = scenario(5, {
      seconds: 8,
      phrasing: 'run',
      gain: 0.6,
      near: { level: 3, atMs: 3000 },
    });
    expect(drive(over).verdicts).toContain('cut');
  });

  it('counts a voice only where something is played: one that speaks in the gaps of a sparse answer is not a barge-in', () => {
    const cuts = failing(8, 81, (seed) => {
      const random = new Prng(seed);
      const periodMs = (index: number): number => (index % (200 * perMs)) / perMs;
      // A tick of speech for 40 ms every 200 ms: every frame that holds one is played in, and most of its slices are not.
      const played = speechLike(random, { seconds: 10, rms: 0.1, phrasing: 'run' }).map(
        (value, index) => (periodMs(index) < 40 ? value : 0),
      );
      const echo = echoOf(played, roomOf(random, 10, 0.5));
      // The voice speaks from 60 to 100 ms of each period, where nothing is played any more (the room's echo of the tick is gone).
      const voice = speechLike(random, { seconds: 10, rms: 0.15, phrasing: 'run' }).map(
        (value, index) => (periodMs(index) >= 60 && periodMs(index) < 100 ? value : 0),
      );
      const noise = whiteNoise(random, played.length, 0.001);
      const mic = mixed(played.length, { signal: echo }, { signal: voice }, { signal: noise });
      return drive({ reference: played, mic }).verdicts.includes('cut');
    });
    expect(cuts).toEqual([]);
  }, 1_800_000);

  it('does not cut on a frame whose reference cannot be used: nothing is judged for it', () => {
    const scn = scenario(53, {
      seconds: 8,
      phrasing: 'run',
      gain: 0.5,
      near: { level: 3, atMs: 3000 },
    });
    const cut = drive(scn).verdicts.indexOf('cut');
    expect(cut).toBeGreaterThan(30);
    const spoilWith =
      (make: (frame: Float32Array) => Float32Array) =>
      (frame: Float32Array, kind: 'mic' | 'reference', index: number) =>
        kind === 'reference' && index === cut ? make(frame) : frame;
    for (const make of [
      (frame: Float32Array) => frame.map(() => Number.NaN),
      (frame: Float32Array) => frame.subarray(0, 10),
    ]) {
      const { verdicts } = drive(scn, { spoil: spoilWith(make) });
      expect(verdicts[cut]).toBe('quiet');
      expect(verdicts).toContain('cut');
    }
  });

  it('judges nothing in the first half second of an answer: the echo has not come back, and nothing is learnt of it yet', () => {
    const scn = scenario(9, {
      seconds: 6,
      phrasing: 'run',
      gain: 0.5,
      near: { level: 4, atMs: 0, seconds: 4 },
    });
    const { verdicts } = drive(scn, { keepGoing: true });
    expect(verdicts.slice(0, 4)).toEqual(['quiet', 'quiet', 'quiet', 'quiet']);
  });

  it('warms up again for an answer that begins after a silence, and does not take its first half second for a voice', () => {
    const first = scenario(71, { seconds: 3, phrasing: 'run', gain: 0.6, delayMs: 60 });
    const second = scenario(72, {
      seconds: 4,
      phrasing: 'run',
      gain: 0.6,
      delayMs: 60,
      near: { level: 6, atMs: 100, seconds: 3 },
    });
    const gap = 1.5 * RATE;
    const total = first.mic.length + gap + second.mic.length;
    const at = first.mic.length + gap;
    const mic = mixed(total, { signal: first.mic }, { signal: second.mic, at });
    const reference = mixed(total, { signal: first.reference }, { signal: second.reference, at });
    const { verdicts } = drive({ reference, mic }, { keepGoing: true });
    const start = at / FRAME;
    expect(verdicts.slice(0, start).every((verdict) => verdict === 'quiet')).toBe(true);
    expect(verdicts.slice(start, start + 4)).toEqual(['quiet', 'quiet', 'quiet', 'quiet']);
  });

  it('learns a voice that is there when the answer begins as part of the room, and does not cut for it: a limit, as it is for a television', () => {
    const cuts = failing(10, 801, (seed) => {
      const scn = scenario(seed, {
        seconds: 6,
        phrasing: 'run',
        gain: 0.5,
        near: { level: 4, atMs: 0, seconds: 4 },
      });
      return drive(scn).verdicts.includes('cut');
    });
    expect(cuts).toEqual([]);
  });
});

describe('BargeDetector: the echo of the answer is never a cut', () => {
  it('300 runs of 10 s: any delay from 20 to 250 ms, any gain from 0.02 to 1.2, a room of a few taps, noise at -50 dB', () => {
    let frames = 0;
    let candidates = 0;
    const cuts = failing(300, 1, (seed) => {
      const { verdicts } = drive(scenario(seed));
      frames += verdicts.length;
      candidates += count(verdicts, 'candidate');
      return verdicts.includes('cut');
    });
    expect(cuts).toEqual([]);
    // Measured: 15 frames in 30,000 looked like a voice (0.05 %), and 40 (0.13 %) when the delay of the frame before is
    // not kept while it explains nearly as much as the best. The bound leaves room for another machine's arithmetic.
    expect(candidates / frames).toBeLessThan(0.001);
  }, 1_800_000);

  it('a volume change of three times, up or down, anywhere in a frame, is learnt and not taken for a voice', () => {
    const cuts = failing(100, 1000, (seed) => {
      const factor = seed % 2 === 0 ? 3 : 1 / 3;
      const atMs = 3000 + ((seed * 37) % 3000);
      return drive(scenario(seed, { gainChange: { atMs, factor } })).verdicts.includes('cut');
    });
    expect(cuts).toEqual([]);
    const still = { seconds: 8, phrasing: 'run', gain: 0.1, delayMs: 80 } as const;
    const louder = drive(scenario(1234, { ...still, gainChange: { atMs: 4000, factor: 3 } }), {
      keepGoing: true,
    });
    const before = drive(scenario(1234, still), { keepGoing: true });
    // The gain that it learnt is three times the other one: the change was learnt.
    const ratio = louder.detector.learnt.echoGain / before.detector.learnt.echoGain;
    expect(ratio).toBeGreaterThan(2.7);
    expect(ratio).toBeLessThan(3.3);
  }, 1_800_000);

  it('an echo whose volume is pumped by ten times every 20 to 60 ms, as an echo canceller does, is not a voice, and hardly looks like one', () => {
    let frames = 0;
    let candidates = 0;
    const cuts = failing(30, 9000, (seed) => {
      const { verdicts } = drive(scenario(seed, { pumping: { factor: 10, minMs: 20, maxMs: 60 } }));
      frames += verdicts.length;
      candidates += count(verdicts, 'candidate');
      return verdicts.includes('cut');
    });
    expect(cuts).toEqual([]);
    // Measured: 0.3 % of the frames looked like a voice (18 % if each 20 ms did not have a gain of its own).
    expect(candidates / frames).toBeLessThan(0.02);
  }, 1_800_000);

  it('an answer that is a chime, a pure tone in bursts, leaves an echo that is not a voice, though the fit of a tone is almost singular', () => {
    // 880 Hz for 200 ms of every 500 ms.
    const reference = Float32Array.from({ length: 6 * RATE }, (_unused, index) =>
      index % (500 * perMs) < 200 * perMs ? 0.1 * Math.sin((2 * Math.PI * 880 * index) / RATE) : 0,
    );
    let frames = 0;
    let candidates = 0;
    const cuts = failing(10, 71, (seed) => {
      const random = new Prng(seed);
      const room = roomOf(random, random.range(40, 220), random.range(0.2, 1));
      const noise = whiteNoise(random, reference.length, 0.0005);
      const mic = mixed(reference.length, { signal: echoOf(reference, room) }, { signal: noise });
      const { verdicts } = drive({ reference, mic });
      frames += verdicts.length;
      candidates += count(verdicts, 'candidate');
      return verdicts.includes('cut');
    });
    expect(cuts).toEqual([]);
    // Measured: none looked like a voice. Without the little that is added to the matrix that is fitted, 3 runs in 10 are cut.
    expect(candidates / frames).toBeLessThan(0.005);
  }, 1_800_000);

  it('a room with a tail of 400 ms leaves an echo that is not a voice, though more of its frames look like one', () => {
    let frames = 0;
    let candidates = 0;
    const cuts = failing(20, 9500, (seed) => {
      const { verdicts } = drive(scenario(seed, { room: { taps: 12, spanMs: 400 } }));
      frames += verdicts.length;
      candidates += count(verdicts, 'candidate');
      return verdicts.includes('cut');
    });
    expect(cuts).toEqual([]);
    // Measured: 3.6 % of the frames looked like a voice, against 0.05 % in the rooms of the 300 runs (a tail of 20 ms):
    // a fit of 16 ms does not describe a tail like that. What a real room does is for a real PC to say.
    expect(candidates / frames).toBeLessThan(0.08);
  }, 1_800_000);

  it('what is played being louder or weaker from one moment on is not a voice either', () => {
    const cuts = failing(100, 2000, (seed) => {
      const factor = seed % 2 === 0 ? 4 : 0.25;
      const atMs = 3000 + ((seed * 53) % 3000);
      return drive(scenario(seed, { loudnessChange: { atMs, factor } })).verdicts.includes('cut');
    });
    expect(cuts).toEqual([]);
  }, 1_800_000);

  it('a path of the echo that changes between two sentences (another delay) is followed at once', () => {
    const cuts = failing(60, 3000, (seed) => {
      const toMs = 40 + ((seed * 29) % 180);
      const changed = scenario(seed, {
        gain: 0.3,
        delayMs: 100,
        delayChange: { atMs: 3000, toMs },
      });
      return drive(changed).verdicts.includes('cut');
    });
    expect(cuts).toEqual([]);
  }, 1_800_000);

  it('a hum at -40 dBFS, with an echo that may be weaker than it, is not a voice', () => {
    const cuts = failing(40, 4000, (seed) =>
      drive(scenario(seed, { humRms: 0.01 })).verdicts.includes('cut'),
    );
    expect(cuts).toEqual([]);
  }, 1_800_000);

  it('works at 48 kHz, where the worklet still gives 1,600 samples: a frame of 33 ms', () => {
    const echo = failing(6, 5000, (seed) =>
      drive(scenario(seed, { rate: 48_000, seconds: 6 }), { rate: 48_000 }).verdicts.includes(
        'cut',
      ),
    );
    expect(echo).toEqual([]);
    const missed = failing(8, 5100, (seed) => {
      const voice = scenario(seed, {
        rate: 48_000,
        seconds: 6,
        phrasing: 'run',
        gain: 0.5,
        near: { level: 3, atMs: 2500 },
      });
      return !drive(voice, { rate: 48_000 }).verdicts.includes('cut');
    });
    expect(missed).toEqual([]);
  }, 1_800_000);

  it('finds the delay of the echo after the one that the wiring took off', () => {
    const scn = scenario(21, { seconds: 4, phrasing: 'run', gain: 0.5, delayMs: 140 });
    const { detector } = drive(scn, { assumedMs: 100, keepGoing: true });
    expect(Math.abs((detector.learnt.lagMs ?? 0) - 40)).toBeLessThan(1.5);
  });
});

describe('BargeDetector: a voice over the answer is a cut, after it has held', () => {
  /** Runs of 8 s: the answer goes on, and from 2.5 to 3.4 s somebody talks for 3 s at `level` times the echo. */
  function latencies(level: number, runs: number, phrasing: 'run' | 'words'): number[] {
    const result: number[] = [];
    for (let seed = 1; seed <= runs; seed += 1) {
      const onsetMs = 2500 + (seed % 10) * 100;
      const gain = logUniform(seed + 7, 0.1, 1.2);
      const scn = scenario(seed + 500, {
        seconds: 8,
        phrasing,
        gain,
        near: { level, atMs: onsetMs },
      });
      const { verdicts } = drive(scn);
      const cut = verdicts.indexOf('cut');
      result.push(cut >= 0 ? (cut + 1) * FRAME_MS - onsetMs : Number.POSITIVE_INFINITY);
    }
    return result;
  }
  const share = (values: readonly number[], withinMs: number): number =>
    values.filter((value) => value <= withinMs).length / values.length;

  it('cuts a voice as loud as the echo, or louder, within 600 ms: the share of the runs at each level, with an answer that has no gaps', () => {
    const table = new Map<number, number[]>();
    for (const [level, runs] of [
      [0.25, 100],
      [0.5, 200],
      [1, 200],
      [2, 200],
    ] as const) {
      table.set(level, latencies(level, runs, 'run'));
    }
    const at = (level: number): number[] => table.get(level) ?? [];
    // Measured: the share that is cut within 300 ms, 600 ms, 1 s, ever.
    //   2 x the echo    0.20  0.94  1.00  1.00
    //   1 x             0.02  0.70  0.97  1.00
    //   0.5 x (-6 dB)   0.00  0.04  0.08  0.33
    //   0.25 x (-12 dB) 0.00  0.00  0.00  0.00
    expect(share(at(2), 600)).toBeGreaterThan(0.88);
    expect(share(at(2), 1000)).toBeGreaterThan(0.95);
    expect(share(at(1), 600)).toBeGreaterThan(0.6);
    expect(share(at(1), 1000)).toBeGreaterThan(0.93);
    // What it does not find: a voice 6 dB under the echo mostly goes through, and 12 dB under never does.
    expect(share(at(0.5), 600)).toBeLessThan(0.1);
    expect(share(at(0.5), Number.MAX_VALUE)).toBeLessThan(0.5);
    expect(share(at(0.25), Number.MAX_VALUE)).toBe(0);
  }, 1_800_000);

  it('is slower in an answer that has gaps in it: the pauses are not judged, since nothing is played in them', () => {
    const two = latencies(2, 100, 'words');
    const one = latencies(1, 100, 'words');
    // Measured: 2 x 0.70 within 600 ms, 0.98 within 1.5 s; 1 x 0.29 and 0.93.
    expect(share(two, 600)).toBeGreaterThan(0.6);
    expect(share(two, 1500)).toBeGreaterThan(0.93);
    expect(share(one, 600)).toBeGreaterThan(0.2);
    expect(share(one, 1500)).toBeGreaterThan(0.85);
  }, 1_800_000);

  it('calls the first frames that look like a voice a candidate, before it is a cut', () => {
    const scn = scenario(31, {
      seconds: 8,
      phrasing: 'run',
      gain: 0.4,
      near: { level: 2, atMs: 3000 },
    });
    const { verdicts } = drive(scn);
    const cut = verdicts.indexOf('cut');
    const candidate = verdicts.indexOf('candidate');
    expect(candidate).toBeGreaterThanOrEqual(30);
    expect(candidate).toBeLessThan(cut);
    expect((cut + 1) * FRAME_MS - 3000).toBeLessThan(700);
    expect(verdicts.slice(0, 30).every((verdict) => verdict === 'quiet')).toBe(true);
  });
});

describe('BargeDetector: a noise is not a voice', () => {
  it('does not take a faint noise for a voice when it follows a room that was nearly silent, which taught the detector that the noise is tiny', () => {
    const answer = scenario(73, { seconds: 8, phrasing: 'run', gain: 0.4 });
    const mic = new Float32Array(answer.mic.length);
    mic.set(whiteNoise(new Prng(75), 4 * RATE, 0.00001), 0);
    mic.set(whiteNoise(new Prng(74), answer.mic.length - 4 * RATE, 0.001), 4 * RATE);
    const { verdicts } = drive({ reference: answer.reference, mic }, { keepGoing: true });
    expect(verdicts).not.toContain('cut');
  });

  const bursts = (spacingMs: number, seed: number) => {
    const atMs = 3000 + (seed % 20) * 100;
    const ms = 50 + (seed % 7) * 5;
    const level = seed % 2 === 0 ? 3 : 10;
    const list = [{ atMs, ms, level }];
    if (spacingMs > 0) list.push({ atMs: atMs + spacingMs, ms, level });
    return list;
  };

  it.each([
    ['one burst of 50 to 80 ms, three or ten times as loud as the echo', 0],
    ['two such bursts 150 ms apart', 150],
    ['two such bursts 230 ms apart', 230],
  ])(
    'does not cut for %s',
    (_name, spacing) => {
      const cuts = failing(30, 6000, (seed) => {
        const gain = logUniform(seed + 11, 0.1, 1.2);
        const scn = scenario(seed, { seconds: 8, gain, bursts: bursts(spacing, seed) });
        return drive(scn).verdicts.includes('cut');
      });
      expect(cuts).toEqual([]);
    },
    1_800_000,
  );

  it('does not cut for speech that goes on at 12 dB or 9 dB under the echo, as a television does that is switched on in the middle of an answer', () => {
    for (const level of [0.25, 0.35]) {
      const cuts = failing(20, 7000, (seed) => {
        const gain = logUniform(seed + 13, 0.1, 1.2);
        const tv = { level, atMs: 3000 + (seed % 5) * 500 };
        return drive(scenario(seed, { seconds: 12, gain, tv })).verdicts.includes('cut');
      });
      expect(cuts, `at ${level} times the echo`).toEqual([]);
    }
  }, 1_800_000);
});

describe('BargeDetector: bounded, and it takes frames that are bad', () => {
  it('holds the same bytes after 100,000 frames, and makes no array for any of them', () => {
    const scn = scenario(41, { seconds: 2, phrasing: 'run', gain: 0.5 });
    const mic = framesOf(scn.mic, FRAME);
    const reference = framesOf(scn.reference, FRAME);
    const detector = new BargeDetector();
    detector.arm();
    const before = detector.memoryBytes();
    for (let index = 0; index < 100_000; index += 1) {
      const at = index % mic.length;
      // One frame in 25 has a reference, which is the part that costs.
      const played = index % 25 === 0 ? (reference[at] as Float32Array) : null;
      detector.push(mic[at] as Float32Array, played);
    }
    expect(detector.memoryBytes()).toBe(before);

    const made: string[] = [];
    const originals = { f32: globalThis.Float32Array, f64: globalThis.Float64Array };
    const counting = <T extends typeof Float32Array | typeof Float64Array>(
      original: T,
      name: string,
    ): T =>
      new Proxy(original, {
        construct(target, args, newTarget) {
          made.push(name);
          return Reflect.construct(target, args, newTarget) as object;
        },
      });
    globalThis.Float32Array = counting(originals.f32, 'Float32Array');
    globalThis.Float64Array = counting(originals.f64, 'Float64Array');
    try {
      for (let index = 0; index < 400; index += 1) {
        const at = index % mic.length;
        detector.push(mic[at] as Float32Array, reference[at] as Float32Array);
      }
    } finally {
      globalThis.Float32Array = originals.f32;
      globalThis.Float64Array = originals.f64;
    }
    expect(made).toEqual([]);
  }, 1_800_000);

  it.each([
    ['too short', (frame: Float32Array) => frame.subarray(0, FRAME - 1)],
    ['too long', () => new Float32Array(FRAME + 5).fill(0.1)],
    [
      'with a NaN in it',
      (frame: Float32Array) => frame.map((value, index) => (index === 700 ? Number.NaN : value)),
    ],
    [
      'with an Infinity in it',
      (frame: Float32Array) =>
        frame.map((value, index) => (index === 3 ? Number.POSITIVE_INFINITY : value)),
    ],
    [
      'with a minus Infinity in it',
      (frame: Float32Array) =>
        frame.map((value, index) => (index === 1599 ? Number.NEGATIVE_INFINITY : value)),
    ],
    ['empty', () => new Float32Array(0)],
  ])(
    'takes a microphone frame that is %s as silence, and judges the ones after it',
    (_name, make) => {
      const scn = scenario(51, {
        seconds: 8,
        phrasing: 'run',
        gain: 0.5,
        near: { level: 3, atMs: 3000 },
      });
      const cut = drive(scn).verdicts.indexOf('cut');
      expect(cut).toBeGreaterThan(30);
      const spoiled = drive(scn, {
        spoil: (frame, kind, index) => (kind === 'mic' && index === cut ? make(frame) : frame),
      });
      // The frame that would have cut is silence, and says so; the voice goes on, and is cut after it.
      expect(spoiled.verdicts[cut]).not.toBe('cut');
      expect(spoiled.verdicts).toContain('cut');
      // It does not throw either, with a reference that makes it do all of its work.
      const fresh = new BargeDetector();
      fresh.arm();
      const reference = scn.reference.subarray(0, FRAME);
      expect(fresh.push(make(scn.mic.subarray(0, FRAME)), reference)).toBe('quiet');
    },
  );

  it('costs a few million multiply-adds a frame, and a few milliseconds of processor time', () => {
    const detector = new BargeDetector();
    expect(detector.multiplyAddsPerFrame()).toBeGreaterThan(100_000);
    expect(detector.multiplyAddsPerFrame()).toBeLessThan(3_000_000);
    const scn = scenario(61, { seconds: 6, phrasing: 'run', gain: 0.5 });
    const mic = framesOf(scn.mic, FRAME);
    const reference = framesOf(scn.reference, FRAME);
    detector.arm();
    for (let index = 0; index < 10; index += 1) {
      detector.push(mic[index] as Float32Array, reference[index] as Float32Array);
    }
    const started = process.cpuUsage();
    for (let index = 10; index < 60; index += 1) {
      detector.push(mic[index] as Float32Array, reference[index] as Float32Array);
    }
    const used = process.cpuUsage(started);
    // Measured on the machine that this was made on: 0.7 ms a frame. The bound is loose, for a busy machine.
    expect((used.user + used.system) / 1000 / 50).toBeLessThan(25);
  });

  it('refuses a frame that it cannot cut down, and a rate that it cannot work with', () => {
    expect(() => new BargeDetector({ frameMs: 10 })).toThrow(RangeError);
    expect(() => new BargeDetector({ sampleRate: 4000 })).toThrow(RangeError);
    expect(() => new BargeDetector({ frameMs: 100.0625 })).toThrow(RangeError);
    const odd = new BargeDetector({ sampleRate: 44_100, frameMs: (1600 / 44_100) * 1000 });
    expect(odd.frameSamples).toBe(1600);
  });
});
