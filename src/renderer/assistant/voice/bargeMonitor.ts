/**
 * Listens for a voice over the answer that is being said, with no recognizer: each frame of the microphone is handed to a
 * detector together with what was played in the span of that frame (the sound that the microphone hears back of the answer
 * is told from a voice by it), and when the detector says that a voice is over the answer, the frames since the voice began
 * are handed over, once, and the monitor is done. It knows nothing of the audio itself, of a clock but the one it is given,
 * or of what the loop does with the cut: it is the join between the microphone, the played sound and the detector.
 *
 * What was played before the voice began is not handed over: it holds the echo of the answer, and what the recognizer is
 * given starts where the voice looked like one.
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
  /** How many frames at the most are kept from the first that looked like a voice. */
  keepFrames: number;
  /** A voice is over the answer: the frames since it began, oldest first, ending with the one that cut. */
  onCut: (frames: Float32Array[]) => void;
  /** It can no longer tell (the detector or the played sound failed): the answer goes on, and the monitor is done. */
  onLost: () => void;
}

export class BargeMonitor {
  private kept: Float32Array[] = [];
  private over = false;

  constructor(private readonly options: BargeMonitorOptions) {
    options.detector.arm();
  }

  /** One frame of the microphone, as it arrives. */
  feed(samples: Float32Array): void {
    if (this.over) return;
    const { detector, ring, now, frameMs, assumedDelayMs, keepFrames } = this.options;
    let verdict: BargeVerdict;
    try {
      // The frame arrived when it was complete: it began a frame ago, and what it holds of the answer was played earlier still.
      const reference = ring.slice(now() - frameMs - assumedDelayMs, frameMs);
      verdict = detector.push(samples, reference);
    } catch {
      this.finish();
      this.options.onLost();
      return;
    }
    if (verdict === 'quiet') {
      this.kept = [];
      return;
    }
    // The frame is the microphone's to reuse: what is kept is a copy.
    this.kept.push(samples.slice());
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
  }
}

/**
 * A microphone that has one place for what it hears, which whoever has it now sets: the monitor of a voice over an answer first,
 * then the capture that takes the microphone over when that voice cuts the answer. The microphone is given one listener, once: it
 * keeps every listener that it is given until it is let go of, and cannot be told to forget one.
 */
export function switchable(mic: MicSession): MicSession {
  let current: ((samples: Float32Array, sampleRate: number) => void) | null = null;
  mic.onSamples((samples, sampleRate) => current?.(samples, sampleRate));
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
