import type { KaldiRecognizer } from 'vosk-browser';
import type { ModelHost } from '@renderer/lib/voice/recognizer';

const MAX_QUEUED_SECONDS = 30;

export interface WakeRecognitionHandlers {
  /** What the recognizer made of a finished utterance (never empty). */
  onFinal(text: string): void;
  onError(message: string): void;
}

/**
 * Listens for the wake phrase with the grammar it is given. A dictation session shows what is heard while it is still
 * being said; this one hands on only what the recognizer has finished, so that a result that is still changing can never
 * wake Beekeeper. Audio fed before the model has loaded is kept and replayed.
 */
export class WakeRecognition {
  private recognizer: KaldiRecognizer | null = null;
  private queue: Array<[Float32Array, number]> = [];
  private queuedSeconds = 0;
  private flushWhenReady = false;
  private closed = false;

  constructor(
    host: Pick<ModelHost, 'load'>,
    modelUrl: string,
    grammar: string,
    private readonly handlers: WakeRecognitionHandlers,
    sampleRate = 16_000,
  ) {
    host
      .load(modelUrl)
      .then((model) => {
        if (this.closed) return;
        const recognizer = new model.KaldiRecognizer(sampleRate, grammar);
        recognizer.on('result', (message) => {
          if (this.closed || message.event !== 'result') return;
          const text = message.result.text.trim();
          if (text) this.handlers.onFinal(text);
        });
        recognizer.on('error', (message) => {
          if (!this.closed && message.event === 'error') this.handlers.onError(message.error);
        });
        this.recognizer = recognizer;
        for (const [samples, rate] of this.queue) recognizer.acceptWaveformFloat(samples, rate);
        this.queue = [];
        if (this.flushWhenReady) recognizer.retrieveFinalResult();
      })
      .catch((error: unknown) => {
        if (this.closed) return;
        this.handlers.onError(
          error instanceof Error ? error.message : 'The voice model could not be loaded.',
        );
      });
  }

  feed(samples: Float32Array, sampleRate: number): void {
    if (this.recognizer) {
      this.recognizer.acceptWaveformFloat(samples, sampleRate);
      return;
    }
    this.queuedSeconds += samples.length / sampleRate;
    if (this.queuedSeconds <= MAX_QUEUED_SECONDS) this.queue.push([samples, sampleRate]);
  }

  /** The speech is over: asks for the final result of what was heard instead of waiting for the recognizer to decide. */
  flush(): void {
    if (this.recognizer) this.recognizer.retrieveFinalResult();
    else this.flushWhenReady = true;
  }

  close(): void {
    this.closed = true;
    this.queue = [];
    try {
      this.recognizer?.remove();
    } catch {
      // The worker may already be gone when the model was released.
    }
    this.recognizer = null;
  }
}
