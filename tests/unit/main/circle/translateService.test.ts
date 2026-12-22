import { describe, expect, it, vi } from 'vitest';
import type { ProviderInfo } from '@shared/ai/providers';
import { silentLogger, type Logger } from '@shared/logger';
import { DEFAULT_SETTINGS } from '@shared/settings';
import { AiService } from '@main/ai/aiService';
import type { ChatRequest } from '@main/ai/chat';
import type { ChatRunner, RunOptions } from '@main/ai/chatRunner';
import { AiError } from '@main/ai/errors';
import type { RunEvent } from '@main/ai/fallback';
import type { OcrResult, OcrService } from '@main/capture/ocr';
import { CaptureStore } from '@main/capture/store';
import {
  CircleService,
  type CircleAi,
  type CircleCapture,
  type CircleImage,
  type CircleServiceDeps,
} from '@main/circle/service';
import { MAX_REPLY_CHARS } from '@main/circle/translation';
import type { CircleTranslateResult, Translator } from '@shared/circle/translate';
import { createFakeLogger, loggedText } from '../commands/helpers';

const LOCAL: ProviderInfo = {
  id: 'local',
  label: 'Llama',
  kind: 'openai-compatible',
  model: 'llama3',
  local: true,
  tier: 'fast',
  capabilities: [],
  price: null,
  endpoint: 'http://127.0.0.1:11434/v1',
};
const CLOUD: ProviderInfo = { ...LOCAL, id: 'cloud', label: 'Cloud', model: 'big', local: false };

const provider = (info: ProviderInfo): RunEvent => ({ type: 'provider', info });
const text = (delta: string): RunEvent => ({ type: 'text', delta });
const done = (reason: 'stop' | 'length' | 'filtered' = 'stop'): RunEvent => ({
  type: 'done',
  reason,
});

type Play = (signal: AbortSignal) => AsyncGenerator<RunEvent>;
const events = (...list: RunEvent[]): Play =>
  async function* () {
    await Promise.resolve();
    yield* list;
  };

function aiWith(play: Play, logger: Logger = silentLogger, first: ProviderInfo | null = LOCAL) {
  const asked: Array<{
    request: ChatRequest;
    options: RunOptions | undefined;
    signal: AbortSignal;
  }> = [];
  const chat: ChatRunner = {
    isAvailable: () => first !== null,
    first: (options) => (options?.mode === 'fast' ? first : null),
    firstModel: () => first?.model ?? '',
    async *run(request, signal, options) {
      asked.push({ request, options, signal });
      yield* play(signal);
    },
    test: () => Promise.resolve({ ok: true, message: 'ok' }),
  };
  const ai = new AiService({
    client: {} as never,
    chat,
    fetch: () => Promise.reject(new Error('no network')),
    settings: () => DEFAULT_SETTINGS,
    keys: { get: () => null },
    env: {},
    logger,
  });
  return { ai, asked };
}

describe('AiService.translate', () => {
  const pieces = ['Save', 'Cancel'];
  const live = () => new AbortController().signal;

  it('asks quickly, with the pieces as data and nothing else, and says which model did it', async () => {
    const { ai, asked } = aiWith(
      events(provider(LOCAL), text('{"0":"Guardar",'), text('"1":"Cancelar"}'), done()),
    );
    await expect(ai.translate(pieces, 'es', live())).resolves.toEqual({
      ok: true,
      translations: ['Guardar', 'Cancelar'],
      model: 'llama3',
      local: true,
      cut: false,
      held: 0,
    });
    const [only] = asked;
    expect(only?.options).toEqual({ mode: 'fast' });
    expect(only?.request.messages.map((message) => message.role)).toEqual(['system', 'user']);
    expect(only?.request).not.toHaveProperty('temperature');
    expect(only?.request).not.toHaveProperty('maxOutputTokens');
    expect(only?.request).not.toHaveProperty('memory');
  });

  it('tells when another model took over, and names that one', async () => {
    const { ai } = aiWith(
      events(
        { type: 'fallback', from: LOCAL, to: CLOUD, reason: 'network' },
        provider(CLOUD),
        text('{"0":"Guardar"}'),
        done(),
      ),
    );
    const result = await ai.translate(pieces, 'es', live());
    expect(result).toMatchObject({ ok: true, model: 'big', local: false });
    expect(result.ok && result.notice).toContain('Switched from Llama to Cloud');
  });

  it('stops a model that writes far more than a translation needs', async () => {
    const after = vi.fn();
    const { ai, asked } = aiWith(async function* () {
      await Promise.resolve();
      yield provider(LOCAL);
      yield text('x'.repeat(MAX_REPLY_CHARS + 1));
      after();
    });
    await expect(ai.translate(pieces, 'es', live())).resolves.toEqual({
      ok: false,
      message: expect.stringContaining('far more') as string,
    });
    expect(asked[0]?.signal.aborted).toBe(true);
    expect(after).not.toHaveBeenCalled();
  });

  it('is stopped when the user stops it', async () => {
    const stop = new AbortController();
    const { ai, asked } = aiWith(async function* (signal) {
      await Promise.resolve();
      yield provider(LOCAL);
      stop.abort();
      if (signal.aborted) throw new AiError('aborted', 'cancelled');
      yield done();
    });
    await expect(ai.translate(pieces, 'es', stop.signal)).resolves.toEqual({
      ok: false,
      message: 'Stopped.',
    });
    expect(asked[0]?.signal.aborted).toBe(true);
  });

  it.each([
    ['cannot be read', 'no json', 'stop' as const, 'could not be read'],
    ['ran out of room', '{"0":"Guar', 'length' as const, 'ran out of room'],
    ['was declined', '', 'filtered' as const, 'declined'],
  ])('says it when the reply %s', async (_name, reply, reason, words) => {
    const { ai } = aiWith(events(provider(LOCAL), text(reply), done(reason)));
    await expect(ai.translate(pieces, 'es', live())).resolves.toEqual({
      ok: false,
      message: expect.stringContaining(words) as string,
    });
  });

  it('marks what is whole enough to read but ran out of room', async () => {
    const { ai } = aiWith(events(provider(LOCAL), text('{"0":"Guardar"}'), done('length')));
    await expect(ai.translate(pieces, 'es', live())).resolves.toMatchObject({
      ok: true,
      cut: true,
      translations: ['Guardar', null],
    });
  });

  it('asks only a model on this PC when the overlay was told that it would be one', async () => {
    const { ai, asked } = aiWith(events(provider(LOCAL), text('{"0":"Guardar"}'), done()));
    await ai.translate(pieces, 'es', live(), { onThisPc: true });
    expect(asked[0]?.options).toEqual({ mode: 'fast', localOnly: true });
  });

  it('tells a failure in friendly words and logs none of the text', async () => {
    const logger = createFakeLogger();
    const { ai } = aiWith(async function* () {
      await Promise.resolve();
      yield provider(LOCAL);
      throw new AiError('rate-limit', 'Llama is rate limiting requests.');
    }, logger);
    await expect(ai.translate(['Secret meeting notes'], 'es', live())).resolves.toEqual({
      ok: false,
      message: 'Llama is rate limiting requests.',
    });
    expect(logger.warn).toHaveBeenCalled();
    expect(loggedText(logger)).not.toContain('Secret meeting');
  });

  it('knows which model would translate, or that none would', () => {
    expect(aiWith(events()).ai.translator()).toEqual({ model: 'llama3', local: true });
    expect(aiWith(events(), silentLogger, CLOUD).ai.translator()).toEqual({
      model: 'big',
      local: false,
    });
    expect(aiWith(events(), silentLogger, null).ai.translator()).toBeNull();
  });
});

const IMAGE: CircleImage = {
  getSize: () => ({ width: 800, height: 600 }),
  crop: () => IMAGE,
  resize: () => IMAGE,
  toPNG: () => Buffer.from('png'),
  toJPEG: () => Buffer.from('jpeg'),
};

const CAPTURE: CircleCapture = {
  image: IMAGE,
  width: 800,
  height: 600,
  scaleFactor: 1,
  display: { id: 1, bounds: { x: 0, y: 0, width: 800, height: 600 } },
};

type Translate = CircleAi['translate'];

const answered: Translate = (pieces) =>
  Promise.resolve({
    ok: true,
    translations: pieces.map((piece) => `es:${piece}`),
    model: 'llama3',
    local: true,
    cut: false,
    held: 0,
  });

function circle(
  options: {
    translate?: Translate;
    reading?: OcrResult | (() => OcrResult);
    translator?: Translator;
    keepLanguage?: () => void;
  } = {},
) {
  const asked = vi.fn(options.translate ?? answered);
  const keepLanguage = vi.fn(options.keepLanguage);
  const translator = options.translator ?? { model: 'llama3', local: true };
  const ai: CircleAi = {
    canAskAboutImage: () => false,
    askAboutImage: () => Promise.resolve(),
    translator: () => translator,
    translate: asked,
  };
  const ocr: OcrService = {
    warmUp: () => Promise.resolve(),
    recognize: () => {
      const { reading = PLAIN } = options;
      return Promise.resolve(typeof reading === 'function' ? reading() : reading);
    },
    dispose: () => Promise.resolve(),
  };
  const service = new CircleService({
    ocr,
    store: new CaptureStore(),
    actions: {} as CircleServiceDeps['actions'],
    ai,
    settings: () => DEFAULT_SETTINGS,
    keepLanguage,
    newId: () => 'session-translate',
    logger: silentLogger,
  });
  const session = service.register(CAPTURE);
  return { service, session, asked, keepLanguage };
}

/** What the OCR finds: one line, each word at its own place. */
function readingOf(...cells: Array<[number, string]>): OcrResult {
  const words = cells.map(([x, text]) => ({
    text,
    confidence: 90,
    bbox: { x, y: 100, width: text.length * 10, height: 20 },
    lineIndex: 0,
  }));
  const text = words.map((word) => word.text).join(' ');
  const bbox = { x: 10, y: 100, width: 500, height: 20 };
  return {
    text,
    confidence: 90,
    durationMs: 1,
    words,
    lines: [{ text, confidence: 90, bbox, words }],
  };
}

const PLAIN = readingOf([10, 'Save']);
const PASSWORD = readingOf([10, 'Password:'], [300, 'hunter2!x9']);
const SCREEN = { x: 0, y: 0, width: 800, height: 600 };

/** A translation that ends only when it is told to, and remembers the signal that it was given. */
function held() {
  const signals: AbortSignal[] = [];
  const translate: Translate = (_pieces, _language, signal) => {
    signals.push(signal);
    return new Promise<CircleTranslateResult>((resolve) => {
      signal.addEventListener('abort', () => resolve({ ok: false, message: 'Stopped.' }));
    });
  };
  return { signals, translate };
}

describe('CircleService.translate', () => {
  it('tells the overlay which model would translate, and into what', () => {
    const { session } = circle();
    expect(session.translator).toEqual({ model: 'llama3', local: true });
    expect(session.translateTo).toBe('hi');
  });

  it('keeps the language and sends only what does not look secret, in the same places', async () => {
    const { service, asked, keepLanguage } = circle();
    const result = await service.translate(
      'session-translate',
      ['Save', 'Card 4111 1111 1111 1111', 'Cancel'],
      'es',
    );
    expect(keepLanguage).toHaveBeenCalledWith('es');
    expect(asked.mock.calls[0]?.[0]).toEqual(['Save', 'Cancel']);
    expect(asked.mock.calls[0]?.[1]).toBe('es');
    expect(result).toMatchObject({
      ok: true,
      translations: ['es:Save', null, 'es:Cancel'],
      held: 1,
    });
  });

  it('sends nothing when all of it looks secret', async () => {
    const { service, asked } = circle();
    await expect(
      service.translate('session-translate', ['Password: hunter2!x9'], 'es'),
    ).resolves.toEqual({
      ok: false,
      message: expect.stringContaining('nothing was sent') as string,
    });
    expect(asked).not.toHaveBeenCalled();
  });

  it.each([
    ['a selection', (service: CircleService) => service.recognize('session-translate', SCREEN)],
    [
      'a tap',
      (service: CircleService) => service.tap('session-translate', { x: 320, y: 110 }, 'word'),
    ],
  ])('holds back a value whose label %s read beside it', async (_name, read) => {
    const { service, asked } = circle({ reading: PASSWORD });
    await read(service);
    await expect(
      service.translate('session-translate', ['hunter2!x9'], 'es'),
    ).resolves.toMatchObject({ ok: false });
    expect(asked).not.toHaveBeenCalled();
  });

  it('keeps back what a reading of the capture once showed beside its label, however many readings came after (c-adv 101506 F1)', async () => {
    let shown = PASSWORD;
    const { service, asked } = circle({ reading: () => shown });
    await service.recognize('session-translate', SCREEN);
    shown = PLAIN;
    for (let adjustment = 0; adjustment < 25; adjustment += 1) {
      await service.recognize('session-translate', SCREEN);
    }
    shown = readingOf([300, 'hunter2!x9']);
    await service.recognize('session-translate', SCREEN);
    await expect(
      service.translate('session-translate', ['hunter2!x9'], 'es'),
    ).resolves.toMatchObject({ ok: false });
    expect(asked).not.toHaveBeenCalled();
  });

  it('looks at each capture afresh: what one showed is not held back in the next', async () => {
    let shown = PASSWORD;
    const { service, asked } = circle({ reading: () => shown });
    await service.recognize('session-translate', SCREEN);
    service.register(CAPTURE);
    shown = readingOf([300, 'hunter2!x9']);
    await service.recognize('session-translate', SCREEN);
    await expect(
      service.translate('session-translate', ['hunter2!x9'], 'es'),
    ).resolves.toMatchObject({ ok: true });
    expect(asked).toHaveBeenCalledOnce();
  });

  it('translates though the language could not be kept', async () => {
    const { service } = circle({
      keepLanguage: () => {
        throw new Error('The settings file is locked.');
      },
    });
    await expect(service.translate('session-translate', ['Save'], 'es')).resolves.toMatchObject({
      ok: true,
    });
  });

  it.each([
    ['on this PC', { model: 'llama3', local: true }, true],
    ['in the cloud', { model: 'big', local: false }, false],
  ])('keeps to what the overlay was told: a model %s', async (_name, translator, onThisPc) => {
    const { service, asked } = circle({ translator });
    await service.translate('session-translate', ['Save'], 'es');
    expect(asked.mock.calls[0]?.[3]).toEqual({ onThisPc });
  });

  it('refuses a capture that is over', async () => {
    const { service } = circle();
    await expect(service.translate('another-session', ['Save'], 'es')).rejects.toThrow(
      /not active/,
    );
  });

  it.each([
    [
      'a newer translation',
      (service: CircleService) => void service.translate('session-translate', ['b'], 'es'),
    ],
    ['being told to stop', (service: CircleService) => service.stopTranslate()],
    ['the end of the capture', (service: CircleService) => service.end()],
  ])('is stopped by %s', async (_name, stop) => {
    const { signals, translate } = held();
    const { service } = circle({ translate });
    const first = service.translate('session-translate', ['a'], 'es');
    stop(service);
    expect(signals[0]?.aborted).toBe(true);
    await expect(first).resolves.toEqual({ ok: false, message: 'Stopped.' });
  });
});
