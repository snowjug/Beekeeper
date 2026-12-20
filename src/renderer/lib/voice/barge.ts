/**
 * Barge-in, the part that remembers what was played: a bounded ring of the audio that Beekeeper's own voice put out,
 * kept on the time axis of the microphone, so that whoever listens to the microphone can tell the echo of the answer
 * from a person who talks over it. Pure TypeScript: no DOM, no AudioContext, no timers and no clock; time only comes in
 * as arguments, so that every test is the same every time.
 *
 * What it holds is the reference as it was PLAYED (after the volume and the fades), at the rate of the microphone
 * frames, and nothing else: no text, no recognized words, and not more than three seconds, which is longer than any
 * echo lasts. A cut or a stop clears it, so that what was said before one is never taken for the echo of what comes after.
 */

/** The rate of the microphone frames that the worklet delivers (see capture.worklet.js). */
const CAPTURE_RATE = 16_000;
/** The reference is not kept longer than this: what was played longer ago cannot come back as an echo. */
const MAX_RING_MS = 3000;

export interface ReferenceRingOptions {
  /** The rate of the microphone frames, Hz: what `slice` answers at. Default 16000. */
  sampleRate?: number;
  /** How much of what was played is kept, in ms, at most 3000. Default 3000. */
  capacityMs?: number;
}

/**
 * A ring of what was played (mono float PCM at the capture rate) on the time axis of the clock that the microphone
 * frames are counted on. A clip is put where it was played: the gap between two clips is silence and not a continuation,
 * and a clip that is pushed over a time that is already there replaces it.
 */
export class ReferenceRing {
  readonly sampleRate: number;
  /** How many samples are kept. */
  readonly capacity: number;
  private readonly data: Float32Array;
  /** 1 where a clip put a sample, so that "nothing was played" is told from "silence was played". */
  private readonly written: Uint8Array;
  /** One past the newest sample that was put, counted in samples since the start of the clock. */
  private head = 0;
  private empty = true;

  constructor(options: ReferenceRingOptions = {}) {
    const rate = options.sampleRate ?? CAPTURE_RATE;
    if (!Number.isFinite(rate) || rate <= 0) {
      throw new RangeError('The sample rate must be a positive number.');
    }
    this.sampleRate = rate;
    const ms = Math.min(MAX_RING_MS, Math.max(1, options.capacityMs ?? MAX_RING_MS));
    this.capacity = Math.max(1, Math.round((ms / 1000) * rate));
    this.data = new Float32Array(this.capacity);
    this.written = new Uint8Array(this.capacity);
  }

  /** The bytes that the ring holds: they never change, whatever was pushed. */
  memoryBytes(): number {
    return this.data.byteLength + this.written.byteLength;
  }

  /**
   * Puts a clip that began to play at `startedAtMs` (on the clock of the microphone frames) at `rate` Hz into the ring,
   * resampled by linear interpolation to the capture rate when the rates differ. What lies before the oldest second kept
   * is dropped. A sample that is not a finite number goes in as silence.
   *
   * There is no filter in the resampling: what a clip holds above half the capture rate folds into the band. The voice
   * puts little there, and the detector only looks below 2 kHz.
   */
  push(samples: Float32Array, startedAtMs: number, rate: number): void {
    const placeable = Number.isFinite(startedAtMs) && Number.isFinite(rate) && rate > 0;
    if (samples.length === 0 || !placeable) return;
    const length =
      rate === this.sampleRate
        ? samples.length
        : Math.max(1, Math.round((samples.length * this.sampleRate) / rate));
    const start = Math.round((startedAtMs * this.sampleRate) / 1000);
    const end = start + length;
    if (this.empty) {
      this.empty = false;
      this.head = end;
      this.erase(Math.max(start, end - this.capacity), end);
    } else if (end > this.head) {
      this.erase(Math.max(this.head, end - this.capacity), end);
      this.head = end;
    }
    const first = Math.max(start, this.head - this.capacity);
    const ratio = rate / this.sampleRate;
    const last = samples.length - 1;
    for (let at = first; at < end; at += 1) {
      let value: number;
      if (ratio === 1) {
        value = samples[at - start] ?? 0;
      } else {
        const position = (at - start) * ratio;
        const base = Math.min(last, Math.floor(position));
        const current = samples[base] ?? 0;
        const next = samples[Math.min(last, base + 1)] ?? current;
        value = current + (next - current) * (position - base);
      }
      const slot = this.slotOf(at);
      this.data[slot] = Number.isFinite(value) ? value : 0;
      this.written[slot] = 1;
    }
  }

  /**
   * What was played from `fromMs` for `lengthMs`, as exactly that many samples, with zeros where nothing was played;
   * null when nothing at all was played in the span.
   */
  slice(fromMs: number, lengthMs: number): Float32Array | null {
    const length = Math.round((lengthMs * this.sampleRate) / 1000);
    if (!Number.isFinite(length) || length <= 0) return null;
    const out = new Float32Array(length);
    return this.sliceInto(out, fromMs) ? out : null;
  }

  /**
   * The same as `slice`, into a buffer of the caller's (zeroed first, so that it can be used again); false when nothing
   * was played in the span.
   */
  sliceInto(target: Float32Array, fromMs: number): boolean {
    target.fill(0);
    if (this.empty || target.length === 0 || !Number.isFinite(fromMs)) return false;
    const start = Math.round((fromMs * this.sampleRate) / 1000);
    const oldest = this.head - this.capacity;
    let any = false;
    for (let index = 0; index < target.length; index += 1) {
      const at = start + index;
      if (at < oldest || at >= this.head) continue;
      const slot = this.slotOf(at);
      if (this.written[slot] === 1) {
        target[index] = this.data[slot] ?? 0;
        any = true;
      }
    }
    return any;
  }

  /** Forgets everything that was played: a cut or a stop leaves nothing of what came before it. */
  clear(): void {
    this.data.fill(0);
    this.written.fill(0);
    this.empty = true;
  }

  private slotOf(at: number): number {
    return ((at % this.capacity) + this.capacity) % this.capacity;
  }

  /** Empties the slots that the window takes over from older audio, so that none of it is read as new. */
  private erase(from: number, to: number): void {
    if (to - from >= this.capacity) {
      this.data.fill(0);
      this.written.fill(0);
      return;
    }
    for (let at = from; at < to; at += 1) {
      const slot = this.slotOf(at);
      this.data[slot] = 0;
      this.written[slot] = 0;
    }
  }
}
