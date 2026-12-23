/**
 * Barge-in: telling that somebody talks over the answer that Beekeeper is playing, from the microphone and from a
 * reference of what was played. Pure TypeScript: no DOM, no AudioContext, no timers and no clock; time only comes in as
 * arguments, so that every test is the same every time. Two parts:
 *
 * - `ReferenceRing` keeps the last three seconds of what was PLAYED (after the volume and the fades), on the time axis
 *   of the microphone frames, and nothing else: no text, no words, never more than three seconds. A cut or a stop clears it.
 * - `BargeDetector` takes the microphone frames, each with the reference of the same span, and says when the microphone
 *   holds more than the echo of that reference: 'candidate' for what looks like a voice, 'cut' once it has held for
 *   300 ms, and one cut per arm.
 *
 * How it decides. Each frame and the reference of its span are low-passed and cut down to 4 kHz. The delay between them,
 * 0 to 250 ms behind the reference as it is given, is found by correlation (roughly at 2 kHz, then at 4 kHz, and the
 * delay of the frame before is kept while it explains nearly as much as the best). A filter of 16 ms is then fitted from
 * the reference to the microphone, for that frame alone, by least squares, and every slice of 20 ms gets a gain of its
 * own; what is left is what the reference does not explain. A slice counts towards a cut when that is a large enough
 * share of what the slice holds (from 0.18, in full from 0.3; an echo alone leaves about 0.01) and stands above the
 * noise that was learnt while nobody talked; a slice that the reference explains takes as much off. A slice adds one at
 * most, so a loud burst cannot buy the time; a cut is when the counter holds 300 ms. No reference (null, silence, a
 * frame that is not usable) is no cut, and nothing is judged in the first half second of an answer.
 *
 * Why a fit for every frame and not an adaptive filter (NLMS): a fit has no memory, so a change of volume, of delay or
 * of room is explained from the very next frame instead of being taken for a voice while a filter converges, and a
 * gain per slice follows a volume that changes in the middle of a frame. What it costs: a fit of 64 numbers from 400
 * samples also explains a share of whatever else is on the microphone, so a voice looks weaker than it is.
 *
 * Honest limits. The tests make their signals up: a voice is a harmonic series on a moving pitch under a 3 to 5 Hz
 * envelope, a room is a few decaying taps, noise is white or a hum, the answer is made up too. They show the order of
 * things, the bounds in memory and in time, and how the thresholds trade a voice that is missed against a cut that is
 * false. They do not show how a real room sounds. Chromium's own echo canceller runs before this and leaves a residue
 * that is partly non-linear and drifts; a real room has a tail of hundreds of milliseconds that a fit of 16 ms does not
 * describe; a laptop loudspeaker colours and clips what it plays; a Bluetooth route or a change of device moves the
 * path. All of that makes the share that the reference cannot explain larger when nobody talks, and when it passes
 * 0.18 the detector cuts on the echo: that is the failure to look for on a real PC, with `unexplainedFrom` as the first
 * thing to raise. A television or a second person sounds like a voice. Speech that is there when an answer begins, or
 * that begins within its first quarter of a second, is mostly learnt as part of the room, because the first half second
 * is spent learning the noise (a voice that begins at 100 ms was cut in none of ten runs, one at 250 ms in two to five
 * of them, one at 400 ms in all ten). Speech that starts later does not cut while it is 9 dB or more under the echo,
 * and may cut at 6 dB under it, and does at the level of the echo.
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

// ---- BargeDetector ---------------------------------------------------------------------------------------------------

/** The rate that the analysis runs at: speech and its echo are in the band under 2 kHz, so 4 kHz carries all of it. */
const WORK_RATE = 4000;
/** The microphone and the reference are low-passed here before they are cut down to the work rate. */
const CUTOFF_HZ = 1700;
/** The microphone is judged in slices of this length: a frame of 100 ms is five of them. */
const SLICE_MS = 20;
/** How much a slice with no reference in it, or none worth the name, draws the counter down. */
const IDLE_DECAY = 0.1;
/** How fast the level of the noise is learnt: at the start of an answer, up, down, and for a jump of four times or more. */
const NOISE_WARM_RATE = 0.15;
const NOISE_UP_RATE = 0.01;
const NOISE_DOWN_RATE = 0.02;
const NOISE_JUMP_RATE = 0.0005;
const NOISE_JUMP_FACTOR = 4;
/** How fast the learnt gain of the echo follows what the frames say. */
const GAIN_RATE = 0.5;

export type BargeVerdict = 'quiet' | 'candidate' | 'cut';

export interface BargeOptions {
  /** The rate of the microphone frames, Hz. Default 16000. */
  sampleRate?: number;
  /** The length of every frame given to `push`, ms (1,600 samples at 16 kHz). Default 100. */
  frameMs?: number;
  /** The longest delay of the echo behind the reference as it is given, ms. Default 250. */
  maxLagMs?: number;
  /** How much of the path of the echo the fit describes, ms: the direct sound and the first reflections. Default 16. */
  fitMs?: number;
  /** A reference frame under this RMS (full scale is 1) is silence, and nothing is judged for it. Default 0.002 (-54 dBFS). */
  referenceFloorRms?: number;
  /** A slice whose unexplained part is under this RMS, in the band that is looked at, is not a voice. Default 0.004 (-48 dBFS). */
  minVoiceRms?: number;
  /**
   * The share of what a slice of the microphone holds that the reference does not explain, from which the slice counts
   * towards a cut. An echo alone leaves about 0.01 of it; a voice as loud as the echo leaves 0.5; speech 12 dB under the
   * echo leaves 0.06. Default 0.18.
   */
  unexplainedFrom?: number;
  /** The share from which a slice counts in full, which is as much as one slice can count. Default 0.3. */
  unexplainedFull?: number;
  /** How much a slice that the reference explains takes off the counter, as a share of what a full one adds. Default 1. */
  explainedWeight?: number;
  /** How many times the level that was learnt as noise a slice must stand above, to count as unexplained. Default 8. */
  noiseMargin?: number;
  /**
   * How long a voice must hold before there is a cut, ms: 15 slices that count in full, or more of the weaker, over the
   * ones that are explained. A syllable is 150 to 250 ms and a key or a cough is 50 to 80, so the answer is cut by a
   * word and not by a noise, and it is still stopped inside a breath. Default 300.
   */
  holdMs?: number;
  /** How much of the counter is a 'candidate', which the wiring does nothing visible about, ms. Default 60. */
  candidateMs?: number;
  /** For this long after a reference begins nothing is judged: the echo has not come back yet, and nothing is learnt of it. Default 500. */
  warmupMs?: number;
  /** A reference that is silent for this long is the end of an answer, and the next one warms up again. Default 1000. */
  silenceMs?: number;
  /** The delay that was found for the last frame is kept while it explains at least this share of what the best does. Default 0.85. */
  lagStickiness?: number;
}

const DEFAULTS: Required<BargeOptions> = {
  sampleRate: CAPTURE_RATE,
  frameMs: 100,
  maxLagMs: 250,
  fitMs: 16,
  referenceFloorRms: 0.002,
  minVoiceRms: 0.004,
  unexplainedFrom: 0.18,
  unexplainedFull: 0.3,
  explainedWeight: 1,
  noiseMargin: 8,
  holdMs: 300,
  candidateMs: 60,
  warmupMs: 500,
  silenceMs: 1000,
  lagStickiness: 0.85,
};

function lowpass(decimation: number, rate: number): Float64Array {
  const taps = 8 * decimation + 1;
  const filter = new Float64Array(taps);
  const cutoff = CUTOFF_HZ / rate;
  let sum = 0;
  for (let tap = 0; tap < taps; tap += 1) {
    const x = tap - (taps - 1) / 2;
    const sinc = x === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x);
    filter[tap] = sinc * (0.54 - 0.46 * Math.cos((2 * Math.PI * tap) / (taps - 1)));
    sum += filter[tap] as number;
  }
  for (let tap = 0; tap < taps; tap += 1) filter[tap] = (filter[tap] as number) / sum;
  return filter;
}

/** The factor that cuts a frame to about 4 kHz and leaves a whole, even number of samples. 0 when there is none. */
function decimationFor(frameSamples: number, rate: number): number {
  const target = rate / WORK_RATE;
  let best = 0;
  for (let divisor = 1; divisor <= frameSamples; divisor += 1) {
    if (frameSamples % divisor !== 0 || (frameSamples / divisor) % 2 !== 0) continue;
    if (best === 0 || Math.abs(divisor - target) < Math.abs(best - target)) best = divisor;
  }
  return best;
}

/** True when the frame is as long as it should be and every sample of it is a number (a NaN or an Infinity is not). */
function usable(frame: Float32Array, length: number): boolean {
  if (frame.length !== length) return false;
  for (let index = 0; index < length; index += 1) {
    const value = frame[index] as number;
    if (value - value !== 0) return false;
  }
  return true;
}

function rmsOf(frame: Float32Array): number {
  let sum = 0;
  for (let index = 0; index < frame.length; index += 1) {
    const value = frame[index] as number;
    sum += value * value;
  }
  return Math.sqrt(sum / Math.max(1, frame.length));
}

/*
 * The loops below read typed arrays with `as number`: every index is inside its array by the sizes that the
 * constructor fixes, and a `?? 0` in an inner loop costs about a third of the time of a frame.
 */

/**
 * Says whether somebody talks over the answer that is playing, one microphone frame at a time.
 *
 * `arm()` it when an answer begins to play: it gives one cut per arm, and nothing before it is armed, and nothing after
 * the cut. Then give it every microphone frame, in order, with the reference of the same span (what `ReferenceRing`
 * says was played then, `slice(micFrameStartMs - assumedMs, frameMs)`) or null when nothing was played. The reference
 * is shifted by an assumed delay, and the detector looks for the rest: from 0 to `maxLagMs` after it. An assumed
 * delay that is longer than the true one cannot be made up for.
 *
 * Its memory does not grow with the frames it was given, and a frame costs a fixed amount of work and no allocation.
 */
export class BargeDetector {
  readonly sampleRate: number;
  /** The samples in a frame: what `push` is given. */
  readonly frameSamples: number;
  private readonly cfg: Required<BargeOptions>;
  private readonly decimation: number;
  private readonly workRate: number;
  private readonly frameWork: number;
  private readonly sliceCount: number;
  private readonly sliceLength: number;
  private readonly taps: number;
  private readonly preTaps: number;
  private readonly maxLagWork: number;
  private readonly holdSlices: number;
  private readonly candidateSlices: number;
  private readonly guardEnergy: number;
  private readonly referenceEnergy: number;
  private readonly filter: Float64Array;
  private readonly rawMic: Float64Array;
  private readonly rawReference: Float64Array;
  private readonly mic: Float64Array;
  private readonly history: Float64Array;
  private readonly coarseHistory: Float64Array;
  private readonly coarseMic: Float64Array;
  private readonly coarseTail: Float64Array;
  private readonly squares: Float64Array;
  private readonly scratch: Float64Array;
  private readonly gram: Float64Array;
  private readonly factor: Float64Array;
  private readonly cross: Float64Array;
  private readonly weights: Float64Array;
  private readonly prefix: Float64Array;
  private readonly sliceMic: Float64Array;
  private readonly sliceEcho: Float64Array;
  private readonly sliceResidual: Float64Array;
  private readonly sliceReference: Float64Array;
  private readonly sliceOwn: Float64Array;
  private readonly buffers: readonly Float64Array[];
  private isArmed = false;
  private counter = 0;
  private referenceFrames = 0;
  private silentFrames = 0;
  private noise = -1;
  private echoGain = 0;
  private lag = -1;

  constructor(options: BargeOptions = {}) {
    const cfg: Required<BargeOptions> = { ...DEFAULTS };
    for (const key of Object.keys(options) as Array<keyof BargeOptions>) {
      const value = options[key];
      if (value !== undefined) cfg[key] = value;
    }
    if (!(cfg.sampleRate >= 8000) || !(cfg.frameMs >= 20)) {
      throw new RangeError('The frames must be at least 20 ms long, at 8 kHz or more.');
    }
    this.cfg = cfg;
    this.sampleRate = cfg.sampleRate;
    this.frameSamples = Math.round((cfg.sampleRate * cfg.frameMs) / 1000);
    this.decimation = decimationFor(this.frameSamples, cfg.sampleRate);
    if (this.decimation === 0) {
      throw new RangeError(
        'A frame of this length cannot be cut to an even number of samples at 4 kHz.',
      );
    }
    this.workRate = cfg.sampleRate / this.decimation;
    this.frameWork = this.frameSamples / this.decimation;
    this.sliceCount = Math.max(1, Math.round(cfg.frameMs / SLICE_MS));
    this.sliceLength = Math.floor(this.frameWork / this.sliceCount);
    this.taps = Math.max(8, Math.round((cfg.fitMs / 1000) * this.workRate));
    this.preTaps = Math.round(this.taps / 8);
    this.maxLagWork = Math.ceil((cfg.maxLagMs / 1000) * this.workRate);
    const sliceMs = cfg.frameMs / this.sliceCount;
    this.holdSlices = Math.max(1, Math.round(cfg.holdMs / sliceMs));
    this.candidateSlices = Math.max(1, Math.round(cfg.candidateMs / sliceMs));
    this.guardEnergy = this.sliceLength * cfg.minVoiceRms ** 2;
    this.referenceEnergy = (this.sliceLength + this.taps) * (0.7 * cfg.referenceFloorRms) ** 2;
    this.filter = lowpass(this.decimation, cfg.sampleRate);
    const tail = this.filter.length - 1;
    this.rawMic = new Float64Array(tail + this.frameSamples);
    this.rawReference = new Float64Array(tail + this.frameSamples);
    this.mic = new Float64Array(this.frameWork);
    let historyLength = this.frameWork + this.maxLagWork + this.taps + 16;
    if (historyLength % 2 === 1) historyLength += 1;
    this.history = new Float64Array(historyLength);
    this.coarseHistory = new Float64Array(historyLength / 2);
    this.coarseMic = new Float64Array(this.frameWork / 2);
    this.coarseTail = new Float64Array(2);
    this.squares = new Float64Array(historyLength / 2 + 1);
    this.scratch = new Float64Array(this.frameWork + 2);
    this.gram = new Float64Array(this.taps * this.taps);
    this.factor = new Float64Array(this.taps * this.taps);
    this.cross = new Float64Array(this.taps);
    this.weights = new Float64Array(this.taps);
    this.prefix = new Float64Array(this.frameWork + this.taps + 1);
    this.sliceMic = new Float64Array(this.sliceCount);
    this.sliceEcho = new Float64Array(this.sliceCount);
    this.sliceResidual = new Float64Array(this.sliceCount);
    this.sliceReference = new Float64Array(this.sliceCount);
    this.sliceOwn = new Float64Array(this.sliceCount);
    this.buffers = [
      this.filter,
      this.rawMic,
      this.rawReference,
      this.mic,
      this.history,
      this.coarseHistory,
      this.coarseMic,
      this.coarseTail,
      this.squares,
      this.scratch,
      this.gram,
      this.factor,
      this.cross,
      this.weights,
      this.prefix,
      this.sliceMic,
      this.sliceEcho,
      this.sliceResidual,
      this.sliceReference,
      this.sliceOwn,
    ];
  }

  /** True from `arm()` until the cut: after it every frame is 'quiet'. */
  get armed(): boolean {
    return this.isArmed;
  }

  /**
   * What it has learnt of the room while nobody talked: the delay of the echo after the reference as it was given (null
   * before it was found), how loud the echo is next to the reference (0 before it was found), and the RMS of the noise
   * in the band that is looked at.
   */
  get learnt(): { lagMs: number | null; echoGain: number; noiseRms: number } {
    return {
      lagMs: this.lag >= 0 ? (this.lag / this.workRate) * 1000 : null,
      echoGain: this.echoGain,
      noiseRms: this.noise > 0 ? Math.sqrt(this.noise / this.sliceLength) : 0,
    };
  }

  /** The bytes of the buffers that it keeps: they are made once and do not change with the frames it was given. */
  memoryBytes(): number {
    let total = 0;
    for (const buffer of this.buffers) total += buffer.byteLength;
    return total;
  }

  /** How many multiply-adds a frame costs, counted from the sizes: the low-pass, the search for the delay, the fit. */
  multiplyAddsPerFrame(): number {
    const frame = this.frameWork;
    const taps = this.taps;
    const decimate = 2 * frame * this.filter.length;
    const search = (Math.floor(this.maxLagWork / 2) + 1) * (frame / 2) + 24 * frame;
    const fit = 3 * taps * frame + (taps * taps) / 2 + (taps * taps * taps) / 6 + 2 * taps * taps;
    return Math.round(decimate + search + fit + 2 * frame);
  }

  /**
   * Starts a cut: one is given per arm. What was heard before is forgotten (the first half second of an answer is spent
   * on warming up), what was learnt of the room is kept.
   */
  arm(): void {
    this.clearFrames();
    this.isArmed = true;
  }

  /**
   * Forgets what it learnt of the room: the delay, the gain of the echo and the level of the noise, as a change of
   * speaker or of volume would. It does not arm again after a cut.
   */
  reset(): void {
    this.clearFrames();
    this.noise = -1;
    this.echoGain = 0;
    this.lag = -1;
  }

  private clearFrames(): void {
    this.counter = 0;
    this.referenceFrames = 0;
    this.silentFrames = 0;
    this.history.fill(0);
    this.coarseHistory.fill(0);
    this.coarseTail.fill(0);
    this.rawMic.fill(0);
    this.rawReference.fill(0);
  }

  /**
   * One frame of the microphone, with the reference of the same span (or null). 'candidate' is what looks like a voice
   * and is not yet one; 'cut' is a voice that held, once per arm. A frame that is the wrong length, or has a NaN or an
   * Infinity in it, is taken as a frame of silence.
   */
  push(mic: Float32Array, reference: Float32Array | null): BargeVerdict {
    if (!this.isArmed) return 'quiet';
    const heard = usable(mic, this.frameSamples) ? mic : null;
    const played = reference !== null && usable(reference, this.frameSamples) ? reference : null;
    const present = played !== null && rmsOf(played) >= this.cfg.referenceFloorRms;
    const frame = this.frameWork;
    const length = this.history.length;
    this.history.copyWithin(0, frame);
    this.decimate(this.rawReference, played, this.history, length - frame);
    this.advanceCoarse();
    this.decimate(this.rawMic, heard, this.mic, 0);
    if (!present) return this.withoutReference();
    this.silentFrames = 0;
    this.referenceFrames += 1;
    this.analyse();
    return this.judge();
  }

  private warming(): boolean {
    return this.referenceFrames * this.cfg.frameMs < this.cfg.warmupMs;
  }

  /** No reference, no cut: the frame only teaches the level of the noise, and what was piled up drains. */
  private withoutReference(): BargeVerdict {
    this.silentFrames += 1;
    if (this.silentFrames * this.cfg.frameMs >= this.cfg.silenceMs) {
      this.referenceFrames = 0;
      this.counter = 0;
    }
    const warming = this.warming();
    for (let slice = 0; slice < this.sliceCount; slice += 1) {
      const from = slice * this.sliceLength;
      const to = slice === this.sliceCount - 1 ? this.frameWork : from + this.sliceLength;
      let energy = 0;
      for (let at = from; at < to; at += 1) energy += (this.mic[at] as number) ** 2;
      this.learnNoise(energy, warming);
    }
    this.counter = Math.max(0, this.counter - IDLE_DECAY * this.sliceCount);
    return 'quiet';
  }

  /** The noise is what is left when the reference is taken off and nobody talks: fast at first, then slowly, and a jump hardly at all. */
  private learnNoise(energy: number, warming: boolean): void {
    if (this.noise < 0) {
      this.noise = energy;
    } else if (warming) {
      this.noise += (energy - this.noise) * NOISE_WARM_RATE;
    } else if (energy <= NOISE_JUMP_FACTOR * this.noise) {
      this.noise += (energy - this.noise) * (energy > this.noise ? NOISE_UP_RATE : NOISE_DOWN_RATE);
    } else {
      this.noise += (energy - this.noise) * NOISE_JUMP_RATE;
    }
  }

  /** Turns the slices of this frame into the counter, and the counter into a verdict. */
  private judge(): BargeVerdict {
    const warming = this.warming();
    const cfg = this.cfg;
    const span = cfg.unexplainedFull - cfg.unexplainedFrom;
    let echoSum = 0;
    let ownSum = 0;
    for (let slice = 0; slice < this.sliceCount; slice += 1) {
      const heard = this.sliceMic[slice] as number;
      const residual = this.sliceResidual[slice] as number;
      const guard = Math.max(this.guardEnergy, cfg.noiseMargin * Math.max(0, this.noise));
      const share = residual / (heard + guard);
      let score = -IDLE_DECAY;
      if ((this.sliceReference[slice] as number) >= this.referenceEnergy) {
        score =
          share >= cfg.unexplainedFrom
            ? Math.min(1, (share - cfg.unexplainedFrom) / span)
            : -cfg.explainedWeight *
              Math.min(1, (cfg.unexplainedFrom - share) / cfg.unexplainedFrom);
        if (score <= 0) {
          echoSum += this.sliceEcho[slice] as number;
          ownSum += this.sliceOwn[slice] as number;
        }
      }
      this.learnNoise(residual, warming);
      this.counter = warming ? 0 : Math.max(0, this.counter + score);
    }
    if (echoSum > 0 && ownSum > 0) {
      const gain = Math.sqrt(echoSum / ownSum);
      this.echoGain =
        this.echoGain === 0 ? gain : this.echoGain + (gain - this.echoGain) * GAIN_RATE;
    }
    if (warming) return 'quiet';
    if (this.counter >= this.holdSlices) {
      this.isArmed = false;
      return 'cut';
    }
    return this.counter >= this.candidateSlices ? 'candidate' : 'quiet';
  }

  /** Low-passes one frame and keeps every `decimation`-th sample of it, carrying the filter over from the frame before. */
  private decimate(
    raw: Float64Array,
    frame: Float32Array | null,
    out: Float64Array,
    offset: number,
  ): void {
    const count = this.frameSamples;
    const filter = this.filter;
    const taps = filter.length;
    const tail = taps - 1;
    if (frame === null) raw.fill(0, tail, tail + count);
    else for (let index = 0; index < count; index += 1) raw[tail + index] = frame[index] as number;
    const step = this.decimation;
    for (let position = 0; position < this.frameWork; position += 1) {
      let sum = 0;
      const base = position * step;
      for (let tap = 0; tap < taps; tap += 1)
        sum += (filter[tap] as number) * (raw[base + tap] as number);
      out[offset + position] = sum;
    }
    raw.copyWithin(0, count, count + tail);
  }

  /** The reference at 2 kHz, for the first search for the delay: kept up to date by every frame, whether it is judged or not. */
  private advanceCoarse(): void {
    const frame = this.frameWork;
    const length = this.history.length;
    const half = frame / 2;
    const coarseLength = length / 2;
    const coarse = this.coarseHistory;
    const buffer = this.scratch;
    coarse.copyWithin(0, half);
    buffer[0] = this.coarseTail[0] as number;
    buffer[1] = this.coarseTail[1] as number;
    for (let index = 0; index < frame; index += 1)
      buffer[2 + index] = this.history[length - frame + index] as number;
    for (let index = 0; index < half; index += 1) {
      coarse[coarseLength - half + index] =
        0.25 * (buffer[2 * index] as number) +
        0.5 * (buffer[2 * index + 1] as number) +
        0.25 * (buffer[2 * index + 2] as number);
    }
    this.coarseTail[0] = buffer[frame] as number;
    this.coarseTail[1] = buffer[frame + 1] as number;
  }

  /** How much of the microphone frame a single copy of the reference, `lag` samples back, explains (an energy). */
  private explainedAt(lag: number): number {
    if (lag < 0 || lag > this.maxLagWork) return -1;
    const frame = this.frameWork;
    const history = this.history;
    const mic = this.mic;
    const origin = history.length - frame - lag;
    let product = 0;
    let energy = 0;
    for (let at = 0; at < frame; at += 1) {
      const played = history[origin + at] as number;
      product += (mic[at] as number) * played;
      energy += played * played;
    }
    return (product * product) / (energy + 1e-12);
  }

  /** Finds the delay of the echo, and fits the early path of the room for this frame. */
  private analyse(): void {
    const frame = this.frameWork;
    const mic = this.mic;
    const half = frame / 2;
    const coarseLength = this.history.length / 2;
    const coarse = this.coarseHistory;
    const coarseMic = this.coarseMic;
    for (let index = 0; index < half; index += 1) {
      const older = index > 0 ? (mic[2 * index - 2] as number) : 0;
      const middle = index > 0 ? (mic[2 * index - 1] as number) : 0;
      coarseMic[index] = 0.25 * older + 0.5 * middle + 0.25 * (mic[2 * index] as number);
    }
    const squares = this.squares;
    squares[0] = 0;
    for (let index = 0; index < coarseLength; index += 1) {
      squares[index + 1] = (squares[index] as number) + (coarse[index] as number) ** 2;
    }
    const start = coarseLength - half;
    const longest = Math.floor(this.maxLagWork / 2);
    let roughLag = 0;
    let roughScore = -1;
    for (let lag = 0; lag <= longest; lag += 1) {
      const origin = start - lag;
      let product = 0;
      for (let index = 0; index < half; index += 1) {
        product += (coarseMic[index] as number) * (coarse[origin + index] as number);
      }
      const energy = (squares[origin + half] as number) - (squares[origin] as number);
      const score = (product * product) / (energy + 1e-12);
      if (score > roughScore) {
        roughScore = score;
        roughLag = lag;
      }
    }
    let bestLag = 0;
    let bestScore = -1;
    for (let lag = 2 * roughLag - 3; lag <= 2 * roughLag + 3; lag += 1) {
      const score = this.explainedAt(lag);
      if (score > bestScore) {
        bestScore = score;
        bestLag = lag;
      }
    }
    if (this.lag >= 0) {
      let keptScore = -1;
      let keptLag = this.lag;
      for (let lag = this.lag - 2; lag <= this.lag + 2; lag += 1) {
        const score = this.explainedAt(lag);
        if (score > keptScore) {
          keptScore = score;
          keptLag = lag;
        }
      }
      if (keptScore >= this.cfg.lagStickiness * bestScore) bestLag = keptLag;
    }
    this.lag = bestLag;
    this.fit(bestLag);
  }

  /**
   * Fits, for this frame alone, a filter of `fitMs` from the reference to the microphone (least squares, by Cholesky,
   * with a little ridge), and measures per slice: what the microphone holds, what the filter explains of it, and what is
   * left once the slice has its own gain, which is what follows a change of volume in the middle of a frame.
   */
  private fit(lag: number): void {
    const frame = this.frameWork;
    const taps = this.taps;
    const history = this.history;
    const mic = this.mic;
    const origin = history.length - frame - Math.max(0, lag - this.preTaps);
    const gram = this.gram;
    const factor = this.factor;
    const cross = this.cross;
    const weights = this.weights;
    for (let tap = 0; tap < taps; tap += 1) {
      let own = 0;
      let withMic = 0;
      for (let at = 0; at < frame; at += 1) {
        const played = history[origin + at - tap] as number;
        own += (history[origin + at] as number) * played;
        withMic += (mic[at] as number) * played;
      }
      gram[tap] = own;
      cross[tap] = withMic;
    }
    // The rest of the matrix comes from its first row: the next diagonal differs by one sample at each end.
    for (let row = 0; row + 1 < taps; row += 1) {
      for (let column = row; column + 1 < taps; column += 1) {
        gram[(row + 1) * taps + (column + 1)] =
          (gram[row * taps + column] as number) +
          (history[origin - 1 - row] as number) * (history[origin - 1 - column] as number) -
          (history[origin + frame - 1 - row] as number) *
            (history[origin + frame - 1 - column] as number);
      }
    }
    let trace = 0;
    for (let row = 0; row < taps; row += 1) trace += gram[row * taps + row] as number;
    const ridge = 1e-3 * (trace / taps) + 1e-9;
    let positive = true;
    for (let row = 0; row < taps && positive; row += 1) {
      for (let column = 0; column <= row; column += 1) {
        let sum = (gram[column * taps + row] as number) + (row === column ? ridge : 0);
        for (let k = 0; k < column; k += 1) {
          sum -= (factor[row * taps + k] as number) * (factor[column * taps + k] as number);
        }
        if (row === column) {
          if (sum <= 0) {
            positive = false;
            break;
          }
          factor[row * taps + row] = Math.sqrt(sum);
        } else {
          factor[row * taps + column] = sum / (factor[column * taps + column] as number);
        }
      }
    }
    if (positive) {
      for (let row = 0; row < taps; row += 1) {
        let sum = cross[row] as number;
        for (let k = 0; k < row; k += 1)
          sum -= (factor[row * taps + k] as number) * (weights[k] as number);
        weights[row] = sum / (factor[row * taps + row] as number);
      }
      for (let row = taps - 1; row >= 0; row -= 1) {
        let sum = weights[row] as number;
        for (let k = row + 1; k < taps; k += 1)
          sum -= (factor[k * taps + row] as number) * (weights[k] as number);
        weights[row] = sum / (factor[row * taps + row] as number);
      }
    } else {
      weights.fill(0);
    }
    const prefix = this.prefix;
    prefix[0] = 0;
    for (let at = -taps; at < frame; at += 1) {
      const played = history[origin + at] as number;
      prefix[at + taps + 1] = (prefix[at + taps] as number) + played * played;
    }
    const length = this.sliceLength;
    for (let slice = 0; slice < this.sliceCount; slice += 1) {
      const from = slice * length;
      const to = slice === this.sliceCount - 1 ? frame : from + length;
      let heard = 0;
      let echo = 0;
      let both = 0;
      for (let at = from; at < to; at += 1) {
        let estimate = 0;
        for (let tap = 0; tap < taps; tap += 1) {
          estimate += (weights[tap] as number) * (history[origin + at - tap] as number);
        }
        const value = mic[at] as number;
        heard += value * value;
        echo += estimate * estimate;
        both += value * estimate;
      }
      this.sliceMic[slice] = heard;
      this.sliceEcho[slice] = echo;
      this.sliceResidual[slice] = echo > 1e-18 ? Math.max(0, heard - (both * both) / echo) : heard;
      this.sliceReference[slice] = (prefix[to + taps] as number) - (prefix[from] as number);
      this.sliceOwn[slice] = (prefix[to + taps] as number) - (prefix[from + taps] as number);
    }
  }
}
