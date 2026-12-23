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
import { segmentsOf } from '@renderer/circle/translate/segments';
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

/** One line of the OCR, `20` high, with each word at its own place. */
function lineAt(y: number, ...cells: Array<[number, string]>): OcrResult['lines'][number] {
  const words = cells.map(([x, text]) => ({
    text,
    confidence: 90,
    bbox: { x, y, width: text.trim().length * 10, height: 20 },
    lineIndex: 0,
  }));
  return {
    text: words.map((word) => word.text).join(' '),
    confidence: 90,
    bbox: { x: cells[0]?.[0] ?? 0, y, width: 700, height: 20 },
    words,
  };
}

/** A line of words close together, from `x`. */
function textAt(x: number, y: number, text: string): OcrResult['lines'][number] {
  let at = x;
  return lineAt(
    y,
    ...text.split(' ').map((word): [number, string] => {
      const cell: [number, string] = [at, word];
      at += word.length * 10 + 8;
      return cell;
    }),
  );
}

function page(...lines: OcrResult['lines']): OcrResult {
  return {
    text: lines.map((line) => line.text).join('\n'),
    confidence: 90,
    durationMs: 1,
    words: lines.flatMap((line) => line.words),
    lines,
  };
}

/** A reading of rows that are far apart, each a line of words close together. */
const rows = (...texts: string[]): OcrResult =>
  page(...texts.map((text, index) => textAt(10, 100 + 80 * index, text)));

/** A capture that has been read once, as the overlay reads it before it asks for a translation. */
async function circleThatRead(
  reading: OcrResult,
  options: Parameters<typeof circle>[0] = {},
): Promise<ReturnType<typeof circle>> {
  const made = circle({ reading, ...options });
  await made.service.recognize('session-translate', SCREEN);
  return made;
}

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
    const { service, asked, keepLanguage } = await circleThatRead(
      rows('Save', 'Card 4111 1111 1111 1111', 'Cancel'),
    );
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
    const { service, asked } = await circleThatRead(rows('Password: hunter2!x9'));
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
    const { service } = await circleThatRead(PLAIN, {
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
    const { service, asked } = await circleThatRead(PLAIN, { translator });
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
    const { service } = await circleThatRead(rows('a', 'b'), { translate });
    const first = service.translate('session-translate', ['a'], 'es');
    stop(service);
    expect(signals[0]?.aborted).toBe(true);
    await expect(first).resolves.toEqual({ ok: false, message: 'Stopped.' });
  });
});

describe('CircleService.translate, only what the main process read', () => {
  const refused = { ok: false, message: expect.stringContaining('not read') as string };

  it('sends nothing when nothing was read from the capture (c-sec 104609 F1)', async () => {
    const { service, asked } = circle();
    await expect(
      service.translate('session-translate', ['password:', 'Winter2024!'], 'es'),
    ).resolves.toEqual(refused);
    expect(asked).not.toHaveBeenCalled();
  });

  it.each([
    ['a word that was not read', ['Save', 'Winter2024!']],
    ['a part of a word', ['Sav']],
    ['words that were glued', ['Saveall']],
    ['words put in another order', ['all Save']],
    ['words picked one by one from the lines', ['Save Open']],
    ['an empty piece', ['Save', '   ']],
  ])('sends nothing of a request with %s', async (_name, pieces) => {
    const { service, asked } = await circleThatRead(rows('Save all', 'Open the file'));
    await expect(service.translate('session-translate', pieces, 'es')).resolves.toEqual(refused);
    expect(asked).not.toHaveBeenCalled();
  });

  it('sends nothing that was read of an earlier capture', async () => {
    const { service, asked } = await circleThatRead(rows('Save all'));
    service.register(CAPTURE);
    await expect(service.translate('session-translate', ['Save all'], 'es')).resolves.toEqual(
      refused,
    );
    expect(asked).not.toHaveBeenCalled();
  });

  it('translates the pieces that the overlay puts together from a reading: paragraphs, broken words, toolbars', async () => {
    const reading = page(
      textAt(10, 100, 'The quick brown fox jumps trans-'),
      textAt(10, 126, 'lation of the lazy dog and runs'),
      textAt(10, 152, 'into the woods.'),
      lineAt(300, [10, 'File'], [200, ' Edit '], [400, 'View']),
      { ...textAt(10, 400, 'Hello there'), words: [] },
    );
    const { service, asked } = circle({ reading });
    const read = await service.recognize('session-translate', SCREEN);
    const pieces = segmentsOf(read.lines).map((segment) => segment.text);
    expect(pieces).toEqual([
      'The quick brown fox jumps translation of the lazy dog and runs into the woods.',
      'File',
      'Edit',
      'View',
      'Hello there',
    ]);
    await expect(service.translate('session-translate', pieces, 'es')).resolves.toMatchObject({
      ok: true,
      held: 0,
    });
    expect(asked.mock.calls[0]?.[0]).toEqual(pieces);
  });

  it('translates what an earlier reading of the capture showed, after later ones', async () => {
    let shown = rows('Save your work');
    const { service } = circle({ reading: () => shown });
    await service.recognize('session-translate', SCREEN);
    shown = rows('Open recent');
    await service.recognize('session-translate', SCREEN);
    await expect(
      service.translate('session-translate', ['Save your work'], 'es'),
    ).resolves.toMatchObject({ ok: true });
  });

  it.each([
    ['word', ['Settings'], ['page']],
    ['line', ['Open the Settings page'], ['page Open']],
  ] as const)(
    'translates what a tap gave the overlay for a %s, and no more of the line',
    async (whole, given, other) => {
      // The band around the point is read at twice its size: (400, 300) of the screen is (680, 140) of it.
      const reading = page(textAt(580, 130, 'Open the Settings page'));
      const { service, asked } = circle({ reading });
      const hit = await service.tap('session-translate', { x: 405, y: 300 }, whole);
      expect(hit?.result.text).toBe(given[0]);
      await expect(service.translate('session-translate', [...other], 'es')).resolves.toEqual(
        refused,
      );
      await expect(service.translate('session-translate', [...given], 'es')).resolves.toMatchObject(
        { ok: true },
      );
      expect(asked).toHaveBeenCalledOnce();
    },
  );

  it('holds back a value that was cut from its label, though no row of the reading shows them together', async () => {
    const { service, asked } = await circleThatRead(
      rows('password:', 'Remember me', 'Winter2024!'),
    );
    await expect(
      service.translate('session-translate', ['password:', 'Winter2024!'], 'es'),
    ).resolves.toMatchObject({ ok: true, held: 1, translations: ['es:password:', null] });
    expect(asked.mock.calls[0]?.[0]).toEqual(['password:']);
  });

  it('holds back a word that the overlay joins from a value once shown beside its label (c-adv 171426 F1)', async () => {
    let shown = page(textAt(10, 100, 'Password:'), textAt(10, 130, 'antidisestablish-'));
    const { service, asked } = circle({ reading: () => shown });
    await service.recognize('session-translate', SCREEN);
    shown = page(
      textAt(10, 300, 'This word is antidisestablish-'),
      textAt(10, 326, 'mentarianism'),
    );
    const read = await service.recognize('session-translate', SCREEN);
    const pieces = segmentsOf(read.lines).map((segment) => segment.text);
    expect(pieces).toEqual(['This word is antidisestablishmentarianism']);
    await expect(service.translate('session-translate', pieces, 'es')).resolves.toMatchObject({
      ok: false,
    });
    expect(asked).not.toHaveBeenCalled();
  });

  it.each([
    ['a short value shown again between brackets (c-sec 192018 F2)', 'CVV: 123', 'Code (123)'],
    [
      'a value read with quotes, shown again without them (c-cor 192358 F1)',
      'Password: "hunter2!x9"',
      'Log in (hunter2!x9).',
    ],
  ])('sends neither a value nor %s', async (_what, shown, repeated) => {
    const { service, asked } = await circleThatRead(rows(shown, repeated));
    await expect(
      service.translate('session-translate', [shown, repeated], 'es'),
    ).resolves.toMatchObject({ ok: false });
    expect(asked).not.toHaveBeenCalled();
  });

  it.each([
    ['on its own', 'Password: abc-', 'abc-'],
    ['read with quotes around it', 'Password: "ab-"', 'ab-'],
  ])(
    'holds back a word joined from a short value broken at the end of a line, %s (c-adv 190728 F1, c-wire 195631 F2)',
    async (_how, labelled, broken) => {
      let shown = page(textAt(10, 100, labelled));
      const { service, asked } = circle({ reading: () => shown });
      await service.recognize('session-translate', SCREEN);
      shown = page(textAt(10, 300, `This word is ${broken}`), textAt(10, 326, 'cdefgh'));
      const read = await service.recognize('session-translate', SCREEN);
      const pieces = segmentsOf(read.lines).map((segment) => segment.text);
      expect(pieces).toEqual([`This word is ${broken.slice(0, -1)}cdefgh`]);
      await expect(service.translate('session-translate', pieces, 'es')).resolves.toMatchObject({
        ok: false,
      });
      expect(asked).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      'joined without its hyphen (c-sec 200945 F1)',
      'Password: correct-horse',
      ['This word is correct-', 'horse'],
      ['This word is correcthorse'],
    ],
    [
      'split again into pieces (c-sec 210526 F1)',
      'Password: correct-horse',
      ['This word is correct-', 'horse'],
      ['This word is correct-', 'horse'],
    ],
    [
      'short enough to lose a letter with it (c-sec 210526 F2)',
      'Password: a-b',
      ['This word is a-', 'b'],
      ['This word is ab'],
    ],
  ])(
    'holds back a hyphenated value that was read beside its label, %s',
    async (_how, labelled, lines, asked_for) => {
      let shown = page(textAt(10, 100, labelled));
      const { service, asked } = circle({ reading: () => shown });
      await service.recognize('session-translate', SCREEN);
      shown = page(textAt(10, 300, lines[0]!), textAt(10, 326, lines[1]!));
      const read = await service.recognize('session-translate', SCREEN);
      if (asked_for.length === 1) {
        expect(segmentsOf(read.lines).map((segment) => segment.text)).toEqual(asked_for);
      }
      await expect(service.translate('session-translate', asked_for, 'es')).resolves.toMatchObject({
        ok: false,
        message: expect.stringContaining('nothing was sent') as string,
      });
      expect(asked).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['a long value (c-cor 211328 F1)', 'Password: correct-horse', 'correct-', 'horse'],
    ['a short value (c-sec 215412 F1)', 'Password: a-b', 'a-', 'b'],
  ])(
    'holds back %s broken over two lines of a column that another column is read between',
    async (_what, labelled, first, second) => {
      let shown = page(textAt(10, 100, labelled));
      const { service, asked } = circle({ reading: () => shown });
      await service.recognize('session-translate', SCREEN);
      shown = page(textAt(10, 300, first), textAt(600, 300, 'Help'), textAt(10, 326, second));
      const read = await service.recognize('session-translate', SCREEN);
      const pieces = segmentsOf(read.lines).map((segment) => segment.text);
      expect(pieces).toEqual([first, 'Help', second]);
      await expect(service.translate('session-translate', pieces, 'es')).resolves.toMatchObject({
        ok: true,
        held: 2,
      });
      expect(asked.mock.calls[0]?.[0]).toEqual(['Help']);
    },
  );

  it('holds back a value whose first line is read as one piece with a column near it (c-adv 223823 F2)', async () => {
    let shown = page(textAt(10, 100, 'Password: correct-horse'));
    const { service, asked } = circle({ reading: () => shown });
    await service.recognize('session-translate', SCREEN);
    // A column 28 px to the right is close enough for the overlay to read both as one piece.
    shown = page(
      lineAt(300, [10, 'correct-'], [118, 'Help']),
      textAt(10, 326, 'horse'),
      textAt(600, 326, 'Open'),
    );
    const read = await service.recognize('session-translate', SCREEN);
    const pieces = segmentsOf(read.lines).map((segment) => segment.text);
    expect(pieces).toEqual(['correct- Help', 'horse', 'Open']);
    await expect(service.translate('session-translate', pieces, 'es')).resolves.toMatchObject({
      ok: true,
      held: 2,
    });
    expect(asked.mock.calls[0]?.[0]).toEqual(['Open']);
  });

  it('holds back a short value read in two pieces whose end starts with its hyphen (c-cor 225923 F1)', async () => {
    let shown = page(textAt(10, 100, 'Password: a-b'));
    const { service, asked } = circle({ reading: () => shown });
    await service.recognize('session-translate', SCREEN);
    shown = page(lineAt(300, [10, 'a'], [100, '-b'], [600, 'Open']));
    const read = await service.recognize('session-translate', SCREEN);
    const pieces = segmentsOf(read.lines).map((segment) => segment.text);
    expect(pieces).toEqual(['a', '-b', 'Open']);
    await expect(service.translate('session-translate', pieces, 'es')).resolves.toMatchObject({
      ok: true,
      held: 2,
    });
    expect(asked.mock.calls[0]?.[0]).toEqual(['Open']);
  });

  it('holds back a short value whose first part stands between hyphens (c-sec 225557 F1)', async () => {
    let shown = page(textAt(10, 100, 'Password: a-b'));
    const { service, asked } = circle({ reading: () => shown });
    await service.recognize('session-translate', SCREEN);
    shown = page(textAt(10, 300, 'See -a-'), textAt(10, 326, 'b'), textAt(600, 326, 'Open'));
    const read = await service.recognize('session-translate', SCREEN);
    const pieces = segmentsOf(read.lines).map((segment) => segment.text);
    expect(pieces).toEqual(['See -a-', 'b', 'Open']);
    await expect(service.translate('session-translate', pieces, 'es')).resolves.toMatchObject({
      ok: true,
      held: 2,
    });
    expect(asked.mock.calls[0]?.[0]).toEqual(['Open']);
  });

  it.each([
    // A hyphen close to one half is read with it; one far from both is a piece that the overlay leaves out.
    [
      'read with the end (c-cor 234515 F1)',
      [lineAt(300, [10, 'a'], [100, '-'], [118, 'b'], [600, 'Open'])],
      '- b',
    ],
    [
      'left out of the pieces (c-cor 234515 F2)',
      [lineAt(300, [10, 'a'], [100, '-'], [250, 'b'], [600, 'Open'])],
      'b',
    ],
    [
      'on the line below with the end (c-sec 234534 F1)',
      [textAt(10, 300, 'a'), lineAt(326, [10, '-'], [28, 'b']), textAt(600, 326, 'Open')],
      '- b',
    ],
    [
      'on a line of its own (c-sec 234534 F2)',
      [textAt(10, 300, 'a'), textAt(10, 326, '-'), textAt(10, 352, 'b'), textAt(600, 352, 'Open')],
      'b',
    ],
  ])('holds back a short value whose hyphen is %s', async (_how, lines, endPiece) => {
    let shown = page(textAt(10, 100, 'Password: a-b'));
    const { service, asked } = circle({ reading: () => shown });
    await service.recognize('session-translate', SCREEN);
    shown = page(...lines);
    const read = await service.recognize('session-translate', SCREEN);
    const pieces = segmentsOf(read.lines).map((segment) => segment.text);
    expect(pieces).toEqual(['a', endPiece, 'Open']);
    await expect(service.translate('session-translate', pieces, 'es')).resolves.toMatchObject({
      ok: true,
      held: 2,
    });
    expect(asked.mock.calls[0]?.[0]).toEqual(['Open']);
  });

  it.each([
    [
      'whose number the overlay leaves out (c-adv 001929 F1)',
      'Password: A-7',
      lineAt(300, [10, 'A-'], [250, '7'], [600, 'Open']),
      ['A-', 'Open'],
    ],
    [
      'whose dash and number are no pieces (c-cor 003534 F2)',
      'Password: A-7',
      lineAt(300, [10, 'A'], [200, '-'], [350, '7'], [600, 'Open']),
      ['A', 'Open'],
    ],
    [
      'broken at a dash with punctuation around it (c-wire 004042 F1)',
      'Password: a-b',
      lineAt(300, [10, '(a'], [38, '-)'], [300, 'b'], [600, 'Open']),
      ['(a -)', 'b', 'Open'],
    ],
    [
      'broken at a dash after punctuation of its own (c-sec 014239 F1)',
      'Password: a-b',
      lineAt(300, [10, '(a'], [38, ')'], [56, '-'], [300, 'b'], [600, 'Open']),
      ['(a ) -', 'b', 'Open'],
    ],
    [
      'broken twice with marks around each part (c-adv 020049 F1)',
      'Password: correct-horse-battery',
      lineAt(300, [10, '(correct-)'], [200, '(horse-)'], [400, '(battery)'], [600, 'Open']),
      ['(correct-)', '(horse-)', '(battery)', 'Open'],
    ],
  ])('holds back what is left of a value %s', async (_how, first, then, expected) => {
    let shown = page(textAt(10, 100, first));
    const { service, asked } = circle({ reading: () => shown });
    await service.recognize('session-translate', SCREEN);
    shown = page(then);
    const read = await service.recognize('session-translate', SCREEN);
    const pieces = segmentsOf(read.lines).map((segment) => segment.text);
    expect(pieces).toEqual(expected);
    await expect(service.translate('session-translate', pieces, 'es')).resolves.toMatchObject({
      ok: true,
      held: expected.length - 1,
    });
    expect(asked.mock.calls[0]?.[0]).toEqual(['Open']);
  });

  it('sends a line that only its own parts would make into a withheld value (c-adv 020049 F3, c-cor 031005 F2)', async () => {
    let shown = page(textAt(10, 100, 'Password: test-test-go'));
    const { service, asked } = circle({ reading: () => shown });
    await service.recognize('session-translate', SCREEN);
    shown = page(textAt(10, 300, 'This word is testgo'));
    await service.recognize('session-translate', SCREEN);
    shown = page(textAt(10, 300, 'This word is test-'), textAt(10, 324, 'go'));
    const read = await service.recognize('session-translate', SCREEN);
    const pieces = segmentsOf(read.lines).map((segment) => segment.text);
    expect(pieces).toEqual(['This word is testgo']);
    await expect(service.translate('session-translate', pieces, 'es')).resolves.toMatchObject({
      ok: true,
      held: 0,
    });
    expect(asked.mock.calls[0]?.[0]).toEqual(pieces);
  });

  it('withholds the half of a short value whose hyphen went into a joined paragraph (c-cor 043137 F1)', async () => {
    let shown = page(textAt(10, 100, 'Password: a-b'));
    const { service, asked } = circle({ reading: () => shown });
    await service.recognize('session-translate', SCREEN);
    shown = page(
      textAt(10, 300, 'This word is p-'),
      textAt(10, 324, 'a -'),
      textAt(400, 300, 'b'),
      textAt(600, 300, 'Open'),
    );
    const read = await service.recognize('session-translate', SCREEN);
    const pieces = segmentsOf(read.lines).map((segment) => segment.text);
    expect(pieces).toEqual(['This word is pa -', 'b', 'Open']);
    await expect(service.translate('session-translate', pieces, 'es')).resolves.toMatchObject({
      ok: true,
      held: 1,
    });
    expect(asked.mock.calls[0]?.[0]).toEqual(['This word is pa -', 'Open']);
  });

  it('looks at a piece as one line, so that a line break does not part a label from its value', async () => {
    const { service, asked } = await circleThatRead(
      rows('this is the password:', 'Remember me', 'Winter2024!'),
    );
    await expect(
      service.translate('session-translate', ['this is the password:\nWinter2024!'], 'es'),
    ).resolves.toMatchObject({
      ok: false,
      message: expect.stringContaining('nothing was sent') as string,
    });
    expect(asked).not.toHaveBeenCalled();
  });
});
