import type { TranscribeResult } from '@shared/ipc/types';
import { isJunkRequest, isNotSpeech } from '@shared/speech/junk';
import { concatChunks, normalizeLevel, resampleTo16k, WHISPER_RATE } from './audio';
import type { RecognitionHandlers } from './recognizer';

/** Whisper sometimes "hears" these when it is given audio without real speech. */
const PHANTOMS = new Set([
  'you',
  'thank you',
  'thanks',
  'thanks for watching',
  'thank you for watching',
  'bye',
  'okay',
  'ok',
  '.',
  'धन्यवाद',
  'शुक्रिया',
  'thank you very much',
]);

/**
 * What may be said as the answer to a question although a burst of noise is taken for it too, and the least speech that it
 * takes to say: a capture with less than that was the noise, and not those words said (a blip is not a word). "okay" is kept
 * whatever the speech was (c-cor 062026 F5). What a question about what a note or a message should say is answered with
 * ("thank you", "bye") is kept when there was as much speech as the words take, 0.2 s for each. "you", the endings of videos
 * and a full stop are not on it: nobody answers with them, and they are what noise is taken for most.
 */
const PLAUSIBLE_ANSWERS: ReadonlyMap<string, number> = new Map([
  ['okay', 0],
  ['ok', 0],
  ['thank you', 0.4],
  ['thanks', 0.2],
  ['thank you very much', 0.8],
  ['bye', 0.2],
  ['धन्यवाद', 0.2],
  ['शुक्रिया', 0.2],
]);

/** A phantom phrase after less speech than this is noise, and not a request. */
const SHORT_SPEECH_SECONDS = 1.2;

/**
 * Whether the words are what Whisper makes of noise. `answering`: they were asked for as the answer to a question, where the
 * replies that noise is taken for too are what was said when there was speech enough to say them (`speechSeconds`: how much
 * of the capture was speech; a capture of which that is not known has enough).
 */
export function isPhantomTranscript(
  text: string,
  answering = false,
  speechSeconds = Number.POSITIVE_INFINITY,
): boolean {
  const normalized = text
    .toLowerCase()
    .replace(/[\s.!?,।]+$/g, '')
    .replace(/^[\s.!?,।]+/g, '')
    .trim();
  if (normalized === '') return true;
  const least = answering ? PLAUSIBLE_ANSWERS.get(normalized) : undefined;
  if (least !== undefined) return speechSeconds < least;
  if (PHANTOMS.has(normalized)) return true;
  return /^[[(].*[\])]$/.test(normalized);
}

/** Longest recording sent for recognition (the main process accepts 60 s). */
const MAX_SECONDS = 58;
/** Shorter recordings cannot contain a command. */
const MIN_SECONDS = 0.25;

export type Transcribe = (samples: Float32Array<ArrayBuffer>) => Promise<TranscribeResult>;

/**
 * One utterance of Whisper recognition. Whisper decodes a finished recording (it has no streaming
 * mode), so this session buffers the microphone and sends everything when the utterance ends.
 */
export class WhisperRecognitionSession {
  private readonly chunks: Float32Array<ArrayBuffer>[] = [];
  private rate: number = WHISPER_RATE;
  private seconds = 0;
  private result = '';
  private closed = false;

  constructor(
    private readonly transcribe: Transcribe,
    private readonly handlers: RecognitionHandlers,
    /** Seconds of the utterance that were actual speech (from the voice activity detector). */
    private readonly speechSeconds: () => number = () => Number.POSITIVE_INFINITY,
    /** `answering`: the words are the answer to a question that a task asked, which is not a request. */
    private readonly options: { answering?: boolean } = {},
  ) {}

  /** The final text (empty until `finish` ran): Whisper has no live partial results. */
  get text(): string {
    return this.result;
  }

  feed(samples: Float32Array, sampleRate: number): void {
    if (this.closed || this.seconds >= MAX_SECONDS) return;
    this.rate = sampleRate;
    this.chunks.push(samples.slice());
    this.seconds += samples.length / sampleRate;
  }

  async finish(): Promise<string> {
    if (this.closed) return this.result;
    const audio = normalizeLevel(resampleTo16k(concatChunks(this.chunks), this.rate));
    this.chunks.length = 0;
    if (audio.length < MIN_SECONDS * WHISPER_RATE) return '';
    try {
      const { text } = await this.transcribe(audio);
      const clean = text.trim();
      const speech = this.speechSeconds();
      // Sounds, subtitle lines and words in a loop are no speech. A request that noise is taken for ("thank you", "you") is dropped however long the noise was; an answer to a question keeps such a
      // phrase when there was speech enough to say it.
      const dropped =
        this.options.answering === true
          ? isNotSpeech(clean) ||
            (isPhantomTranscript(clean, true, speech) && speech < SHORT_SPEECH_SECONDS)
          : isJunkRequest(clean);
      this.result = dropped ? '' : clean;
    } catch (error) {
      this.handlers.onError(error instanceof Error ? error.message : 'Recognition failed.');
      this.result = '';
    }
    return this.result;
  }

  close(): void {
    this.closed = true;
    this.chunks.length = 0;
  }
}
