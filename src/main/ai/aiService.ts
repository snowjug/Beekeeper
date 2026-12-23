import type { ConversationTurn } from '@shared/cards';
import type { CircleTranslateResult, TranslateCode, Translator } from '@shared/circle/translate';
import { failureForLog } from '@shared/failure';
import type { AiTestResult, SpeechTokenResult, StreamEvent } from '@shared/ipc/types';
import type { Logger } from '@shared/logger';
import type { Settings } from '@shared/settings';
import type { AnswerStreamer } from '../assistant/assistantService';
import { MAX_REPLY_CHARS, parseTranslations, translationMessages } from '../circle/translation';
import type { AzureEnv } from '../env';
import type { AzureOpenAiClient, AzureOpenAiConfig } from './azureOpenAi';
import { resolveAzureConfig } from './azureConfig';
import type { ChatRequest, FinishReason } from './chat';
import type { ChatRunner, RunOptions } from './chatRunner';
import { AiError, describeFailure } from './errors';
import { describeFallback } from './fallback';
import { buildMessages, buildVisionMessages, type PromptStyle } from './prompt';

const SPEECH_TOKEN_TTL_MS = 9 * 60_000;
const SPEECH_TIMEOUT_MS = 10_000;
/** The most a connection test of a language model may take, a slow local model included. */
const PROVIDER_TEST_TIMEOUT_MS = 45_000;
const REGION = /^[a-z0-9-]{1,40}$/i;
/** What the user is told when an answer ran out of room: what there is of it is shown, and it is not the whole. */
const CUT_OFF_NOTICE = 'The answer was cut off: the model ran out of room.';
/** What a question about a picture asks of a model, for the answer and for whether there is anyone to give it. */
const PICTURE_QUESTION: RunOptions = { needs: ['vision'] };
/**
 * A translation is a quick task. It sends no sampling settings or length limit: reasoning models refuse them, and the
 * reply is bounded while it streams.
 */
const TRANSLATION_RUN: RunOptions = { mode: 'fast' };

function unreadableTranslation(reason: FinishReason): string {
  if (reason === 'filtered') return 'The model declined to translate this text.';
  if (reason === 'length') {
    return 'The model ran out of room before it finished. Select less text and try again.';
  }
  return 'The reply of the model could not be read as a translation.';
}

export interface SecretReader {
  get(name: 'speech' | 'openai'): string | null;
}

export interface AiServiceDeps {
  /** Tests the connection of the Azure deployment (Settings > AI). */
  client: AzureOpenAiClient;
  /** Answers with whichever language model is set up: router, fallback, usage and spending limit. */
  chat: ChatRunner;
  fetch: typeof fetch;
  settings: () => Settings;
  keys: SecretReader;
  /** Defaults from environment variables / .env; Settings values win. */
  env: AzureEnv;
  logger: Logger;
  now?: () => number;
}

export interface VisionRequest {
  /** PNG bytes of the circled region. */
  png: Buffer;
  question: string | undefined;
  streamId: string;
}

export type VisionEmit = (event: {
  streamId: string;
  delta?: string;
  /** A word to the user about the answer as it is (another model took over, or it was cut off): shown with it, and not part of it. */
  notice?: string;
  done?: boolean;
  error?: string;
}) => void;

/** Where the pieces of an answer go: a card in the bar, or the Circle to Search overlay. */
interface AnswerSink {
  delta: (text: string) => void;
  /** Which model answers, and why another one took over. */
  source: (source: { model?: string; notice?: string }) => void;
  /** The answer ran out of room: what there is of it was shown, and the user is told that it is not the whole. */
  cutOff: () => void;
  done: () => void;
  error: (message: string) => void;
}

/**
 * Optional cloud features. Everything here is main-process only: keys are read from secure storage
 * at call time and never returned to a renderer; the Speech SDK in the assistant window only
 * receives a short-lived token.
 */
export class AiService implements AnswerStreamer {
  private speechCache: {
    token: string;
    region: string;
    keyHint: string;
    expiresAt: number;
  } | null = null;

  constructor(private readonly deps: AiServiceDeps) {}

  /** Endpoint + deployment + key are present and valid (the user's toggle is checked separately). */
  openAiConfig(): AzureOpenAiConfig | null {
    return resolveAzureConfig(this.deps.settings(), this.deps.keys, this.deps.env);
  }

  isConfigured(): boolean {
    return this.deps.chat.isAvailable();
  }

  /**
   * Some model could answer a question about a picture now. `isConfigured` only says that one could answer a question
   * of words: a model that cannot look at pictures is configured and still cannot answer this. The router is asked what
   * `askAboutImage` asks it, so what it knows of each model decides, as it will when the question is asked.
   */
  canAskAboutImage(): boolean {
    return this.deps.chat.isAvailable(PICTURE_QUESTION);
  }

  /** The model that would be asked first: the card shows it until another one takes over. */
  modelName(): string {
    return this.deps.chat.firstModel();
  }

  /** How answers should sound, as the settings say right now: a change counts from the next question. */
  private style(): PromptStyle {
    const { personality, instructions } = this.deps.settings().ai;
    return { personality, instructions };
  }

  async stream(
    request: { cardId: string; prompt: string; turns: readonly ConversationTurn[] },
    signal: AbortSignal,
    emit: (event: StreamEvent) => void,
  ): Promise<void> {
    const { cardId } = request;
    await this.answer(
      { messages: buildMessages(request.prompt, request.turns, this.style()) },
      signal,
      {},
      {
        delta: (delta) => emit({ cardId, delta }),
        source: (source) => emit({ cardId, ...source }),
        cutOff: () => emit({ cardId, notice: CUT_OFF_NOTICE }),
        done: () => emit({ cardId, done: true }),
        error: (message) => emit({ cardId, error: message }),
      },
    );
  }

  /** Streams an answer about a circled screenshot region (Circle to Search "Ask about this"). */
  async askAboutImage(
    request: VisionRequest,
    signal: AbortSignal,
    emit: VisionEmit,
  ): Promise<void> {
    const { streamId } = request;
    await this.answer(
      { messages: buildVisionMessages(request.png, request.question, this.style()) },
      signal,
      PICTURE_QUESTION,
      {
        delta: (delta) => emit({ streamId, delta }),
        // The overlay shows one answer: which model gave it does not matter there. That another one took over, and why, does: it is told
        // in the words of the bar, when the runner says it, which is before the model that took over has written anything.
        source: ({ notice }) => {
          if (notice !== undefined) emit({ streamId, notice });
        },
        cutOff: () => emit({ streamId, notice: CUT_OFF_NOTICE }),
        done: () => emit({ streamId, done: true }),
        error: (message) => emit({ streamId, error: message }),
      },
    );
  }

  /** The model that "Translate here" would use (VI-01), or null when none can answer. */
  translator(): Translator | null {
    const first = this.deps.chat.first(TRANSLATION_RUN);
    return first === null ? null : { model: first.model, local: first.local === true };
  }

  /**
   * Translates pieces of text that were read from a screen (Circle to Search, VI-01). The reply is read as it arrives
   * and stopped when it grows far beyond what a translation needs. What goes wrong is in the result. `onThisPc` holds
   * the run to a model on this PC: the user was told that the text would stay here.
   */
  async translate(
    pieces: readonly string[],
    language: TranslateCode,
    signal: AbortSignal,
    { onThisPc = false }: { onThisPc?: boolean } = {},
  ): Promise<CircleTranslateResult> {
    const stopped: CircleTranslateResult = { ok: false, message: 'Stopped.' };
    const runaway = new AbortController();
    let reply = '';
    let used: Translator = { model: '', local: false };
    let notice: string | undefined;
    let reason: FinishReason = 'stop';
    try {
      const run = this.deps.chat.run(
        { messages: translationMessages(pieces, language) },
        AbortSignal.any([signal, runaway.signal]),
        onThisPc ? { ...TRANSLATION_RUN, localOnly: true } : TRANSLATION_RUN,
      );
      for await (const event of run) {
        if (signal.aborted) return stopped;
        if (event.type === 'text') {
          reply += event.delta;
          if (reply.length > MAX_REPLY_CHARS) {
            runaway.abort();
            return {
              ok: false,
              message: 'The model wrote far more than a translation needs, so it was stopped.',
            };
          }
        } else if (event.type === 'provider') {
          used = { model: event.info.model, local: event.info.local === true };
        } else if (event.type === 'fallback') notice = describeFallback(event);
        else if (event.type === 'done') reason = event.reason;
      }
      if (signal.aborted) return stopped;
      const translations = parseTranslations(reply, pieces.length);
      if (translations === null) return { ok: false, message: unreadableTranslation(reason) };
      return {
        ok: true,
        translations,
        ...used,
        ...(notice === undefined ? {} : { notice }),
        cut: reason === 'length',
        held: 0,
      };
    } catch (error) {
      if (signal.aborted) return stopped;
      this.deps.logger.warn('Translation failed', failureForLog(error));
      return { ok: false, message: describeFailure(error) };
    }
  }

  /** Tests one language-model provider (the Azure deployment or one the user added) with a tiny question. */
  testProvider(id: string): Promise<AiTestResult> {
    return this.deps.chat.test(id, AbortSignal.timeout(PROVIDER_TEST_TIMEOUT_MS));
  }

  async test(service: 'speech' | 'openai'): Promise<AiTestResult> {
    if (service === 'openai') {
      const config = this.openAiConfig();
      if (!config) {
        return { ok: false, message: 'Enter the endpoint, deployment name and API key first.' };
      }
      return this.deps.client.test(config);
    }
    const started = Date.now();
    const result = await this.fetchSpeechToken(true);
    if (typeof result === 'string') return { ok: false, message: result };
    return {
      ok: true,
      message: `Connected to Azure Speech in "${result.region}".`,
      latencyMs: Date.now() - started,
    };
  }

  /** Short-lived token for the Speech SDK; null when Azure Speech is not configured. */
  async speechToken(): Promise<SpeechTokenResult | null> {
    if (!this.deps.settings().ai.useAzureSpeech) return null;
    const result = await this.fetchSpeechToken(false);
    // The request to Azure takes seconds, and the switch can be turned off, or the key deleted, in them: what is handed over is what is
    // allowed when it is handed over, and not what was allowed when the request was made.
    if (!this.deps.settings().ai.useAzureSpeech || !this.deps.keys.get('speech')) return null;
    return typeof result === 'string' ? null : result;
  }

  /** Runs a request on the models that are set up and hands what comes back to the sink. */
  private async answer(
    request: ChatRequest,
    signal: AbortSignal,
    options: RunOptions,
    sink: AnswerSink,
  ): Promise<void> {
    try {
      for await (const event of this.deps.chat.run(request, signal, options)) {
        // Whatever still arrives after a cancel is not shown: the user asked for the answer to stop.
        if (signal.aborted) break;
        if (event.type === 'text') sink.delta(event.delta);
        else if (event.type === 'provider') sink.source({ model: event.info.model });
        else if (event.type === 'fallback') sink.source({ notice: describeFallback(event) });
        // An answer that ran out of room is shown as far as it goes, and said to be cut off.
        else if (event.type === 'done' && event.reason === 'length') sink.cutOff();
      }
      sink.done();
    } catch (error) {
      this.finishWithError(error, sink.error, sink.done);
    }
  }

  private finishWithError(
    error: unknown,
    onError: (message: string) => void,
    onAbort: () => void,
  ): void {
    if (error instanceof AiError && error.kind === 'aborted') {
      onAbort();
      return;
    }
    this.deps.logger.warn('AI request failed', failureForLog(error));
    onError(describeFailure(error));
  }

  /** Returns the token, or a user-facing reason string when it cannot be issued. */
  private async fetchSpeechToken(force: boolean): Promise<SpeechTokenResult | string> {
    const { ai } = this.deps.settings();
    const region = (ai.speechRegion || this.deps.env.speechRegion || '').trim();
    const key = this.deps.keys.get('speech');
    if (!key || !region) return 'Enter the Speech region and key first.';
    if (!REGION.test(region)) return 'The Speech region looks invalid (for example "westeurope").';

    const now = (this.deps.now ?? Date.now)();
    const hint = `${region}:${key.length}:${key.slice(-4)}`;
    const cached = this.speechCache;
    if (!force && cached && cached.keyHint === hint && cached.expiresAt > now + 30_000) {
      return { token: cached.token, region: cached.region, expiresAt: cached.expiresAt };
    }

    try {
      const response = await this.deps.fetch(
        `https://${region}.api.cognitive.microsoft.com/sdk/token/issueToken`,
        {
          method: 'POST',
          headers: { 'Ocp-Apim-Subscription-Key': key },
          // The key goes to that one address and nowhere else.
          redirect: 'error',
          signal: AbortSignal.timeout(SPEECH_TIMEOUT_MS),
        },
      );
      if (response.status === 401 || response.status === 403) {
        return 'Azure rejected the Speech key. Check the key and region.';
      }
      if (!response.ok) return `Azure Speech answered with HTTP ${response.status}.`;
      const token = (await response.text()).trim();
      if (token === '') return 'Azure Speech returned an empty token.';
      this.speechCache = { token, region, keyHint: hint, expiresAt: now + SPEECH_TOKEN_TTL_MS };
      return { token, region, expiresAt: now + SPEECH_TOKEN_TTL_MS };
    } catch {
      return 'I could not reach Azure Speech. Check your internet connection and the region.';
    }
  }
}
