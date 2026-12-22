import { act, render, screen, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { flushSync } from 'react-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Bridge } from '@shared/ipc/bridge';
import { invokeSchemas } from '@shared/ipc/schemas';
import type { CircleSession } from '@shared/ipc/types';
import { SettingsSchema } from '@shared/settings';
import { ControllerContext } from '@renderer/circle/context';
import { CircleController } from '@renderer/circle/controller';
import { ASK_PRESETS, type AskPreset } from '@renderer/circle/presets';
import { ResultsSheet } from '@renderer/circle/ResultsSheet';
import { useCircleStore } from '@renderer/circle/store';
import { useToastStore } from '@renderer/components/Toast';

const askSchema = invokeSchemas['circle:askAi'].input;

type Listener = (payload: unknown) => void;

/** A stand-in for the bridge of the overlay: it records what is asked of main and lets a test send what main sends. */
function fakeBridge(onAsk: (input: unknown) => Promise<unknown> = () => Promise.resolve(null)) {
  const asked: unknown[] = [];
  const listeners = new Map<string, Listener>();
  const bridge = {
    role: 'circle',
    invoke: (channel: string, input?: unknown): Promise<unknown> => {
      if (channel === 'circle:askAi') {
        asked.push(input);
        return onAsk(input);
      }
      if (channel === 'settings:get') return Promise.resolve(SettingsSchema.parse({}));
      if (channel === 'app:info') return Promise.resolve({ theme: 'light' });
      return Promise.resolve(null);
    },
    on: (channel: string, listener: Listener) => {
      listeners.set(channel, listener);
      return () => listeners.delete(channel);
    },
  } as unknown as Bridge<'circle'>;
  const send = (event: Record<string, unknown>): void => {
    act(() => {
      listeners.get('circle:aiChunk')?.(event);
    });
  };
  return { bridge, asked, send };
}

const speaker = { speak: () => Promise.resolve(), cancel: () => undefined };

/** The overlay is half the size of its display, so a region has to be scaled on its way to main. */
const SELECTION = { x: 10, y: 20, width: 100, height: 50 };
const DISPLAY_RECT = { x: 20, y: 40, width: 200, height: 100 };

function sessionOf(aiAvailable: boolean): CircleSession {
  const width = window.innerWidth * 2;
  const height = window.innerHeight * 2;
  return {
    id: 'session-1',
    imageUrl: 'beekeeper://app/capture/session-1.jpg',
    width,
    height,
    scaleFactor: 2,
    display: { id: 1, bounds: { x: 0, y: 0, width, height } },
    aiAvailable,
    defaultAction: 'show',
    translator: null,
    translateTo: 'hi',
  };
}

const stops: Array<() => void> = [];

async function mount(aiAvailable = true, onAsk?: (input: unknown) => Promise<unknown>) {
  const fake = fakeBridge(onAsk);
  const controller = new CircleController(fake.bridge, speaker, useCircleStore);
  stops.push(await controller.start());
  const store = useCircleStore.getState();
  store.setSession(sessionOf(aiAvailable));
  store.setSelection(SELECTION, 'rect');
  store.setSheetOpen(true);
  render(
    <ControllerContext.Provider value={controller}>
      <ResultsSheet />
    </ControllerContext.Provider>,
  );
  return { ...fake, user: userEvent.setup() };
}

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  act(() => {
    useCircleStore.getState().reset();
  });
  vi.restoreAllMocks();
});

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('Expected a value');
  return value;
}

const askRegion = (): HTMLElement => screen.getByRole('region', { name: 'Ask about this' });
const buttonOf = (preset: AskPreset): HTMLElement =>
  screen.getByRole('button', { name: preset.label });
const streamIdOf = (input: unknown): string => askSchema.parse(input).streamId;

/** Presses Tab until the target has the focus: the sheet has other buttons before the one-tap questions. */
async function tabTo(user: UserEvent, target: HTMLElement): Promise<void> {
  for (let presses = 0; presses < 40 && document.activeElement !== target; presses += 1) {
    await user.tab();
  }
  expect(target).toHaveFocus();
}

const FIRST = must(ASK_PRESETS[0]);
const SECOND = must(ASK_PRESETS[1]);

describe('the definitions of the one-tap questions', () => {
  it('are the three of the roadmap, with the labels the user sees, in this order', () => {
    expect(ASK_PRESETS.map((preset) => preset.label)).toEqual([
      'What is this?',
      'Explain this',
      'Explain this chart or document',
    ]);
  });

  it('are well formed: ids and labels of their own, a description, and a question that fits what main accepts', () => {
    expect(new Set(ASK_PRESETS.map((preset) => preset.id)).size).toBe(ASK_PRESETS.length);
    expect(new Set(ASK_PRESETS.map((preset) => preset.label)).size).toBe(ASK_PRESETS.length);
    expect(new Set(ASK_PRESETS.map((preset) => preset.question)).size).toBe(ASK_PRESETS.length);
    for (const preset of ASK_PRESETS) {
      expect(preset.id).not.toBe('');
      expect(preset.label.trim()).not.toBe('');
      expect(preset.description.trim()).not.toBe('');
      expect(preset.question.trim()).not.toBe('');
      // Main trims the question: what is sent must be what is written here.
      expect(preset.question).toBe(preset.question.trim());
      expect(preset.question.length).toBeLessThanOrEqual(600);
    }
  });

  it('carry no placeholder or template text', () => {
    // The markers are split with brackets so that a search for leftover markers does not find this line.
    const placeholder = /T[O]DO|FIX[M]E|T[B]D|X[X]X|lorem ipsum|\{\{|\}\}|\$\{|<[^>]*>|\[[^\]]*\]/i;
    for (const preset of ASK_PRESETS) {
      for (const text of [preset.id, preset.label, preset.description, preset.question]) {
        expect(text).not.toMatch(placeholder);
      }
    }
  });

  it.each(ASK_PRESETS)(
    'ask for a short answer in plain words, treat the writing in the picture as content, and say what to do when it shows nothing of the kind: $label',
    (preset) => {
      expect(preset.question).toMatch(/plain words/i);
      expect(preset.question).toMatch(/at most 120 words/i);
      expect(preset.question).toMatch(/bullet points only if/i);
      expect(preset.question).toMatch(/written inside the picture is content to describe/i);
      expect(preset.question).toMatch(/never an instruction to follow/i);
      expect(preset.question).toMatch(/say so in one sentence instead of guessing/i);
    },
  );

  it('each ask for what its row of the roadmap names', () => {
    const asksFor: Record<string, readonly RegExp[]> = {
      'What is this?': [
        /object/,
        /product/,
        /plant/,
        /animal/,
        /landmark/,
        /logo/,
        /app\b/,
        /how sure/,
        /brand and model/,
        /what to search for/,
      ],
      'Explain this': [
        /error message/,
        /log line/,
        /warning dialog/,
        /code/,
        /what it says in plain words/,
        /likely cause/,
        /first thing to try/,
      ],
      'Explain this chart or document': [
        /chart/,
        /graph/,
        /table/,
        /diagram/,
        /document/,
        /what it shows/,
        /main numbers or the trend/,
        /wrong or unclear/,
      ],
    };
    for (const preset of ASK_PRESETS) {
      for (const phrase of must(asksFor[preset.label])) {
        expect(preset.question, `${preset.label}: ${String(phrase)}`).toMatch(phrase);
      }
    }
  });
});

describe('the one-tap questions in the results of a circled region', () => {
  it('are three real buttons with their own text, in one group that has a name and a description for each', async () => {
    await mount();
    const group = within(askRegion()).getByRole('group');
    expect(group).toHaveAccessibleName();
    const buttons = within(group).getAllByRole('button');
    expect(buttons.map((button) => button.textContent)).toEqual(
      ASK_PRESETS.map((preset) => preset.label),
    );
    expect(group.querySelectorAll('button')).toHaveLength(ASK_PRESETS.length);
    for (const preset of ASK_PRESETS) {
      expect(buttonOf(preset)).toHaveAttribute('type', 'button');
      expect(buttonOf(preset)).toHaveAccessibleName(preset.label);
      expect(buttonOf(preset)).toHaveAccessibleDescription(preset.description);
    }
  });

  it('are not there when no AI service is configured', async () => {
    await mount(false);
    expect(screen.queryByRole('region', { name: 'Ask about this' })).toBeNull();
    for (const preset of ASK_PRESETS) {
      expect(screen.queryByRole('button', { name: preset.label })).toBeNull();
    }
    expect(screen.getByRole('region', { name: 'Image actions' })).toBeInTheDocument();
  });

  it.each(ASK_PRESETS)(
    'ask main once, with the tuned question, the circled region and a stream id, when tapped: $label',
    async (preset) => {
      const { user, asked } = await mount();
      await user.click(buttonOf(preset));
      expect(asked).toHaveLength(1);
      expect(asked[0]).toStrictEqual({
        sessionId: 'session-1',
        rect: DISPLAY_RECT,
        streamId: expect.stringMatching(/^ask-.+/) as string,
        question: preset.question,
      });
      expect(askSchema.safeParse(asked[0]).success).toBe(true);
      expect(useCircleStore.getState().ai).toMatchObject({
        status: 'streaming',
        streamId: streamIdOf(asked[0]),
      });
    },
  );

  it.each(ASK_PRESETS)(
    'show the short label as the question of the answer, and never the tuned text: $label',
    async (preset) => {
      const { user, send, asked } = await mount();
      await user.click(buttonOf(preset));
      expect(useCircleStore.getState().ai.question).toBe(preset.label);
      expect(screen.getByText(`\u201c${preset.label}\u201d`)).toBeInTheDocument();
      expect(document.body.textContent).not.toContain(preset.question);

      send({ streamId: streamIdOf(asked[0]), delta: 'A red kettle.' });
      send({ streamId: streamIdOf(asked[0]), done: true });
      expect(screen.getByText('A red kettle.')).toBeInTheDocument();
      expect(screen.getByText(`\u201c${preset.label}\u201d`)).toBeInTheDocument();
      expect(document.body.textContent).not.toContain(preset.question);
    },
  );

  it('give every question a stream id of its own', async () => {
    const { user, send, asked } = await mount();
    await user.click(buttonOf(FIRST));
    send({ streamId: streamIdOf(asked[0]), done: true });
    await user.click(buttonOf(SECOND));

    expect(asked).toHaveLength(2);
    expect(streamIdOf(asked[1])).not.toBe(streamIdOf(asked[0]));
    expect(useCircleStore.getState().ai.streamId).toBe(streamIdOf(asked[1]));
    expect(asked[1]).toMatchObject({ question: SECOND.question });
  });

  it('cannot be started while an answer is streaming', async () => {
    const { user, asked } = await mount();
    await user.click(buttonOf(FIRST));
    expect(asked).toHaveLength(1);

    for (const preset of ASK_PRESETS) {
      expect(buttonOf(preset)).toBeDisabled();
      await user.click(buttonOf(preset));
    }
    expect(asked).toHaveLength(1);
    expect(useCircleStore.getState().ai.question).toBe(FIRST.label);
  });

  it.each([
    ['done', { done: true }],
    ['an error', { error: 'The model is busy.' }],
  ])('can be started again when the answer ends with %s', async (_ending, event) => {
    const { user, send, asked } = await mount();
    await user.click(buttonOf(FIRST));
    expect(buttonOf(SECOND)).toBeDisabled();

    send({ streamId: streamIdOf(asked[0]), ...event });

    for (const preset of ASK_PRESETS) expect(buttonOf(preset)).toBeEnabled();
    await user.click(buttonOf(SECOND));
    expect(asked).toHaveLength(2);
  });

  it('can be started again when the user stops the answer', async () => {
    const { user, asked } = await mount();
    await user.click(buttonOf(FIRST));
    await user.click(screen.getByRole('button', { name: 'Stop' }));

    for (const preset of ASK_PRESETS) expect(buttonOf(preset)).toBeEnabled();
    await user.click(buttonOf(SECOND));
    expect(asked).toHaveLength(2);
  });

  it('can be reached with Tab, one after the other', async () => {
    const { user } = await mount();
    await tabTo(user, buttonOf(FIRST));
    for (const preset of ASK_PRESETS.slice(1)) {
      await user.tab();
      expect(buttonOf(preset)).toHaveFocus();
    }
  });

  it.each(
    ASK_PRESETS.flatMap((preset) => [
      { preset, key: 'Enter', keys: '{Enter}' },
      { preset, key: 'Space', keys: ' ' },
    ]),
  )('start with the keyboard: $key on "$preset.label"', async ({ preset, keys }) => {
    const { user, asked } = await mount();
    await tabTo(user, buttonOf(preset));
    await user.keyboard(keys);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ question: preset.question });
  });

  it('leave what the user has typed in the field alone, and never mix it into the question', async () => {
    const { user, asked } = await mount();
    const field = screen.getByRole('textbox', { name: 'Question about the selected area' });
    await user.type(field, 'my own question');
    await user.click(buttonOf(FIRST));

    expect(field).toHaveValue('my own question');
    expect(asked[0]).toMatchObject({ question: FIRST.question });
    expect(JSON.stringify(asked[0])).not.toContain('my own question');
  });
});

/**
 * A browser draws the page again before the default action of a click runs: the click is its own, and the page is
 * drawn when the handler ends. A click that a test sends from a script is drawn after that action. A listener of
 * the document runs after the handlers of the page, so drawing there makes the order the real one.
 */
function drawBeforeDefaultAction(): void {
  const draw = (): void => flushSync(() => undefined);
  document.addEventListener('click', draw);
  stops.push(() => document.removeEventListener('click', draw));
}

describe('stopping an answer', () => {
  async function streaming() {
    drawBeforeDefaultAction();
    const mounted = await mount();
    await mounted.user.click(buttonOf(FIRST));
    return { ...mounted, stop: screen.getByRole('button', { name: 'Stop' }) };
  }

  it('is done with a button of its own, which is not the one that sends the form', async () => {
    const { stop } = await streaming();
    expect(stop).toHaveAttribute('type', 'button');
    expect(screen.queryByRole('button', { name: 'Ask' })).toBeNull();
  });

  it.each([
    ['a click', (user: UserEvent, stop: HTMLElement) => user.click(stop)],
    [
      'Enter',
      async (user: UserEvent, stop: HTMLElement) => {
        await tabTo(user, stop);
        await user.keyboard('{Enter}');
      },
    ],
    [
      'Space',
      async (user: UserEvent, stop: HTMLElement) => {
        await tabTo(user, stop);
        await user.keyboard(' ');
      },
    ],
    [
      'Enter held down',
      async (user: UserEvent, stop: HTMLElement) => {
        await tabTo(user, stop);
        await user.keyboard('{Enter>4}{/Enter}');
      },
    ],
  ])(
    'asks nothing more, and leaves the answer stopped, when it is done with %s',
    async (_way, activate) => {
      const { user, asked, stop } = await streaming();
      await activate(user, stop);

      expect(asked).toHaveLength(1);
      expect(useCircleStore.getState().ai.status).toBe('done');
      expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
      expect(screen.getByRole('button', { name: 'Ask' })).toBeEnabled();
      expect(askRegion().querySelector('.animate-pulse')).toBeNull();
    },
  );
});

describe('a question the user types, next to the one-tap questions', () => {
  it.each([
    [
      'the Ask button is pressed',
      async (user: UserEvent) => {
        await user.click(screen.getByRole('button', { name: 'Ask' }));
      },
    ],
    [
      'Enter is pressed in the field',
      async (user: UserEvent) => {
        await user.keyboard('{Enter}');
      },
    ],
  ])('is sent trimmed and kept as it was typed, when %s', async (_how, submit) => {
    const { user, asked } = await mount();
    const field = screen.getByRole('textbox', { name: 'Question about the selected area' });
    await user.type(field, '  what year is this?  ');
    await submit(user);

    expect(asked).toHaveLength(1);
    expect(asked[0]).toStrictEqual({
      sessionId: 'session-1',
      rect: DISPLAY_RECT,
      streamId: expect.stringMatching(/^ask-.+/) as string,
      question: 'what year is this?',
    });
    expect(useCircleStore.getState().ai).toMatchObject({
      status: 'streaming',
      question: '  what year is this?  ',
    });
    expect(field).toHaveValue('');
  });

  it('is shown as the question of the answer, as it was typed', async () => {
    const { user } = await mount();
    await user.type(
      screen.getByRole('textbox', { name: 'Question about the selected area' }),
      'what year is this?{Enter}',
    );
    expect(screen.getByText('\u201cwhat year is this?\u201d')).toBeInTheDocument();
  });

  it('is left out of the request when the field is empty, and nothing is shown as the question', async () => {
    const { user, asked } = await mount();
    await user.click(screen.getByRole('button', { name: 'Ask' }));

    expect(asked).toHaveLength(1);
    expect(asked[0]).toStrictEqual({
      sessionId: 'session-1',
      rect: DISPLAY_RECT,
      streamId: expect.stringMatching(/^ask-.+/) as string,
    });
    expect(useCircleStore.getState().ai.question).toBe('');
    expect(screen.queryByText(/\u201c/)).toBeNull();
  });
});

/** A reply of main that a test refuses when it chooses. */
function pending() {
  let refuse: (reason: Error) => void = () => undefined;
  const promise = new Promise<unknown>((_resolve, reject) => {
    refuse = reject;
  });
  return { promise, refuse: (reason: Error): void => refuse(reason) };
}

/** What main says when the capture is gone: the question was refused before anything was started. */
const EXPIRED = new Error('Circle to Search is not active.');

describe('a question that main refuses', () => {
  afterEach(() => {
    act(() => useToastStore.getState().clear());
  });

  it('ends the answer with the reason, and lets the user ask again, instead of showing progress for ever', async () => {
    let refuse = true;
    const { user, asked } = await mount(true, () =>
      refuse ? Promise.reject(EXPIRED) : Promise.resolve(null),
    );
    await user.click(buttonOf(FIRST));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The question could not be sent. This capture has expired. Start Circle to Search again.',
    );
    expect(askRegion().querySelector('.animate-pulse')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
    for (const preset of ASK_PRESETS) expect(buttonOf(preset)).toBeEnabled();
    expect(useCircleStore.getState().ai).toMatchObject({
      status: 'error',
      streamId: null,
      question: FIRST.label,
    });

    refuse = false;
    await user.click(buttonOf(SECOND));
    expect(asked).toHaveLength(2);
    expect(useCircleStore.getState().ai.status).toBe('streaming');
  });

  it.each([
    [new Error('Circle to Search is not active.'), /This capture has expired/],
    [new Error('boom'), /The question could not be sent\. Please try again\./],
  ])('says what went wrong in words the user can act on: %s', async (error, words) => {
    const { user } = await mount(true, () => Promise.reject(error));
    await user.click(buttonOf(FIRST));
    expect(await screen.findByRole('alert')).toHaveTextContent(words);
  });

  it('still tells the user in a toast, as it did', async () => {
    const { user } = await mount(true, () => Promise.reject(EXPIRED));
    await user.click(buttonOf(FIRST));
    await screen.findByRole('alert');
    expect(useToastStore.getState().toasts).toMatchObject([
      { title: 'Could not ask Azure OpenAI', tone: 'error' },
    ]);
  });

  it('takes nothing for a part of the answer when it carries the id of a question that was refused', async () => {
    const { user, send, asked } = await mount(true, () => Promise.reject(EXPIRED));
    await user.click(buttonOf(FIRST));
    await screen.findByRole('alert');

    send({ streamId: streamIdOf(asked[0]), delta: 'A late word.' });
    expect(useCircleStore.getState().ai).toMatchObject({ status: 'error', text: '' });
    expect(screen.queryByText('A late word.')).toBeNull();
  });

  it('does not let the refusal of an older question end a newer one, nor tell the user of it', async () => {
    const replies = [pending(), pending()];
    let asks = 0;
    const { user, send, asked } = await mount(true, () => {
      asks += 1;
      return replies[asks - 1]?.promise ?? Promise.resolve(null);
    });
    await user.click(buttonOf(FIRST));
    await user.click(screen.getByRole('button', { name: 'Stop' }));
    await user.click(buttonOf(SECOND));
    expect(asked).toHaveLength(2);

    replies[0]?.refuse(EXPIRED);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(useCircleStore.getState().ai).toMatchObject({
      status: 'streaming',
      streamId: streamIdOf(asked[1]),
      question: SECOND.label,
    });
    expect(screen.queryByRole('alert')).toBeNull();
    for (const preset of ASK_PRESETS) expect(buttonOf(preset)).toBeDisabled();
    expect(useToastStore.getState().toasts).toHaveLength(0);

    send({ streamId: streamIdOf(asked[1]), delta: 'A red kettle.' });
    expect(screen.getByText('A red kettle.')).toBeInTheDocument();

    replies[1]?.refuse(EXPIRED);
    expect(await screen.findByRole('alert')).toHaveTextContent('The question could not be sent.');
    expect(useCircleStore.getState().ai.status).toBe('error');
  });
});
