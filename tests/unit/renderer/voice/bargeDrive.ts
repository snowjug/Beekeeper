/** How the tests of the barge-in detector feed a run of signals to it, and count what it says (see `barge*.test.ts`). */
import { BargeDetector, ReferenceRing, type BargeVerdict } from '@renderer/lib/voice/barge';
import { Prng, RATE } from '../../support/bargeFixtures';

export const FRAME = 1600;
export const FRAME_MS = (FRAME / RATE) * 1000;

export interface Played {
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
export function drive(played: Played, options: DriveOptions = {}) {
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

export const count = (verdicts: readonly BargeVerdict[], which: BargeVerdict): number =>
  verdicts.filter((verdict) => verdict === which).length;

/** The seeds of the runs that did what they should not: what a failing test prints, so that the run can be made again. */
export function failing(runs: number, from: number, body: (seed: number) => boolean): number[] {
  const seeds: number[] = [];
  for (let seed = from; seed < from + runs; seed += 1) if (body(seed)) seeds.push(seed);
  return seeds;
}

export const logUniform = (seed: number, low: number, high: number): number =>
  Math.exp(new Prng(seed).range(Math.log(low), Math.log(high)));
