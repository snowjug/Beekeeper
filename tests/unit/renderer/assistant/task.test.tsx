import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MotionConfig } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LlmProviderSchema } from '@shared/ai/settings';
import type { Card, ConfirmCard, StatusCard } from '@shared/cards';
import { taskCardOf, type TaskView, type TimelineStep } from '@shared/hive/task';
import type { WorkflowSaveTaskAnswer } from '@shared/hive/workflowPage';
import { App } from '@renderer/assistant/App';
import { KEEP_WORDS, TaskCardView, elapsedText, statusLine } from '@renderer/assistant/cards/tasks';
import { ControllerContext } from '@renderer/assistant/context';
import { AssistantController } from '@renderer/assistant/controller';
import { describeCard, useAssistantStore } from '@renderer/assistant/store';
import { useToastStore } from '@renderer/components/Toast';
import { baseHandlers, createBridge, voice, type Handler } from './support';

const START = 1_000_000;

function view(overrides: Partial<TaskView> = {}): TaskView {
  return {
    id: 't1',
    instruction: 'open the report, then e-mail it to Priya',
    state: 'running',
    steps: [],
    startedAt: START,
    ...overrides,
  };
}

function step(overrides: Partial<TimelineStep> = {}): TimelineStep {
  return {
    id: 's1',
    tool: 'find files',
    summary: 'Look for "report"',
    state: 'done',
    at: START + 4000,
    ...overrides,
  };
}

const OTHER: StatusCard = {
  kind: 'status',
  id: 'status-1',
  createdAt: 1,
  tone: 'neutral',
  icon: 'info',
  title: 'Something else',
};

function taskOf(cards: readonly Card[], id = 't1'): TaskView {
  const card = cards.find((candidate) => candidate.kind === 'task' && candidate.task.id === id);
  if (card?.kind !== 'task') throw new Error(`No card for task ${id}`);
  return card.task;
}

beforeEach(() => {
  act(() => {
    useAssistantStore.getState().reset();
    useToastStore.getState().clear();
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('tasks in the store of the bar', () => {
  it('swaps the newest view into the card of that task, and leaves every other card alone', () => {
    const store = useAssistantStore.getState();
    act(() => store.addCards([OTHER, taskCardOf(view())]));
    const next = view({ state: 'paused', steps: [step()] });
    act(() => store.upsertTask(next));
    const { cards } = useAssistantStore.getState();
    expect(taskOf(cards)).toEqual(next);
    expect(cards.find((card) => card.id === 'status-1')).toEqual(OTHER);
    expect(cards.filter((card) => card.kind === 'task')).toHaveLength(1);
  });

  it('gives a task that runs and has no card yet one, but not a task that already ended', () => {
    const store = useAssistantStore.getState();
    act(() => store.upsertTask(view({ id: 'running' })));
    act(() => store.upsertTask(view({ id: 'ended', state: 'succeeded', endedAt: START + 1 })));
    const { cards } = useAssistantStore.getState();
    expect(cards.map((card) => (card.kind === 'task' ? card.task.id : card.kind))).toEqual([
      'running',
    ]);
  });

  it('does not add a second card for a task when the answer to its request comes after its events', () => {
    const store = useAssistantStore.getState();
    act(() => store.upsertTask(view({ state: 'succeeded', answer: 'Done.', endedAt: START + 9 })));
    // The first event made the card; the answer to the request still carries the view from the start.
    act(() => store.upsertTask(view({ state: 'running' })));
    act(() => store.addCards([taskCardOf(view())]));
    const tasks = useAssistantStore.getState().cards.filter((card) => card.kind === 'task');
    expect(tasks).toHaveLength(1);
  });

  it('does not add a second card for a task whose events come before the yes that started it is answered', () => {
    const store = useAssistantStore.getState();
    const question: ConfirmCard = {
      kind: 'confirm',
      id: 'question',
      createdAt: 1,
      confirmId: 'confirm-1',
      action: 'start-task',
      title: 'Start a task about your own files?',
      confirmLabel: 'Start the task',
      danger: false,
    };
    act(() => store.addCards([question]));
    act(() => store.upsertTask(view()));
    act(() =>
      store.replaceCard((card) => card.id === 'question', taskCardOf(view({ state: 'running' }))),
    );
    const { cards } = useAssistantStore.getState();
    expect(cards.map((card) => card.kind)).toEqual(['task']);
  });

  it('adds a card for another task next to the first', () => {
    const store = useAssistantStore.getState();
    act(() => store.addCards([taskCardOf(view())]));
    act(() => store.addCards([taskCardOf(view({ id: 't2' }))]));
    expect(useAssistantStore.getState().cards).toHaveLength(2);
  });
});

function note(n: number): StatusCard {
  return {
    kind: 'status',
    id: `note-${n}`,
    createdAt: n,
    tone: 'neutral',
    icon: 'info',
    title: `Note ${n}`,
  };
}

const notes = (from: number, to: number): StatusCard[] =>
  Array.from({ length: to - from + 1 }, (_, index) => note(from + index));

function ask(n: number): ConfirmCard {
  return {
    kind: 'confirm',
    id: `ask-${n}`,
    createdAt: n,
    confirmId: `confirm-${n}`,
    action: 'agent-action',
    title: `Click "Send" in Mail (${n})`,
    confirmLabel: 'Allow',
    danger: true,
  };
}

const idsOf = (cards: readonly Card[]): string[] => cards.map((card) => card.id);

describe('the cap of cards in the bar', () => {
  it('keeps the newest twelve, in their order, and drops the oldest', () => {
    act(() => useAssistantStore.getState().addCards(notes(1, 20)));
    expect(idsOf(useAssistantStore.getState().cards)).toEqual(idsOf(notes(9, 20)));
  });

  it.each(['running', 'paused'] as const)(
    'never pushes out the card of a task that is %s, however many cards come after it',
    (state) => {
      const store = useAssistantStore.getState();
      act(() => store.addCards([taskCardOf(view({ state })), ...notes(1, 5)]));
      for (let n = 6; n <= 20; n += 1) act(() => store.addCards([note(n)]));
      // The task keeps its place and its controls; it is the oldest notes that went.
      expect(idsOf(useAssistantStore.getState().cards)).toEqual([
        'task-t1',
        ...idsOf(notes(10, 20)),
      ]);
    },
  );

  it('never pushes out a question that still waits for the user, however many cards come after it', () => {
    const store = useAssistantStore.getState();
    act(() => store.addCards([ask(1), ...notes(1, 4), ask(2)]));
    for (let n = 5; n <= 30; n += 1) act(() => store.addCards([note(n)]));
    expect(idsOf(useAssistantStore.getState().cards)).toEqual([
      'ask-1',
      'ask-2',
      ...idsOf(notes(21, 30)),
    ]);
  });

  it('lets the card of a task go once the task ended: it is a result like any other', () => {
    const store = useAssistantStore.getState();
    act(() => store.addCards([taskCardOf(view({ state: 'succeeded', endedAt: START + 5 }))]));
    act(() => store.addCards(notes(1, 12)));
    expect(idsOf(useAssistantStore.getState().cards)).toEqual(idsOf(notes(1, 12)));
  });

  it('makes room for the card of a task that starts by dropping the oldest card that nothing waits for', () => {
    const store = useAssistantStore.getState();
    act(() => store.addCards([ask(1), ...notes(1, 11)]));
    act(() => store.upsertTask(view({ id: 'new' })));
    expect(idsOf(useAssistantStore.getState().cards)).toEqual([
      'ask-1',
      ...idsOf(notes(2, 11)),
      'task-new',
    ]);
  });
});

async function startBar(extra: Record<string, Handler> = {}) {
  const fake = createBridge(baseHandlers(extra));
  const playEarcon = vi.fn();
  const startListening = vi.fn(() => Promise.resolve());
  const controller = new AssistantController(fake.bridge, {
    ...voice(),
    playEarcon,
    startListening,
  });
  const stop = await controller.start();
  return { ...fake, playEarcon, startListening, controller, stop };
}

describe('tasks in the controller of the bar', () => {
  it('shows each view the main process sends in the card of the task', async () => {
    const bar = await startBar();
    act(() => useAssistantStore.getState().addCards([taskCardOf(view())]));
    bar.emit('hive:task', view({ steps: [step({ state: 'running' })] }));
    expect(taskOf(useAssistantStore.getState().cards).steps).toHaveLength(1);
    bar.emit('hive:task', view({ steps: [step()], question: 'Which Priya?' }));
    expect(taskOf(useAssistantStore.getState().cards)).toMatchObject({ question: 'Which Priya?' });
    bar.stop();
  });

  it('plays a chime when a task ends well and an error sound when it does not, once each', async () => {
    const bar = await startBar();
    act(() => useAssistantStore.getState().addCards([taskCardOf(view())]));
    bar.emit('hive:task', view({ state: 'succeeded', answer: 'Done.', endedAt: START + 5 }));
    bar.emit('hive:task', view({ state: 'succeeded', answer: 'Done.', endedAt: START + 5 }));
    expect(bar.playEarcon).toHaveBeenCalledTimes(1);
    expect(bar.playEarcon).toHaveBeenCalledWith('chime');

    act(() => useAssistantStore.getState().addCards([taskCardOf(view({ id: 't2' }))]));
    bar.emit('hive:task', view({ id: 't2', state: 'failed', answer: 'No.', endedAt: START + 6 }));
    expect(bar.playEarcon).toHaveBeenLastCalledWith('error');
    bar.stop();
  });

  it('says nothing for a task that ended while no card was watching it', async () => {
    const bar = await startBar();
    bar.emit('hive:task', view({ state: 'succeeded', answer: 'Done.', endedAt: START + 5 }));
    expect(bar.playEarcon).not.toHaveBeenCalled();
    expect(useAssistantStore.getState().cards).toEqual([]);
    bar.stop();
  });

  it('keeps the card of a task while many cards come after it, so that the end of the task has its card to show', async () => {
    const bar = await startBar();
    act(() => useAssistantStore.getState().addCards([taskCardOf(view())]));
    for (let n = 1; n <= 15; n += 1) act(() => useAssistantStore.getState().addCards([note(n)]));
    bar.emit('hive:task', view({ state: 'succeeded', answer: 'Done.', endedAt: START + 5 }));
    expect(taskOf(useAssistantStore.getState().cards)).toMatchObject({
      state: 'succeeded',
      answer: 'Done.',
    });
    expect(bar.playEarcon).toHaveBeenCalledWith('chime');
    bar.stop();
  });

  it('shows how a task ended on the bar that is open when it has no card for it, and says so with the sound of an end', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(10_000);
    const bar = await startBar();
    act(() => useAssistantStore.getState().noteShown({ listen: false, source: 'hotkey' }));
    bar.emit('hive:task', view({ state: 'failed', answer: 'No.', endedAt: 20_000 }));
    expect(taskOf(useAssistantStore.getState().cards)).toMatchObject({
      state: 'failed',
      answer: 'No.',
    });
    expect(bar.playEarcon).toHaveBeenCalledWith('error');
    // The answer to the request that started the task comes after its end: it does not bring the old view back.
    act(() => useAssistantStore.getState().addCards([taskCardOf(view())]));
    expect(taskOf(useAssistantStore.getState().cards)).toMatchObject({ state: 'failed' });
    bar.stop();
  });

  it('does not show again an end that the bar had seen before it went away, or one that came while it was away', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(10_000);
    const bar = await startBar({ 'hive:tasks': () => [] });
    // It ended at 20 s; the bar went away at 30 s and came back.
    vi.setSystemTime(30_000);
    bar.emit('assistant:hide', { reason: 'blur' });
    bar.emit('assistant:show', { listen: false, source: 'hotkey' });
    await waitFor(() => expect(useAssistantStore.getState().visible).toBe(true));
    bar.emit('hive:task', view({ state: 'succeeded', answer: 'Done.', endedAt: 20_000 }));
    expect(useAssistantStore.getState().cards).toEqual([]);

    bar.emit('assistant:hide', { reason: 'blur' });
    bar.emit('hive:task', view({ id: 't2', state: 'succeeded', answer: 'Done.', endedAt: 40_000 }));
    expect(useAssistantStore.getState().cards).toEqual([]);
    expect(bar.playEarcon).not.toHaveBeenCalled();
    bar.stop();
  });

  it('hands pause, resume and cancel to the main process with the id of the task', async () => {
    const calls: unknown[] = [];
    const bar = await startBar({
      'hive:control': (input) => {
        calls.push(input);
        return { ok: true };
      },
    });
    await bar.controller.controlTask('t1', 'pause');
    await bar.controller.controlTask('t1', 'resume');
    await bar.controller.controlTask('t1', 'cancel');
    expect(calls).toEqual([
      { taskId: 't1', action: 'pause' },
      { taskId: 't1', action: 'resume' },
      { taskId: 't1', action: 'cancel' },
    ]);
    expect(useToastStore.getState().toasts).toEqual([]);
    bar.stop();
  });

  it('tells the user when the task did not take a control, whether it said no or the call failed', async () => {
    const said = await startBar({ 'hive:control': () => ({ ok: false }) });
    await said.controller.controlTask('t1', 'pause');
    expect(useToastStore.getState().toasts.map((toast) => toast.title)).toEqual([
      'That task is not running any more',
    ]);
    said.stop();

    act(() => useToastStore.getState().clear());
    const failed = await startBar({
      'hive:control': () => {
        throw new Error('gone');
      },
    });
    await failed.controller.controlTask('t1', 'cancel');
    expect(useToastStore.getState().toasts).toHaveLength(1);
    failed.stop();
  });

  it('adds a change and an answer, and says whether the task took them', async () => {
    const seen: unknown[] = [];
    let ok = true;
    const bar = await startBar({
      'hive:amend': (input) => {
        seen.push(input);
        return { ok };
      },
      'hive:answer': (input) => {
        seen.push(input);
        return { ok };
      },
    });
    expect(await bar.controller.amendTask('t1', 'to Sam')).toBe(true);
    expect(await bar.controller.answerTask('t1', 2, 'priya@example.com')).toBe(true);
    expect(await bar.controller.answerTask('t1', 2, null)).toBe(true);
    expect(seen).toEqual([
      { taskId: 't1', text: 'to Sam' },
      { taskId: 't1', questionId: 2, text: 'priya@example.com' },
      { taskId: 't1', questionId: 2, text: null },
    ]);
    expect(useToastStore.getState().toasts).toEqual([]);

    ok = false;
    expect(await bar.controller.amendTask('t1', 'again')).toBe(false);
    expect(await bar.controller.answerTask('t1', 2, 'late')).toBe(false);
    expect(useToastStore.getState().toasts.map((toast) => toast.title)).toEqual([
      "I couldn't add that to the task",
      'That question is not open any more',
    ]);
    bar.stop();
  });
});

describe('the answer to a question of a task, by voice', () => {
  it('is asked of the voice loop with the task and the number of the question, and the controller sends nothing itself', async () => {
    const answered: unknown[] = [];
    const listenForAnswer = vi.fn((_taskId: string, _questionId: number) => Promise.resolve());
    const fake = createBridge(
      baseHandlers({
        'hive:answer': (input) => {
          answered.push(input);
          return { ok: true };
        },
      }),
    );
    const controller = new AssistantController(fake.bridge, { ...voice(), listenForAnswer });
    const stop = await controller.start();

    await controller.answerByVoice('t1', 2);

    expect(listenForAnswer).toHaveBeenCalledTimes(1);
    expect(listenForAnswer).toHaveBeenCalledWith('t1', 2);
    expect(answered).toEqual([]);
    stop();
  });
});

describe('a bar that comes back while a task went on', () => {
  const show = { listen: false, source: 'hotkey' } as const;

  it('shows the task that still runs again, as it is now', async () => {
    const running = view({ steps: [step()], question: 'Which Priya?' });
    const bar = await startBar({ 'hive:tasks': () => [running, view({ id: 'old' })] });
    bar.emit('assistant:show', show);
    await waitFor(() => expect(taskOf(useAssistantStore.getState().cards)).toEqual(running));
    bar.stop();
  });

  it('shows a task that ended while the bar was away, and not one the user saw end', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(10_000);
    const ended = view({ state: 'succeeded', answer: 'Sent.', endedAt: 20_000 });
    let tasks: TaskView[] = [ended];
    const bar = await startBar({ 'hive:tasks': () => tasks });

    bar.emit('assistant:show', show);
    await waitFor(() => expect(taskOf(useAssistantStore.getState().cards).answer).toBe('Sent.'));

    // It ended at 20 s; the bar went away at 30 s: the user had seen it.
    vi.setSystemTime(30_000);
    bar.emit('assistant:hide', { reason: 'escape' });
    bar.emit('assistant:show', show);
    await waitFor(() => expect(useAssistantStore.getState().visible).toBe(true));
    await act(async () => {
      await Promise.resolve();
    });
    expect(useAssistantStore.getState().cards).toEqual([]);

    // Another one ends after the bar went away.
    vi.setSystemTime(40_000);
    bar.emit('assistant:hide', { reason: 'escape' });
    tasks = [view({ id: 't2', state: 'failed', answer: 'No.', endedAt: 45_000 })];
    bar.emit('assistant:show', show);
    await waitFor(() =>
      expect(taskOf(useAssistantStore.getState().cards, 't2').answer).toBe('No.'),
    );
    bar.stop();
  });

  it('opens as usual when there is no task, or the main process cannot say', async () => {
    const none = await startBar({ 'hive:tasks': () => [] });
    none.emit('assistant:show', show);
    await waitFor(() => expect(useAssistantStore.getState().visible).toBe(true));
    expect(useAssistantStore.getState().cards).toEqual([]);
    none.stop();

    const broken = await startBar({
      'hive:tasks': () => {
        throw new Error('not ready');
      },
    });
    broken.emit('assistant:show', show);
    await waitFor(() => expect(useAssistantStore.getState().visible).toBe(true));
    expect(useAssistantStore.getState().cards).toEqual([]);
    broken.stop();
  });

  /** Lets the answers of the main process arrive, for the cases where nothing is expected to come of them. */
  const settle = (): Promise<void> =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

  it('pins the bar when it comes back to a task that goes on, so that a click elsewhere does not take its controls and its question away', async () => {
    const bar = await startBar({
      'hive:tasks': () => [view({ question: 'Which Priya?' })],
      'assistant:setPinned': () => undefined,
    });
    bar.emit('assistant:show', show);
    await waitFor(() => expect(bar.inputsOf('assistant:setPinned')).toEqual([{ pinned: true }]));
    expect(useAssistantStore.getState().pinned).toBe(true);
    bar.stop();
  });

  it('pins it for a task that ended while the bar was away, and not for an end that the user has seen', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(10_000);
    const bar = await startBar({
      'hive:tasks': () => [view({ state: 'succeeded', answer: 'Sent.', endedAt: 20_000 })],
      'assistant:setPinned': () => undefined,
    });
    bar.emit('assistant:show', show);
    await waitFor(() => expect(bar.inputsOf('assistant:setPinned')).toEqual([{ pinned: true }]));

    // It ended at 20 s; the bar went away at 30 s: the user had seen it.
    vi.setSystemTime(30_000);
    bar.emit('assistant:hide', { reason: 'blur' });
    bar.emit('assistant:show', show);
    await waitFor(() => expect(bar.inputsOf('hive:tasks')).toHaveLength(2));
    await settle();
    expect(bar.inputsOf('assistant:setPinned')).toHaveLength(1);
    expect(useAssistantStore.getState().pinned).toBe(false);
    bar.stop();
  });

  it('leaves the bar to hide when it loses focus when there is no task to keep it for, or the main process cannot say', async () => {
    const none = await startBar({ 'hive:tasks': () => [], 'assistant:setPinned': () => undefined });
    none.emit('assistant:show', show);
    await waitFor(() => expect(none.inputsOf('hive:tasks')).toHaveLength(1));
    await settle();
    expect(none.inputsOf('assistant:setPinned')).toEqual([]);
    none.stop();

    const broken = await startBar({
      'hive:tasks': () => {
        throw new Error('not ready');
      },
      'assistant:setPinned': () => undefined,
    });
    broken.emit('assistant:show', show);
    await waitFor(() => expect(broken.inputsOf('hive:tasks')).toHaveLength(1));
    await settle();
    expect(broken.inputsOf('assistant:setPinned')).toEqual([]);
    broken.stop();
  });

  it('still listens, and shows the task, when the pin cannot be set', async () => {
    const bar = await startBar({
      'hive:tasks': () => [view()],
      'assistant:setPinned': () => {
        throw new Error('not now');
      },
    });
    bar.emit('assistant:show', { listen: true, source: 'hotkey' });
    await waitFor(() => expect(bar.startListening).toHaveBeenCalledWith('hotkey'));
    expect(bar.inputsOf('assistant:setPinned')).toHaveLength(1);
    expect(taskOf(useAssistantStore.getState().cards)).toMatchObject({ state: 'running' });
    bar.stop();
  });
});

function renderCard(
  task: TaskView,
  taken: () => boolean = () => true,
  keep: (taskId: string) => Promise<WorkflowSaveTaskAnswer> = () =>
    Promise.resolve({ ok: true, id: 'wf-000001', kept: 'saved' }),
) {
  const controller = {
    keepTask: vi.fn(keep),
    controlTask: vi.fn(() => Promise.resolve()),
    amendTask: vi.fn((_id: string, _text: string) => Promise.resolve(true)),
    answerTask: vi.fn((_id: string, _questionId: number, _text: string | null) =>
      Promise.resolve(taken()),
    ),
    answerByVoice: vi.fn((_id: string, _questionId: number) => Promise.resolve()),
    runAction: vi.fn(),
    copyCard: vi.fn(),
    openUrl: vi.fn(),
  };
  const shown = (next: TaskView) => (
    <ControllerContext.Provider value={controller as unknown as AssistantController}>
      <TaskCardView card={taskCardOf(next)} index={0} />
    </ControllerContext.Provider>
  );
  const { rerender } = render(shown(task));
  // The same card, as the main process sends the task again: what it says now.
  return Object.assign(controller, { show: (next: TaskView) => rerender(shown(next)) });
}

describe('the card of a task that runs', () => {
  it('says what was asked, what happens right now, and is headed "Working"', () => {
    renderCard(
      view({
        steps: [step(), step({ id: 's2', summary: 'Open Q3 Report', state: 'running' })],
        model: 'llama3.2',
      }),
    );
    expect(screen.getByRole('heading', { name: 'Task - Working' })).toBeInTheDocument();
    expect(
      screen.getByText('You asked: open the report, then e-mail it to Priya'),
    ).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Open Q3 Report');
    expect(screen.getByText('Planned by llama3.2')).toBeInTheDocument();
  });

  it('says it is thinking until the first step starts', () => {
    renderCard(view());
    expect(screen.getByRole('status')).toHaveTextContent('Thinking...');
    expect(screen.queryByRole('button', { name: /Show steps/ })).not.toBeInTheDocument();
  });

  it('breaks a long file name in the line of what was asked, so that the bar does not cut it off', () => {
    const name = `${'AnnualReportFinal2026'.repeat(6)}.docx`;
    renderCard(view({ instruction: `open ${name}` }));
    expect(screen.getByText(`You asked: open ${name}`)).toHaveClass('[overflow-wrap:anywhere]');
  });

  it('breaks a long file name in the line of what the task does now, so that the bar does not cut it off', () => {
    const name = `${'AnnualReportFinal2026'.repeat(6)}.docx`;
    renderCard(view({ steps: [step({ state: 'running', summary: `Open ${name}` })] }));
    expect(screen.getByRole('status')).toHaveClass('[overflow-wrap:anywhere]');
  });

  it('breaks a long model name in the line that says which model planned the task, so that the bar does not cut it off (c-ui 155428 F2)', () => {
    // As long as the settings take a model name to be, with nothing in it that a line may break at.
    const model = 'abcdefghij'.repeat(10);
    expect(model).toHaveLength(100);
    expect(LlmProviderSchema.shape.model.safeParse(model).success).toBe(true);
    renderCard(view({ model }));
    expect(screen.getByText(`Planned by ${model}`)).toHaveClass('[overflow-wrap:anywhere]');
  });

  it('keeps the steps behind a button, and lists them in order with what became of each', async () => {
    const user = userEvent.setup();
    renderCard(
      view({
        steps: [
          step(),
          step({ id: 's2', summary: 'Open Q3 Report', at: START + 9000 }),
          step({
            id: 's3',
            summary: 'Write an e-mail: you said no',
            state: 'declined',
            at: START + 75_000,
          }),
        ],
      }),
    );
    expect(screen.queryByRole('list', { name: 'Steps' })).not.toBeInTheDocument();
    const toggle = screen.getByRole('button', { name: 'Show steps (3)' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');

    await user.click(toggle);
    const list = screen.getByRole('list', { name: 'Steps' });
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent('Done: Look for "report"');
    expect(items[0]).toHaveTextContent('+4s');
    expect(items[1]).toHaveTextContent('+9s');
    expect(items[2]).toHaveTextContent('You said no: Write an e-mail: you said no');
    expect(items[2]).toHaveTextContent('+1m 15s');
    expect(screen.getByRole('button', { name: 'Hide steps' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );

    await user.click(screen.getByRole('button', { name: 'Hide steps' }));
    expect(screen.queryByRole('list', { name: 'Steps' })).not.toBeInTheDocument();
  });

  it('counts the question to the user among the steps: the walkthrough of "open the report, then e-mail it" with the address asked for has four', async () => {
    const user = userEvent.setup();
    renderCard(
      view({
        state: 'succeeded',
        steps: [
          step({ id: 's1', summary: 'Look for "Q3 report"' }),
          step({ id: 's2', summary: 'Open Q3 Report.docx', at: START + 9000 }),
          step({ id: 's3', summary: 'Asked: What is Priya’s e-mail address?', at: START + 20_000 }),
          step({ id: 's4', summary: 'Write an e-mail to priya@example.com', at: START + 30_000 }),
        ],
      }),
    );
    const toggle = screen.getByRole('button', { name: 'Show steps (4)' });
    await user.click(toggle);
    const items = within(screen.getByRole('list', { name: 'Steps' })).getAllByRole('listitem');
    expect(items).toHaveLength(4);
    expect(items[2]).toHaveTextContent('Asked: What is Priya’s e-mail address?');
  });

  it('pauses and cancels with the id of the task', async () => {
    const user = userEvent.setup();
    const controller = renderCard(view());
    await user.click(screen.getByRole('button', { name: 'Pause' }));
    expect(controller.controlTask).toHaveBeenLastCalledWith('t1', 'pause');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(controller.controlTask).toHaveBeenLastCalledWith('t1', 'cancel');
  });

  it('warns when something that was read tried to give orders, and shows a change of model', () => {
    renderCard(
      view({
        warning: 'Something Beekeeper read looked like instructions meant for it.',
        notice: 'Switched from OpenAI to Ollama: it could not be reached.',
      }),
    );
    expect(screen.getByRole('alert')).toHaveTextContent('looked like instructions meant for it');
    expect(screen.getByText(/Switched from OpenAI to Ollama/)).toBeInTheDocument();
    // A provider's name can be long with nothing to break at, and the bar does not scroll sideways (c-ui 182545 F1).
    expect(screen.getByRole('alert')).toHaveClass('[overflow-wrap:anywhere]');
    expect(screen.getByText(/Switched from OpenAI to Ollama/)).toHaveClass(
      '[overflow-wrap:anywhere]',
    );
  });

  it('says that it is using the screen, and how to stop it, once it works the screen', () => {
    renderCard(view({ usingScreen: true }));
    expect(screen.getByText('Using your screen. Press Esc twice to stop it.')).toBeInTheDocument();
  });

  it('says nothing of the screen for a task that does not work it', () => {
    renderCard(view());
    expect(screen.queryByText(/Using your screen/)).not.toBeInTheDocument();
  });

  it('does not say it of a task that ended, whatever the view still says', () => {
    renderCard(
      view({ state: 'succeeded', answer: 'Done.', endedAt: START + 5, usingScreen: true }),
    );
    expect(screen.queryByText(/Using your screen/)).not.toBeInTheDocument();
  });

  // GU-02: a task that looks once and answers is over before the line of the screen can be seen.
  it('says that it looked at the screen on the card of a task that ended, and of no other task', () => {
    const card = renderCard(view({ usingScreen: true, lookedAtScreen: true }));
    expect(screen.queryByText('This task looked at your screen.')).not.toBeInTheDocument();
    card.show(
      view({ state: 'succeeded', answer: 'Done.', endedAt: START + 5, lookedAtScreen: true }),
    );
    expect(screen.getByText('This task looked at your screen.')).toBeInTheDocument();
    card.show(view({ state: 'succeeded', answer: 'Done.', endedAt: START + 5 }));
    expect(screen.queryByText('This task looked at your screen.')).not.toBeInTheDocument();
  });

  it('says which program was in front when it was told to the model, for a task that runs and for one that ended (VI-12)', () => {
    const card = renderCard(view({ told: 'Notepad' }));
    const line = 'Told the model which program was in front: Notepad.';
    expect(screen.getByText(line)).toBeInTheDocument();
    card.show(view({ state: 'succeeded', answer: 'Done.', endedAt: START + 5, told: 'Notepad' }));
    expect(screen.getByText(line)).toBeInTheDocument();
  });

  it('says nothing of it for a task that was told of no program', () => {
    renderCard(view());
    expect(screen.queryByText(/which program was in front/)).not.toBeInTheDocument();
  });
});

describe('what the Queen said, on the card of a task', () => {
  const NAME = `${'AnnualReportFinal2026'.repeat(6)}.docx`;

  it('shows each thing as a paragraph of plain text that can be selected, and that breaks a long name', () => {
    renderCard(
      view({
        steps: [step({ state: 'running', summary: 'Watch the window' })],
        said: ['Click the <b>Save</b> button.', `Then wait for ${NAME}`],
      }),
    );
    const first = screen.getByText('Click the <b>Save</b> button.');
    // What a model said is text: what looks like markup is shown as it was written, and is no element.
    expect(first.tagName).toBe('P');
    expect(first.querySelector('b')).toBeNull();
    expect(first).toHaveAttribute('data-selectable', 'true');
    expect(first).toHaveClass('[overflow-wrap:anywhere]');
    expect(screen.getByText(`Then wait for ${NAME}`)).toHaveClass('[overflow-wrap:anywhere]');
  });

  it('puts it under the line that says what goes on, and gives the card no live region of its own', () => {
    renderCard(
      view({
        steps: [step({ state: 'running', summary: 'Watch the window' })],
        said: ['Click the Save button.'],
      }),
    );
    const status = screen.getByRole('status');
    const said = screen.getByText('Click the Save button.');
    expect(status.compareDocumentPosition(said) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(document.querySelector('[aria-live]')).toBeNull();
  });

  it.each([
    ['is paused', { state: 'paused' as const }],
    ['waits for an answer', { question: 'Which Priya?' }],
  ])('goes on showing it while the task %s', (_when, overrides) => {
    renderCard(view({ said: ['Open the File menu.'], ...overrides }));
    expect(screen.getByText('Open the File menu.')).toBeInTheDocument();
  });

  it('shows nothing of it once the task ended: the answer is the end', () => {
    renderCard(
      view({ state: 'succeeded', answer: 'Saved it.', endedAt: START + 5, said: ['Click Save.'] }),
    );
    expect(screen.queryByText('Click Save.')).not.toBeInTheDocument();
    expect(screen.getByText('Saved it.')).toBeInTheDocument();
  });

  it('is what a screen reader is told of the card while the task goes on: the newest thing, and then the answer', () => {
    expect(describeCard(taskCardOf(view({ said: ['One.', 'Two.'] })))).toBe('Two.');
    expect(describeCard(taskCardOf(view()))).toBe('open the report, then e-mail it to Priya');
    expect(
      describeCard(taskCardOf(view({ state: 'succeeded', answer: 'Done.', said: ['Two.'] }))),
    ).toBe('Done.');
  });
});

describe('the detail of a step, on the card of a task', () => {
  it('is shown under the step in the list of steps, and a step without one shows none', async () => {
    const user = userEvent.setup();
    renderCard(
      view({
        steps: [
          step({ id: 's1', summary: 'Point at a control', detail: 'Marked button "Save" (r1.1).' }),
          step({ id: 's2', summary: 'Open Q3 Report', at: START + 9000 }),
        ],
      }),
    );
    await user.click(screen.getByRole('button', { name: 'Show steps (2)' }));
    const [marked, plain] = within(screen.getByRole('list', { name: 'Steps' })).getAllByRole(
      'listitem',
    );
    const detail = within(marked as HTMLElement).getByText('Marked button "Save" (r1.1).');
    expect(detail).toHaveClass('[overflow-wrap:anywhere]');
    expect(marked).toHaveTextContent(/Point at a control.*Marked button "Save" \(r1\.1\)\./);
    expect(within(plain as HTMLElement).queryByText(/Marked/)).toBeNull();
  });
});

describe('what the bar announces of a task, from its own live region', () => {
  function renderBar(cards: Card[]): () => string | null | undefined {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe = vi.fn();
        unobserve = vi.fn();
        disconnect = vi.fn();
      },
    );
    const controller = new Proxy({}, { get: () => () => Promise.resolve() });
    act(() => {
      const store = useAssistantStore.getState();
      store.noteShown({ listen: false, source: 'hotkey' });
      store.addCards(cards);
    });
    const { container } = render(
      <MotionConfig reducedMotion="always">
        <ControllerContext.Provider value={controller as unknown as AssistantController}>
          <App
            levelRef={{ current: 0 }}
            onToggleListening={() => undefined}
            onToggleConversation={() => undefined}
          />
        </ControllerContext.Provider>
      </MotionConfig>,
    );
    return () =>
      container.querySelector('.sr-only[role="status"][aria-live="polite"]')?.textContent;
  }

  afterEach(() => vi.unstubAllGlobals());

  it('follows the newest thing that the Queen said, without a live region of the card', () => {
    const announced = renderBar([taskCardOf(view({ said: ['Open the File menu.'] }))]);
    expect(announced()).toBe('Open the File menu.');

    act(() =>
      useAssistantStore
        .getState()
        .upsertTask(view({ said: ['Open the File menu.', 'Choose Save.'] })),
    );
    expect(announced()).toBe('Choose Save.');
  });

  it('hears what the Queen says after a question of the bar was answered, though the card of the task is not the last one', () => {
    // The question for the screen comes after the task on the bar, and its answer is a card that takes its place.
    const announced = renderBar([
      taskCardOf(view({ said: ['First, open the File menu.'] })),
      OTHER,
    ]);
    expect(announced()).toBe('Something else');

    act(() =>
      useAssistantStore
        .getState()
        .upsertTask(view({ said: ['First, open the File menu.', 'Now choose Save.'] })),
    );
    expect(announced()).toBe('Now choose Save.');

    act(() =>
      useAssistantStore.getState().upsertTask(view({ state: 'succeeded', answer: 'Saved.' })),
    );
    expect(announced()).toBe('Saved.');
  });

  it('announces the last of the cards that came together, and nothing once the bar has none', () => {
    const second: StatusCard = { ...OTHER, id: 'status-2', title: 'Second' };
    const announced = renderBar([OTHER, second]);
    expect(announced()).toBe('Second');

    act(() => useAssistantStore.getState().clearCards());
    expect(announced()).toBe('');
  });
});

describe('the card of a task that is paused', () => {
  it('offers Resume instead of Pause', async () => {
    const user = userEvent.setup();
    const controller = renderCard(view({ state: 'paused' }));
    expect(screen.getByRole('heading', { name: 'Task - Paused' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Pause' })).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Paused. Nothing is running.');
    await user.click(screen.getByRole('button', { name: 'Resume' }));
    expect(controller.controlTask).toHaveBeenCalledWith('t1', 'resume');
  });

  it('says the step that was running is still finishing', () => {
    renderCard(view({ state: 'paused', steps: [step({ state: 'running' })] }));
    expect(screen.getByRole('status')).toHaveTextContent('Pausing after this step...');
  });
});

describe('the question of a task', () => {
  it('is shown with a field that has the focus, and the answer is sent with the task id and the number of the question', async () => {
    const user = userEvent.setup();
    const controller = renderCard(
      view({ question: 'What is the address of Priya?', questionId: 4 }),
    );
    expect(screen.getByRole('status')).toHaveTextContent('Waiting for your answer');
    const field = screen.getByLabelText('What is the address of Priya?');
    expect(field).toHaveFocus();
    const send = screen.getByRole('button', { name: 'Send' });
    expect(send).toBeDisabled();

    await user.type(field, '  priya@example.com ');
    await user.click(send);
    expect(controller.answerTask).toHaveBeenCalledWith('t1', 4, 'priya@example.com');
  });

  it('can be sent with Enter', async () => {
    const user = userEvent.setup();
    const controller = renderCard(view({ question: 'Which Priya?', questionId: 7 }));
    await user.type(screen.getByLabelText('Which Priya?'), 'Rao{Enter}');
    expect(controller.answerTask).toHaveBeenCalledTimes(1);
    expect(controller.answerTask).toHaveBeenLastCalledWith('t1', 7, 'Rao');
  });

  it('can be turned down with Skip', async () => {
    const user = userEvent.setup();
    const controller = renderCard(view({ question: 'Which Priya?', questionId: 7 }));
    await user.click(screen.getByRole('button', { name: 'Skip' }));
    expect(controller.answerTask).toHaveBeenCalledTimes(1);
    expect(controller.answerTask).toHaveBeenLastCalledWith('t1', 7, null);
  });

  it('never sends blank words', async () => {
    const user = userEvent.setup();
    const controller = renderCard(view({ question: 'Which Priya?', questionId: 1 }));
    await user.type(screen.getByLabelText('Which Priya?'), '   {Enter}');
    expect(controller.answerTask).not.toHaveBeenCalled();
  });

  it('sends one answer for a question: a second press of Send or Enter, or Skip after it, changes nothing, and the next question is open to its own answer', async () => {
    const user = userEvent.setup();
    const controller = renderCard(view({ question: 'Which Priya?', questionId: 1 }));
    await user.type(screen.getByLabelText('Which Priya?'), 'Rao{Enter}');
    // What was sent is shown as sent: the field and the buttons are still, and the words stay where they are.
    expect(screen.getByLabelText('Which Priya?')).toHaveAttribute('readonly');
    expect(screen.getByLabelText('Which Priya?')).toHaveValue('Rao');
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Skip' })).toBeDisabled();
    await user.keyboard('{Enter}');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await user.click(screen.getByRole('button', { name: 'Skip' }));
    // A submit that does not come from a button (a script, a screen reader that submits the form) is held to the same rule.
    const form = screen.getByLabelText('Which Priya?').closest('form');
    if (form === null) throw new Error('the question has no form');
    fireEvent.submit(form);
    expect(controller.answerTask).toHaveBeenCalledTimes(1);
    expect(controller.answerTask).toHaveBeenCalledWith('t1', 1, 'Rao');

    act(() => controller.show(view({ question: 'Which day?', questionId: 2 })));
    await user.click(screen.getByRole('button', { name: 'Skip' }));
    await user.click(screen.getByRole('button', { name: 'Skip' }));
    expect(controller.answerTask).toHaveBeenCalledTimes(2);
    expect(controller.answerTask).toHaveBeenLastCalledWith('t1', 2, null);
  });

  it('lets the answer be sent again when the task did not take it, and not before', async () => {
    const user = userEvent.setup();
    let taken = false;
    const controller = renderCard(view({ question: 'Which Priya?', questionId: 1 }), () => taken);
    await user.type(screen.getByLabelText('Which Priya?'), 'Rao{Enter}');
    expect(controller.answerTask).toHaveBeenCalledTimes(1);
    // The task said no (a notice told the user): the same words go again, and the task takes them this time.
    taken = true;
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(controller.answerTask).toHaveBeenCalledTimes(2);
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(controller.answerTask).toHaveBeenCalledTimes(2);
  });

  it('starts the next question of the same task with an empty field: what was typed for the question before is not its answer', async () => {
    const user = userEvent.setup();
    const controller = renderCard(view({ question: 'Which Priya?', questionId: 1 }));
    await user.type(screen.getByLabelText('Which Priya?'), 'Priya Rao');

    // The question changed under the hands of the user (the Queen asked another one): the words were for the first.
    act(() => controller.show(view({ question: 'Which day?', questionId: 2 })));
    const field = screen.getByLabelText('Which day?');
    expect(field).toHaveValue('');
    expect(field).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();

    await user.type(field, 'Friday{Enter}');
    expect(controller.answerTask).toHaveBeenCalledTimes(1);
    expect(controller.answerTask).toHaveBeenCalledWith('t1', 2, 'Friday');
  });

  it('can be answered out loud: the button asks the voice loop to listen for this question, and says so while it does', async () => {
    const user = userEvent.setup();
    const controller = renderCard(view({ question: 'Which Priya?', questionId: 7 }));
    const button = screen.getByRole('button', { name: 'Answer by voice' });
    expect(button).toHaveAttribute('aria-pressed', 'false');

    await user.click(button);
    expect(controller.answerByVoice).toHaveBeenCalledTimes(1);
    expect(controller.answerByVoice).toHaveBeenLastCalledWith('t1', 7);
    // The loop does not send the words from here: they go to the question, and the card sends nothing of its own.
    expect(controller.answerTask).not.toHaveBeenCalled();

    // The loop listens for this question: the button is "that is all", and pressing it says so to the loop again.
    act(() => useAssistantStore.getState().setAnswering({ taskId: 't1', questionId: 7 }));
    const done = screen.getByRole('button', { name: 'Done speaking' });
    expect(done).toHaveAttribute('aria-pressed', 'true');
    await user.click(done);
    expect(controller.answerByVoice).toHaveBeenCalledTimes(2);
    expect(controller.answerByVoice).toHaveBeenLastCalledWith('t1', 7);
  });

  it('does not say that it listens when the loop listens for another question or another task', () => {
    renderCard(view({ question: 'Which Priya?', questionId: 7 }));
    act(() => useAssistantStore.getState().setAnswering({ taskId: 't1', questionId: 6 }));
    expect(screen.getByRole('button', { name: 'Answer by voice' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    act(() => useAssistantStore.getState().setAnswering({ taskId: 't2', questionId: 7 }));
    expect(screen.getByRole('button', { name: 'Answer by voice' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
  });

  it('cannot be answered out loud once an answer was sent', async () => {
    const user = userEvent.setup();
    const controller = renderCard(view({ question: 'Which Priya?', questionId: 7 }));
    await user.type(screen.getByLabelText('Which Priya?'), 'Rao{Enter}');
    expect(screen.getByRole('button', { name: 'Answer by voice' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Answer by voice' }));
    expect(controller.answerByVoice).not.toHaveBeenCalled();
  });

  it('breaks a long file name in the question, so that it can be read in the narrow bar, and leaves the focus ring of the field to the page', () => {
    const long = `Which of these: C:\\Users\\priya\\Documents\\${'Quarterly-report-final-'.repeat(8)}.docx?`;
    renderCard(view({ question: long, questionId: 1 }));
    const question = screen.getByText(long);
    expect(question).toHaveClass('[overflow-wrap:anywhere]');
    // outline-none took away the only ring that the field had in the light theme (its border is 1.7:1).
    expect(screen.getByLabelText(long)).not.toHaveClass('outline-none');
  });
});

describe('a change of the request, from the card', () => {
  it('opens a field, sends the words with the task id, and closes it when the task took them', async () => {
    const user = userEvent.setup();
    const controller = renderCard(view());
    await user.click(screen.getByRole('button', { name: 'Change the request' }));
    const field = screen.getByRole('textbox', { name: 'Change the request' });
    await user.type(field, 'send it to Sam instead{Enter}');
    expect(controller.amendTask).toHaveBeenCalledWith('t1', 'send it to Sam instead');
    await waitFor(() =>
      expect(screen.queryByRole('textbox', { name: 'Change the request' })).not.toBeInTheDocument(),
    );
    expect(screen.getByRole('button', { name: 'Change the request' })).toBeInTheDocument();
  });

  it('keeps the words in the field when the task did not take them', async () => {
    const user = userEvent.setup();
    const controller = renderCard(view());
    controller.amendTask.mockResolvedValueOnce(false);
    await user.click(screen.getByRole('button', { name: 'Change the request' }));
    const field = screen.getByRole('textbox', { name: 'Change the request' });
    await user.type(field, 'to Sam');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(controller.amendTask).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('textbox', { name: 'Change the request' })).toHaveValue('to Sam');
  });

  it('leaves the focus ring of its field to the page, as the field of the question does', async () => {
    const user = userEvent.setup();
    renderCard(view());
    await user.click(screen.getByRole('button', { name: 'Change the request' }));
    expect(screen.getByRole('textbox', { name: 'Change the request' })).not.toHaveClass(
      'outline-none',
    );
  });

  it('can be closed without sending anything', async () => {
    const user = userEvent.setup();
    const controller = renderCard(view());
    await user.click(screen.getByRole('button', { name: 'Change the request' }));
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(controller.amendTask).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Change the request' })).toBeInTheDocument();
  });
});

describe('the card of a task that ended', () => {
  it('shows the answer, and no controls, question or field any more', () => {
    renderCard(
      view({
        state: 'succeeded',
        answer: 'I opened the report and wrote a draft to Priya. Nothing was sent.',
        endedAt: START + 30_000,
        steps: [step()],
      }),
    );
    expect(screen.getByRole('heading', { name: 'Task - Done' })).toBeInTheDocument();
    expect(
      screen.getByText('I opened the report and wrote a draft to Priya. Nothing was sent.'),
    ).toBeInTheDocument();
    for (const name of ['Pause', 'Resume', 'Cancel', 'Change the request']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show steps (1)' })).toBeInTheDocument();
  });

  it.each([
    ['failed', "Task - Couldn't finish"],
    ['cancelled', 'Task - Stopped'],
  ] as const)('is headed for what happened when it %s', (state, heading) => {
    renderCard(view({ state, answer: 'Stopped. Nothing more was done.', endedAt: START + 2 }));
    expect(screen.getByRole('heading', { name: heading })).toBeInTheDocument();
    expect(screen.getByText('Stopped. Nothing more was done.')).toBeInTheDocument();
  });

  it('breaks a document path in what it says, so that the end of the path can be read in the bar', () => {
    const path = `C:\\Users\\priya\\Documents\\${'AnnualReportFinal2026'.repeat(6)}.docx`;
    renderCard(view({ state: 'failed', answer: `I could not open ${path}.`, endedAt: START + 2 }));
    const answer = screen.getByText(`I could not open ${path}.`);
    expect(answer.closest('[data-selectable="true"]')).toHaveClass('[overflow-wrap:anywhere]');
  });
});

describe('the words of a task', () => {
  it('counts time from the start in seconds, then in minutes and seconds', () => {
    expect(elapsedText(START, START)).toBe('+0s');
    expect(elapsedText(START, START + 4400)).toBe('+4s');
    expect(elapsedText(START, START + 59_400)).toBe('+59s');
    expect(elapsedText(START, START + 65_000)).toBe('+1m 05s');
    expect(elapsedText(START, START - 5000)).toBe('+0s');
  });

  it('names what goes on, and nothing once the task is over', () => {
    expect(statusLine(view())).toBe('Thinking...');
    expect(
      statusLine(view({ steps: [step({ state: 'running', summary: 'Open app\u2026' })] })),
    ).toBe('Open app\u2026');
    expect(statusLine(view({ question: 'Which?' }))).toBe('Waiting for your answer');
    expect(statusLine(view({ state: 'succeeded' }))).toBe('');
  });
});

describe('the card of a task that went well, and the button that keeps it as a workflow', () => {
  const DONE = view({ state: 'succeeded', answer: 'Done.', endedAt: START + 9 });
  const BUTTON = 'Keep as a workflow';

  it('has the button only for a finished task that the main process says can be kept', () => {
    renderCard({ ...DONE, saveable: true });
    expect(screen.getByRole('button', { name: BUTTON })).toBeEnabled();
  });

  it.each([
    ['a task that was not told to be saveable', DONE],
    ['a task that runs, whatever it is told', view({ saveable: true })],
    ['a task that did not go well', view({ state: 'failed', endedAt: START + 9 })],
  ])('has no button for %s', (_what, task) => {
    renderCard(task);
    expect(screen.queryByRole('button', { name: BUTTON })).toBeNull();
  });

  it('names the card and nothing else, says that a window of Windows is waiting, and says that the task was kept when the main process says so', async () => {
    const user = userEvent.setup();
    let answer: (value: WorkflowSaveTaskAnswer) => void = () => undefined;
    const controller = renderCard(
      { ...DONE, saveable: true },
      () => true,
      () => new Promise<WorkflowSaveTaskAnswer>((resolve) => (answer = resolve)),
    );
    await user.click(screen.getByRole('button', { name: BUTTON }));
    expect(controller.keepTask).toHaveBeenCalledTimes(1);
    expect(controller.keepTask).toHaveBeenCalledWith('t1');
    expect(screen.getByRole('status')).toHaveTextContent(
      'Waiting for you in the window of Windows that shows the steps.',
    );
    expect(screen.getByRole('button', { name: BUTTON })).toBeDisabled();
    act(() => answer({ ok: true, id: 'wf-000001', kept: 'saved' }));
    expect(
      await screen.findByText('Kept as a workflow. You find it in Settings > Workflows.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: BUTTON })).toBeNull();
  });

  it('says nothing when the user did not go on, and the button is there for another try, with the focus put back on it once the window of Windows is closed', async () => {
    const user = userEvent.setup();
    let answer: (value: WorkflowSaveTaskAnswer) => void = () => undefined;
    renderCard(
      { ...DONE, saveable: true },
      () => true,
      () => new Promise<WorkflowSaveTaskAnswer>((resolve) => (answer = resolve)),
    );
    await user.click(screen.getByRole('button', { name: BUTTON }));
    // The window of Windows has the focus while it is open. A button that was disabled cannot be blurred in jsdom, so another element takes it.
    const elsewhere = document.createElement('button');
    document.body.append(elsewhere);
    elsewhere.focus();
    expect(screen.getByRole('button', { name: BUTTON })).not.toHaveFocus();
    act(() => answer({ ok: false, reason: 'declined' }));
    await waitFor(() => expect(screen.getByRole('button', { name: BUTTON })).toBeEnabled());
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByRole('button', { name: BUTTON })).toHaveFocus();
    elsewhere.remove();
  });

  it.each(
    (Object.entries(KEEP_WORDS) as Array<[keyof typeof KEEP_WORDS, string | null]>).filter(
      ([, words]) => words !== null,
    ),
  )('says in words why the task was not kept when the answer is %s', async (reason, words) => {
    const user = userEvent.setup();
    renderCard(
      { ...DONE, saveable: true },
      () => true,
      () => Promise.resolve({ ok: false, reason }),
    );
    await user.click(screen.getByRole('button', { name: BUTTON }));
    expect(await screen.findByText(words as string)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: BUTTON })).toBeEnabled();
  });
});

describe('asking the main process to keep a task', () => {
  it('names the task of the card in the channel for it, and nothing else', async () => {
    const bar = await startBar({
      'workflows:saveTask': () => ({ ok: true, id: 'wf-000001', kept: 'saved' }),
    });
    await expect(bar.controller.keepTask('t1')).resolves.toEqual({
      ok: true,
      id: 'wf-000001',
      kept: 'saved',
    });
    expect(bar.inputsOf('workflows:saveTask')).toEqual([{ taskId: 't1' }]);
    bar.stop();
  });

  it('answers that something went wrong, and does not throw, when the request fails', async () => {
    const bar = await startBar({
      'workflows:saveTask': () => {
        throw new Error('The workflows could not do that.');
      },
    });
    await expect(bar.controller.keepTask('t1')).resolves.toEqual({
      ok: false,
      reason: 'unavailable',
    });
    bar.stop();
  });
});
