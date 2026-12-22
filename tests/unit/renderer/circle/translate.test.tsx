import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CircleTranslateResult } from '@shared/circle/translate';
import { rectIntersection, type Rect } from '@shared/geometry';
import type { Bridge } from '@shared/ipc/bridge';
import type { CircleSession, OcrLineDto, OcrResultDto } from '@shared/ipc/types';
import { ControllerContext } from '@renderer/circle/context';
import { CircleController } from '@renderer/circle/controller';
import { ResultsSheet } from '@renderer/circle/ResultsSheet';
import { SelectionBox } from '@renderer/circle/SelectionBox';
import { useCircleStore } from '@renderer/circle/store';
import {
  placeBar,
  placeBoxes,
  type Measured,
  type Placed,
} from '@renderer/circle/translate/layout';
import type { Segment } from '@renderer/circle/translate/segments';
import {
  boxStyle,
  TranslationBar,
  TranslationLayer,
} from '@renderer/circle/translate/TranslationLayer';
import { TranslatePanel } from '@renderer/circle/translate/TranslatePanel';

interface Call {
  channel: string;
  payload: unknown;
}

function fakeBridge(read: OcrResultDto | null = null) {
  const calls: Call[] = [];
  const replies: Array<(reply: CircleTranslateResult) => void> = [];
  const bridge = {
    role: 'circle',
    invoke: (channel: string, payload?: unknown): Promise<unknown> => {
      calls.push({ channel, payload });
      if (channel === 'circle:translate') {
        return new Promise((resolve) => replies.push(resolve));
      }
      return Promise.resolve(channel === 'circle:ocr' ? read : null);
    },
    on: () => () => undefined,
  } as unknown as Bridge<'circle'>;
  const of = (channel: string): unknown[] =>
    calls.filter((call) => call.channel === channel).map((call) => call.payload);
  return { bridge, of, replies };
}

const speaker = { speak: () => Promise.resolve(), cancel: () => undefined };

/** A line of words, in the display units of the OCR, which are twice the CSS pixels of the window here. */
function line(x: number, y: number, ...words: string[]): OcrLineDto {
  let at = x;
  const boxes = words.map((word) => {
    const box = {
      text: word,
      confidence: 90,
      bbox: { x: at, y, width: word.length * 20, height: 40 },
    };
    at += word.length * 20 + 16;
    return box;
  });
  return {
    text: words.join(' '),
    confidence: 90,
    bbox: { x, y, width: at - 16 - x, height: 40 },
    words: boxes,
  };
}

const reading = (lines: OcrLineDto[]): OcrResultDto => ({
  text: lines.map((each) => each.text).join('\n'),
  confidence: 90,
  lines,
  words: lines.flatMap((each) => each.words),
  durationMs: 1,
});

const SESSION: CircleSession = {
  id: 'session-12345678',
  imageUrl: 'beekeeper://app/capture/session-12345678.jpg',
  width: 2048,
  height: 1536,
  scaleFactor: 1,
  display: { id: 1, bounds: { x: 0, y: 0, width: 2048, height: 1536 } },
  aiAvailable: false,
  defaultAction: 'show',
  translator: { model: 'llama3', local: true },
  translateTo: 'hi',
};

const ok = (translations: Array<string | null>): CircleTranslateResult => ({
  ok: true,
  translations,
  model: 'llama3',
  local: true,
  cut: false,
  held: 0,
});

/** Every controller of a test is put to rest after it: one of them may still be waiting to read a selection again. */
const controllers: CircleController[] = [];
function controllerFor(bridge: Bridge<'circle'>): CircleController {
  const controller = new CircleController(bridge, speaker, useCircleStore);
  controllers.push(controller);
  return controller;
}

function setup(lines = [line(200, 200, 'Save', 'file')], session: CircleSession = SESSION) {
  const made = fakeBridge();
  const controller = controllerFor(made.bridge);
  const store = useCircleStore.getState();
  store.reset();
  store.setSession(session);
  store.setSelection({ x: 80, y: 80, width: 300, height: 60 }, 'rect');
  const result = reading(lines);
  store.setOcr({ status: 'done', result, text: result.text });
  store.setSheetOpen(true);
  const view = render(
    <ControllerContext.Provider value={controller}>
      <TranslationLayer />
      <TranslationBar />
      <TranslatePanel />
    </ControllerContext.Provider>,
  );
  return { ...made, controller, view };
}

const translate = () => useCircleStore.getState().translate;

async function reply(
  replies: Array<(value: CircleTranslateResult) => void>,
  value: CircleTranslateResult,
): Promise<void> {
  await act(async () => {
    replies.at(-1)?.(value);
    await Promise.resolve();
  });
}

afterEach(() => {
  act(() => {
    for (const controller of controllers.splice(0)) controller.dismiss();
    useCircleStore.getState().reset();
  });
  vi.restoreAllMocks();
});

const resultsDialog = () => screen.queryByRole('dialog', { name: 'Circle to Search results' });

/** A translation drawn over a selection low on the screen, with everything the overlay shows about it. */
async function translatedInPlace() {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  const result = reading([line(200, 1020, 'Save', 'file')]);
  const made = fakeBridge(result);
  const controller = controllerFor(made.bridge);
  const store = useCircleStore.getState();
  store.reset();
  store.setSession(SESSION);
  store.setSelection({ x: 80, y: 500, width: 300, height: 60 }, 'rect');
  store.setOcr({ status: 'done', result, text: result.text });
  store.setSheetOpen(true);
  render(
    <ControllerContext.Provider value={controller}>
      <SelectionBox />
      <TranslationLayer />
      <ResultsSheet />
      <TranslationBar />
    </ControllerContext.Provider>,
  );
  act(() => void controller.translate());
  await reply(made.replies, ok(['फ़ाइल सहेजें']));
  await waitFor(() => expect(resultsDialog()).toBeNull(), { timeout: 10_000 });
  return { ...made, controller };
}

/** Presses the body of the selection, moves the pointer by `dx` and lets it go. */
function dragBody(dx: number, dy = 0, selector = '[style*="move"]'): void {
  const body = screen.getByTestId('circle-selection').querySelector(selector);
  if (!body) throw new Error('The selection has nothing to drag.');
  fireEvent.pointerDown(body, { pointerId: 1, button: 0, clientX: 100, clientY: 100 });
  fireEvent.pointerMove(body, { pointerId: 1, clientX: 100 + dx, clientY: 100 + dy });
  fireEvent.pointerUp(body, { pointerId: 1, clientX: 100 + dx, clientY: 100 + dy });
}

beforeAll(() => {
  // jsdom has no pointer capture.
  if (!('setPointerCapture' in HTMLElement.prototype)) {
    Object.assign(HTMLElement.prototype, { setPointerCapture: () => undefined });
  }
});

describe('translating in place', () => {
  it('sends the pieces of the reading in the chosen language, and draws the reply over them', async () => {
    const { controller, of, replies } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Translate here' }));
    expect(of('circle:translate')).toEqual([
      { sessionId: SESSION.id, segments: ['Save file'], language: 'hi' },
    ]);
    expect(screen.getByText('Translating…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
    await reply(replies, ok(['फ़ाइल सहेजें']));

    expect(translate().status).toBe('done');
    expect(useCircleStore.getState().sheetOpen).toBe(false);
    expect(useCircleStore.getState().sceneOffset).toBe(0);
    const layer = screen.getByTestId('circle-translation');
    expect(layer).toHaveAttribute('aria-hidden', 'true');
    const box = within(layer).getByText('फ़ाइल सहेजें');
    expect(box).toHaveAttribute('lang', 'hi');
    expect(box).toHaveAttribute('dir', 'auto');
    expect(box.style.left).toBe('97px');
    expect(box.style.top).toBe('97px');
    expect(screen.getByRole('group', { name: 'Translation' })).toHaveTextContent(
      'AI translation into Hindi',
    );
    expect(screen.getByRole('group', { name: 'Translation' })).toHaveTextContent('on this PC');
    void controller;
  });

  it('shows the original again, and lists the translations with the results', async () => {
    const { controller, replies } = setup();
    void controller.translate();
    await reply(replies, ok(['Guardar archivo']));
    fireEvent.click(screen.getByRole('button', { name: 'Show original' }));
    expect(screen.queryByTestId('circle-translation')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show translation' }));
    expect(screen.getByTestId('circle-translation')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Results' }));
    expect(useCircleStore.getState().sheetOpen).toBe(true);
    expect(
      within(screen.getByTestId('circle-translated-text')).getByText('Guardar archivo'),
    ).toHaveAttribute('lang', 'hi');
    expect(screen.queryByRole('group', { name: 'Translation' })).toBeNull();
  });

  it('keeps the translation when the results are closed, and drops it with the selection', async () => {
    const { controller, replies } = setup();
    void controller.translate();
    await reply(replies, ok(['Guardar archivo']));
    act(() => controller.showResults());
    act(() => controller.closeSheet());
    expect(translate().status).toBe('done');
    expect(useCircleStore.getState().selection).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss the selection' }));
    expect(translate().status).toBe('idle');
    expect(useCircleStore.getState().selection).toBeNull();
  });

  it('stops the request and ignores its reply when the selection changes', async () => {
    const { controller, of, replies } = setup();
    void controller.translate();
    act(() => controller.beginGesture());
    expect(of('circle:stopTranslate')).toHaveLength(1);
    await reply(replies, ok(['late']));
    expect(translate().status).toBe('idle');
    expect(screen.queryByText('late')).toBeNull();
  });

  it('stops when the selection is resized, and reads it again', async () => {
    const { controller, of, replies } = setup();
    void controller.translate();
    act(() => controller.adjustSelection({ x: 80, y: 80, width: 200, height: 60 }, true));
    expect(of('circle:stopTranslate')).toHaveLength(1);
    await reply(replies, ok(['late']));
    expect(translate().status).toBe('idle');
  });

  it('says that there is nothing to translate when the reading has no words', () => {
    const { controller, of } = setup([line(200, 200, '12', '/', '30')]);
    act(() => void controller.translate());
    expect(of('circle:translate')).toEqual([]);
    expect(screen.getByRole('alert')).toHaveTextContent('no text');
  });

  it('does not draw a translation over another reading', async () => {
    const { controller, replies } = setup();
    void controller.translate();
    await reply(replies, ok(['Guardar archivo']));
    act(() =>
      useCircleStore
        .getState()
        .setOcr({ status: 'done', result: reading([line(0, 0, 'Other')]), text: 'Other' }),
    );
    expect(screen.queryByTestId('circle-translation')).toBeNull();
    expect(screen.queryByRole('group', { name: 'Translation' })).toBeNull();
  });

  it('says why it could not be translated', async () => {
    const { controller, replies } = setup();
    void controller.translate();
    await reply(replies, { ok: false, message: 'The model declined to translate this text.' });
    expect(screen.getByRole('alert')).toHaveTextContent('declined');
  });

  it('refuses more than one translation takes, before anything is sent', () => {
    const lines = Array.from({ length: 61 }, (_, index) => line(0, index * 200, 'word'));
    const { controller, of } = setup(lines);
    act(() => void controller.translate());
    expect(of('circle:translate')).toEqual([]);
    expect(screen.getByRole('alert')).toHaveTextContent('Select less');
  });

  it('sends the language that was picked', () => {
    const { of } = setup();
    fireEvent.change(screen.getByRole('combobox', { name: 'Translate into' }), {
      target: { value: 'fr' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Translate here' }));
    expect(of('circle:translate')).toMatchObject([{ language: 'fr' }]);
    expect(screen.getByRole('combobox', { name: 'Translate into' })).toHaveValue('fr');
  });

  it('is not offered when there is no model', () => {
    setup(undefined, { ...SESSION, translator: null });
    expect(screen.queryByRole('button', { name: 'Translate here' })).toBeNull();
  });

  it('says that a model in the cloud gets the text', () => {
    setup(undefined, { ...SESSION, translator: { model: 'big', local: false } });
    expect(screen.getByText(/by big, in the cloud/)).toBeInTheDocument();
  });

  it('is announced from outside the results, which close, and the focus goes to the bar', async () => {
    const made = fakeBridge();
    const controller = controllerFor(made.bridge);
    const store = useCircleStore.getState();
    store.setSession(SESSION);
    store.setSelection({ x: 80, y: 80, width: 300, height: 60 }, 'rect');
    const result = reading([line(200, 200, 'Save')]);
    store.setOcr({ status: 'done', result, text: result.text });
    store.setSheetOpen(true);
    render(
      <ControllerContext.Provider value={controller}>
        <ResultsSheet />
        <TranslationBar />
      </ControllerContext.Provider>,
    );
    act(() => void controller.translate());
    expect(screen.getByRole('status')).toHaveTextContent('Translating');
    await reply(made.replies, ok(['Guardar']));
    expect(screen.getByRole('status')).toHaveTextContent('Translated');
    const toggle = screen.getByRole('button', { name: 'Show original' });
    expect(toggle).toHaveFocus();
    expect(toggle).not.toHaveAttribute('aria-pressed');
  });

  it('keeps a question being typed when the results are put away and shown again', () => {
    const made = fakeBridge();
    const controller = controllerFor(made.bridge);
    const store = useCircleStore.getState();
    store.setSession({ ...SESSION, aiAvailable: true });
    store.setSelection({ x: 80, y: 80, width: 300, height: 60 }, 'rect');
    store.setSheetOpen(true);
    const sheet = () =>
      render(
        <ControllerContext.Provider value={controller}>
          <ResultsSheet />
        </ControllerContext.Provider>,
      );
    const question = () =>
      screen.getByRole('textbox', { name: 'Question about the selected area' });
    const first = sheet();
    fireEvent.change(question(), { target: { value: 'what is this' } });
    first.unmount();
    const again = sheet();
    expect(question()).toHaveValue('what is this');
    again.unmount();
    act(() => controller.dismiss());
    act(() => {
      useCircleStore.getState().setSelection({ x: 1, y: 1, width: 10, height: 10 }, 'rect');
      useCircleStore.getState().setSheetOpen(true);
    });
    sheet();
    expect(question()).toHaveValue('');
  });
});

describe('the box of a translation', () => {
  const segment = (x: number, y: number, width = 80): Segment => ({
    text: 'Open',
    bbox: { x, y, width, height: 20 },
    textHeight: 20,
    confidence: 1,
  });

  it('grows into free room, and stops before a neighbour on the same row', () => {
    const open = segment(100, 100);
    expect(boxStyle(open, 1024, [open]).maxWidth).toBeGreaterThan(120);
    expect(boxStyle(open, 1024, [open, segment(190, 104)]).maxWidth).toBe(89);
    expect(boxStyle(open, 1024, [open, segment(190, 140)]).maxWidth).toBeGreaterThan(120);
    expect(boxStyle(open, 1024, [open, segment(190, 60)]).maxWidth).toBeGreaterThan(120);
    // Never narrower than the text that it covers, whatever stands beside it.
    expect(boxStyle(open, 1024, [open, segment(182, 100)]).maxWidth).toBe(86);
  });
});

const rect = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
const fits = (fontSize: number, width: number, height: number, broken = false): Measured => ({
  fontSize,
  width,
  height,
  broken,
});

/** No box on another, none off the screen, each over its own original, and none smaller in letters than can be read. */
function expectReadable(
  originals: readonly Rect[],
  placed: ReadonlyArray<Placed | null>,
  viewport: { width: number; height: number },
): void {
  placed.forEach((box, index) => {
    if (!box) return;
    expect(box.fontSize).toBeGreaterThanOrEqual(11);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
    const own = originals[index]!;
    expect(rectIntersection(box, own)).toEqual(own);
    originals.forEach((other, at) => {
      if (at !== index) expect(rectIntersection(box, other)).toBeNull();
    });
    placed.forEach((other, at) => {
      if (at !== index && other) expect(rectIntersection(box, other)).toBeNull();
    });
  });
}

describe('placing the translations', () => {
  const NARROW = { width: 800, height: 600 };
  // "Retry" and "Quit" one under the other, and "More" at the foot of the screen (c-ui 115850 F1).
  const ORIGINALS = [rect(100, 100, 48, 20), rect(100, 130, 40, 20), rect(100, 543, 44, 20)];
  // As Chrome measured them: wrapped in a box of the original's width or so, then on one line with room to grow.
  const OPTIONS = [
    [fits(19, 83, 72), fits(19, 158, 24)],
    [fits(19, 76, 24)],
    [fits(19, 83, 72), fits(19, 205, 24)],
  ];

  it('keeps them off each other and on the screen', () => {
    const placed = placeBoxes(ORIGINALS, OPTIONS, NARROW);
    expect(placed.filter((box) => box !== null)).toHaveLength(3);
    expectReadable(ORIGINALS, placed, NARROW);
    expect(placed.map((box) => box?.fontSize)).toEqual([19, 19, 19]);
  });

  it('draws a smaller letter where the first does not fit, and leaves out what cannot be read', () => {
    // A word with another above and below it, and a third beside it.
    const tight = [
      rect(100, 100, 60, 20),
      rect(100, 76, 60, 20),
      rect(100, 124, 60, 20),
      rect(166, 100, 60, 20),
    ];
    const lower = placeBoxes(
      tight,
      [[fits(19, 66, 48), fits(15, 66, 48), fits(11, 66, 24)], [], [], []],
      NARROW,
    );
    expect(lower[0]?.fontSize).toBe(11);
    expectReadable(tight, lower, NARROW);
    expect(placeBoxes(tight, [[fits(19, 66, 48), fits(11, 66, 30)], [], [], []], NARROW)).toEqual([
      null,
      null,
      null,
      null,
    ]);
    // Room enough, but a box many times as high as the word would hide what was not read.
    expect(placeBoxes([tight[0]!], [[fits(19, 200, 300)]], NARROW)).toEqual([null]);
  });

  it('breaks a word only when no letter size keeps it whole', () => {
    const originals = [rect(100, 100, 48, 20)];
    const narrow = [fits(19, 54, 48, true), fits(15, 120, 20)];
    expect(placeBoxes(originals, [narrow], NARROW)[0]?.fontSize).toBe(15);
    expect(placeBoxes(originals, [[narrow[0]!]], NARROW)[0]?.fontSize).toBe(19);
  });

  it('grows away from the edge of the screen and from a neighbour', () => {
    const originals = [rect(740, 300, 50, 20), rect(400, 560, 50, 20), rect(400, 530, 50, 20)];
    const placed = placeBoxes(
      originals,
      [[fits(19, 130, 24)], [fits(19, 56, 70)], [fits(19, 56, 24)]],
      NARROW,
    );
    expect(placed[0]!.x + placed[0]!.width).toBeLessThanOrEqual(800);
    expect(placed[0]!.x).toBeLessThan(737);
    expect(placed[1]).toBeNull();
    expectReadable(originals, placed, NARROW);
  });

  it('keeps two translations grown into the same free room apart', () => {
    const screen = { width: 400, height: 600 };
    // The first wraps downwards; the second, at the right edge, can only grow to the left, under it.
    const originals = [rect(100, 100, 40, 20), rect(340, 140, 40, 20)];
    const placed = placeBoxes(originals, [[fits(19, 46, 72)], [fits(19, 300, 24)]], screen);
    expect(placed[0]).not.toBeNull();
    expectReadable(originals, placed, screen);
  });

  it('keeps lines that the reading ran a little into each other apart', () => {
    const originals = [rect(100, 100, 80, 20), rect(100, 118, 80, 20)];
    const placed = placeBoxes(originals, [[fits(19, 86, 24)], [fits(19, 86, 24)]], NARROW);
    expect(placed.every((box) => box !== null)).toBe(true);
    expect(rectIntersection(placed[0]!, placed[1]!)).toBeNull();
  });

  it('draws a label inside a paragraph, and not the paragraph over the label', () => {
    // The box around a paragraph with a short last line holds the label that stands beside that line.
    const originals = [rect(100, 100, 400, 80), rect(420, 160, 60, 20)];
    const placed = placeBoxes(originals, [[fits(15, 406, 80)], [fits(15, 66, 24)]], NARROW);
    expect(placed[0]).toBeNull();
    expect(placed[1]).not.toBeNull();
  });

  it('keeps every box readable and apart over many screens of words', () => {
    let seed = 7;
    const random = (below: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % below;
    };
    for (let screen = 0; screen < 40; screen += 1) {
      const originals: Rect[] = [];
      for (let row = 0; row < 8; row += 1) {
        for (let column = 0; column < 4; column += 1) {
          originals.push(
            rect(
              column * 200 + random(60),
              row * 70 + random(30),
              40 + random(90),
              16 + random(10),
            ),
          );
        }
      }
      const options = originals.map(() => [
        fits(19, 30 + random(300), 24 + random(80)),
        fits(11, 20 + random(120), 14 + random(40)),
      ]);
      const placed = placeBoxes(originals, options, { width: 800, height: 560 });
      expectReadable(originals, placed, { width: 800, height: 560 });
      expect(placed.some((box) => box !== null)).toBe(true);
    }
  });

  it('puts the bar in a free place, as low as it can, and at the bottom when there is none', () => {
    const bar = { width: 600, height: 48 };
    const low = rect(200, 540, 100, 26);
    const high = rect(300, 40, 100, 26);
    const free = (top: number) => ({ top, band: null });
    expect(placeBar(bar, [], NARROW)).toEqual(free(528));
    expect(placeBar(bar, [low], NARROW)).toEqual(free(24));
    expect(placeBar(bar, [low, high], NARROW)).toEqual(free(489));
    expect(placeBar(bar, [rect(200, 200, 100, 26)], NARROW)).toEqual(free(528));
    expect(placeBar(bar, [rect(10, 540, 60, 26)], NARROW)).toEqual(free(528));
    const everywhere = Array.from({ length: 20 }, (_, row) => rect(200, 30 * row, 100, 26));
    expect(placeBar(bar, everywhere, NARROW)).toEqual({
      top: 528,
      band: rect(100, 528, 600, 48),
    });
  });
});

/**
 * A stand-in for the layout of the browser, which jsdom has none of: half an em to a letter, the lines broken at spaces,
 * a line and a quarter high.
 */
function fakeMeasure(this: HTMLElement): DOMRect {
  const px = (value: string, otherwise = 0) =>
    value.endsWith('px') ? parseFloat(value) : otherwise;
  let width = 0;
  let height = 0;
  if (this.dataset['piece'] !== undefined) {
    const letter = px(this.style.fontSize) / 2;
    const text = this.textContent ?? '';
    const longest = Math.max(...text.split(' ').map((word) => word.length)) * letter + 6;
    const natural = text.length * letter + 6;
    if (this.dataset['probe'] !== undefined) width = longest;
    else if (px(this.style.width)) width = px(this.style.width);
    else width = Math.min(Math.max(natural, px(this.style.minWidth)), px(this.style.maxWidth, 1e9));
    const lines = Math.max(1, Math.ceil((natural - 6) / Math.max(1, width - 6)));
    height = lines * px(this.style.fontSize) * 1.25;
  } else if (this.getAttribute('aria-label') === 'Translation') {
    width = 600;
    // The notice of pieces left to the results wraps the bar onto a second row.
    height = this.textContent?.includes('only in Results') ? 88 : 48;
  }
  return { x: 0, y: 0, top: 0, left: 0, width, height, right: width, bottom: height } as DOMRect;
}

/** The boxes as they are drawn, from their styles. */
function drawnBoxes(): Array<Rect & { text: string; fontSize: number }> {
  return [...screen.getByTestId('circle-translation').children].map((node) => {
    const style = (node as HTMLElement).style;
    return {
      text: node.textContent ?? '',
      x: parseFloat(style.left),
      y: parseFloat(style.top),
      width: parseFloat(style.width),
      height: parseFloat(style.minHeight),
      fontSize: parseFloat(style.fontSize),
    };
  });
}

/** Translates the lines, which are in the display units of the OCR: twice the CSS pixels of the 1024 by 768 window. */
async function drawn(lines: OcrLineDto[], translations: string[]) {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(fakeMeasure);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  const made = fakeBridge();
  const controller = controllerFor(made.bridge);
  const store = useCircleStore.getState();
  store.reset();
  store.setSession(SESSION);
  store.setSelection({ x: 80, y: 80, width: 800, height: 680 }, 'rect');
  const result = reading(lines);
  store.setOcr({ status: 'done', result, text: result.text });
  store.setSheetOpen(true);
  render(
    <ControllerContext.Provider value={controller}>
      <TranslationLayer />
      <ResultsSheet />
      <TranslationBar />
    </ControllerContext.Provider>,
  );
  act(() => void controller.translate());
  await reply(made.replies, ok(translations));
  return made;
}

describe('the drawn translations', () => {
  const lines = () => [line(200, 200, 'Retry'), line(200, 260, 'Quit'), line(200, 1486, 'More')];

  it('are measured, so that none lies on another or off the screen, and the bar keeps off them', async () => {
    await drawn(lines(), ['Erneut versuchen', 'Beenden', 'Weitere Informationen']);
    const boxes = drawnBoxes();
    expect(boxes.map((box) => box.text)).toEqual([
      'Erneut versuchen',
      'Beenden',
      'Weitere Informationen',
    ]);
    expectReadable(
      [rect(100, 100, 50, 20), rect(100, 130, 40, 20), rect(100, 743, 40, 20)],
      boxes,
      { width: 1024, height: 768 },
    );
    expect(screen.getByRole('group', { name: 'Translation' })).toHaveStyle({ top: '24px' });
    expect(screen.queryByText(/only in Results/)).toBeNull();
  });

  it('keep the bar off translations at both edges, between them (c-cor 170142 F2)', async () => {
    await drawn(
      [line(200, 60, 'Menu'), line(200, 1486, 'More')],
      ['Speisekarte', 'Weitere Informationen'],
    );
    const bar = screen.getByRole('group', { name: 'Translation' });
    const at = { x: 212, y: parseFloat(bar.style.top), width: 600, height: 48 };
    expect(drawnBoxes()).toHaveLength(2);
    for (const box of drawnBoxes()) expect(rectIntersection(box, at)).toBeNull();
    expect(screen.queryByText(/only in Results/)).toBeNull();
  });

  it('leave to the results the translations that the bar must cover, when no place on the screen is free (c-adv 190728 F3)', async () => {
    // A word in every row of the screen, 30 px apart.
    const words = Array.from({ length: 25 }, (_, row) => line(600, 20 + 60 * row, 'Word'));
    await drawn(
      words,
      words.map(() => 'Wort'),
    );
    const bar = screen.getByRole('group', { name: 'Translation' });
    // Measured again with its notice, which makes it 88 px high: nothing drawn is under it, and it stays on the screen.
    expect(bar).toHaveStyle({ top: '656px' });
    expect(bar).toHaveTextContent('4 pieces only in Results');
    expect(drawnBoxes()).toHaveLength(21);
    for (const box of drawnBoxes()) expect(box.y + box.height).toBeLessThanOrEqual(656);
    // The results that the bar points to count them as well.
    fireEvent.click(within(bar).getByRole('button', { name: 'Results' }));
    expect(screen.getByText(/^4 pieces did not fit over the screen/)).toBeInTheDocument();
  });

  it('are not drawn over text that is not translated', async () => {
    await drawn([line(200, 200, 'Total'), line(320, 200, '42.00')], ['Gesamtsumme']);
    const [box] = drawnBoxes();
    expect(box?.text).toBe('Gesamtsumme');
    expect(rectIntersection(box!, rect(160, 100, 50, 20))).toBeNull();
  });

  it('leave out a piece that cannot be read there, and say so with the results one press away', async () => {
    await drawn(lines(), ['Erneut versuchen', 'Beenden', 'Weitere '.repeat(1000)]);
    expect(drawnBoxes().map((box) => box.text)).toEqual(['Erneut versuchen', 'Beenden']);
    const bar = screen.getByRole('group', { name: 'Translation' });
    expect(bar).toHaveTextContent('1 piece only in Results');
    expect(bar).toHaveStyle({ top: '656px' });
    fireEvent.click(within(bar).getByRole('button', { name: 'Results' }));
    expect(screen.getByTestId('circle-translated-text')).toHaveTextContent('Weitere Weitere');
    expect(screen.getByText(/did not fit over the screen/)).toBeInTheDocument();
  });

  it('keep the results up when none of them can be read there', async () => {
    await drawn([line(200, 200, 'Save')], ['Speichern '.repeat(1000)]);
    expect(resultsDialog()).not.toBeNull();
    expect(drawnBoxes()).toEqual([]);
    expect(screen.getByRole('status')).toHaveTextContent('The translation is in the results');
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: /AI translation into Hindi/ })).toHaveFocus(),
    );
  });
});

describe('the selection box', () => {
  it('commits a change of the selection, and not a click that moves nothing', () => {
    const made = fakeBridge();
    const controller = controllerFor(made.bridge);
    const adjust = vi.spyOn(controller, 'adjustSelection');
    const store = useCircleStore.getState();
    store.setSelection({ x: 10, y: 10, width: 100, height: 50 }, 'rect');
    render(
      <ControllerContext.Provider value={controller}>
        <SelectionBox />
      </ControllerContext.Provider>,
    );
    const body = screen.getByTestId('circle-selection').querySelector('[style*="move"]');
    if (!body) throw new Error('The selection has no body to drag.');
    fireEvent.pointerDown(body, { pointerId: 1, button: 0, clientX: 40, clientY: 40 });
    fireEvent.pointerUp(body, { pointerId: 1, clientX: 40, clientY: 40 });
    expect(adjust.mock.calls.filter(([, commit]) => commit)).toEqual([]);
    fireEvent.pointerDown(body, { pointerId: 2, button: 0, clientX: 40, clientY: 40 });
    fireEvent.pointerMove(body, { pointerId: 2, clientX: 55, clientY: 40 });
    fireEvent.pointerUp(body, { pointerId: 2, clientX: 55, clientY: 40 });
    expect(adjust.mock.calls.filter(([, commit]) => commit)).toEqual([
      [{ x: 25, y: 10, width: 100, height: 50 }, true],
    ]);
  });

  it.each([
    ['a 1px', 1, 0, '[style*="move"]'],
    ['a 4px', 4, 0, '[style*="move"]'],
    ['a slanted 4px', 4, 4, '[style*="move"]'],
    ['a 4px resizing', 4, 4, '[style*="nwse-resize"]:last-child'],
  ])('takes %s tremble of the pointer for a click', async (_, dx, dy, part) => {
    const { controller, of } = await translatedInPlace();
    const adjust = vi.spyOn(controller, 'adjustSelection');
    dragBody(dx, dy, part);
    expect(adjust).not.toHaveBeenCalled();
    expect(translate().status).toBe('done');
    expect(screen.getByTestId('circle-translation')).toHaveTextContent('फ़ाइल सहेजें');
    expect(of('circle:ocr')).toEqual([]);
  });

  it('follows a drag once it has begun, however near to its start it ends', () => {
    const made = fakeBridge();
    const controller = controllerFor(made.bridge);
    const adjust = vi.spyOn(controller, 'adjustSelection');
    useCircleStore.getState().setSelection({ x: 10, y: 10, width: 100, height: 50 }, 'rect');
    render(
      <ControllerContext.Provider value={controller}>
        <SelectionBox />
      </ControllerContext.Provider>,
    );
    const body = screen.getByTestId('circle-selection').querySelector('[style*="move"]')!;
    fireEvent.pointerDown(body, { pointerId: 1, button: 0, clientX: 40, clientY: 40 });
    fireEvent.pointerMove(body, { pointerId: 1, clientX: 60, clientY: 40 });
    fireEvent.pointerMove(body, { pointerId: 1, clientX: 42, clientY: 40 });
    fireEvent.pointerUp(body, { pointerId: 1, clientX: 42, clientY: 40 });
    expect(adjust.mock.calls.at(-1)).toEqual([{ x: 12, y: 10, width: 100, height: 50 }, true]);
  });
});

describe('a translated selection', () => {
  it.each([
    [
      'Enter',
      -139,
      () => fireEvent.keyDown(screen.getByTestId('circle-selection'), { key: 'Enter' }),
    ],
    [
      'a resize',
      -139,
      () =>
        fireEvent.keyDown(screen.getByTestId('circle-selection'), {
          key: 'ArrowRight',
          shiftKey: true,
        }),
    ],
    ['a drag', -99, () => dragBody(0, -40)],
  ])('gets its results back when %s reads it again', async (_, offset, change) => {
    const { of } = await translatedInPlace();
    act(() => void change());
    expect(translate().status).toBe('idle');
    expect(resultsDialog()).not.toBeNull();
    expect(useCircleStore.getState().sceneOffset).toBe(offset);
    const again = () => screen.getByRole('button', { name: 'Translate here' });
    await waitFor(() => expect(again()).toBeEnabled(), { timeout: 10_000 });
    fireEvent.click(again());
    expect(of('circle:translate')).toHaveLength(2);
  });

  it('keeps the keyboard in the results that the bar brings back, and in the bar again', async () => {
    await translatedInPlace();
    const user = userEvent.setup();
    screen.getByRole('button', { name: 'Results' }).focus();
    await user.keyboard('{Enter}');
    const heading = screen.getByRole('heading', { name: /AI translation into Hindi/ });
    expect(resultsDialog()).toContainElement(heading);
    await waitFor(() => expect(heading).toHaveFocus());
    screen.getByRole('button', { name: 'Close results' }).focus();
    await user.keyboard('{Enter}');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Show original' })).toHaveFocus(),
    );
  });
});
