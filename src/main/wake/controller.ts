import type { Logger } from '@shared/logger';
import type { WorkerConfig, WorkerStatus } from '@shared/ipc/types';
import type { Settings } from '@shared/settings';
import { DEFAULT_WAKE_PHRASE, normalizePhrase } from '@shared/wake/phrase';

/** Everything the controller needs from the app; injected so the decision logic is unit tested. */
export interface WakeWordDeps {
  getSettings: () => Settings;
  /** App-protocol URL of the voice model, null until it is downloaded and verified. */
  modelUrl: () => string | null;
  /** The phrase the user chose; empty or missing means the built-in one. It never turns the wake word on. */
  wakePhrase?: () => string | null | undefined;
  worker: {
    /** Creates the hidden worker window if needed and sends it the configuration. */
    run: (config: WorkerConfig, paused: boolean) => void;
    /** Closes the worker window (and with it the microphone). */
    stop: () => void;
  };
  publish: (status: WorkerStatus) => void;
  setArmed: (armed: boolean) => void;
  /** Opens the assistant bar and starts listening. */
  wake: () => void;
  batterySaverOn: () => Promise<boolean>;
  logger: Logger;
}

const INVALID_PHRASE = 'The wake phrase is not valid. Choose another one in Settings > Voice.';
const MICROPHONE_OFF = 'The microphone is switched off in Settings > Guardian.';
const WORKER_GONE =
  'The wake word stopped unexpectedly. Switch it off and on again in Settings > Voice.';

/**
 * Decides when the wake-word worker runs (spec 4.3): only when the setting is on and the voice model
 * is ready, paused while the assistant bar is open (one microphone user at a time) and while Windows
 * Battery Saver is on (if the user wants that). It also relays what the worker reports.
 */
export class WakeWordController {
  private reported: WorkerStatus = { state: 'off' };
  private assistantOpen = false;
  private saverOn = false;
  private disposed = false;

  constructor(private readonly deps: WakeWordDeps) {}

  get status(): WorkerStatus {
    return this.reported;
  }

  /** Re-evaluates everything: call after settings, model state, power or assistant changes. */
  evaluate(): void {
    if (this.disposed) return;
    const { voice } = this.deps.getSettings();
    const modelUrl = this.deps.modelUrl();

    if (!voice.wakeWord) {
      this.shutDown({ state: 'off' });
      return;
    }
    if (!voice.microphoneAllowed) {
      this.shutDown({ state: 'off', message: MICROPHONE_OFF });
      return;
    }
    if (modelUrl === null) {
      this.shutDown({ state: 'off', message: 'Download the voice model to use the wake word.' });
      return;
    }
    const phrase = this.phrase();
    if (phrase === null) {
      this.shutDown({ state: 'off', message: INVALID_PHRASE });
      return;
    }
    const paused = this.pausedNow();
    this.deps.worker.run(
      { enabled: true, micDeviceId: voice.micDeviceId, modelUrl, phrases: [phrase] },
      paused,
    );
    if (paused && this.reported.state === 'armed') this.publish({ state: 'paused' });
  }

  /** The bar opened or closed: the worker lets go of the microphone while the bar listens. */
  setAssistantOpen(open: boolean): void {
    this.assistantOpen = open;
    this.evaluate();
  }

  /** Re-reads Battery Saver (call on power events); cheap no-op when the pause option is off. */
  async refreshPower(): Promise<void> {
    const { voice } = this.deps.getSettings();
    const next =
      voice.wakeWord && voice.wakeWordPauseOnBatterySaver
        ? await this.deps.batterySaverOn()
        : false;
    if (next === this.saverOn) return;
    this.saverOn = next;
    this.evaluate();
  }

  /** Whether the worker is to be paused right now: the bar is open, or Battery Saver is on and the user wants it to pause. */
  private pausedNow(): boolean {
    const { voice } = this.deps.getSettings();
    return this.assistantOpen || (voice.wakeWordPauseOnBatterySaver && this.saverOn);
  }

  /** Status from the worker window. */
  handleStatus(status: WorkerStatus): void {
    const { voice } = this.deps.getSettings();
    // A worker that is being closed may still say what it heard a moment before.
    if (!voice.wakeWord || !voice.microphoneAllowed) return;
    // What the worker says goes to Settings with the status; it is not logged, since it can hold a path or a device.
    if (status.state === 'error') this.deps.logger.warn('Wake word error');
    // The worker may say that it is armed a moment after the pause that it was told of: while that holds it is not, and a wake that
    // it hears is not one.
    this.publish(status.state === 'armed' && this.pausedNow() ? { state: 'paused' } : status);
  }

  /**
   * The worker reports a wake. It counts only while the wake word is armed: a worker that is paused, starting or
   * stopped may still send what it heard a moment before. When it says which phrase it heard, that has to be the phrase
   * that is listened for now, so that a wake from before the phrase was edited does not open the bar.
   */
  handleDetected(detected: { phrase?: string } = {}): void {
    const { voice } = this.deps.getSettings();
    if (!voice.wakeWord || this.assistantOpen || this.reported.state !== 'armed') return;
    if (detected.phrase !== undefined && detected.phrase !== this.phrase()) return;
    this.deps.logger.info('Wake word detected');
    this.deps.wake();
  }

  /** The page of the worker is gone (it crashed or was closed): what it listened with is gone with it. */
  workerGone(): void {
    if (['starting', 'armed', 'paused'].includes(this.reported.state)) {
      this.publish({ state: 'off', message: WORKER_GONE });
    }
  }

  dispose(): void {
    this.disposed = true;
    this.deps.worker.stop();
    this.publish({ state: 'off' });
  }

  private shutDown(status: WorkerStatus): void {
    this.deps.worker.stop();
    this.publish(status);
  }

  /** The phrase to listen for: the chosen one as it is kept, or the built-in one; null when the chosen one is not valid. */
  private phrase(): string | null {
    const chosen = this.deps.wakePhrase?.()?.trim();
    if (!chosen) return DEFAULT_WAKE_PHRASE;
    const checked = normalizePhrase(chosen);
    return checked.ok ? checked.phrase : null;
  }

  private publish(status: WorkerStatus): void {
    const unchanged =
      status.state === this.reported.state && status.message === this.reported.message;
    this.reported = status;
    this.deps.setArmed(status.state === 'armed');
    if (!unchanged) this.deps.publish(status);
  }
}
