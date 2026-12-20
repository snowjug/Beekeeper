import { act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnswerCard, StatusCard } from '@shared/cards';
import type { SubmitResult } from '@shared/ipc/types';
import {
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
  const hooks: VoiceHooks = { ...voice(), speak, stopSpeaking, stopListening };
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
  return { ...fake, controller, hooks, speak, stopSpeaking, stopListening, stop, stream };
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
