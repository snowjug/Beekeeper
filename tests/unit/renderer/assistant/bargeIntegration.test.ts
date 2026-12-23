/**
 * The pieces of talking over an answer that the tests of each of them put fakes in place of, together: the ring of what was
 * played and the detector (made as the page makes them: `createBargeSupport`), what the player tells the ring
 * (`PlayedReference`) and the monitor that joins them to the microphone. The
 * signals are made up (tests/unit/support/bargeFixtures.ts: an answer, its echo in a room, noise, a voice over it), so what they
 * show is that the pieces fit and in what order, and how much of a voice is handed over, and not how a real room sounds.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  BARGE_MONITOR_DEFAULTS,
  BargeMonitor,
  OWN_SOUND_TAIL_MS,
  type ReferenceTap,
} from '@renderer/assistant/voice/bargeMonitor';
import { createBargeSupport } from '@renderer/assistant/voice/bargeSupport';
import { earconLength } from '@renderer/assistant/voice/earcons';
import { PlayedReference } from '@renderer/assistant/voice/playedReference';
import { framesOf, mixed, scenario, type ScenarioOptions } from '../../support/bargeFixtures';
import { earconSignal } from './earconSignal';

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

/** A sound that the application plays over the answer, and that is not in what was played: when it begins, and how long it sounds. */
interface OwnSound {
  atMs: number;
  lengthMs: number;
}

/**
 * One answer, listened over frame by frame: what was played, and what the microphone heard. `told` says how the player tells the ring
 * what it plays: the whole answer at once, as it does when a sentence is long (the clip is scheduled as soon as it is made), or
 * sentence by sentence. `ownSound` is what the page tells the monitor when it plays a sound of its own, at the time that it plays it.
 */
function listenTo(
  scn: { reference: Float32Array; mic: Float32Array },
  told: 'at once' | 'by sentences' = 'at once',
  ownSound?: OwnSound,
): Run {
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
  let announced = false;
  const frames = framesOf(scn.mic, FRAME);
  for (let index = 0; index < frames.length && cut === null && !lost; index += 1) {
    // A frame arrives when it is complete.
    nowMs = (index + 1) * BARGE_MONITOR_DEFAULTS.frameMs;
    // The sound is told of when it begins: before the first frame that holds any of it.
    if (ownSound !== undefined && !announced && nowMs > ownSound.atMs) {
      announced = true;
      monitor.holdUntil(ownSound.atMs + ownSound.lengthMs + OWN_SOUND_TAIL_MS);
    }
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

function listen(
  seed: number,
  options: ScenarioOptions,
  told: 'at once' | 'by sentences' = 'at once',
): Run {
  return listenTo(scenario(seed, options), told);
}

const SEEDS = Array.from({ length: 12 }, (_, index) => index + 1);
const over = (level: number): ScenarioOptions => ({
  seconds: 8,
  phrasing: 'run',
  near: { level, atMs: ONSET_MS, seconds: 3 },
});

// The runs below are arithmetic on seconds of audio: they take seconds each, and several times that under coverage on a
// busy machine. Their times are those of the audio, so a longer limit loses nothing.
vi.setConfig({ testTimeout: 120_000 });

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

// c-adv 170334 F3: the chime of a timer is played by the page, and is not in what the player says it plays. Over a quiet answer it is
// louder than the echo of the answer, and the detector takes it for a voice.
describe('talking over an answer, while the application plays a chime of its own, with the real ring, monitor and detector', () => {
  const CHIME_AT_MS = 3_060;
  const CHIME: OwnSound = { atMs: CHIME_AT_MS, lengthMs: earconLength('chime') * 1000 };
  const CHIME_LEVEL = 0.4;

  /** An answer at `gain` of its volume, as the microphone hears it, and the chime of a timer in the room from 3.06 s into it. */
  function chimeOver(seed: number, gain: number, options: ScenarioOptions = {}) {
    const answer = scenario(seed, {
      seconds: 8,
      phrasing: 'run',
      delayMs: 60,
      gain: 0.4,
      room: { taps: 1 },
      ...options,
    });
    const echo = answer.mic.map((sample) => sample * gain);
    const chime = earconSignal('chime').map((sample) => sample * CHIME_LEVEL);
    return {
      reference: answer.reference.map((sample) => sample * gain),
      echo,
      heard: mixed(echo.length, { signal: echo }, { signal: chime, at: Math.round(3.06 * RATE) }),
    };
  }

  it.each([0.1, 0.2])(
    'would cut the answer at %s of its volume on the chime if the monitor were not told of it: this is what the hold is for',
    (gain) => {
      const { reference, echo, heard } = chimeOver(1, gain);

      expect(listenTo({ reference, mic: echo }).cutAtMs).toBeNull();
      const run = listenTo({ reference, mic: heard });
      expect(run.lost).toBe(false);
      expect(run.cutAtMs).toBeGreaterThan(CHIME_AT_MS);
      expect(run.cutAtMs).toBeLessThanOrEqual(CHIME_AT_MS + 1_000);
    },
  );

  it.each([0.1, 0.2, 0.4, 1])(
    'does not cut the answer at %s of its volume when the monitor is told of the chime: it holds the judge until the chime and what the room keeps of it are over',
    (gain) => {
      const { reference, echo, heard } = chimeOver(1, gain);

      expect(listenTo({ reference, mic: echo }).cutAtMs).toBeNull();
      const run = listenTo({ reference, mic: heard }, 'at once', CHIME);

      expect(run.lost).toBe(false);
      expect(run.cutAtMs).toBeNull();
    },
  );

  it('does not cut when the chime is heard late and with a tail of reflections, up to the end of the tail that the hold has', () => {
    const { reference, echo } = chimeOver(2, 0.1);
    const chime = earconSignal('chime');
    const late = Math.round((0.25 + 3.06) * RATE);
    const heard = mixed(
      echo.length,
      { signal: echo },
      { signal: chime.map((sample) => sample * CHIME_LEVEL), at: late },
      {
        signal: chime.map((sample) => sample * CHIME_LEVEL * 0.5),
        at: late + Math.round(0.2 * RATE),
      },
    );

    expect(listenTo({ reference, mic: heard }, 'at once', CHIME).cutAtMs).toBeNull();
  });

  it.each([1, 2, 3, 4])(
    'still cuts the answer for a voice that begins after the hold, as soon as it would have without the chime (seed %s)',
    (seed) => {
      const voice: ScenarioOptions = { seconds: 12, near: { level: 2, atMs: 7_200, seconds: 3 } };
      const { reference, echo, heard } = chimeOver(seed, 0.2, voice);

      const plain = listenTo({ reference, mic: echo });
      const run = listenTo({ reference, mic: heard }, 'at once', CHIME);

      expect(plain.cutAtMs).not.toBeNull();
      expect(run.cutAtMs).not.toBeNull();
      expect(run.cutAtMs as number).toBeGreaterThan(7_200);
      expect(run.cutAtMs as number).toBeLessThanOrEqual((plain.cutAtMs as number) + 200);
    },
  );
});
