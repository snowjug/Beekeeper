/**
 * An earcon of the assistant as the loudspeaker plays it, for the tests of a voice over an answer: the notes of `EARCON_NOTES`, each a
 * tone with a partial a little above twice its pitch, under the envelope that `Earcons` gives it (up to the peak in 12 ms, and down
 * from there to nothing at the end of the note, both exponentially), at the master gain. No dependency but the notes themselves, and a
 * stand-in like the other signals of these tests: it shows what a sound that is not in what was played does to the detector, not how
 * a loudspeaker sounds.
 */
import { EARCON_NOTES, earconLength, type EarconKind } from '@renderer/assistant/voice/earcons';
import { RATE } from '../../support/bargeFixtures';

const MASTER_GAIN = 0.16;
const FLOOR = 0.0001;
const ATTACK = 0.012;
const PARTIAL = 2.01;
const PARTIAL_GAIN = 0.18;

function wave(shape: OscillatorType | undefined, phase: number): number {
  return shape === 'triangle' ? (2 / Math.PI) * Math.asin(Math.sin(phase)) : Math.sin(phase);
}

/** The earcon `kind`, `earconLength(kind)` seconds of it and the release of its last note, at `rate`. */
export function earconSignal(kind: EarconKind, rate = RATE): Float32Array {
  const out = new Float32Array(Math.ceil((earconLength(kind) + 0.06) * rate));
  for (const note of EARCON_NOTES[kind]) {
    const peak = (note.gain ?? 0.7) * MASTER_GAIN;
    const start = Math.round(note.at * rate);
    const length = Math.round((note.duration + 0.05) * rate);
    for (let index = 0; index < length && start + index < out.length; index += 1) {
      const seconds = index / rate;
      let envelope = FLOOR;
      if (seconds < ATTACK) envelope = FLOOR * (peak / FLOOR) ** (seconds / ATTACK);
      else if (seconds < note.duration) {
        envelope = peak * (FLOOR / peak) ** ((seconds - ATTACK) / (note.duration - ATTACK));
      }
      const phase = 2 * Math.PI * note.frequency * seconds;
      const sample = wave(note.type, phase) + PARTIAL_GAIN * Math.sin(PARTIAL * phase);
      out[start + index] = (out[start + index] ?? 0) + envelope * sample;
    }
  }
  return out;
}
