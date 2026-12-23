/**
 * Signals for the tests of the barge-in detector (src/renderer/lib/voice/barge.ts): made from a seed, so that a failing
 * case can be made again, and with no dependency. They are stand-ins: what they show is ordering, levels and bounds, not
 * how a room sounds (see the limits at the top of barge.ts).
 */

export const RATE = 16_000;

/** mulberry32: a few lines, the same seed always gives the same numbers. */
export class Prng {
  readonly seed: number;
  private state: number;
  private spare: number | null = null;

  constructor(seed: number) {
    this.seed = seed;
    this.state = seed >>> 0;
  }

  /** From 0 up to, not including, 1. */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  range(min: number, max: number): number {
    return min + this.next() * (max - min);
  }

  /** A whole number from min to max, both included. */
  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }

  chance(probability = 0.5): boolean {
    return this.next() < probability;
  }

  /** Normal, mean 0, deviation 1 (Box-Muller). */
  gauss(): number {
    if (this.spare !== null) {
      const value = this.spare;
      this.spare = null;
      return value;
    }
    const radius = Math.sqrt(-2 * Math.log(1 - this.next()));
    const angle = 2 * Math.PI * this.next();
    this.spare = radius * Math.sin(angle);
    return radius * Math.cos(angle);
  }
}

export function rmsOf(signal: Float32Array, from = 0, to = signal.length): number {
  const start = Math.max(0, from);
  const end = Math.min(signal.length, to);
  if (end <= start) return 0;
  let sum = 0;
  for (let index = start; index < end; index += 1) sum += (signal[index] ?? 0) ** 2;
  return Math.sqrt(sum / (end - start));
}

/** The same signal scaled so that its RMS over [from, to) is `target`. */
export function scaledToRms(signal: Float32Array, target: number, from = 0, to = signal.length) {
  const current = rmsOf(signal, from, to);
  const factor = current > 0 ? target / current : 0;
  const out = new Float32Array(signal.length);
  for (let index = 0; index < signal.length; index += 1) out[index] = (signal[index] ?? 0) * factor;
  return out;
}

export function dbToRatio(db: number): number {
  return 10 ** (db / 20);
}

export interface SpeechOptions {
  seconds: number;
  /** The RMS of the whole signal, pauses included (full scale is 1). */
  rms: number;
  rate?: number;
  /** The pitch the voice moves around, Hz. Default: one of 95 to 230 Hz. */
  pitchHz?: number;
  /** Syllables per second, 3 to 5 by default. */
  syllableHz?: number;
  /**
   * `run`: one utterance with no gap, as somebody talking over the answer. `words`: gaps of 40 to 140 ms between words
   * and of 300 to 500 ms between sentences, as an answer that is read aloud.
   */
  phrasing?: 'run' | 'words';
}

interface Formants {
  f1: number;
  f2: number;
  f3: number;
}

function newVowel(random: Prng): Formants {
  return { f1: random.range(350, 800), f2: random.range(900, 2200), f3: random.range(2300, 3000) };
}

/**
 * A voice-like signal: a harmonic series on a moving pitch, shaped by three formants that change with every syllable, a
 * 3 to 5 Hz syllabic envelope that never quite reaches silence, and a little breath noise.
 */
export function speechLike(random: Prng, options: SpeechOptions): Float32Array {
  const rate = options.rate ?? RATE;
  const length = Math.round(options.seconds * rate);
  const pitch = options.pitchHz ?? random.range(95, 230);
  const syllableHz = options.syllableHz ?? random.range(3, 5);
  const floor = random.range(0.12, 0.3);
  const pitchPhaseA = random.range(0, 2 * Math.PI);
  const pitchPhaseB = random.range(0, 2 * Math.PI);
  const out = new Float32Array(length);
  const gate = options.phrasing === 'words' ? wordGate(random, length, rate) : null;

  let syllable = random.next();
  let phase = random.range(0, 2 * Math.PI);
  let target = newVowel(random);
  const now: Formants = { ...target };
  const weights = new Float64Array(48);
  let harmonics = 0;
  let f0 = pitch;
  const blockLength = 32;
  const pitchAt = (seconds: number): number =>
    pitch *
    (1 +
      0.12 * Math.sin(2 * Math.PI * 0.8 * seconds + pitchPhaseA) +
      0.06 * Math.sin(2 * Math.PI * 2.3 * seconds + pitchPhaseB));

  for (let index = 0; index < length; index += 1) {
    const seconds = index / rate;
    if (index % blockLength === 0) {
      now.f1 += (target.f1 - now.f1) * 0.12;
      now.f2 += (target.f2 - now.f2) * 0.12;
      now.f3 += (target.f3 - now.f3) * 0.12;
      f0 = pitchAt(seconds);
      harmonics = Math.min(weights.length, Math.floor(3600 / f0));
      for (let k = 1; k <= harmonics; k += 1) {
        const f = k * f0;
        const shape =
          1 +
          3 * Math.exp(-(((f - now.f1) / 160) ** 2)) +
          2 * Math.exp(-(((f - now.f2) / 260) ** 2)) +
          Math.exp(-(((f - now.f3) / 320) ** 2));
        weights[k - 1] = shape / k ** 0.8;
      }
    }
    phase += (2 * Math.PI * f0) / rate;
    const sine = Math.sin(phase);
    const cosine = Math.cos(phase);
    let previous = 0;
    let current = sine;
    let sum = 0;
    for (let k = 1; k <= harmonics; k += 1) {
      sum += (weights[k - 1] ?? 0) * current;
      const next = 2 * cosine * current - previous;
      previous = current;
      current = next;
    }
    syllable += (syllableHz * (1 + 0.1 * Math.sin(2 * Math.PI * 0.37 * seconds))) / rate;
    if (syllable >= 1) {
      syllable -= 1;
      target = newVowel(random);
    }
    const envelope = floor + (1 - floor) * (0.5 - 0.5 * Math.cos(2 * Math.PI * syllable));
    const breath = 0.06 * random.gauss();
    out[index] = (sum + breath) * envelope * (gate?.[index] ?? 1);
  }
  return scaledToRms(out, options.rms);
}

/** 1 where a word is said and 0 in the gaps, with 8 ms ramps. */
function wordGate(random: Prng, length: number, rate: number): Float32Array {
  const gate = new Float32Array(length);
  let index = Math.round(random.range(0, 0.1) * rate);
  let words = 0;
  const sentence = random.int(4, 8);
  while (index < length) {
    const wordEnd = Math.min(length, index + Math.round(random.range(0.25, 0.7) * rate));
    for (let at = index; at < wordEnd; at += 1) gate[at] = 1;
    index = wordEnd;
    words += 1;
    const gapMs = words % sentence === 0 ? random.range(300, 500) : random.range(40, 140);
    index += Math.round((gapMs / 1000) * rate);
  }
  const ramp = Math.round(0.008 * rate);
  const smooth = new Float32Array(length);
  let sum = 0;
  for (let at = 0; at < length; at += 1) {
    sum += gate[at] ?? 0;
    if (at >= ramp) sum -= gate[at - ramp] ?? 0;
    smooth[at] = sum / ramp;
  }
  return smooth;
}

/** Speech that carries on whatever else is going on, as a television does: no gaps and always the same low level. */
export function tvSpeech(random: Prng, seconds: number, rms: number, rate = RATE): Float32Array {
  return speechLike(random, { seconds, rms, rate, phrasing: 'run' });
}

export function whiteNoise(random: Prng, length: number, rms: number): Float32Array {
  const out = new Float32Array(length);
  for (let index = 0; index < length; index += 1) out[index] = rms * random.gauss();
  return out;
}

/** Steady hum, as a fan or a room makes: noise through a one-pole low-pass at about 750 Hz. */
export function roomTone(random: Prng, length: number, rms: number): Float32Array {
  const out = new Float32Array(length);
  let state = 0;
  for (let index = 0; index < length; index += 1) {
    state += (random.gauss() - state) * 0.3;
    out[index] = state;
  }
  return scaledToRms(out, rms);
}

/** A key or a cup: a loud broadband burst with a few ringing parts that dies away, `ms` long. */
export function clatter(random: Prng, ms: number, rms: number, rate = RATE): Float32Array {
  const length = Math.round((ms / 1000) * rate);
  const out = new Float32Array(length);
  const rings = [random.range(2200, 3200), random.range(4000, 5500), random.range(6000, 7500)];
  const decay = length / 3.5;
  for (let index = 0; index < length; index += 1) {
    const envelope = Math.exp(-index / decay) * Math.min(1, index / (0.002 * rate));
    let tone = 0;
    for (const ring of rings) tone += Math.sin((2 * Math.PI * ring * index) / rate);
    out[index] = (random.gauss() + 0.6 * tone) * envelope;
  }
  return scaledToRms(out, rms);
}

export interface Tap {
  delay: number;
  amplitude: number;
}

export interface Room {
  taps: Tap[];
  /** The delay of the first tap, in samples. */
  delay: number;
  gain: number;
}

/**
 * A room as a few decaying taps: the first at `delayMs`, the others up to `spanMs` later, each weaker than the last, the
 * whole scaled so that the energy of the taps is `gain` squared (a white signal comes back `gain` times as loud).
 */
export function roomOf(
  random: Prng,
  delayMs: number,
  gain: number,
  options: { taps?: number; spanMs?: number; rate?: number } = {},
): Room {
  const rate = options.rate ?? RATE;
  const count = options.taps ?? random.int(3, 6);
  const span = options.spanMs ?? 20;
  const delay = Math.round((delayMs / 1000) * rate);
  const offsets = [0];
  for (let tap = 1; tap < count; tap += 1)
    offsets.push(Math.round((random.range(0.4, span) / 1000) * rate));
  offsets.sort((a, b) => a - b);
  let energy = 0;
  const taps = offsets.map((offset, tap) => {
    const amplitude = (random.chance(0.8) ? 1 : -1) * 0.62 ** tap * random.range(0.8, 1.1);
    energy += amplitude * amplitude;
    return { delay: delay + offset, amplitude };
  });
  const scale = gain / Math.sqrt(energy);
  return { taps: taps.map((tap) => ({ ...tap, amplitude: tap.amplitude * scale })), delay, gain };
}

export interface GainChange {
  /** The sample from which the new gain applies. */
  at: number;
  /** What the echo is multiplied by from there on, on top of the gain of the room. */
  factor: number;
}

/** The echo of `reference` in the room, the gain of which may change at given samples (a volume change). */
export function echoOf(
  reference: Float32Array,
  room: Room,
  changes: readonly GainChange[] = [],
): Float32Array {
  const out = new Float32Array(reference.length);
  for (const tap of room.taps) {
    for (let index = tap.delay; index < reference.length; index += 1) {
      out[index] = (out[index] ?? 0) + tap.amplitude * (reference[index - tap.delay] ?? 0);
    }
  }
  const sorted = [...changes].sort((a, b) => a.at - b.at);
  let factor = 1;
  let next = 0;
  for (let index = 0; index < out.length; index += 1) {
    while (next < sorted.length && (sorted[next]?.at ?? Infinity) <= index) {
      factor = sorted[next]?.factor ?? factor;
      next += 1;
    }
    if (factor !== 1) out[index] = (out[index] ?? 0) * factor;
  }
  return out;
}

/** Sums signals, each from its own start, into one of `length` samples. */
export function mixed(
  length: number,
  ...parts: Array<{ signal: Float32Array; at?: number }>
): Float32Array {
  const out = new Float32Array(length);
  for (const part of parts) {
    const at = part.at ?? 0;
    for (let index = 0; index < part.signal.length; index += 1) {
      const target = at + index;
      if (target >= 0 && target < length)
        out[target] = (out[target] ?? 0) + (part.signal[index] ?? 0);
    }
  }
  return out;
}

/** Frames of `size` samples, in order; a last piece that is shorter is dropped. */
export function framesOf(signal: Float32Array, size: number): Float32Array[] {
  const frames: Float32Array[] = [];
  for (let start = 0; start + size <= signal.length; start += size)
    frames.push(signal.slice(start, start + size));
  return frames;
}

export interface ScenarioOptions {
  /** The rate that everything is made at. Default 16000. */
  rate?: number;
  /** How long the answer plays. Default 10 s. */
  seconds?: number;
  /** `words` (the default) has the gaps of an answer that is read aloud, `run` none. */
  phrasing?: 'run' | 'words';
  /** The delay of the echo, ms. Default: one of 20 to 250. */
  delayMs?: number;
  /** How loud the echo is next to what was played. Default: one of 0.02 to 1.2, on a log scale. */
  gain?: number;
  /** White noise at the microphone, in dB under the RMS of what is played. Default -50. */
  noiseDb?: number;
  /** A hum as well (a fan), as an RMS. */
  humRms?: number;
  /** How many taps the room has, and how long its tail is after the first one (ms): a room with a long tail rings after a word has ended. */
  room?: { taps?: number; spanMs?: number };
  /** The echo is louder or weaker from a time on, as a volume change at the microphone is. */
  gainChange?: { atMs: number; factor: number };
  /** The volume of the echo is pumped, as the suppression of an echo canceller is: it flips between 1 and `factor` every `minMs` to `maxMs`, again and again. */
  pumping?: { factor: number; minMs: number; maxMs: number };
  /** What is played is louder or weaker from a time on. */
  loudnessChange?: { atMs: number; factor: number };
  /** The path of the echo changes at the first gap between sentences after `atMs`: its delay becomes `toMs`. */
  delayChange?: { atMs: number; toMs: number };
  /** Somebody talks over the answer: a voice at `level` times the RMS of the echo, for `seconds` (3 by default). */
  near?: { level: number; atMs: number; seconds?: number };
  /** Speech that goes on from `atMs` to the end, at `level` times the RMS of the echo. */
  tv?: { level: number; atMs: number };
  /** Bursts of clatter, each `ms` long, at `level` times the RMS of the echo. */
  bursts?: ReadonlyArray<{ atMs: number; ms: number; level: number }>;
}

export interface Scenario {
  /** What was played. */
  reference: Float32Array;
  /** What the microphone holds. */
  mic: Float32Array;
  echo: Float32Array;
  delayMs: number;
  gain: number;
  echoRms: number;
}

/** The first run of at least `minMs` in which `signal` is silent, from `fromMs`: its middle, in samples. */
function gapAfter(signal: Float32Array, fromMs: number, minMs: number, rate: number): number {
  const window = Math.round(0.02 * rate);
  const needed = Math.round(minMs / 20);
  const first = Math.round((fromMs / 1000) * rate);
  let run = 0;
  for (let start = first; start + window <= signal.length; start += window) {
    run = rmsOf(signal, start, start + window) < 0.002 ? run + 1 : 0;
    if (run >= needed) return start + window - Math.round((run * window) / 2);
  }
  return first;
}

/** One run: an answer, its echo in a room, noise, and whatever else the options add, all made from the seed. */
export function scenario(seed: number, options: ScenarioOptions = {}): Scenario {
  const random = new Prng(seed);
  const rate = options.rate ?? RATE;
  const at = (ms: number): number => Math.round((ms / 1000) * rate);
  const seconds = options.seconds ?? 10;
  const referenceRms = 0.1;
  let reference = speechLike(random, {
    seconds,
    rms: referenceRms,
    rate,
    phrasing: options.phrasing ?? 'words',
  });
  const loudness = options.loudnessChange;
  if (loudness) {
    reference = Float32Array.from(reference, (value, index) =>
      index >= at(loudness.atMs) ? value * loudness.factor : value,
    );
  }
  const delayMs = options.delayMs ?? random.range(20, 250);
  const gain = options.gain ?? Math.exp(random.range(Math.log(0.02), Math.log(1.2)));
  const room = roomOf(random, delayMs, gain, { rate, ...options.room });
  let echo: Float32Array;
  if (options.delayChange) {
    const split = gapAfter(reference, options.delayChange.atMs, 250, rate);
    const later = roomOf(random, options.delayChange.toMs, gain, { rate });
    echo = mixed(
      reference.length,
      { signal: echoOf(reference.slice(0, split), room) },
      { signal: echoOf(reference.slice(split), later), at: split },
    );
  } else {
    const change = options.gainChange;
    const changes: GainChange[] = change ? [{ at: at(change.atMs), factor: change.factor }] : [];
    const pumping = options.pumping;
    if (pumping) {
      const wait = (): number => at(random.range(pumping.minMs, pumping.maxMs));
      let high = false;
      for (let next = wait(); next < reference.length; next += wait()) {
        high = !high;
        changes.push({ at: next, factor: high ? pumping.factor : 1 });
      }
    }
    echo = echoOf(reference, room, changes);
  }
  const echoRms = rmsOf(echo);
  const parts: Array<{ signal: Float32Array; at?: number }> = [{ signal: echo }];
  const noiseRms = referenceRms * dbToRatio(options.noiseDb ?? -50);
  parts.push({ signal: whiteNoise(random, reference.length, noiseRms) });
  if (options.humRms) parts.push({ signal: roomTone(random, reference.length, options.humRms) });
  if (options.near) {
    const voice = speechLike(new Prng(random.int(1, 2 ** 31)), {
      seconds: options.near.seconds ?? 3,
      rms: echoRms * options.near.level,
      rate,
      phrasing: 'run',
    });
    parts.push({ signal: voice, at: at(options.near.atMs) });
  }
  if (options.tv) {
    const rest = Math.max(0.1, seconds - options.tv.atMs / 1000);
    const voice = tvSpeech(
      new Prng(random.int(1, 2 ** 31)),
      rest,
      echoRms * options.tv.level,
      rate,
    );
    parts.push({ signal: voice, at: at(options.tv.atMs) });
  }
  for (const burst of options.bursts ?? []) {
    const signal = clatter(random, burst.ms, echoRms * burst.level, rate);
    parts.push({ signal, at: at(burst.atMs) });
  }
  return { reference, mic: mixed(reference.length, ...parts), echo, delayMs, gain, echoRms };
}
