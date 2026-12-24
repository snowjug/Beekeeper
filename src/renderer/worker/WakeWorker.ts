import type { Bridge } from '@shared/ipc/bridge';
import type { WorkerConfig, WorkerStatus } from '@shared/ipc/types';
import {
  confirmsPhrase,
  findPhrase,
  phraseMatches,
  type RecognizedWord,
} from '@shared/wake/phrase';
import {
  MIC_ERROR_HELP,
  MicError,
  openMic,
  type MicSession,
  type OpenMicOptions,
} from '@renderer/lib/voice/mic';
import { ModelHost } from '@renderer/lib/voice/recognizer';
import { WakeRecognition, type WakeRecognitionHandlers } from './WakeRecognition';
import { buildGrammar, SpeechGate, type WakeGrammar } from './wake';

/** A recognition session is replaced after this long so its result list never grows unbounded. */
const ROTATE_AFTER_MS = 5 * 60_000;
const COOLDOWN_MS = 3000;
/** The model is released after this long without speech to give its memory back. */
const MODEL_IDLE_MS = 15 * 60_000;
const INVALID_PHRASE = 'The wake phrase is not valid.';

/** What the worker does with a recognition: feed it audio, ask it to finish, hear a part again, let it go. */
export type WakeListener = Pick<WakeRecognition, 'feed' | 'flush' | 'hearAgain' | 'close'>;

/** What the worker takes from the page, so that a test can put its own in place of the microphone and Vosk. */
export interface WakeWorkerDeps {
  openMic: (deviceId: string, options?: OpenMicOptions) => Promise<MicSession>;
  listen: (
    models: ModelHost,
    modelUrl: string,
    grammar: string,
    handlers: WakeRecognitionHandlers,
  ) => WakeListener;
}

const PAGE_DEPS: WakeWorkerDeps = {
  openMic,
  listen: (models, modelUrl, grammar, handlers) =>
    new WakeRecognition(models, modelUrl, grammar, handlers),
};

/** What a listening is made of: another microphone, model or phrase is another listening. */
function signatureOf(config: WorkerConfig): string {
  return JSON.stringify([config.micDeviceId, config.modelUrl, config.phrases]);
}

/**
 * The hidden wake-word listener: microphone -> energy gate -> Vosk with a grammar made of the configured phrase. It
 * runs only while the main process says it should (setting on, model ready, not paused) and reports
 * its state so the tray can show the "armed" icon. A wake is decided on a final result only: the phrase, its first word
 * clearly heard, and heard once more by a grammar that also holds what sounds like it. Audio never leaves this window.
 */
export class WakeWorker {
  private config: WorkerConfig | null = null;
  private paused = false;
  private mic: MicSession | null = null;
  private recognition: WakeListener | null = null;
  private readonly gate = new SpeechGate();
  private readonly models = new ModelHost();
  private runningWith: string | null = null;
  private cooldownUntil = 0;
  /** A second look is under way: results that come meanwhile are the same words or what followed them. */
  private checking = false;
  private rotateTimer: number | null = null;
  private applying = false;
  private again = false;
  /**
   * Counts the stops. What was wanted and is not any more (another configuration, a pause, the wake word turned off) is
   * stopped as that arrives, and not when the reconciliation gets to it, which waits for a start that is under way and its
   * microphone; so is every stop. What a listening says or reports after that carries the number it started with, so it is
   * known to be late and is dropped, and a microphone that opens for a start that was stopped is let go of.
   */
  private version = 0;
  /**
   * The attempt to open the microphone that is under way (a start makes one at a time). A stop gives it up as it is made: what
   * the attempt holds, a stream that the browser gave and the audio that is being set up for it, is let go of at once, and
   * not when the set-up has come to its end, and the attempt fails with the reason of the abort, which is told to nobody.
   */
  private opening: AbortController | null = null;

  constructor(
    private readonly bridge: Bridge<'worker'>,
    private readonly deps: WakeWorkerDeps = PAGE_DEPS,
  ) {}

  setConfig(config: WorkerConfig): void {
    const before = this.target();
    this.config = config;
    if (this.target() !== before) this.stop();
    void this.apply();
  }

  setPaused(paused: boolean): void {
    const before = this.target();
    this.paused = paused;
    if (this.target() !== before) this.stop();
    void this.apply();
  }

  dispose(): void {
    this.stop();
    this.models.release();
  }

  /** What the worker is to listen with now (the microphone, the model and the phrases), or null when it is not to listen. */
  private target(): string | null {
    const { config } = this;
    if (!config?.enabled || !config.modelUrl || this.paused) return null;
    return signatureOf(config);
  }

  /** Reconciles what is running with what the latest config/pause state wants (serialised). */
  private async apply(): Promise<void> {
    if (this.applying) {
      this.again = true;
      return;
    }
    this.applying = true;
    try {
      do {
        this.again = false;
        await this.reconcile();
      } while (this.again);
    } finally {
      this.applying = false;
    }
  }

  private async reconcile(): Promise<void> {
    const config = this.config;
    const wanted = Boolean(config?.enabled && config.modelUrl);
    if (!config || !wanted) {
      this.stop();
      await this.report({ state: 'off' });
      return;
    }
    if (this.paused) {
      this.stop();
      await this.report({ state: 'paused' });
      return;
    }
    const signature = signatureOf(config);
    if (this.mic && this.runningWith === signature) return;
    this.stop();
    await this.start(config, signature);
  }

  private async start(config: WorkerConfig, signature: string): Promise<void> {
    const version = this.version;
    const grammar = buildGrammar(config.phrases, version);
    if (!grammar) {
      await this.report({ state: 'error', message: INVALID_PHRASE }, version);
      return;
    }
    await this.report({ state: 'loading' }, version);
    try {
      const modelUrl = config.modelUrl;
      if (!modelUrl) return;
      // What was wanted may have been taken away while the main process was told that it loads: no microphone is asked for.
      if (version !== this.version) return;
      this.models.cancelRelease();
      const attempt = new AbortController();
      this.opening = attempt;
      let mic: MicSession;
      try {
        mic = await this.deps.openMic(config.micDeviceId, { signal: attempt.signal });
      } finally {
        this.opening = null;
      }
      if (version !== this.version) {
        mic.stop();
        return;
      }
      this.mic = mic;
      this.runningWith = signature;
      this.openSession(modelUrl, grammar);
      mic.onSamples((samples, sampleRate) => {
        const wasOpen = this.gate.isOpen;
        for (const [chunk, rate] of this.gate.push(samples, sampleRate)) {
          this.recognition?.feed(chunk, rate);
        }
        if (wasOpen && !this.gate.isOpen) this.recognition?.flush();
      });
      this.rotateTimer = window.setInterval(
        () => this.openSession(modelUrl, grammar),
        ROTATE_AFTER_MS,
      );
      await this.report({ state: 'armed' }, version);
    } catch (error) {
      // A start that was stopped, its attempt given up with it, fails with the reason of the abort: that is no failure to tell of.
      if (version !== this.version) return;
      this.stop();
      const message =
        error instanceof MicError
          ? MIC_ERROR_HELP[error.kind]
          : error instanceof Error
            ? error.message
            : 'The wake word could not start.';
      await this.report({ state: 'error', message });
    }
  }

  private openSession(modelUrl: string, grammar: WakeGrammar): void {
    this.recognition?.close();
    this.gate.reset();
    this.recognition = this.deps.listen(this.models, modelUrl, grammar.json, {
      onFinal: (text, words) => this.onFinal(text, words, modelUrl, grammar),
      onError: (message) => this.onFailure(message, grammar),
    });
  }

  /**
   * The recognition failed, so nothing is heard any more: the microphone is let go of before the failure is told, and not
   * left open behind a tray icon that says that nothing listens. The same settings can then be run again.
   */
  private onFailure(message: string, grammar: WakeGrammar): void {
    if (grammar.version !== this.version) return;
    this.stop();
    void this.report({ state: 'error', message });
  }

  private onFinal(
    text: string,
    words: readonly RecognizedWord[],
    modelUrl: string,
    grammar: WakeGrammar,
  ): void {
    if (grammar.version !== this.version || this.checking) return;
    if (!phraseMatches({ text, final: true }, grammar.phrase, grammar.aliases)) return;
    const found = findPhrase(words, grammar.phrase, grammar.aliases);
    if (found === null || Date.now() < this.cooldownUntil) return;
    void this.confirm(found, modelUrl, grammar);
  }

  /** The phrase is heard once more, by a grammar that also holds what sounds like it, before it wakes Beekeeper. */
  private async confirm(
    found: { start: number; end: number },
    modelUrl: string,
    grammar: WakeGrammar,
  ): Promise<void> {
    const listening = this.recognition;
    if (!listening) return;
    this.checking = true;
    try {
      const heard = await listening.hearAgain(found.start, found.end, grammar.check);
      if (grammar.version !== this.version) return;
      if (!confirmsPhrase(heard, grammar.phrase, grammar.aliases)) return;
      this.cooldownUntil = Date.now() + COOLDOWN_MS;
      void this.bridge
        .invoke('voice:wakeDetected', { phrase: grammar.phrase })
        .catch(() => undefined);
      // A fresh session forgets the phrase so one utterance cannot trigger twice.
      this.openSession(modelUrl, grammar);
    } finally {
      this.checking = false;
    }
  }

  private stop(): void {
    this.version += 1;
    // A microphone that is being asked for is let go of now, whatever it waits for, and not when it arrives.
    this.opening?.abort();
    this.opening = null;
    if (this.rotateTimer !== null) {
      window.clearInterval(this.rotateTimer);
      this.rotateTimer = null;
    }
    this.mic?.stop();
    this.mic = null;
    this.recognition?.close();
    this.recognition = null;
    this.runningWith = null;
    this.gate.reset();
    this.models.scheduleRelease(MODEL_IDLE_MS);
  }

  /** Tells the main process the state, unless it is from a listening that has been stopped since. */
  private async report(status: WorkerStatus, version = this.version): Promise<void> {
    if (version !== this.version) return;
    await this.bridge
      .invoke('voice:workerStatus', {
        state: status.state,
        ...(status.message ? { message: status.message } : {}),
      })
      .catch(() => undefined);
  }
}
