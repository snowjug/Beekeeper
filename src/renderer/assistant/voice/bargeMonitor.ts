/**
 * Listens for a voice over the answer that is being said, with no recognizer: each frame of the microphone is handed to a
 * detector together with what was played in the span of that frame (the sound that the microphone hears back of the answer
 * is told from a voice by it), and when the detector says that a voice is over the answer, the frames since the voice began
 * are handed over, once, and the monitor is done. It knows nothing of the audio itself, of a clock but the one it is given,
 * or of what the loop does with the cut: it is the join between the microphone, the played sound and the detector.
 *
 * What the recognizer is given starts a little before the voice looked like one: the detector needs a moment of a voice to be
 * sure (the frames that it says nothing of come first, and a weak voice needs longer), so the voice began before it was told,
 * and a few frames before the first that looked like a voice go with it. What is kept is what the microphone heard, in memory,
 * never more than `keepFrames` frames, and none of it is read or sent unless a voice cuts the answer.
 */

import type { MicSession } from '@renderer/lib/voice/mic';

export type BargeVerdict = 'quiet' | 'candidate' | 'cut';

/** What the monitor needs of the detector (the one of `lib/voice/barge.ts`): armed once, and a verdict for each frame. */
export interface BargeDetectorLike {
  arm(): void;
  push(mic: Float32Array, reference: Float32Array | null): BargeVerdict;
  reset(): void;
}

/** What the monitor needs of what was played: a span of it, or null when nothing was played in it. */
export interface ReferenceTap {
  slice(fromMs: number, lengthMs: number): Float32Array | null;
  clear(): void;
}

export interface BargeMonitorOptions {
  detector: BargeDetectorLike;
  ring: ReferenceTap;
  /** Milliseconds, as the played sound is timed. */
  now: () => number;
  /** The length of one frame of the microphone. */
  frameMs: number;
  /** How long after it was played a sound is assumed to reach the microphone (the detector searches around it). */
  assumedDelayMs: number;
  /** How many frames at the most are kept in all: the ones before the first that looked like a voice, and those from it to the cut. */
  keepFrames: number;
  /** How many frames before the first that looked like a voice are handed over with it (what came just before it, if it was quiet). */
  preRollFrames: number;
  /** A voice is over the answer: the frames since it began, oldest first, ending with the one that cut. */
  onCut: (frames: Float32Array[]) => void;
  /** It can no longer tell (the detector or the played sound failed): the answer goes on, and the monitor is done. */
  onLost: () => void;
}

/**
 * What the monitor of the page is made with. Frames of 100 ms (what the capture worklet gives). The reference of each frame is
 * what was played in the span of the frame itself: the detector looks for the echo 0 to 250 ms behind it, and a delay that is
 * assumed longer than the true one cannot be made up for, so none is assumed. Twelve frames (1.2 s) are kept at the most, three
 * of them from before the first that looked like a voice: the detector wants a moment of a voice to be sure, and a weak voice
 * needs longer, so the voice began before it was told.
 */
export const BARGE_MONITOR_DEFAULTS = {
  frameMs: 100,
  assumedDelayMs: 0,
  keepFrames: 12,
  preRollFrames: 3,
} as const;

/**
 * How long after a sound of the application's own ends (a chime, an earcon: it is not in what was played, so the detector cannot
 * explain it) the microphone can still hold it: the loudspeaker and the room delay it and carry it on. A frame of 100 ms that began
 * before the end is the most of it, the detector looks for an echo up to 250 ms behind the sound, and the rest is the ring of the room.
 */
export const OWN_SOUND_TAIL_MS = 600;

export class BargeMonitor {
  /** From the first frame that looked like a voice (with the ones before it) to the one that cut. */
  private kept: Float32Array[] = [];
  /** The last frames that said nothing of a voice: what comes before the next that does. */
  private recent: Float32Array[] = [];
  private over = false;
  /** Frames that arrive before this time are not judged: a sound of the application's own is in the room (see `holdUntil`). */
  private heldUntil = Number.NEGATIVE_INFINITY;
  /** Frames were let go because of a hold: the detector is armed again before the next one that is judged. */
  private resuming = false;

  constructor(private readonly options: BargeMonitorOptions) {
    options.detector.arm();
  }

  /**
   * A sound of the application's own is, or is about to be, in the room (an earcon: it is not in what was played, and the detector
   * would take it for a voice): the frames that arrive before `untilMs` (the end of the sound and what the room holds of it after, see
   * `OWN_SOUND_TAIL_MS`) are not judged, nothing of them is kept, and the detector, which has not seen the time in between, is armed
   * again before the next frame (it keeps what it learnt of the room, and warms up for half a second). Holds do not shorten each
   * other. A time that is not a number is no hold.
   */
  holdUntil(untilMs: number): void {
    if (this.over || !Number.isFinite(untilMs)) return;
    this.heldUntil = Math.max(this.heldUntil, untilMs);
  }

  /** One frame of the microphone, as it arrives, heard `ageMs` before. */
  feed(samples: Float32Array, ageMs = 0): void {
    if (this.over) return;
    const { detector, ring, now, frameMs, assumedDelayMs, keepFrames, preRollFrames } =
      this.options;
    let verdict: BargeVerdict;
    try {
      // When the frame was complete: a frame that waited for a busy page was heard earlier than it arrives.
      const heardAt = now() - ageMs;
      if (heardAt < this.heldUntil) {
        // What the frame holds is nobody's voice, and what was kept before it is not the start of what comes after it: a cut would
        // hand the recognizer the sound of the application's own.
        this.kept = [];
        this.recent = [];
        this.resuming = true;
        return;
      }
      if (this.resuming) {
        this.resuming = false;
        detector.arm();
      }
      // The frame began a frame before it was complete, and what it holds of the answer was played earlier still.
      const reference = ring.slice(heardAt - frameMs - assumedDelayMs, frameMs);
      verdict = detector.push(samples, reference);
    } catch {
      this.finish();
      this.options.onLost();
      return;
    }
    // The frame is the microphone's to reuse: what is kept is a copy.
    const copy = samples.slice();
    if (verdict === 'quiet') {
      // A noise that was no voice is forgotten, and what comes just before the next candidate is what is kept of the quiet.
      this.kept = [];
      this.recent.push(copy);
      if (this.recent.length > preRollFrames) this.recent.shift();
      return;
    }
    if (this.kept.length === 0) {
      this.kept = this.recent;
      this.recent = [];
    }
    this.kept.push(copy);
    if (this.kept.length > keepFrames) this.kept.shift();
    if (verdict === 'candidate') return;
    const frames = this.kept;
    this.finish();
    try {
      ring.clear();
    } catch {
      // What was played is forgotten for the next answer anyway: the cut is not held up by it.
    }
    this.options.onCut(frames);
  }

  private finish(): void {
    this.over = true;
    this.kept = [];
    this.recent = [];
  }
}

/**
 * A microphone that has one place for what it hears, which whoever has it now sets: the monitor of a voice over an answer first,
 * then the capture that takes the microphone over when that voice cuts the answer. The microphone is given one listener, once: it
 * keeps every listener that it is given until it is let go of, and cannot be told to forget one.
 */
export function switchable(mic: MicSession): MicSession {
  let current: ((samples: Float32Array, sampleRate: number, ageMs?: number) => void) | null = null;
  mic.onSamples((samples, sampleRate, ageMs) => current?.(samples, sampleRate, ageMs));
  return {
    get sampleRate() {
      return mic.sampleRate;
    },
    readLevel: () => mic.readLevel(),
    onSamples(listener) {
      current = listener;
    },
    stop: () => mic.stop(),
  };
}
