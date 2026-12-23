import { describe, expect, it, vi } from 'vitest';
import {
  BARGE_MONITOR_DEFAULTS,
  BargeMonitor,
  switchable,
  type BargeDetectorLike,
  type BargeVerdict,
  type ReferenceTap,
} from '@renderer/assistant/voice/bargeMonitor';
import { PlayedReference } from '@renderer/assistant/voice/playedReference';
import { BargeDetector, ReferenceRing } from '@renderer/lib/voice/barge';
import type { MicSession } from '@renderer/lib/voice/mic';
import { RATE, scenario } from '../../support/bargeFixtures';

const FRAME_MS = 100;
const DELAY_MS = 60;

const frame = (value: number): Float32Array => new Float32Array(1600).fill(value);

/** A detector that says what the test scripted, frame after frame, and records what it was given. */
function scripted(verdicts: readonly (BargeVerdict | Error)[]) {
  const given: Array<{ mic: Float32Array; reference: Float32Array | null }> = [];
  let index = 0;
  const arm = vi.fn<() => void>();
  const reset = vi.fn<() => void>();
  const detector: BargeDetectorLike = {
    arm,
    reset,
    push: (mic, reference) => {
      given.push({ mic, reference });
      const verdict = verdicts[Math.min(index, verdicts.length - 1)] ?? 'quiet';
      index += 1;
      if (verdict instanceof Error) throw verdict;
      return verdict;
    },
  };
  return { detector, arm, reset, given };
}

function setup(
  verdicts: readonly (BargeVerdict | Error)[],
  options: { keepFrames?: number; preRollFrames?: number } = {},
) {
  const { detector, arm, reset, given } = scripted(verdicts);
  const clock = { now: 10_000 };
  const slices: Array<{ from: number; length: number }> = [];
  const referenceFor = vi.fn((from: number, length: number): Float32Array | null => {
    slices.push({ from, length });
    return new Float32Array(1600).fill(0.5);
  });
  const clear = vi.fn<() => void>();
  const ring: ReferenceTap = { slice: referenceFor, clear };
  const onCut = vi.fn<(frames: Float32Array[]) => void>();
  const onLost = vi.fn<() => void>();
  const monitor = new BargeMonitor({
    detector,
    ring,
    now: () => clock.now,
    frameMs: FRAME_MS,
    assumedDelayMs: DELAY_MS,
    keepFrames: options.keepFrames ?? 6,
    preRollFrames: options.preRollFrames ?? 0,
    onCut,
    onLost,
  });
  /** One frame of the microphone arrives, a frame length after the one before it. */
  const feed = (value = 0.1): void => {
    clock.now += FRAME_MS;
    monitor.feed(frame(value));
  };
  return { monitor, detector, arm, reset, given, ring, clear, slices, clock, onCut, onLost, feed };
}

describe('the monitor of a voice over an answer', () => {
  it('arms the detector once, and gives it each frame of the microphone with what was played in the span of that frame', () => {
    const { arm, given, slices, feed } = setup(['quiet']);
    expect(arm).toHaveBeenCalledTimes(1);

    feed(0.1);
    feed(0.2);

    expect(given).toHaveLength(2);
    expect(given[0]?.mic[0]).toBeCloseTo(0.1);
    expect(given[1]?.mic[0]).toBeCloseTo(0.2);
    expect(given[0]?.reference?.[0]).toBeCloseTo(0.5);
    // The frame that arrived at 10,100 began at 10,000, and what was played that long ago is what it holds an echo of, the assumed delay earlier.
    expect(slices[0]).toEqual({ from: 10_000 - DELAY_MS, length: FRAME_MS });
    expect(slices[1]).toEqual({ from: 10_100 - DELAY_MS, length: FRAME_MS });
  });

  it('gives the detector no reference when nothing was played in the span of the frame', () => {
    const { monitor, ring, given, clock, arm } = setup(['quiet']);
    (ring.slice as ReturnType<typeof vi.fn>).mockReturnValueOnce(null);
    clock.now += FRAME_MS;
    monitor.feed(frame(0.1));
    expect(given[0]?.reference).toBeNull();
    expect(arm).toHaveBeenCalledTimes(1);
  });

  it('does nothing while it is quiet', () => {
    const { feed, onCut, onLost, clear } = setup(['quiet']);
    for (let count = 0; count < 20; count += 1) feed();
    expect(onCut).not.toHaveBeenCalled();
    expect(onLost).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
  });

  it('hands over the frames since the voice began, with the one that cut, once, and stops: the answer is cut, the played sound is forgotten, and no frame is read after it', () => {
    const { feed, onCut, clear, reset, given } = setup(['quiet', 'candidate', 'candidate', 'cut']);
    feed(0.01);
    feed(0.02);
    feed(0.03);
    feed(0.04);

    expect(onCut).toHaveBeenCalledTimes(1);
    const frames = onCut.mock.calls[0]?.[0] ?? [];
    // The frame before the voice began is not in it (it holds the echo of the answer); the two that looked like it, and the one that cut, are.
    expect(frames.map((one) => Math.round((one[0] ?? 0) * 100))).toEqual([2, 3, 4]);
    expect(clear).toHaveBeenCalledTimes(1);

    feed(0.05);
    expect(onCut).toHaveBeenCalledTimes(1);
    expect(given).toHaveLength(4);
    expect(reset).not.toHaveBeenCalled();
  });

  it('forgets the frames that looked like a voice when the next one is quiet: a click is no beginning of what the user says', () => {
    const { feed, onCut } = setup(['candidate', 'quiet', 'candidate', 'cut']);
    feed(0.01);
    feed(0.02);
    feed(0.03);
    feed(0.04);
    expect((onCut.mock.calls[0]?.[0] ?? []).map((one) => Math.round((one[0] ?? 0) * 100))).toEqual([
      3, 4,
    ]);
  });

  it('keeps no more frames than it was told to, the newest of them', () => {
    const { feed, onCut } = setup(['candidate', 'candidate', 'candidate', 'candidate', 'cut'], {
      keepFrames: 3,
    });
    for (const value of [0.01, 0.02, 0.03, 0.04, 0.05]) feed(value);
    expect((onCut.mock.calls[0]?.[0] ?? []).map((one) => Math.round((one[0] ?? 0) * 100))).toEqual([
      3, 4, 5,
    ]);
  });

  it('hands over the quiet frames that came just before the voice, as many as it was told to, with the frames that looked like one: a voice begins before the detector is sure of it', () => {
    const { feed, onCut } = setup(['quiet', 'quiet', 'quiet', 'candidate', 'candidate', 'cut'], {
      preRollFrames: 2,
    });
    for (const value of [0.01, 0.02, 0.03, 0.04, 0.05, 0.06]) feed(value);
    // The first quiet frame is too far before the voice: only the two next to it go with it.
    expect((onCut.mock.calls[0]?.[0] ?? []).map((one) => Math.round((one[0] ?? 0) * 100))).toEqual([
      2, 3, 4, 5, 6,
    ]);
  });

  it('hands over what is before the voice only as far as it was heard: a voice that comes first has no pre-roll to hand over', () => {
    const { feed, onCut } = setup(['quiet', 'candidate', 'cut'], { preRollFrames: 3 });
    for (const value of [0.01, 0.02, 0.03]) feed(value);
    expect((onCut.mock.calls[0]?.[0] ?? []).map((one) => Math.round((one[0] ?? 0) * 100))).toEqual([
      1, 2, 3,
    ]);
  });

  it('counts the frames before the voice in what it keeps in all, and drops the oldest of them first', () => {
    const { feed, onCut } = setup(['quiet', 'quiet', 'quiet', 'candidate', 'candidate', 'cut'], {
      preRollFrames: 3,
      keepFrames: 4,
    });
    for (const value of [0.01, 0.02, 0.03, 0.04, 0.05, 0.06]) feed(value);
    expect((onCut.mock.calls[0]?.[0] ?? []).map((one) => Math.round((one[0] ?? 0) * 100))).toEqual([
      3, 4, 5, 6,
    ]);
  });

  it('takes the frames before a voice from the quiet that came after a noise that was no voice, and not from the noise or from before it', () => {
    const { feed, onCut } = setup(['quiet', 'candidate', 'quiet', 'candidate', 'cut'], {
      preRollFrames: 3,
    });
    for (const value of [0.01, 0.02, 0.03, 0.04, 0.05]) feed(value);
    expect((onCut.mock.calls[0]?.[0] ?? []).map((one) => Math.round((one[0] ?? 0) * 100))).toEqual([
      3, 4, 5,
    ]);
  });

  it('hands over copies of the frames before the voice too: the microphone reuses what it gave', () => {
    const { monitor, onCut, clock } = setup(['quiet', 'candidate', 'cut'], { preRollFrames: 2 });
    const mine = frame(0.01);
    clock.now += FRAME_MS;
    monitor.feed(mine);
    clock.now += FRAME_MS;
    monitor.feed(frame(0.02));
    mine.fill(9);
    clock.now += FRAME_MS;
    monitor.feed(frame(0.03));
    expect(onCut.mock.calls[0]?.[0][0]?.[0]).toBeCloseTo(0.01);
  });

  it('hands over copies: the frame that the microphone gave is its own to reuse', () => {
    const { monitor, onCut, clock } = setup(['candidate', 'cut']);
    const mine = frame(0.02);
    clock.now += FRAME_MS;
    monitor.feed(mine);
    clock.now += FRAME_MS;
    monitor.feed(frame(0.03));
    mine.fill(9);
    expect(onCut.mock.calls[0]?.[0][0]?.[0]).toBeCloseTo(0.02);
  });

  it.each([['the detector fails', ['quiet', new Error('broken')] as const]])(
    'gives the answer back to the loop when %s: it says that it can no longer hear a voice over it, once, and stops',
    (_what, verdicts) => {
      const { feed, onCut, onLost, given } = setup(verdicts);
      feed();
      feed();
      feed();
      expect(onLost).toHaveBeenCalledTimes(1);
      expect(onCut).not.toHaveBeenCalled();
      expect(given).toHaveLength(2);
    },
  );

  it('gives the answer back to the loop when what was played cannot be asked for', () => {
    const { monitor, ring, onLost, onCut, clock } = setup(['cut']);
    (ring.slice as ReturnType<typeof vi.fn>).mockImplementation(() => {
      throw new Error('no ring');
    });
    clock.now += FRAME_MS;
    monitor.feed(frame(0.1));
    expect(onLost).toHaveBeenCalledTimes(1);
    expect(onCut).not.toHaveBeenCalled();
  });

  it('cuts all the same when what was played cannot be forgotten', () => {
    const { monitor, clear, onCut, onLost, clock } = setup(['cut']);
    clear.mockImplementation(() => {
      throw new Error('no ring');
    });
    clock.now += FRAME_MS;
    monitor.feed(frame(0.1));
    expect(onCut).toHaveBeenCalledTimes(1);
    expect(onLost).not.toHaveBeenCalled();
  });

  it('hands a frame of another length, or one that holds NaN, to the detector as it is, which judges it as silence, and does not fail', () => {
    const { monitor, given, clock, onLost } = setup(['quiet']);
    clock.now += FRAME_MS;
    monitor.feed(new Float32Array(0));
    monitor.feed(new Float32Array(1600).fill(Number.NaN));
    // What a frame holds is the detector's to judge, and nothing here throws on it.
    expect(given).toHaveLength(2);
    expect(onLost).not.toHaveBeenCalled();
  });
});

describe('the monitor of a voice over an answer, while the application plays a sound of its own', () => {
  it('does not judge the frames that arrive before the end of the hold, asks the ring for none of them, and arms the detector again once, before the first frame after it', () => {
    const { monitor, arm, given, slices, feed, clock } = setup(['quiet']);
    const judgedWhenArmed: number[] = [];
    arm.mockImplementation(() => {
      judgedWhenArmed.push(given.length);
    });
    feed();
    // The frames that arrive at 10,200 and 10,300 are held, and the one that arrives at 10,400 is not.
    monitor.holdUntil(10_400);
    feed();
    feed();
    expect(clock.now).toBe(10_300);
    expect(given).toHaveLength(1);
    expect(slices).toHaveLength(1);
    // Armed when it was made, and not again while the frames are let go.
    expect(arm).toHaveBeenCalledTimes(1);

    feed();
    feed();
    feed();

    expect(given).toHaveLength(4);
    expect(slices).toHaveLength(4);
    // Armed after the one frame that was judged before the hold and before the next one: what the detector was given before the hold is
    // no neighbour of what comes after it, and it is not armed again for the frames that follow.
    expect(judgedWhenArmed).toEqual([1]);
  });

  it('hands the recognizer no frame from before the hold as the quiet that came just before a voice', () => {
    const { monitor, feed, onCut, clock } = setup(['quiet', 'quiet', 'cut'], { preRollFrames: 3 });
    feed(0.01);
    feed(0.02);
    monitor.holdUntil(clock.now + 300);
    feed(0.03);
    feed(0.04);

    feed(0.05);

    expect((onCut.mock.calls[0]?.[0] ?? []).map((one) => Math.round((one[0] ?? 0) * 100))).toEqual([
      5,
    ]);
  });

  it('does not carry a voice that looked like one over the hold: the frames that were kept for it are not handed over with the cut that comes after', () => {
    const { monitor, feed, onCut, clock } = setup(['quiet', 'candidate', 'cut'], {
      preRollFrames: 3,
    });
    feed(0.01);
    feed(0.02);
    monitor.holdUntil(clock.now + 300);
    feed(0.03);
    feed(0.04);

    feed(0.05);

    expect((onCut.mock.calls[0]?.[0] ?? []).map((one) => Math.round((one[0] ?? 0) * 100))).toEqual([
      5,
    ]);
  });

  it('costs nothing when the hold is over before the next frame arrives: nothing is let go and the detector is not armed again', () => {
    const { monitor, arm, given, feed, clock } = setup(['quiet']);
    feed();
    monitor.holdUntil(clock.now + 50);
    feed();
    feed();
    expect(given).toHaveLength(3);
    expect(arm).toHaveBeenCalledTimes(1);
  });

  it('keeps the longest of the holds, and takes a time that is not a number for no hold', () => {
    const { monitor, given, feed, clock } = setup(['quiet']);
    monitor.holdUntil(clock.now + 450);
    monitor.holdUntil(clock.now + 100);
    monitor.holdUntil(Number.NaN);
    monitor.holdUntil(Number.POSITIVE_INFINITY);
    for (let count = 0; count < 3; count += 1) feed();
    expect(given).toHaveLength(0);
    feed();
    feed();
    expect(given).toHaveLength(1);
  });

  it('changes nothing once the answer was cut', () => {
    const { monitor, arm, given, feed, onCut, clock } = setup(['cut']);
    feed();
    expect(onCut).toHaveBeenCalledTimes(1);

    monitor.holdUntil(clock.now + 10_000);
    feed();
    feed();

    expect(given).toHaveLength(1);
    expect(arm).toHaveBeenCalledTimes(1);
    expect(onCut).toHaveBeenCalledTimes(1);
  });

  it('gives the answer back to the loop when the detector cannot be armed again after the hold', () => {
    const { monitor, arm, given, feed, onLost, onCut, clock } = setup(['quiet']);
    feed();
    monitor.holdUntil(clock.now + 150);
    arm.mockImplementationOnce(() => {
      throw new Error('broken');
    });

    feed();
    feed();
    feed();

    expect(onLost).toHaveBeenCalledTimes(1);
    expect(onCut).not.toHaveBeenCalled();
    expect(given).toHaveLength(1);
  });
});

describe('a frame that waited for a busy page', () => {
  it('is judged against what was played when it was heard, and held back when a sound of the page was in the room then', () => {
    const { monitor, slices, given, clock } = setup(['quiet']);
    monitor.feed(frame(0.1), 300);
    expect(slices).toEqual([{ from: clock.now - 300 - FRAME_MS - DELAY_MS, length: FRAME_MS }]);
    monitor.holdUntil(clock.now - 100);
    monitor.feed(frame(0.1), 200);
    expect(given).toHaveLength(1);
    monitor.feed(frame(0.1));
    expect(given).toHaveLength(2);
  });

  // c-adv 144719 F3: an echo that is delivered late is no voice.
  it('does not take the echo of the answer for a voice after the page stood still for most of a second', () => {
    const cutsAfter = (stallMs: number): number[] => {
      const sound = scenario(7, { seconds: 6, phrasing: 'run', gain: 0.5, delayMs: 80 });
      const played = new PlayedReference(new ReferenceRing());
      played.add(sound.reference, RATE, 0, 1);
      let now = 0;
      let index = 0;
      const cuts: number[] = [];
      const monitor = new BargeMonitor({
        ...BARGE_MONITOR_DEFAULTS,
        detector: new BargeDetector(),
        ring: played,
        now: () => now,
        onCut: () => cuts.push(index),
        onLost: () => {
          throw new Error('the monitor gave up');
        },
      });
      for (index = 0; index < sound.mic.length / 1600; index += 1) {
        const heard = (index + 1) * FRAME_MS;
        now = heard >= 2100 && heard <= 2100 + stallMs ? 2100 + stallMs : heard;
        monitor.feed(sound.mic.subarray(index * 1600, (index + 1) * 1600), now - heard);
      }
      return cuts;
    };
    expect(cutsAfter(0)).toEqual([]);
    expect(cutsAfter(800)).toEqual([]);
  });
});

describe('a microphone that has one place for what it hears', () => {
  /** A microphone like the real one: it keeps every listener that it is given, and has no way to forget one. */
  function keepingMic() {
    const listeners: Array<(samples: Float32Array, sampleRate: number, ageMs?: number) => void> =
      [];
    const stop = vi.fn<() => void>();
    const mic: MicSession = {
      sampleRate: 16_000,
      readLevel: () => 0.25,
      onSamples: (listener) => {
        listeners.push(listener);
      },
      stop,
    };
    const hear = (samples: Float32Array, ageMs?: number): void => {
      for (const listener of listeners) listener(samples, 16_000, ageMs);
    };
    return { mic, listeners, hear, stop };
  }

  it('is given to the microphone as one listener, and what is heard goes to the place that was set last, and to no other', () => {
    const { mic, listeners, hear } = keepingMic();
    const routed = switchable(mic);
    const judge = vi.fn();
    const capture = vi.fn();

    routed.onSamples(judge);
    hear(frame(0.1));
    routed.onSamples(capture);
    hear(frame(0.2), 250);

    expect(listeners).toHaveLength(1);
    expect(judge).toHaveBeenCalledTimes(1);
    expect(capture).toHaveBeenCalledTimes(1);
    expect(capture.mock.calls[0]?.[0]).toEqual(frame(0.2));
    expect(capture.mock.calls[0]?.[1]).toBe(16_000);
    // How long ago it was heard goes on with it.
    expect(capture.mock.calls[0]?.[2]).toBe(250);
  });

  it('hears nothing for nobody before a place is set, and tells the rate, the level and the stop of the microphone as they are', () => {
    const { mic, hear, stop } = keepingMic();
    const routed = switchable(mic);

    expect(() => hear(frame(0.1))).not.toThrow();
    expect(routed.sampleRate).toBe(16_000);
    expect(routed.readLevel()).toBe(0.25);
    routed.stop();
    expect(stop).toHaveBeenCalledTimes(1);
  });
});
