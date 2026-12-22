import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CircleTranslateResult } from '@shared/circle/translate';
import type { Bridge } from '@shared/ipc/bridge';
import type { CircleSession, OcrLineDto, OcrResultDto } from '@shared/ipc/types';
import { ControllerContext } from '@renderer/circle/context';
import { CircleController } from '@renderer/circle/controller';
import { ResultsSheet } from '@renderer/circle/ResultsSheet';
import { SelectionBox } from '@renderer/circle/SelectionBox';
import { useCircleStore } from '@renderer/circle/store';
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

function fakeBridge() {
  const calls: Call[] = [];
  const replies: Array<(reply: CircleTranslateResult) => void> = [];
  const bridge = {
    role: 'circle',
    invoke: (channel: string, payload?: unknown): Promise<unknown> => {
      calls.push({ channel, payload });
      if (channel === 'circle:translate') {
        return new Promise((resolve) => replies.push(resolve));
      }
      return Promise.resolve(null);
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
});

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
});
