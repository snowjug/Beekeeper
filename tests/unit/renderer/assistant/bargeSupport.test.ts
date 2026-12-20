import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createBargeSupport } from '@renderer/assistant/voice/bargeSupport';
import { BargeDetector, ReferenceRing } from '@renderer/lib/voice/barge';

describe('what the page gives the voice system to listen over an answer with', () => {
  it('is one detector for the window, which every answer is judged by: what it learnt of the room is kept for the next answer', () => {
    const support = createBargeSupport();
    const first = support.createDetector();
    expect(first).toBeInstanceOf(BargeDetector);
    expect(support.createDetector()).toBe(first);
  });

  it('is a ring and a detector of its own for each window, with a ring that keeps the last three seconds at the rate of the microphone frames', () => {
    const one = createBargeSupport();
    const other = createBargeSupport();
    expect(one.ring).toBeInstanceOf(ReferenceRing);
    expect(one.ring).not.toBe(other.ring);
    expect(one.createDetector()).not.toBe(other.createDetector());
    const ring = one.ring as ReferenceRing;
    expect(ring.sampleRate).toBe(16_000);
    expect(ring.capacity).toBe(3 * 16_000);
  });

  // The entry of the window runs when it is read (it makes the voice system and the controller), so what it is made with is read from
  // its text: a window that is not given this listens over nothing.
  it('is what the assistant window makes its voice system with', () => {
    const entry = readFileSync(
      join(process.cwd(), 'src', 'renderer', 'assistant', 'main.tsx'),
      'utf8',
    );
    expect(entry).toMatch(/import \{ createBargeSupport \} from '\.\/voice\/bargeSupport';/);
    expect(entry).toMatch(/createVoiceSystem\(\{[^}]*\bbarge: createBargeSupport\(\),[^}]*\}\);/s);
  });
});
