/**
 * Whether the bar is speaking. The voice is in the window of the bar, so the main process only knows what the bar tells
 * it (when it starts and when it ends). A stop that interrupts speech counts it: that is what makes a stop that did
 * nothing else a stop that reached something, so it is written in the audit log and "Stop now" says it stopped one thing.
 */
import type { EmergencyStop } from '../guardian/stop';
import { STOP_OPERATIONS } from '../guardian/stopReport';

export class SpeechActivity {
  private speaking = false;

  /** The bar started speaking, or finished. */
  set(speaking: boolean): void {
    this.speaking = speaking;
  }

  /** What the stop interrupts: 1 when the bar was speaking, and no speech after that; 0 when it was not. */
  take(): number {
    const was = this.speaking;
    this.speaking = false;
    return was ? 1 : 0;
  }
}

/**
 * Puts the speech of the bar into what a stop cancels. The bar is told to stop whatever was said (what it says about
 * itself may be a moment old), and the stop counts one only when the bar was speaking. Returns the function that takes
 * it out again.
 */
export function registerSpeechStop(
  stop: Pick<EmergencyStop, 'register'>,
  speech: SpeechActivity,
  tellTheBar: () => void,
): () => void {
  return stop.register({
    id: STOP_OPERATIONS.speech,
    cancel: () => {
      tellTheBar();
      return speech.take();
    },
  });
}
