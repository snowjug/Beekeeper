import type { KaldiRecognizer, Model } from 'vosk-browser';
import type { RecognizedWord } from '@shared/wake/phrase';
import type { ModelHost } from '@renderer/lib/voice/recognizer';

const MAX_QUEUED_SECONDS = 30;
/** The audio that is kept for a second look: a phrase is over a moment after its final result. */
const KEPT_SECONDS = 12;
/** What is heard again around the words of a phrase, and the silence put around that, both as measured. */
const MARGIN_SECONDS = 0.35;
const PADDING_SECONDS = 0.2;
const CHECK_TIMEOUT_MS = 3000;

export interface WakeRecognitionHandlers {
  /** What the recognizer made of a finished utterance (never empty), with each word's confidence and place in the audio. */
  onFinal(text: string, words: readonly RecognizedWord[]): void;
  onError(message: string): void;
}

/**
 * Listens for the wake phrase with the grammar it is given. A dictation session shows what is heard while it is still
 * being said; this one hands on only what the recognizer has finished, so that a result that is still changing can never
 * wake Beekeeper. Audio fed before the model has loaded is kept and replayed. The last seconds of audio are kept too, so
 * that a phrase can be heard a second time.
 */
export class WakeRecognition {
  private model: Model | null = null;
  private recognizer: KaldiRecognizer | null = null;
  private queue: Array<[Float32Array, number]> = [];
  private queuedSeconds = 0;
  private flushWhenReady = false;
  private closed = false;
  /** The chunks that the recognizer was fed, newest last, with where each began: its words are timed on that count. */
  private kept: Array<{ at: number; samples: Float32Array }> = [];
  private fed = 0;
  private rate: number;

  constructor(
    host: Pick<ModelHost, 'load'>,
    modelUrl: string,
    grammar: string,
    private readonly handlers: WakeRecognitionHandlers,
    sampleRate = 16_000,
  ) {
    this.rate = sampleRate;
    host
      .load(modelUrl)
      .then((model) => {
        if (this.closed) return;
        const recognizer = new model.KaldiRecognizer(sampleRate, grammar);
        recognizer.setWords(true);
        recognizer.on('result', (message) => {
          if (this.closed || message.event !== 'result') return;
          const text = message.result.text.trim();
          if (text) this.handlers.onFinal(text, message.result.result ?? []);
        });
        recognizer.on('error', (message) => {
          if (!this.closed && message.event === 'error') this.handlers.onError(message.error);
        });
        this.model = model;
        this.recognizer = recognizer;
        for (const [samples, rate] of this.queue) this.accept(samples, rate);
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
      this.accept(samples, sampleRate);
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

  /**
   * The audio between `start` and `end` (seconds, as the words of a result give them), heard again with `grammar` by a
   * recognizer of its own. Empty when it cannot be heard: nothing is kept of it, or the recognizer fails or is slow.
   */
  hearAgain(start: number, end: number, grammar: string): Promise<string> {
    const { model } = this;
    const audio = this.segment(start - MARGIN_SECONDS, end + MARGIN_SECONDS);
    if (!model || this.closed || audio === null) return Promise.resolve('');
    const recognizer = new model.KaldiRecognizer(this.rate, grammar);
    return new Promise<string>((resolve) => {
      const texts: string[] = [];
      // The one chunk is answered once, and the request for the final result once more.
      let replies = 0;
      const done = (): void => {
        window.clearTimeout(timer);
        try {
          recognizer.remove();
        } catch {
          // The worker may already be gone when the model was released.
        }
        resolve(texts.join(' ').trim());
      };
      const timer = window.setTimeout(done, CHECK_TIMEOUT_MS);
      const answered = (text: string): void => {
        if (text) texts.push(text);
        replies += 1;
        if (replies === 2) done();
      };
      recognizer.on('result', (message) => {
        if (message.event === 'result') answered(message.result.text);
      });
      recognizer.on('partialresult', () => answered(''));
      recognizer.on('error', done);
      recognizer.acceptWaveformFloat(audio, this.rate);
      recognizer.retrieveFinalResult();
    });
  }

  close(): void {
    this.closed = true;
    this.queue = [];
    this.kept = [];
    try {
      this.recognizer?.remove();
    } catch {
      // The worker may already be gone when the model was released.
    }
    this.recognizer = null;
  }

  private accept(samples: Float32Array, sampleRate: number): void {
    this.recognizer?.acceptWaveformFloat(samples, sampleRate);
    this.rate = sampleRate;
    this.kept.push({ at: this.fed, samples });
    this.fed += samples.length;
    const from = this.fed - KEPT_SECONDS * sampleRate;
    let oldest = this.kept[0];
    while (oldest && oldest.at + oldest.samples.length < from) {
      this.kept.shift();
      oldest = this.kept[0];
    }
  }

  /** The kept audio between two times, with silence around it; null when none of it is kept. */
  private segment(start: number, end: number): Float32Array | null {
    const first = Math.max(0, Math.floor(start * this.rate));
    const last = Math.min(this.fed, Math.ceil(end * this.rate));
    const pad = Math.round(PADDING_SECONDS * this.rate);
    const audio = new Float32Array(Math.max(0, last - first) + 2 * pad);
    let found = false;
    for (const { at, samples } of this.kept) {
      const from = Math.max(first, at);
      const to = Math.min(last, at + samples.length);
      if (from >= to) continue;
      audio.set(samples.subarray(from - at, to - at), pad + from - first);
      found = true;
    }
    return found ? audio : null;
  }
}
