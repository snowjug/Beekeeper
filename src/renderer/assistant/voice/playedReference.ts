/**
 * What was played, handed to the ring that the judge of a voice over the answer reads, when the microphone is at it and not
 * before. The player tells a clip when it is scheduled, which is as soon as a sentence is made, and a sentence is played from a
 * time that can be many seconds ahead; the ring keeps only the three seconds that end where the newest sound that it was given
 * ends, so a clip that is given whole, early, leaves its own beginning out of the ring, and the microphone then hears the answer
 * against no reference for most of it, which is when a person is most likely to talk over it. Here a clip waits, and its pieces
 * (a second at the most) are given to the ring as the span that the microphone asks for reaches them: the ring is never more
 * than a piece ahead of the microphone, and the reference of every span is there.
 *
 * It knows no clock: time is what the clips and the spans that are asked for say, on the one axis (the clock of the page).
 */

import type { ReferenceTap } from './bargeMonitor';

/** The ring: it takes sound at the time it is played, and answers for a span of it. */
export interface PlayedSink extends ReferenceTap {
  push(samples: Float32Array, startMs: number, sampleRate: number): void;
}

/** The longest piece that the ring is given at once: a clip is cut at whole seconds of its own rate. */
const PIECE_MS = 1_000;
/** How much sound that was scheduled and is not yet handed over is kept: an answer is spoken for a minute at the most. */
const KEEP_MS = 120_000;

interface Clip {
  readonly samples: Float32Array;
  readonly rate: number;
  readonly startMs: number;
  /** The volume that it is played at. */
  readonly level: number;
  /** Where the next piece begins in `samples`. */
  next: number;
}

const durationMs = (clip: Clip): number => ((clip.samples.length - clip.next) / clip.rate) * 1000;

export class PlayedReference implements ReferenceTap {
  private clips: Clip[] = [];

  constructor(private readonly sink: PlayedSink) {}

  /** A clip that is scheduled to sound from `startMs`, at `level` of its own volume. What is not usable is nothing. */
  add(samples: Float32Array, sampleRate: number, startMs: number, level: number): void {
    const usable =
      samples.length > 0 &&
      Number.isFinite(sampleRate) &&
      sampleRate > 0 &&
      Number.isFinite(startMs) &&
      Number.isFinite(level);
    if (!usable) return;
    const clip: Clip = { samples, rate: sampleRate, startMs, level, next: 0 };
    const kept = this.clips.reduce((total, other) => total + durationMs(other), 0);
    // A clip that would hold more than the bound is not kept: no reference for it is no cut that it judges, and the answer goes on.
    if (kept + durationMs(clip) > KEEP_MS) return;
    this.clips.push(clip);
  }

  /** What was played in the span, once what the span reaches of what was scheduled is in the ring. */
  slice(fromMs: number, lengthMs: number): Float32Array | null {
    this.handOver(fromMs + lengthMs);
    return this.sink.slice(fromMs, lengthMs);
  }

  /** Forgets what was scheduled and never played, and what the ring holds. */
  clear(): void {
    this.clips = [];
    this.sink.clear();
  }

  /** The pieces that begin by `untilMs`, oldest first, each once. */
  private handOver(untilMs: number): void {
    for (const clip of this.clips) {
      const piece = Math.max(1, Math.round((clip.rate * PIECE_MS) / 1000));
      while (clip.next < clip.samples.length) {
        const startMs = clip.startMs + (clip.next / clip.rate) * 1000;
        if (startMs > untilMs) break;
        const part = clip.samples.subarray(clip.next, clip.next + piece);
        this.sink.push(
          clip.level === 1 ? part : part.map((sample) => sample * clip.level),
          startMs,
          clip.rate,
        );
        clip.next += piece;
      }
    }
    // What was handed over entirely is let go of: it takes no room of the bound, and gives none.
    this.clips = this.clips.filter((clip) => clip.next < clip.samples.length);
  }
}
