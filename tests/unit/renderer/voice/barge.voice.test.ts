/**
 * A voice over the answer is a cut (see barge.test.ts). In a file of its own, so that it runs beside the other tests of
 * the detector: the runs with a seed take minutes under coverage.
 */
import { describe, expect, it } from 'vitest';
import { scenario } from '../../support/bargeFixtures';
import { drive, FRAME_MS, logUniform } from './bargeDrive';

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

  // Measured: the share that is cut within 300 ms, 600 ms, 1 s, ever.
  //   2 x the echo    0.20  0.94  1.00  1.00
  //   1 x             0.02  0.70  0.97  1.00
  //   0.5 x (-6 dB)   0.00  0.04  0.08  0.33
  //   0.25 x (-12 dB) 0.00  0.00  0.00  0.00
  // What it does not find: a voice 6 dB under the echo mostly goes through, and 12 dB under never does. A test for each
  // level: all of them in one took over 30 minutes on a busy machine.
  type Cut = (withinMs: number) => number;
  it.each<[number, number, (cut: Cut) => void]>([
    [
      2,
      200,
      (cut) => {
        expect(cut(600)).toBeGreaterThan(0.88);
        expect(cut(1000)).toBeGreaterThan(0.95);
      },
    ],
    [
      1,
      200,
      (cut) => {
        expect(cut(600)).toBeGreaterThan(0.6);
        expect(cut(1000)).toBeGreaterThan(0.93);
      },
    ],
    [
      0.5,
      200,
      (cut) => {
        expect(cut(600)).toBeLessThan(0.1);
        expect(cut(Number.MAX_VALUE)).toBeLessThan(0.5);
      },
    ],
    [0.25, 100, (cut) => expect(cut(Number.MAX_VALUE)).toBe(0)],
  ])(
    'cuts a voice at %s times the echo in the share of %i runs that was measured, with an answer that has no gaps',
    (level, runs, check) => {
      const times = latencies(level, runs, 'run');
      check((withinMs) => share(times, withinMs));
    },
    1_800_000,
  );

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
