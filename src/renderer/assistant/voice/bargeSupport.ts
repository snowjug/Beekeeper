/**
 * What the page gives the voice system to listen over an answer with: the ring that what is played is written to, and the detector
 * that tells a voice from the answer's own echo by it. There is one of each for the window, as there is one room: the detector learns
 * the noise and the echo of the room in the first half second of an answer and keeps it for the next, so it is not made again for each
 * answer (it is armed again, which clears what it was given and keeps what it learnt). Nothing here is sent anywhere or written to a
 * disk, and the ring never holds more than the last three seconds of what was played.
 */
import { BargeDetector, ReferenceRing } from '@renderer/lib/voice/barge';
import type { BargeSupport } from './system';

export function createBargeSupport(): BargeSupport {
  const detector = new BargeDetector();
  return { ring: new ReferenceRing(), createDetector: () => detector };
}
