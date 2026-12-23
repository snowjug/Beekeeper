import type { KaldiRecognizer, Model } from 'vosk-browser';

/** The model (~150 MB in memory) is dropped after this much idle time to keep RAM low: the three minutes that README.md and PRIVACY.md promise. */
export const MODEL_IDLE_RELEASE_MS = 3 * 60 * 1000;

/**
 * Lazily loads the Vosk model from the app protocol and keeps one instance alive. vosk-browser is
 * a large WASM bundle, so it is only imported the first time speech recognition is needed.
 */
export class ModelHost {
  private model: Model | null = null;
  private pending: Promise<Model> | null = null;
  private loadedUrl: string | null = null;
  private releaseTimer: number | null = null;

  get isLoaded(): boolean {
    return this.model !== null;
  }

  async load(url: string): Promise<Model> {
    this.cancelRelease();
    if (this.loadedUrl === url) {
      if (this.model) return this.model;
      if (this.pending) return this.pending;
    }
    this.release();
    this.loadedUrl = url;
    const promise = import('vosk-browser').then(({ createModel }) => createModel(url, -1));
    this.pending = promise;
    try {
      const model = await promise;
      if (this.pending === promise) this.model = model;
      else model.terminate();
      return model;
    } catch (error) {
      if (this.pending === promise) {
        this.pending = null;
        this.loadedUrl = null;
      }
      throw error;
    }
  }

  /** Frees the model after `delayMs` of inactivity (cancelled by the next `load`). */
  scheduleRelease(delayMs: number = MODEL_IDLE_RELEASE_MS): void {
    this.cancelRelease();
    this.releaseTimer = window.setTimeout(() => this.release(), delayMs);
  }

  cancelRelease(): void {
    if (this.releaseTimer !== null) {
      window.clearTimeout(this.releaseTimer);
      this.releaseTimer = null;
    }
  }

  release(): void {
    this.cancelRelease();
    this.model?.terminate();
    this.model = null;
    this.pending = null;
    this.loadedUrl = null;
  }
}

export interface RecognitionHandlers {
  /** Everything recognised so far in this session (finished chunks + live partial words). */
  onText(text: string): void;
  onError(message: string): void;
}

const MAX_QUEUED_SECONDS = 30;

/**
 * One utterance worth of recognition. Audio fed before the model finished loading is queued and
 * replayed (recognition is faster than real time), so nothing the user said is lost.
 */
export class RecognitionSession {
  private recognizer: KaldiRecognizer | null = null;
  private readonly finished: string[] = [];
  private partial = '';
  private queue: Array<[Float32Array, number]> = [];
  private queuedSeconds = 0;
  private readonly ready: Promise<void>;
  /** Chunks of audio that the recognizer has not answered yet: each is answered once (a "result" at a pause, else a "partialresult"), and the end of the words once more. */
  private unanswered = 0;
  private onAnswer: ((last: boolean) => void) | null = null;
  private closed = false;

  constructor(
    host: ModelHost,
    modelUrl: string,
    private readonly handlers: RecognitionHandlers,
    grammar?: string,
    sampleRate = 16_000,
  ) {
    this.ready = host
      .load(modelUrl)
      .then((model) => {
        if (this.closed) return;
        const recognizer = new model.KaldiRecognizer(sampleRate, grammar);
        recognizer.on('result', (message) => {
          if (message.event !== 'result') return;
          const last = this.answered();
          const text = message.result.text.trim();
          if (text) this.finished.push(text);
          this.partial = '';
          this.emit();
          this.onAnswer?.(last);
        });
        recognizer.on('partialresult', (message) => {
          if (message.event !== 'partialresult') return;
          this.answered();
          this.partial = message.result.partial.trim();
          this.emit();
          this.onAnswer?.(false);
        });
        recognizer.on('error', (message) => {
          if (message.event !== 'error') return;
          this.answered();
          this.handlers.onError(message.error);
        });
        this.recognizer = recognizer;
        for (const [samples, rate] of this.queue) this.accept(recognizer, samples, rate);
        this.queue = [];
      })
      .catch((error: unknown) => {
        this.handlers.onError(
          error instanceof Error ? error.message : 'The voice model could not be loaded.',
        );
      });
  }

  /** Everything recognised so far. */
  get text(): string {
    return [...this.finished, this.partial].filter(Boolean).join(' ').trim();
  }

  feed(samples: Float32Array, sampleRate: number): void {
    if (this.closed) return;
    if (this.recognizer) {
      this.accept(this.recognizer, samples, sampleRate);
      return;
    }
    this.queuedSeconds += samples.length / sampleRate;
    if (this.queuedSeconds <= MAX_QUEUED_SECONDS) this.queue.push([samples, sampleRate]);
  }

  /**
   * Flushes the recognizer and returns the final text of the utterance. It waits for the answer to that, not for a pause of the audio that still waits (a slow machine, or words said while the
   * model loaded), and gives up `timeoutMs` after the last answer.
   */
  async finish(timeoutMs = 3000): Promise<string> {
    await this.ready;
    const recognizer = this.recognizer;
    if (!recognizer || this.closed) return this.finalText();
    await new Promise<void>((resolve) => {
      let timer = window.setTimeout(resolve, timeoutMs);
      this.onAnswer = (last) => {
        window.clearTimeout(timer);
        if (last) resolve();
        else timer = window.setTimeout(resolve, timeoutMs);
      };
      recognizer.retrieveFinalResult();
    });
    this.onAnswer = null;
    return this.finalText();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.queue = [];
    try {
      this.recognizer?.remove();
    } catch {
      // The worker may already be gone when the model was released.
    }
    this.recognizer = null;
  }

  private accept(recognizer: KaldiRecognizer, samples: Float32Array, sampleRate: number): void {
    this.unanswered += 1;
    recognizer.acceptWaveformFloat(samples, sampleRate);
  }

  /** Counts an answer, and says whether it was the one to the end of the words: every chunk was answered before it. */
  private answered(): boolean {
    const last = this.unanswered === 0;
    this.unanswered = Math.max(0, this.unanswered - 1);
    return last;
  }

  private finalText(): string {
    return [...this.finished, this.partial].filter(Boolean).join(' ').trim();
  }

  private emit(): void {
    this.handlers.onText(this.text);
  }
}
