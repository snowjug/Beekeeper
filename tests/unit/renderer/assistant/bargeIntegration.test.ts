/**
 * The pieces of talking over an answer that the tests of each of them put fakes in place of, together: the ring of what was
 * played and the detector (made as the page makes them: `createBargeSupport`), what the player tells the ring
 * (`PlayedReference`) and the monitor that joins them to the microphone. The
 * signals are made up (tests/unit/support/bargeFixtures.ts: an answer, its echo in a room, noise, a voice over it), so what they
 * show is that the pieces fit and in what order, and how much of a voice is handed over, and not how a real room sounds.
 */
import { describe, expect, it } from 'vitest';
import {
  BARGE_MONITOR_DEFAULTS,
  BargeMonitor,
  type ReferenceTap,
} from '@renderer/assistant/voice/bargeMonitor';
import { createBargeSupport } from '@renderer/assistant/voice/bargeSupport';
import { PlayedReference } from '@renderer/assistant/voice/playedReference';
import { framesOf, scenario, type ScenarioOptions } from '../../support/bargeFixtures';

const RATE = 16_000;
const FRAME = (RATE * BARGE_MONITOR_DEFAULTS.frameMs) / 1000;
const ONSET_MS = 3_000;

interface Run {
  /** When the answer was cut, in ms from its start; null when it never was. */
  cutAtMs: number | null;
  /** Where the first frame that was handed over began, in ms from the start of the answer. */
  handedFromMs: number | null;
  handedFrames: number;
  lost: boolean;
}

/**
 * One answer, listened over frame by frame. `told` says how the player tells the ring what it plays: the whole answer at
 * once, as it does when a sentence is long (the clip is scheduled as soon as it is made), or sentence by sentence.
 */
function listen(
  seed: number,
  options: ScenarioOptions,
  told: 'at once' | 'by sentences' = 'at once',
): Run {
  const scn = scenario(seed, options);
  const support = createBargeSupport();
  const played = new PlayedReference(support.ring);
  if (told === 'at once') {
    played.add(scn.reference, RATE, 0, 1);
  } else {
    // Three sentences, each scheduled where the one before it ends.
    const third = Math.floor(scn.reference.length / 3);
    for (let sentence = 0; sentence < 3; sentence += 1) {
      const from = sentence * third;
      const to = sentence === 2 ? scn.reference.length : from + third;
      played.add(scn.reference.slice(from, to), RATE, (from / RATE) * 1000, 1);
    }
  }
  let nowMs = 0;
  let cut: Float32Array[] | null = null;
  let cutAtMs: number | null = null;
  let lost = false;
  const tap: ReferenceTap = played;
  const monitor = new BargeMonitor({
    ...BARGE_MONITOR_DEFAULTS,
    detector: support.createDetector(),
    ring: tap,
    now: () => nowMs,
    onCut: (frames) => {
      cut = frames;
      cutAtMs = nowMs;
    },
    onLost: () => {
      lost = true;
    },
  });
  const frames = framesOf(scn.mic, FRAME);
  for (let index = 0; index < frames.length && cut === null && !lost; index += 1) {
    // A frame arrives when it is complete.
    nowMs = (index + 1) * BARGE_MONITOR_DEFAULTS.frameMs;
    monitor.feed(frames[index] as Float32Array);
  }
  const handed: Float32Array[] = cut ?? [];
  return {
    cutAtMs,
    handedFrames: handed.length,
    handedFromMs:
      cutAtMs === null ? null : cutAtMs - handed.length * BARGE_MONITOR_DEFAULTS.frameMs,
    lost,
  };
}

const SEEDS = Array.from({ length: 12 }, (_, index) => index + 1);
const over = (level: number): ScenarioOptions => ({
  seconds: 8,
  phrasing: 'run',
  near: { level, atMs: ONSET_MS, seconds: 3 },
});

describe('talking over an answer, with the real ring, monitor and detector', () => {
  it.each([2, 1])(
    'cuts an answer that a voice at %s times the echo is over, whole answer told at once, within about a second of the voice',
    (level) => {
      const runs = SEEDS.map((seed) => listen(seed, over(level)));
      expect(runs.filter((run) => run.lost)).toEqual([]);
      // Made up voices, twelve seeds: every one is cut, the slowest a little over a second after it began.
      const late = runs.map((run) => (run.cutAtMs === null ? Infinity : run.cutAtMs - ONSET_MS));
      expect(Math.max(...late)).toBeLessThanOrEqual(1_200);
      expect(Math.min(...late)).toBeGreaterThanOrEqual(300);
    },
  );

  it('does not cut on the echo of the answer alone: the same answers, told at once, with nobody talking', () => {
    const runs = SEEDS.map((seed) => listen(seed, { seconds: 10 }));
    expect(runs.filter((run) => run.cutAtMs !== null || run.lost)).toEqual([]);
  });

  it('cuts as well when the answer is told sentence by sentence', () => {
    const runs = SEEDS.map((seed) => listen(seed, over(2), 'by sentences'));
    expect(runs.every((run) => run.cutAtMs !== null && run.cutAtMs - ONSET_MS <= 1_200)).toBe(true);
  });

  it('hands the recognizer the start of the voice: the first frame begins within 200 ms of it, though the detector needed a moment to be sure', () => {
    for (const level of [2, 1]) {
      for (const run of SEEDS.map((seed) => listen(seed, over(level)))) {
        expect(run.handedFromMs).not.toBeNull();
        expect((run.handedFromMs as number) - ONSET_MS).toBeLessThanOrEqual(200);
      }
    }
  });

  it('hands over no more than it keeps, and only a little of what came before the voice', () => {
    for (const run of SEEDS.map((seed) => listen(seed, over(2)))) {
      expect(run.handedFrames).toBeLessThanOrEqual(BARGE_MONITOR_DEFAULTS.keepFrames);
      // Before the voice there is only the echo: what is handed over of it is the few frames of the pre-roll.
      expect(ONSET_MS - (run.handedFromMs as number)).toBeLessThanOrEqual(
        BARGE_MONITOR_DEFAULTS.preRollFrames * BARGE_MONITOR_DEFAULTS.frameMs,
      );
    }
  });
});
