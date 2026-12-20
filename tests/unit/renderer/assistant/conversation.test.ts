import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnswerCard, StatusCard } from '@shared/cards';
import type { SubmitResult } from '@shared/ipc/types';
import {
  ANSWER_FIRST_MS,
  ANSWER_IDLE_MS,
  AssistantController,
  type VoiceHooks,
  type VoiceReply,
} from '@renderer/assistant/controller';
import { useAssistantStore } from '@renderer/assistant/store';
import { baseHandlers, createBridge, voice, VIEW, type Handler } from './support';
import { deferred, settle } from './voiceSupport';

const store = () => useAssistantStore.getState();

const STATUS: StatusCard = {
  kind: 'status',
  id: 'status-1',
  createdAt: 1,
  tone: 'neutral',
  icon: 'info',
  title: 'It is 10:00',
};

/** The answer of a model, as the main process hands it over: empty and streaming, to be filled by `assistant:stream`. */
const MODEL: AnswerCard = {
  kind: 'answer',
  id: 'answer-1',
  createdAt: 1,
  markdown: '',
  streaming: true,
  model: 'gpt-4o',
};

const COMMAND: SubmitResult = { turnId: 't1', cards: [STATUS], speech: 'It is ten o clock.' };
const MODEL_ANSWER: SubmitResult = { turnId: 't2', cards: [MODEL], pin: true };

/** The controller of the bar on a fake bridge. A conversation is on, or it is not: the voice system keeps that in the store. */
async function startBar(options: { conversation: boolean; handlers?: Record<string, Handler> }) {
  const speak = vi.fn<VoiceHooks['speak']>();
  const stopSpeaking = vi.fn<VoiceHooks['stopSpeaking']>();
  const stopListening = vi.fn<VoiceHooks['stopListening']>();
  const clickAway = vi.fn<VoiceHooks['clickAway']>();
  const playEarcon = vi.fn<VoiceHooks['playEarcon']>();
  const hooks: VoiceHooks = {
    ...voice(),
    speak,
    stopSpeaking,
    stopListening,
    clickAway,
    playEarcon,
  };
  const fake = createBridge(
    baseHandlers({
      'assistant:close': () => undefined,
      'assistant:setPinned': () => undefined,
      ...options.handlers,
    }),
  );
  const controller = new AssistantController(fake.bridge, hooks);
  const stop = await controller.start();
  act(() => {
    store().setVisible(true);
    store().setConversation(options.conversation);
  });
  const stream = (event: Record<string, unknown>): void => fake.emit('assistant:stream', event);
  return {
    ...fake,
    controller,
    hooks,
    speak,
    stopSpeaking,
    stopListening,
    clickAway,
    playEarcon,
    stop,
    stream,
  };
}

/** Whether a promise has settled, without waiting for it to. */
function watch<T>(promise: Promise<T>): { readonly done: boolean; readonly value: T | undefined } {
  const seen: { done: boolean; value: T | undefined } = { done: false, value: undefined };
  void promise.then((value) => {
    seen.done = true;
    seen.value = value;
  });
  return seen;
}

beforeEach(() => {
  act(() => store().reset());
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the answer to a request by voice', () => {
  it('is given to the voice loop to say, and the bar does not say it itself: the loop plays it when it is its turn', async () => {
    const bar = await startBar({
      conversation: false,
      handlers: { 'assistant:submit': () => COMMAND },
    });

    const reply: VoiceReply = await bar.controller.submit('what time is it', 'voice');

    expect(reply).toEqual({ speech: 'It is ten o clock.' });
    expect(bar.speak).not.toHaveBeenCalled();
    bar.stop();
  });

  it.each(['text', 'chip', 'circle'] as const)(
    'is said by the bar itself when the request did not come by voice (%s), and the voice loop is given nothing',
    async (source) => {
      const bar = await startBar({
        conversation: false,
        handlers: { 'assistant:submit': () => COMMAND },
      });

      const reply = await bar.controller.submit('what time is it', source);

      expect(reply).toEqual({ speech: null });
      expect(bar.speak).toHaveBeenCalledWith('It is ten o clock.');
      bar.stop();
    },
  );

  it('is not said when the voice is switched off in Settings', async () => {
    const bar = await startBar({
      conversation: true,
      handlers: { 'assistant:submit': () => COMMAND },
    });
    act(() => store().setSettings({ ...VIEW, voice: { ...VIEW.voice, ttsEnabled: false } }));

    expect(await bar.controller.submit('what time is it', 'voice')).toEqual({ speech: null });
    bar.stop();
  });

  it('is nothing to say when the bar closes for it: the speech would be cut by the close', async () => {
    const bar = await startBar({
      conversation: true,
      handlers: { 'assistant:submit': () => ({ ...COMMAND, closeNow: true }) },
    });

    expect(await bar.controller.submit('open notepad', 'voice')).toEqual({ speech: null });
    expect(bar.inputsOf('assistant:close')).toHaveLength(1);
    bar.stop();
  });
});

describe('the answer of a model, to a request by voice', () => {
  it('is only read when there is no conversation: the request is answered at once and nothing is said (the answer stays text)', async () => {
    const bar = await startBar({
      conversation: false,
      handlers: { 'assistant:submit': () => MODEL_ANSWER },
    });

    const reply = await bar.controller.submit('why is the sky blue', 'voice');

    expect(reply).toEqual({ speech: null });
    expect(bar.speak).not.toHaveBeenCalled();
    bar.stop();
  });

  it('is waited for in a conversation, and its words are given to the voice loop when it is whole, and not before', async () => {
    const bar = await startBar({
      conversation: true,
      handlers: { 'assistant:submit': () => MODEL_ANSWER },
    });

    const asked = watch(bar.controller.submit('why is the sky blue', 'voice'));
    await settle();
    bar.stream({ cardId: 'answer-1', delta: 'The sky is **blue** because of ' });
    bar.stream({
      cardId: 'answer-1',
      delta: 'Rayleigh scattering. See [this](https://example.com).',
    });
    await settle();
    expect(asked.done).toBe(false);

    bar.stream({ cardId: 'answer-1', done: true });
    await settle();

    expect(asked.done).toBe(true);
    expect(asked.value).toEqual({
      speech: 'The sky is blue because of Rayleigh scattering. See this.',
    });
    bar.stop();
  });

  it('is not waited for when it was already whole before the bar began to wait (the pin takes a round trip, in which it can end)', async () => {
    const pin = deferred();
    const bar = await startBar({
      conversation: true,
      handlers: {
        'assistant:submit': () => MODEL_ANSWER,
        'assistant:setPinned': () => pin.promise,
      },
    });

    const asked = watch(bar.controller.submit('why is the sky blue', 'voice'));
    await settle();
    bar.stream({ cardId: 'answer-1', delta: 'Short answer.' });
    bar.stream({ cardId: 'answer-1', done: true });
    pin.resolve();
    await settle();

    expect(asked.value).toEqual({ speech: 'Short answer.' });
    bar.stop();
  });

  it('has nothing to say when it failed, and when it is only code', async () => {
    const bar = await startBar({
      conversation: true,
      handlers: { 'assistant:submit': () => MODEL_ANSWER },
    });

    const failed = watch(bar.controller.submit('why is the sky blue', 'voice'));
    await settle();
    bar.stream({ cardId: 'answer-1', delta: 'Half an ans' });
    bar.stream({ cardId: 'answer-1', error: 'The answer could not be completed.' });
    await settle();
    expect(failed.value).toEqual({ speech: null });

    act(() => store().reset());
    act(() => store().setVisible(true));
    act(() => store().setConversation(true));
    const code = watch(bar.controller.submit('write a function', 'voice'));
    await settle();
    bar.stream({ cardId: 'answer-1', delta: '```ts\nconst a = 1;\n```' });
    bar.stream({ cardId: 'answer-1', done: true });
    await settle();
    expect(code.value).toEqual({ speech: null });
    bar.stop();
  });

  it('is not said when the voice is off: nothing is waited for, and the orb is quiet', async () => {
    const bar = await startBar({
      conversation: true,
      handlers: { 'assistant:submit': () => MODEL_ANSWER },
    });
    act(() => store().setSettings({ ...VIEW, voice: { ...VIEW.voice, ttsEnabled: false } }));

    expect(await bar.controller.submit('why is the sky blue', 'voice')).toEqual({ speech: null });
    expect(store().orb).toBe('idle');
    bar.stop();
  });

  it('keeps the orb thinking while it is made, and quiet when it has nothing to say', async () => {
    const bar = await startBar({
      conversation: true,
      handlers: { 'assistant:submit': () => MODEL_ANSWER },
    });

    const asked = watch(bar.controller.submit('why is the sky blue', 'voice'));
    await settle();
    expect(store().orb).toBe('thinking');
    bar.stream({ cardId: 'answer-1', error: 'The answer could not be completed.' });
    await settle();

    expect(asked.done).toBe(true);
    expect(store().orb).toBe('idle');
    bar.stop();
  });

  type Bar = Awaited<ReturnType<typeof startBar>>;
  const ends: Array<[string, (bar: Bar) => Promise<void> | void]> = [
    ['Escape', (bar) => bar.controller.close('escape')],
    [
      'the hotkey',
      (bar) => {
        bar.emit('assistant:hide', { reason: 'hotkey' });
      },
    ],
    [
      'a click away',
      (bar) => {
        bar.emit('assistant:hide', { reason: 'blur' });
      },
    ],
  ];
  it.each(ends)(
    'is not waited for any more when %s ended the bar while it was made: nothing is said, whatever comes later',
    async (_name, end) => {
      const bar = await startBar({
        conversation: true,
        handlers: { 'assistant:submit': () => MODEL_ANSWER },
      });

      const asked = watch(bar.controller.submit('why is the sky blue', 'voice'));
      await settle();
      bar.stream({ cardId: 'answer-1', delta: 'Half of it.' });
      await end(bar);
      await settle();

      expect(asked.done).toBe(true);
      expect(asked.value).toEqual({ speech: null });
      bar.stop();
    },
  );
});

// p4-code-review CR#4: the Stop button of the card aborts the stream, and the main process reports an abort as the end of the answer
// (`done`): the bar took that for an answer that was whole, and the conversation said the part that the user had just stopped.
describe('the answer of a model that the Stop button of its card ended, in a conversation', () => {
  const PART = 'The sky is blue because ';
  const NEXT: AnswerCard = { ...MODEL, id: 'answer-2' };
  const card = (id: string) => store().cards.find((candidate) => candidate.id === id);

  it.each([
    ['after it was acknowledged', 'after'],
    ['before it was acknowledged', 'before'],
  ] as const)(
    'is not said when main reports the abort as the end of the answer %s: what was made stays on the card, and nothing is said of it',
    async (_when, order) => {
      const acknowledged = deferred();
      const bar = await startBar({
        conversation: true,
        handlers: {
          'assistant:submit': () => MODEL_ANSWER,
          'assistant:stopStream': () => acknowledged.promise,
        },
      });
      const asked = watch(bar.controller.submit('why is the sky blue', 'voice'));
      await settle();
      bar.stream({ cardId: 'answer-1', delta: PART });

      const stopping = bar.controller.stopStream('answer-1');
      if (order === 'before') bar.stream({ cardId: 'answer-1', done: true });
      acknowledged.resolve();
      await stopping;
      if (order === 'after') bar.stream({ cardId: 'answer-1', done: true });
      await settle();

      expect(asked.value).toEqual({ speech: null });
      expect(card('answer-1')).toMatchObject({ markdown: PART, streaming: false });
      expect(store().orb).toBe('idle');
      bar.stop();
    },
  );

  it('does not go on waiting for an end that main never reports: the conversation is given its turn at once', async () => {
    const bar = await startBar({
      conversation: true,
      handlers: { 'assistant:submit': () => MODEL_ANSWER, 'assistant:stopStream': () => undefined },
    });
    const asked = watch(bar.controller.submit('why is the sky blue', 'voice'));
    await settle();
    bar.stream({ cardId: 'answer-1', delta: PART });

    await bar.controller.stopStream('answer-1');
    await settle();

    expect(asked.done).toBe(true);
    expect(asked.value).toEqual({ speech: null });
    // The button names its card: main ends the answer of that card, and no other (c-cor 121346 F5).
    expect(bar.inputsOf('assistant:stopStream')).toEqual([{ cardId: 'answer-1' }]);
    bar.stop();
  });

  it.each([
    ['and acknowledged', false],
    ['and not acknowledged yet', true],
  ] as const)(
    'is not said when the button was pressed while the pin of the answer was being set, before anything waited for it (%s when the pin is done)',
    async (_what, holdStop) => {
      const pin = deferred();
      const acknowledged = deferred();
      const bar = await startBar({
        conversation: true,
        handlers: {
          'assistant:submit': () => MODEL_ANSWER,
          'assistant:setPinned': () => pin.promise,
          'assistant:stopStream': () => (holdStop ? acknowledged.promise : undefined),
        },
      });
      const asked = watch(bar.controller.submit('why is the sky blue', 'voice'));
      await settle();
      bar.stream({ cardId: 'answer-1', delta: PART });
      const stopping = bar.controller.stopStream('answer-1');
      await settle();

      pin.resolve();
      await settle();

      // Main never reports an end here: the bar does not wait for one of an answer that its user stopped.
      expect(asked.done).toBe(true);
      expect(asked.value).toEqual({ speech: null });
      acknowledged.resolve();
      await stopping;
      bar.stop();
    },
  );

  it('is the stop of that answer only: the next answer of the conversation is said', async () => {
    const answers: SubmitResult[] = [MODEL_ANSWER, { turnId: 't3', cards: [NEXT], pin: true }];
    const bar = await startBar({
      conversation: true,
      handlers: {
        'assistant:submit': () => answers.shift() ?? MODEL_ANSWER,
        'assistant:stopStream': () => undefined,
      },
    });
    const first = watch(bar.controller.submit('why is the sky blue', 'voice'));
    await settle();
    bar.stream({ cardId: 'answer-1', delta: PART });
    await bar.controller.stopStream('answer-1');
    bar.stream({ cardId: 'answer-1', done: true });
    await settle();
    expect(first.value).toEqual({ speech: null });

    const second = watch(bar.controller.submit('and the moon', 'voice'));
    await settle();
    bar.stream({ cardId: 'answer-2', delta: 'The moon is far.', done: true });
    await settle();

    expect(second.value).toEqual({ speech: 'The moon is far.' });
    bar.stop();
  });

  it('forgets the stop with the next showing of the bar: an answer that has the same number there is its own', async () => {
    const bar = await startBar({
      conversation: true,
      handlers: {
        'assistant:submit': () => MODEL_ANSWER,
        'assistant:stopStream': () => undefined,
        'hive:tasks': () => [],
      },
    });
    const first = watch(bar.controller.submit('why is the sky blue', 'voice'));
    await settle();
    bar.stream({ cardId: 'answer-1', delta: PART });
    await bar.controller.stopStream('answer-1');
    await settle();
    expect(first.value).toEqual({ speech: null });

    bar.emit('assistant:hide', { reason: 'escape' });
    bar.emit('assistant:show', { listen: false, source: 'hotkey' });
    await settle();
    const again = watch(bar.controller.submit('why is the sky blue', 'voice'));
    await settle();
    bar.stream({ cardId: 'answer-1', delta: 'Short.', done: true });
    await settle();

    expect(again.value).toEqual({ speech: 'Short.' });
    bar.stop();
  });
});

describe('a request by voice that the voice loop has gone on from', () => {
  it('shows what it came to and acts on nothing: no close, no speech, the words and the orb of the capture that is open stay', async () => {
    const answer = deferred<SubmitResult>();
    const bar = await startBar({
      conversation: false,
      handlers: { 'assistant:submit': () => answer.promise },
    });
    const asked = bar.controller.submit('open notepad', 'voice', () => true);
    await settle();
    // The user asked again while the request was being answered: a capture of its own is open now.
    act(() => {
      store().setTranscript({ partial: 'and then', final: '' });
      store().setOrb('listening');
    });

    answer.resolve({ ...COMMAND, closeNow: true });
    const reply = await asked;

    expect(reply).toEqual({ speech: null });
    expect(bar.inputsOf('assistant:close')).toHaveLength(0);
    expect(bar.speak).not.toHaveBeenCalled();
    expect(store().transcript.partial).toBe('and then');
    expect(store().orb).toBe('listening');
    expect(store().pending).toBe(false);
    expect(store().cards).toEqual([STATUS]);
    bar.stop();
  });

  it('is answered as any other when the loop has not gone on from it', async () => {
    const bar = await startBar({
      conversation: false,
      handlers: { 'assistant:submit': () => COMMAND },
    });

    expect(await bar.controller.submit('what time is it', 'voice', () => false)).toEqual({
      speech: 'It is ten o clock.',
    });
    bar.stop();
  });

  // c-adv 101923 F4: the loop was looked at before the pin of the answer was set, and not after: the round trip of the pin is a time in
  // which the user can ask again, and the orb of the older request was then put out over the capture that is open.
  it('does not quiet the orb, wipe the words or close the bar, when the loop went on while the pin of its answer was being set', async () => {
    const pin = deferred();
    const bar = await startBar({
      conversation: false,
      handlers: {
        'assistant:submit': () => ({ ...MODEL_ANSWER, closeNow: true }),
        'assistant:setPinned': () => pin.promise,
      },
    });
    let gone = false;
    const asked = bar.controller.submit('explain this', 'voice', () => gone);
    await settle();

    gone = true;
    act(() => {
      store().setListening(true);
      store().setTranscript({ partial: 'the next request', final: '' });
      store().setOrb('listening');
    });
    pin.resolve();
    const reply = await asked;

    expect(reply).toEqual({ speech: null });
    expect(store().orb).toBe('listening');
    expect(store().transcript.partial).toBe('the next request');
    expect(bar.inputsOf('assistant:close')).toHaveLength(0);
    bar.stop();
  });

  it('is not said, and does not quiet the orb of the capture that replaced it, when the loop went on while the answer of a model was made', async () => {
    const bar = await startBar({
      conversation: true,
      handlers: { 'assistant:submit': () => MODEL_ANSWER },
    });
    let gone = false;
    const asked = watch(bar.controller.submit('why is the sky blue', 'voice', () => gone));
    await settle();

    gone = true;
    act(() => {
      store().setListening(true);
      store().setOrb('listening');
    });
    bar.stream({ cardId: 'answer-1', delta: 'Blue.', done: true });
    await settle();

    expect(asked.value).toEqual({ speech: null });
    expect(store().orb).toBe('listening');
    bar.stop();
  });
});

// p4-code-review CR#3: the main process starts the answer of a model before it returns the card of it, so the words of an answer, and
// the end of one that fails at once (all the models are over their budget), can reach the bar before the card does. They were dropped,
// and a conversation waited for an end that did not come again.
describe('the answer of a model whose words reach the bar before its card does', () => {
  const FAILED = { cardId: 'answer-1', error: 'The answer could not be completed.' };
  const card = (id: string) => store().cards.find((candidate) => candidate.id === id);

  /** A bar whose main process sends `first` before it returns the answer to the first request, and answers the requests with `answers`. */
  async function early(
    first: Array<Record<string, unknown>>,
    answers: SubmitResult[] = [MODEL_ANSWER],
  ) {
    let send: (event: Record<string, unknown>) => void = () => undefined;
    let calls = 0;
    const bar = await startBar({
      conversation: true,
      handlers: {
        'assistant:submit': () => {
          calls += 1;
          if (calls === 1) for (const event of first) send(event);
          return answers[calls - 1] ?? MODEL_ANSWER;
        },
      },
    });
    send = bar.stream;
    return bar;
  }

  it('shows the error of an answer that failed at once, and does not wait for an end that will not come again: the conversation goes on', async () => {
    const bar = await early([FAILED]);

    const asked = watch(bar.controller.submit('why is the sky blue', 'voice'));
    await settle();

    expect(asked.done).toBe(true);
    expect(asked.value).toEqual({ speech: null });
    expect(card('answer-1')).toMatchObject({ streaming: false, error: FAILED.error });
    expect(bar.playEarcon).toHaveBeenCalledTimes(1);
    expect(bar.playEarcon).toHaveBeenCalledWith('error');
    expect(store().orb).toBe('idle');
    bar.stop();
  });

  it('puts what came first on the card, in the order that it came, and says the answer when it is whole', async () => {
    const bar = await early([
      { cardId: 'answer-1', model: 'llama3.2', notice: 'The first model was busy.' },
      { cardId: 'answer-1', delta: 'The sky ' },
      { cardId: 'answer-1', model: 'gpt-4o-mini', notice: 'The second model took over.' },
      { cardId: 'answer-1', delta: 'is blue.' },
      { cardId: 'answer-1', done: true },
    ]);

    const asked = watch(bar.controller.submit('why is the sky blue', 'voice'));
    await settle();

    expect(card('answer-1')).toMatchObject({
      markdown: 'The sky is blue.',
      streaming: false,
      model: 'gpt-4o-mini',
      notice: 'The second model took over.',
    });
    expect(asked.value).toEqual({ speech: 'The sky is blue.' });
    bar.stop();
  });

  it('puts what came first on the card of a request that the loop has gone on from, which is shown and is not said', async () => {
    const bar = await early([FAILED]);

    const asked = watch(bar.controller.submit('why is the sky blue', 'voice', () => true));
    await settle();

    expect(asked.value).toEqual({ speech: null });
    expect(card('answer-1')).toMatchObject({ streaming: false, error: FAILED.error });
    bar.stop();
  });

  it('does not keep what comes while no request waits for its answer: it is for a bar that is not there any more', async () => {
    const bar = await startBar({
      conversation: true,
      handlers: { 'assistant:submit': () => MODEL_ANSWER },
    });
    bar.stream(FAILED);

    const asked = watch(bar.controller.submit('why is the sky blue', 'voice'));
    await settle();

    expect(card('answer-1')).toMatchObject({ streaming: true });
    expect(card('answer-1')).not.toHaveProperty('error');
    expect(asked.done).toBe(false);
    bar.stop();
  });

  it('goes on with the words that come after the card: what came first is the beginning of the answer, and it is said when it is whole', async () => {
    const bar = await early([{ cardId: 'answer-1', delta: 'The sky ' }]);

    const asked = watch(bar.controller.submit('why is the sky blue', 'voice'));
    await settle();
    expect(asked.done).toBe(false);
    bar.stream({ cardId: 'answer-1', delta: 'is blue.', done: true });
    await settle();

    expect(asked.value).toEqual({ speech: 'The sky is blue.' });
    bar.stop();
  });

  it('forgets what no request brought, once the requests are answered: a card of the same number that comes later is its own', async () => {
    const bar = await early(
      [{ cardId: 'answer-9', error: 'It was for another bar.' }],
      [MODEL_ANSWER, { turnId: 't3', cards: [{ ...MODEL, id: 'answer-9' }], pin: true }],
    );
    const first = watch(bar.controller.submit('why is the sky blue', 'voice'));
    await settle();
    bar.stream({ cardId: 'answer-1', delta: 'Blue.', done: true });
    await settle();
    expect(first.done).toBe(true);

    const second = watch(bar.controller.submit('and the moon', 'voice'));
    await settle();

    expect(card('answer-9')).toMatchObject({ streaming: true });
    expect(card('answer-9')).not.toHaveProperty('error');
    expect(second.done).toBe(false);
    bar.stop();
  });

  it('keeps the newest answers that came first, a few, and lets the oldest of them go', async () => {
    const olds = Array.from({ length: 8 }, (_, index) => ({
      cardId: `old-${index + 1}`,
      error: 'Gone.',
    }));
    const bar = await early(
      [...olds, FAILED],
      [
        {
          turnId: 't2',
          cards: [MODEL, { ...MODEL, id: 'old-1' }, { ...MODEL, id: 'old-8' }],
          pin: true,
        },
      ],
    );

    const asked = watch(bar.controller.submit('why is the sky blue', 'voice'));
    await settle();

    // The ninth answer pushed the first out: the newest is the one that this request is waiting for.
    expect(card('answer-1')).toMatchObject({ streaming: false, error: FAILED.error });
    expect(card('old-1')).toMatchObject({ streaming: true });
    expect(card('old-8')).toMatchObject({ streaming: false, error: 'Gone.' });
    expect(asked.done).toBe(true);
    bar.stop();
  });

  describe('that never ends', () => {
    it('is not waited for after a minute in which nothing came for it, and the card is left as it is: the user can stop it', async () => {
      vi.useFakeTimers();
      const bar = await startBar({
        conversation: true,
        handlers: { 'assistant:submit': () => MODEL_ANSWER },
      });
      const asked = watch(bar.controller.submit('why is the sky blue', 'voice'));
      await vi.advanceTimersByTimeAsync(0);

      // Words that come keep the wait going: it is the silence that is waited out.
      for (let word = 0; word < 4; word += 1) {
        await vi.advanceTimersByTimeAsync(40_000);
        bar.stream({ cardId: 'answer-1', delta: 'word ' });
      }
      expect(asked.done).toBe(false);
      await vi.advanceTimersByTimeAsync(59_999);
      expect(asked.done).toBe(false);
      await vi.advanceTimersByTimeAsync(1);

      expect(asked.done).toBe(true);
      expect(asked.value).toEqual({ speech: null });
      expect(card('answer-1')).toMatchObject({ streaming: true });
      bar.stop();
    });

    it('is said when it ends in time', async () => {
      vi.useFakeTimers();
      const bar = await startBar({
        conversation: true,
        handlers: { 'assistant:submit': () => MODEL_ANSWER },
      });
      const asked = watch(bar.controller.submit('why is the sky blue', 'voice'));
      await vi.advanceTimersByTimeAsync(59_000);

      bar.stream({ cardId: 'answer-1', delta: 'Blue.', done: true });
      await vi.advanceTimersByTimeAsync(0);

      expect(asked.value).toEqual({ speech: 'Blue.' });
      // The wait is over, and no timer of it is left to run.
      expect(vi.getTimerCount()).toBe(0);
      bar.stop();
    });

    // c-cor 142909 F2: the wait for the words of an answer to begin is as long as a provider is given to begin it (a model on this PC is
    // loaded from disk on the first question: two minutes are allowed for that), and only what comes after the first words is waited
    // out by the time between words.
    describe('before its first words, and after them', () => {
      const ask = async () => {
        vi.useFakeTimers();
        const bar = await startBar({
          conversation: true,
          handlers: { 'assistant:submit': () => MODEL_ANSWER },
        });
        const asked = watch(bar.controller.submit('why is the sky blue', 'voice'));
        await vi.advanceTimersByTimeAsync(0);
        return { bar, asked };
      };

      it('waits for the first words longer than the time between words: an answer that begins after 65 seconds is said', async () => {
        const { bar, asked } = await ask();

        await vi.advanceTimersByTimeAsync(65_000);
        expect(asked.done).toBe(false);
        bar.stream({ cardId: 'answer-1', delta: 'Blue.', done: true });
        await vi.advanceTimersByTimeAsync(0);

        expect(asked.value).toEqual({ speech: 'Blue.' });
        bar.stop();
      });

      it('gives up a stream that never begins after the time that a provider is given to answer, and some more, and not before', async () => {
        const { bar, asked } = await ask();

        await vi.advanceTimersByTimeAsync(ANSWER_FIRST_MS - 1);
        expect(asked.done).toBe(false);
        await vi.advanceTimersByTimeAsync(1);

        expect(asked.done).toBe(true);
        expect(asked.value).toEqual({ speech: null });
        expect(card('answer-1')).toMatchObject({ streaming: true });
        bar.stop();
      });

      it('does not take the notice of the model that was chosen for the first words: the wait for them goes on', async () => {
        const { bar, asked } = await ask();

        await vi.advanceTimersByTimeAsync(1_000);
        bar.stream({ cardId: 'answer-1', model: 'llama3.2', notice: 'The first model was busy.' });
        await vi.advanceTimersByTimeAsync(ANSWER_IDLE_MS + 5_000);
        expect(asked.done).toBe(false);
        bar.stream({ cardId: 'answer-1', delta: 'Blue.', done: true });
        await vi.advanceTimersByTimeAsync(0);

        expect(asked.value).toEqual({ speech: 'Blue.' });
        bar.stop();
      });

      it('gives up a stream that stalls after its first words when the time between words has passed, and not before', async () => {
        const { bar, asked } = await ask();

        await vi.advanceTimersByTimeAsync(70_000);
        bar.stream({ cardId: 'answer-1', delta: 'The sky ' });
        await vi.advanceTimersByTimeAsync(ANSWER_IDLE_MS - 1);
        expect(asked.done).toBe(false);
        await vi.advanceTimersByTimeAsync(1);

        expect(asked.done).toBe(true);
        expect(asked.value).toEqual({ speech: null });
        bar.stop();
      });

      it('does not cut a stream that keeps producing, however long it goes on: it is said whole', async () => {
        const { bar, asked } = await ask();

        for (let part = 0; part < 8; part += 1) {
          await vi.advanceTimersByTimeAsync(ANSWER_IDLE_MS - 10_000);
          bar.stream({ cardId: 'answer-1', delta: `part${part} ` });
        }
        expect(asked.done).toBe(false);
        bar.stream({ cardId: 'answer-1', delta: 'end.', done: true });
        await vi.advanceTimersByTimeAsync(0);

        expect(asked.value?.speech).toMatch(/^part0 part1 .* part7 end\.$/);
        bar.stop();
      });

      it('counts the words that came before the bar began to wait as the beginning of the answer: the time between words is waited out', async () => {
        vi.useFakeTimers();
        const pin = deferred();
        const bar = await startBar({
          conversation: true,
          handlers: {
            'assistant:submit': () => MODEL_ANSWER,
            'assistant:setPinned': () => pin.promise,
          },
        });
        const asked = watch(bar.controller.submit('why is the sky blue', 'voice'));
        await vi.advanceTimersByTimeAsync(0);
        bar.stream({ cardId: 'answer-1', delta: 'The sky ' });
        pin.resolve();
        await vi.advanceTimersByTimeAsync(ANSWER_IDLE_MS - 1);
        expect(asked.done).toBe(false);
        await vi.advanceTimersByTimeAsync(1);

        expect(asked.done).toBe(true);
        expect(asked.value).toEqual({ speech: null });
        bar.stop();
      });

      it('waits for the first words at least as long as any provider is given to answer a request, and then to send the first piece of its answer', () => {
        const wire = readFileSync(resolve('src/main/ai/openaiWire.ts'), 'utf8');
        const numbers = (pattern: RegExp): number[] =>
          [...wire.matchAll(pattern)].map((found) => Number((found[1] ?? '').replaceAll('_', '')));
        const headers = numbers(/HEADER_TIMEOUT_MS = ([\d_]+);/g);
        const idle = numbers(/DEFAULT_IDLE_TIMEOUT_MS = ([\d_]+);/g);

        expect(headers.length).toBeGreaterThan(0);
        expect(idle).toHaveLength(1);
        // The headers may take all that a provider is given, and the first piece of the answer all that it is given of silence after them.
        expect(ANSWER_FIRST_MS).toBeGreaterThan(Math.max(...headers) + (idle[0] ?? Infinity));
      });

      it('says an answer whose headers took 119 seconds and whose first words came 41 seconds after them: it is what a provider on this PC may do', async () => {
        const { bar, asked } = await ask();

        await vi.advanceTimersByTimeAsync(160_000);
        expect(asked.done).toBe(false);
        bar.stream({ cardId: 'answer-1', delta: 'Blue.', done: true });
        await vi.advanceTimersByTimeAsync(0);

        expect(asked.value).toEqual({ speech: 'Blue.' });
        bar.stop();
      });
    });
  });
});

describe('the bar in a conversation', () => {
  it('does not close on its own after an answer, as it does outside a conversation: the next request is on its way', async () => {
    vi.useFakeTimers();
    const handlers = {
      'assistant:submit': () => ({ ...COMMAND, speech: undefined, autoCloseMs: 3000 }),
    };
    const outside = await startBar({ conversation: false, handlers });
    await outside.controller.submit('what time is it', 'voice');
    await vi.advanceTimersByTimeAsync(4000);
    expect(outside.inputsOf('assistant:close')).toHaveLength(1);
    outside.stop();

    act(() => store().reset());
    const inside = await startBar({ conversation: true, handlers });
    await inside.controller.submit('what time is it', 'voice');
    await vi.advanceTimersByTimeAsync(4000);
    expect(inside.inputsOf('assistant:close')).toHaveLength(0);
    inside.stop();

    // A conversation that ends before the time is up leaves the bar where it is: the close was never put off for it.
    act(() => store().reset());
    const ended = await startBar({ conversation: true, handlers });
    await ended.controller.submit('what time is it', 'voice');
    act(() => store().setConversation(false));
    await vi.advanceTimersByTimeAsync(4000);
    expect(ended.inputsOf('assistant:close')).toHaveLength(0);
    ended.stop();
  });

  it('does not close on its own when the conversation begins after the close was scheduled', async () => {
    vi.useFakeTimers();
    const bar = await startBar({
      conversation: false,
      handlers: {
        'assistant:submit': () => ({ ...COMMAND, speech: undefined, autoCloseMs: 3000 }),
      },
    });
    await bar.controller.submit('what time is it', 'text');
    act(() => store().setConversation(true));
    await vi.advanceTimersByTimeAsync(4000);

    expect(bar.inputsOf('assistant:close')).toHaveLength(0);
    bar.stop();
  });
});

describe('the conversation in the store', () => {
  it('stays on when the bar is shown again or reset: it is the voice loop that says when it ends', () => {
    act(() => store().setConversation(true));
    act(() => store().reset());
    expect(store().conversation).toBe(true);
    act(() => store().setConversation(false));
    expect(store().conversation).toBe(false);
  });
});

describe('a stop from the main process', () => {
  it('ends the listening as well as the speech: a conversation does not go on after Escape, "stop" or a Stop button', async () => {
    const bar = await startBar({ conversation: true });

    bar.emit('assistant:stopSpeaking', {});

    expect(bar.stopSpeaking).toHaveBeenCalledTimes(1);
    expect(bar.stopListening).toHaveBeenCalledWith(false);
    bar.stop();
  });
});

// p4-code-review CR#5: the voice loop is told that the bar went away by a click, which is not a stop of what was sent already.
describe('the bar that is hidden', () => {
  it.each(['hotkey', 'escape', 'api'] as const)(
    'ends what listens and the answer that is under way, as a stop does, when it is hidden by %s',
    async (reason) => {
      const bar = await startBar({ conversation: true });

      bar.emit('assistant:hide', { reason });

      expect(bar.stopListening).toHaveBeenCalledTimes(1);
      expect(bar.stopListening).toHaveBeenCalledWith(false);
      expect(bar.clickAway).not.toHaveBeenCalled();
      bar.stop();
    },
  );

  it('tells the voice loop that it was a click away when the window lost the focus, and still cuts the speech', async () => {
    const bar = await startBar({ conversation: true });

    bar.emit('assistant:hide', { reason: 'blur' });

    expect(bar.clickAway).toHaveBeenCalledTimes(1);
    expect(bar.stopListening).not.toHaveBeenCalled();
    expect(bar.stopSpeaking).toHaveBeenCalledTimes(1);
    bar.stop();
  });
});

describe('a request that is typed', () => {
  it('ends the voice loop first, so that a conversation does not go on beside it, and an empty field does not', async () => {
    const bar = await startBar({
      conversation: true,
      handlers: { 'assistant:submit': () => COMMAND },
    });

    act(() => store().setInput('   '));
    await bar.controller.submitInput();
    expect(bar.stopListening).not.toHaveBeenCalled();

    act(() => store().setInput('what time is it'));
    await bar.controller.submitInput();
    expect(bar.stopListening).toHaveBeenCalledWith(false);
    expect(bar.speak).toHaveBeenCalledWith('It is ten o clock.');
    bar.stop();
  });
});

// p4-code-review #1: a button of a card, a suggestion, an entry of the history and an example send a request by `submit` and not by
// the field, so they did not end the voice loop: the microphone that listens over a spoken answer was left open (the answer that
// was cut never says that it was said), and a conversation went on beside the request, to the limit of ten minutes.
describe('a request that is sent by a button and not by the voice', () => {
  it.each([
    [
      'a command of a card',
      (controller: AssistantController) =>
        controller.runAction({ type: 'command', label: 'My notes', text: 'show my notes' }),
    ],
    [
      'a suggestion, an entry of the history or an example',
      (controller: AssistantController) => controller.submit('what time is it', 'chip'),
    ],
  ])('ends the voice loop first, as a typed request does: %s', async (_what, send) => {
    const bar = await startBar({
      conversation: true,
      handlers: { 'assistant:submit': () => COMMAND },
    });

    await send(bar.controller);

    expect(bar.stopListening).toHaveBeenCalledTimes(1);
    expect(bar.stopListening).toHaveBeenCalledWith(false);
    // The loop is ended before the answer that it was saying is cut for the new one, and the new one is said by the bar.
    expect(bar.stopListening.mock.invocationCallOrder[0]).toBeLessThan(
      bar.stopSpeaking.mock.invocationCallOrder[0] ?? Infinity,
    );
    expect(bar.speak).toHaveBeenCalledWith('It is ten o clock.');
    bar.stop();
  });

  it('does not end the voice loop that sends its own request, and does not for an empty one', async () => {
    const bar = await startBar({
      conversation: true,
      handlers: { 'assistant:submit': () => COMMAND },
    });

    await bar.controller.submit('what time is it', 'voice');
    await bar.controller.submit('   ', 'chip');

    expect(bar.stopListening).not.toHaveBeenCalled();
    bar.stop();
  });
});
