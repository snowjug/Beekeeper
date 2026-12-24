import { act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnswerCard, HistoryEntry, StatusCard } from '@shared/cards';
import type { TaskView } from '@shared/hive/task';
import type { SubmitResult } from '@shared/ipc/types';
import { AssistantController, type VoiceHooks } from '@renderer/assistant/controller';
import { useAssistantStore } from '@renderer/assistant/store';
import { baseHandlers, createBridge, voice, type Handler } from './support';
import { deferred, settle } from './voiceSupport';

const ANSWER: StatusCard = {
  kind: 'status',
  id: 'card-1',
  createdAt: 1,
  tone: 'neutral',
  icon: 'info',
  title: 'It is 10:00',
};

function answerWith(extra: Partial<SubmitResult> = {}): SubmitResult {
  return { turnId: 'turn-1', cards: [ANSWER], speech: 'It is ten o clock.', ...extra };
}

/** A task that goes on, as the main process lists it. */
const RUNNING: TaskView = {
  id: 't1',
  instruction: 'open the report',
  state: 'running',
  steps: [],
  startedAt: 1,
};

/** The controller of the bar on a fake bridge, with voice hooks that tell what they were asked. */
async function startBar(extra: Record<string, Handler> = {}) {
  const speak = vi.fn<VoiceHooks['speak']>();
  const startListening = vi.fn<VoiceHooks['startListening']>(() => Promise.resolve());
  const playEarcon = vi.fn<VoiceHooks['playEarcon']>();
  const capturesBegun = vi.fn<VoiceHooks['capturesBegun']>(() => 0);
  const hooks: VoiceHooks = { ...voice(), speak, startListening, playEarcon, capturesBegun };
  const fake = createBridge(baseHandlers({ 'assistant:close': () => undefined, ...extra }));
  const controller = new AssistantController(fake.bridge, hooks);
  const stop = await controller.start();
  return { ...fake, controller, speak, startListening, playEarcon, capturesBegun, stop };
}

type Bar = Awaited<ReturnType<typeof startBar>>;

const cards = () => useAssistantStore.getState().cards;

beforeEach(() => {
  act(() => useAssistantStore.getState().reset());
});

afterEach(() => {
  vi.useRealTimers();
});

describe('a bar that the wake word opened for nothing', () => {
  it('closes when it holds nothing, and stays when it holds typed words or a card', async () => {
    const bar = await startBar();
    act(() => useAssistantStore.getState().setInput('open'));
    bar.controller.dismissUnheard();
    act(() => useAssistantStore.getState().setInput(''));
    act(() => useAssistantStore.getState().addCards([ANSWER]));
    bar.controller.dismissUnheard();
    expect(bar.inputsOf('assistant:close')).toEqual([]);

    act(() => useAssistantStore.getState().reset());
    bar.controller.dismissUnheard();
    await settle();
    expect(bar.inputsOf('assistant:close')).toEqual([{ reason: 'auto' }]);
    bar.stop();
  });
  it('stays when the user went on to History while it listened', async () => {
    const bar = await startBar();
    act(() => useAssistantStore.getState().setView('history'));
    bar.controller.dismissUnheard();
    await settle();
    expect(bar.inputsOf('assistant:close')).toEqual([]);
    bar.stop();
  });
});

describe('the answer to a request that was under way when the bar was closed', () => {
  it('is spoken and shown when nothing stopped it', async () => {
    const bar = await startBar({ 'assistant:submit': () => answerWith() });

    await bar.controller.submit('what time is it', 'text');

    expect(bar.speak).toHaveBeenCalledTimes(1);
    expect(bar.speak).toHaveBeenCalledWith('It is ten o clock.');
    expect(cards()).toEqual([ANSWER]);
    bar.stop();
  });

  type Stop = (bar: Bar) => Promise<void> | void;
  const stops: Array<[string, Stop]> = [
    ['Escape', (bar) => bar.controller.close('escape')],
    ['a click on the backdrop', (bar) => bar.controller.close('backdrop')],
    ['the hotkey hiding the bar', (bar) => bar.emit('assistant:hide', { reason: 'hotkey' })],
    ['Escape in the main process', (bar) => bar.emit('assistant:hide', { reason: 'escape' })],
  ];
  it.each(stops)(
    'is not spoken, not shown and does not close the bar again when %s came while it was under way',
    async (_name, stopIt) => {
      const answer = deferred<SubmitResult>();
      const bar = await startBar({ 'assistant:submit': () => answer.promise });
      const asked = bar.controller.submit('what time is it', 'text');
      await stopIt(bar);
      const closes = bar.inputsOf('assistant:close').length;

      answer.resolve(answerWith({ closeNow: true }));
      await asked;

      expect(bar.speak).not.toHaveBeenCalled();
      expect(cards()).toEqual([]);
      expect(bar.inputsOf('assistant:close')).toHaveLength(closes);
      bar.stop();
    },
  );

  it('is still spoken when the bar was only hidden by a click away while it was under way', async () => {
    const answer = deferred<SubmitResult>();
    const bar = await startBar({ 'assistant:submit': () => answer.promise });
    const asked = bar.controller.submit('what time is it', 'text');
    bar.emit('assistant:hide', { reason: 'blur' });

    answer.resolve(answerWith());
    await asked;

    expect(bar.speak).toHaveBeenCalledTimes(1);
    expect(bar.speak).toHaveBeenCalledWith('It is ten o clock.');
    bar.stop();
  });

  it('does not schedule the closing of a bar that was closed', async () => {
    vi.useFakeTimers();
    const answer = deferred<SubmitResult>();
    const bar = await startBar({ 'assistant:submit': () => answer.promise });
    const asked = bar.controller.submit('what time is it', 'text');
    await bar.controller.close('escape');

    answer.resolve(answerWith({ autoCloseMs: 1000 }));
    await asked;
    await vi.advanceTimersByTimeAsync(5000);

    expect(bar.inputsOf('assistant:close')).toEqual([{ reason: 'escape' }]);
    bar.stop();
  });

  it('does not come into the next showing of the bar', async () => {
    const answer = deferred<SubmitResult>();
    const bar = await startBar({
      'assistant:submit': () => answer.promise,
      'hive:tasks': () => [],
    });
    const asked = bar.controller.submit('what time is it', 'text');
    await bar.controller.close('escape');
    bar.emit('assistant:hide', { reason: 'escape' });
    bar.emit('assistant:show', { listen: false, source: 'hotkey' });
    await settle();

    answer.resolve(answerWith());
    await asked;

    expect(cards()).toEqual([]);
    expect(bar.speak).not.toHaveBeenCalled();
    bar.stop();
  });

  it('is not spoken when the bar was closed while the pin that came with it was being set', async () => {
    const pinned = deferred();
    const bar = await startBar({
      'assistant:submit': () => answerWith({ pin: true }),
      'assistant:setPinned': () => pinned.promise,
    });
    const asked = bar.controller.submit('remind me in ten minutes', 'text');
    await settle();
    await bar.controller.close('escape');

    pinned.resolve();
    await asked;

    expect(bar.speak).not.toHaveBeenCalled();
    bar.stop();
  });

  it('shows no error and plays no sound when the request failed after the bar was closed', async () => {
    const answer = deferred<SubmitResult>();
    const bar = await startBar({ 'assistant:submit': () => answer.promise });
    const asked = bar.controller.submit('what time is it', 'text');
    await bar.controller.close('escape');

    answer.reject(new Error('the model cannot be reached'));
    await asked;

    expect(cards()).toEqual([]);
    expect(bar.playEarcon).not.toHaveBeenCalled();
    bar.stop();
  });

  it('shows the error of a request that failed while the bar stayed', async () => {
    const answer = deferred<SubmitResult>();
    const bar = await startBar({ 'assistant:submit': () => answer.promise });
    const asked = bar.controller.submit('what time is it', 'text');

    answer.reject(new Error('the model cannot be reached'));
    await asked;

    expect(cards()).toHaveLength(1);
    expect(cards()[0]).toMatchObject({ kind: 'status', title: 'Something went wrong' });
    expect(bar.playEarcon).toHaveBeenCalledWith('error');
    bar.stop();
  });
});

describe('a showing of the bar that was closed before it was ready', () => {
  it('does not put a task back, or pin the bar, when the bar was closed while the tasks were asked for', async () => {
    const tasks = deferred<TaskView[]>();
    const bar = await startBar({
      'hive:tasks': () => tasks.promise,
      'assistant:setPinned': () => undefined,
    });
    bar.emit('assistant:show', { listen: false, source: 'hotkey' });
    await bar.controller.close('escape');

    tasks.resolve([RUNNING]);
    await settle();

    expect(cards()).toEqual([]);
    expect(bar.inputsOf('assistant:setPinned')).toEqual([]);
    bar.stop();
  });

  it('keeps the fresh view of a task when a showing that was closed gets its answer late: the old view is not put in first', async () => {
    const late = deferred<TaskView[]>();
    const fresh = deferred<TaskView[]>();
    const answers = [late, fresh];
    const bar = await startBar({
      'hive:tasks': () => answers.shift()?.promise ?? Promise.resolve([]),
      'assistant:setPinned': () => undefined,
    });
    bar.emit('assistant:show', { listen: false, source: 'hotkey' });
    await bar.controller.close('escape');
    bar.emit('assistant:hide', { reason: 'escape' });
    bar.emit('assistant:show', { listen: false, source: 'hotkey' });
    await settle();

    late.resolve([{ ...RUNNING, question: 'Which Priya?', questionId: 1 }]);
    await settle();
    fresh.resolve([RUNNING]);
    await settle();

    const shown = cards();
    expect(shown).toHaveLength(1);
    expect(shown[0]).toMatchObject({ kind: 'task', task: { id: 't1' } });
    expect(shown[0]?.kind === 'task' ? shown[0].task.question : 'not a task').toBeUndefined();
    bar.stop();
  });

  it('opens the microphone when nothing closed the bar', async () => {
    const tasks = deferred<TaskView[]>();
    const bar = await startBar({ 'hive:tasks': () => tasks.promise });
    bar.emit('assistant:show', { listen: true, source: 'hotkey' });

    tasks.resolve([]);
    await settle();

    expect(bar.startListening).toHaveBeenCalledTimes(1);
    expect(bar.startListening).toHaveBeenCalledWith('hotkey');
    bar.stop();
  });

  it('does not open the microphone when the bar was closed while it looked for a task that goes on', async () => {
    const tasks = deferred<TaskView[]>();
    const bar = await startBar({ 'hive:tasks': () => tasks.promise });
    bar.emit('assistant:show', { listen: true, source: 'hotkey' });
    await bar.controller.close('escape');

    tasks.resolve([]);
    await settle();

    expect(bar.startListening).not.toHaveBeenCalled();
    bar.stop();
  });

  it.each(['blur', 'hotkey'] as const)(
    'does not open the microphone when the bar was hidden (%s) while it looked for a task that goes on',
    async (reason) => {
      const tasks = deferred<TaskView[]>();
      const bar = await startBar({ 'hive:tasks': () => tasks.promise });
      bar.emit('assistant:show', { listen: true, source: 'hotkey' });
      bar.emit('assistant:hide', { reason });

      tasks.resolve([]);
      await settle();

      expect(bar.startListening).not.toHaveBeenCalled();
      bar.stop();
    },
  );

  it('does not open the microphone when the bar was closed while the history was loaded', async () => {
    const history = deferred<{ entries: HistoryEntry[]; total: number }>();
    const bar = await startBar({ 'assistant:history': () => history.promise });
    bar.emit('assistant:show', { listen: true, source: 'hotkey', view: 'history' });
    await settle();
    await bar.controller.close('escape');

    history.resolve({ entries: [], total: 0 });
    await settle();

    expect(bar.startListening).not.toHaveBeenCalled();
    bar.stop();
  });

  it('asks for the notes of a showing that nothing closed', async () => {
    const bar = await startBar({ 'assistant:submit': () => answerWith() });

    bar.emit('assistant:show', { listen: false, source: 'tray', view: 'notes' });
    await settle();

    expect(bar.inputsOf('assistant:submit')).toEqual([{ text: 'show my notes', source: 'chip' }]);
    bar.stop();
  });

  it('does not ask for the notes of a showing that was closed before it was ready', async () => {
    const tasks = deferred<TaskView[]>();
    const bar = await startBar({
      'hive:tasks': () => tasks.promise,
      'assistant:submit': () => answerWith(),
    });
    bar.emit('assistant:show', { listen: false, source: 'tray', view: 'notes' });
    await bar.controller.close('escape');

    tasks.resolve([]);
    await settle();

    expect(bar.inputsOf('assistant:submit')).toEqual([]);
    bar.stop();
  });
});

describe('the answer that streams to a bar that is not there any more', () => {
  const STREAMING: AnswerCard = {
    kind: 'answer',
    id: 'answer-1',
    createdAt: 1,
    markdown: '',
    streaming: true,
    model: 'llama3.2',
  };
  const FAILED = { cardId: 'answer-1', error: 'The answer could not be completed.' };

  /** The bar is shown, and an answer is streaming to it. */
  async function streaming() {
    const bar = await startBar();
    bar.emit('assistant:show', { listen: false, source: 'hotkey' });
    await settle();
    act(() => useAssistantStore.getState().addCards([STREAMING]));
    return bar;
  }

  it('sounds the error of an answer that is on the bar that is open', async () => {
    const bar = await streaming();
    bar.emit('assistant:stream', FAILED);
    expect(bar.playEarcon).toHaveBeenCalledWith('error');
    bar.stop();
  });

  it.each(['blur', 'hotkey'] as const)(
    'sounds nothing for an error that comes after the bar was hidden (%s)',
    async (reason) => {
      const bar = await streaming();
      bar.emit('assistant:hide', { reason });
      bar.emit('assistant:stream', FAILED);
      expect(bar.playEarcon).not.toHaveBeenCalled();
      bar.stop();
    },
  );

  it('sounds nothing for an error of an answer that is not on the bar: an older bar, or another request', async () => {
    const bar = await streaming();
    bar.emit('assistant:stream', {
      cardId: 'answer-0',
      error: 'The answer could not be completed.',
    });
    expect(bar.playEarcon).not.toHaveBeenCalled();
    bar.stop();
  });

  it('sounds nothing for the error of a card that is not an answer', async () => {
    const bar = await streaming();
    act(() => useAssistantStore.getState().addCards([ANSWER]));
    bar.emit('assistant:stream', {
      cardId: ANSWER.id,
      error: 'The answer could not be completed.',
    });
    expect(bar.playEarcon).not.toHaveBeenCalled();
    bar.stop();
  });

  it('goes on adding the words of an answer that is on the bar that is open', async () => {
    const bar = await streaming();
    bar.emit('assistant:stream', { cardId: 'answer-1', delta: 'It is ' });
    bar.emit('assistant:stream', { cardId: 'answer-1', delta: 'ten.', done: true });
    const card = cards().find((candidate) => candidate.id === 'answer-1');
    expect(card).toMatchObject({ markdown: 'It is ten.', streaming: false });
    bar.stop();
  });
});

describe('the orb of a request that failed', () => {
  const orb = () => useAssistantStore.getState().orb;
  const failing = {
    'assistant:submit': () => Promise.reject(new Error('the model cannot be reached')),
  };

  it('shows the error for 900 ms, and then goes quiet', async () => {
    vi.useFakeTimers();
    const bar = await startBar(failing);
    await bar.controller.submit('what time is it', 'text');
    expect(orb()).toBe('error');
    await vi.advanceTimersByTimeAsync(899);
    expect(orb()).toBe('error');
    await vi.advanceTimersByTimeAsync(1);
    expect(orb()).toBe('idle');
    bar.stop();
  });

  it('shows a newer error for its own 900 ms: the timer of the older one does not put it out', async () => {
    vi.useFakeTimers();
    const bar = await startBar(failing);
    await bar.controller.submit('what time is it', 'text');
    await vi.advanceTimersByTimeAsync(800);
    await bar.controller.submit('and the date', 'text');
    expect(orb()).toBe('error');
    // 900 ms after the first failure, and 100 ms after the second.
    await vi.advanceTimersByTimeAsync(100);
    expect(orb()).toBe('error');
    await vi.advanceTimersByTimeAsync(799);
    expect(orb()).toBe('error');
    await vi.advanceTimersByTimeAsync(1);
    expect(orb()).toBe('idle');
    bar.stop();
  });

  it('leaves the orb to what took it while the error was shown: only the error is put out', async () => {
    vi.useFakeTimers();
    const bar = await startBar(failing);
    await bar.controller.submit('what time is it', 'text');
    act(() => useAssistantStore.getState().setOrb('listening'));
    await vi.advanceTimersByTimeAsync(2000);
    expect(orb()).toBe('listening');
    bar.stop();
  });
});

describe('the answer to a request that is not by voice, when the user began to talk after it was sent', () => {
  const orb = () => useAssistantStore.getState().orb;
  const transcript = () => useAssistantStore.getState().transcript;
  const sources = ['text', 'chip', 'circle'] as const;

  it.each(sources)(
    'is shown and not said when the request by %s was sent before a capture began: the capture is the newer exchange',
    async (source) => {
      const answer = deferred<SubmitResult>();
      const bar = await startBar({ 'assistant:submit': () => answer.promise });
      const asked = bar.controller.submit('what time is it', source);
      bar.capturesBegun.mockReturnValue(1);

      answer.resolve(answerWith());
      await asked;

      expect(bar.speak).not.toHaveBeenCalled();
      expect(cards()).toEqual([ANSWER]);
      bar.stop();
    },
  );

  it('is said when no capture began after it was sent, whatever the count was when it was sent', async () => {
    const answer = deferred<SubmitResult>();
    const bar = await startBar({ 'assistant:submit': () => answer.promise });
    bar.capturesBegun.mockReturnValue(4);
    const asked = bar.controller.submit('what time is it', 'text');

    answer.resolve(answerWith());
    await asked;

    expect(bar.speak).toHaveBeenCalledTimes(1);
    expect(bar.speak).toHaveBeenCalledWith('It is ten o clock.');
    bar.stop();
  });

  it('is not said when a capture began after it was sent, and the answer to a request that was sent after that capture is: each request has the count of its own', async () => {
    const first = deferred<SubmitResult>();
    const second = deferred<SubmitResult>();
    const answers = [first, second];
    const bar = await startBar({ 'assistant:submit': () => answers.shift()?.promise });
    const older = bar.controller.submit('what time is it', 'text');
    bar.capturesBegun.mockReturnValue(1);
    // The user asks again, by typing, which ends the capture: this request is sent after it began.
    const newer = bar.controller.submit('and the date', 'text');

    first.resolve(answerWith({ speech: 'It is ten o clock.' }));
    await older;
    second.resolve(answerWith({ speech: 'It is the second.' }));
    await newer;

    expect(bar.speak.mock.calls).toEqual([['It is the second.']]);
    bar.stop();
  });

  it('does not close the bar, pin it, close it later, wipe the words of the capture or quiet its orb', async () => {
    vi.useFakeTimers();
    const answer = deferred<SubmitResult>();
    const bar = await startBar({
      'assistant:submit': () => answer.promise,
      'assistant:setPinned': () => undefined,
    });
    const asked = bar.controller.submit('close this', 'text');
    bar.capturesBegun.mockReturnValue(1);
    act(() => {
      useAssistantStore.getState().setTranscript({ partial: 'and then', final: '' });
      useAssistantStore.getState().setOrb('listening');
    });

    answer.resolve(answerWith({ closeNow: true, pin: true, autoCloseMs: 1000 }));
    await asked;
    await vi.advanceTimersByTimeAsync(5000);

    expect(bar.inputsOf('assistant:close')).toEqual([]);
    expect(bar.inputsOf('assistant:setPinned')).toEqual([]);
    expect(transcript().partial).toBe('and then');
    expect(orb()).toBe('listening');
    expect(cards()).toEqual([ANSWER]);
    bar.stop();
  });

  it('is not said when a capture began while the pin that came with it was being set: the pin takes a round trip, in which the user can begin to talk', async () => {
    const pinned = deferred();
    const bar = await startBar({
      'assistant:submit': () => answerWith({ pin: true }),
      'assistant:setPinned': () => pinned.promise,
    });
    const asked = bar.controller.submit('remind me in ten minutes', 'text');
    await settle();
    bar.capturesBegun.mockReturnValue(1);

    pinned.resolve();
    await asked;

    expect(bar.speak).not.toHaveBeenCalled();
    expect(cards()).toEqual([ANSWER]);
    bar.stop();
  });

  it('shows the error of a request that failed, and neither sounds nor takes the orb of the capture that is open', async () => {
    vi.useFakeTimers();
    const answer = deferred<SubmitResult>();
    const bar = await startBar({ 'assistant:submit': () => answer.promise });
    const asked = bar.controller.submit('what time is it', 'text');
    bar.capturesBegun.mockReturnValue(1);
    act(() => useAssistantStore.getState().setOrb('listening'));

    answer.reject(new Error('the model cannot be reached'));
    await asked;
    await vi.advanceTimersByTimeAsync(1000);

    expect(cards()).toHaveLength(1);
    expect(cards()[0]).toMatchObject({ kind: 'status', title: 'Something went wrong' });
    expect(bar.playEarcon).not.toHaveBeenCalled();
    expect(orb()).toBe('listening');
    bar.stop();
  });

  it('leaves a request by voice to the voice loop: a capture that began does not make its answer stale, only the loop does', async () => {
    const answer = deferred<SubmitResult>();
    const bar = await startBar({ 'assistant:submit': () => answer.promise });
    const asked = bar.controller.submit('what time is it', 'voice', () => false);
    bar.capturesBegun.mockReturnValue(1);

    answer.resolve(answerWith());

    await expect(asked).resolves.toEqual({ speech: 'It is ten o clock.' });
    expect(cards()).toEqual([ANSWER]);
    bar.stop();
  });
});
