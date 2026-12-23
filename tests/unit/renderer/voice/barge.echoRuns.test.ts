/**
 * The 300 runs in which the echo of an answer must never cut it (see barge.test.ts). In a file of its own, so that they
 * run beside the other tests of the detector: they are the longest of them by far under coverage.
 */
import { describe, expect, it } from 'vitest';
import { scenario } from '../../support/bargeFixtures';
import { count, drive, failing } from './bargeDrive';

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
});
