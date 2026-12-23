import { describe, expect, it, vi } from 'vitest';
import type { TaskView } from '@shared/hive/task';
import { presentTasks } from '@main/hive/presenter';
import type { TaskViewInfo } from '@main/hive/queen/manager';

function view(overrides: Partial<TaskView> = {}): TaskView {
  return {
    id: 't1',
    instruction: 'open the report, then e-mail it to Priya',
    state: 'running',
    steps: [],
    startedAt: 1,
    ...overrides,
  };
}

function setup(visible = false) {
  let listener: (view: TaskView, info: TaskViewInfo) => void = () => undefined;
  const off = vi.fn();
  const manager = {
    onChange: (next: (view: TaskView, info: TaskViewInfo) => void) => {
      listener = next;
      return off;
    },
  };
  const send = vi.fn((_view: TaskView) => undefined);
  const notify = vi.fn((_message: { title: string; body: string }) => undefined);
  const state = { visible };
  const stop = presentTasks({ manager, send, isBarVisible: () => state.visible, notify });
  return {
    change: (next: TaskView, isPrivate = false) => listener(next, { isPrivate }),
    send,
    notify,
    state,
    stop,
    off,
  };
}

describe('keeping the bar up to date about a task', () => {
  it('sends every view to the bar, whether it is on screen or not', () => {
    const { change, send, state } = setup(true);
    change(view());
    state.visible = false;
    change(view({ steps: [] }));
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0]?.[0]).toMatchObject({ id: 't1' });
  });

  it('says nothing while the bar is on screen: the user sees the question and the end', () => {
    const { change, notify } = setup(true);
    change(view({ question: 'Which Priya?' }));
    change(view({ state: 'succeeded', answer: 'Done.', endedAt: 5 }));
    expect(notify).not.toHaveBeenCalled();
  });

  // c-wire 164925 F3 and c-cor 165610 F1 (P1): `TaskManager.captureChanged` sends the view of a finished task again, without its button, and an end that was seen on the bar was announced then.
  it('does not tell of an end that was seen on the bar when the task is sent again after the bar is gone', () => {
    const { change, send, notify, state } = setup(true);
    change(view({ state: 'succeeded', answer: 'Done.', endedAt: 5, saveable: true }));
    state.visible = false;
    change(view({ state: 'succeeded', answer: 'Done.', endedAt: 5 }));
    expect(notify).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(2);

    change(view({ id: 't2', state: 'succeeded', answer: 'Also done.', endedAt: 8 }));
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith({ title: 'Task finished', body: 'Also done.' });
  });

  it('says nothing about the steps of a task, only about a question and about its end', () => {
    const { change, notify } = setup();
    change(view());
    change(view({ steps: [{ id: 's', tool: 'find files', summary: 'x', state: 'done', at: 2 }] }));
    change(view({ state: 'paused' }));
    expect(notify).not.toHaveBeenCalled();
  });

  it('tells the user once about a question that waits for them, and again for another one', () => {
    const { change, notify } = setup();
    change(view({ question: 'Which Priya?' }));
    change(view({ question: 'Which Priya?', steps: [] }));
    change(view({ question: 'Which Priya?', warning: 'something' }));
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith({
      title: 'Beekeeper has a question',
      body: 'Which Priya?',
      question: true,
    });

    change(view());
    change(view({ question: 'What is her address?' }));
    expect(notify).toHaveBeenCalledTimes(2);
    expect(notify).toHaveBeenLastCalledWith({
      title: 'Beekeeper has a question',
      body: 'What is her address?',
      question: true,
    });
  });

  it.each([
    ['succeeded', 'Task finished', 'I opened the report and wrote a draft.'],
    ['failed', "Beekeeper couldn't finish the task", 'I stopped after 12 steps without finishing.'],
    ['cancelled', 'Task stopped', 'Stopped. Nothing more was done.'],
  ] as const)(
    'tells the user once when a task %s while the bar was away',
    (state, title, answer) => {
      const { change, notify } = setup();
      change(view({ state, answer, endedAt: 9 }));
      change(view({ state, answer, endedAt: 9 }));
      expect(notify).toHaveBeenCalledTimes(1);
      expect(notify).toHaveBeenCalledWith({ title, body: answer });
    },
  );

  it('keeps the notification short, on one line, without control characters', () => {
    const { change, notify } = setup();
    change(
      view({
        state: 'succeeded',
        answer: `First line\n\nSecond\u0007 line ${'x'.repeat(300)}`,
        endedAt: 9,
      }),
    );
    const body = notify.mock.calls[0]?.[0].body ?? '';
    expect([...body].every((ch) => ch.charCodeAt(0) >= 0x20 && ch.charCodeAt(0) !== 0x7f)).toBe(
      true,
    );
    expect(body.startsWith('First line Second line xxx')).toBe(true);
    expect(body.length).toBe(140);
    expect(body.endsWith('\u2026')).toBe(true);
  });

  it('falls back to the request when the end has no answer', () => {
    const { change, notify } = setup();
    change(view({ state: 'cancelled', endedAt: 9 }));
    expect(notify).toHaveBeenCalledWith({
      title: 'Task stopped',
      body: 'open the report, then e-mail it to Priya',
    });
  });

  it('can be stopped', () => {
    const { stop, off } = setup();
    stop();
    expect(off).toHaveBeenCalled();
  });
});

// c-wire 061537 F1 (P1): a notification stays in the Windows Notification Center after the private session is over, and it was given the words of a private task (its question, its answer, its request): the bar
// promises that nothing that is asked in a private session is kept. The words of a private task are not put in a notification: it says only that there is something, and where.
describe('a task that is private', () => {
  const SECRET = 'Maya lives at 5 Elm Road';

  it('is told in words that say nothing of it when it has a question and the bar is away', () => {
    const { change, notify } = setup();
    change(view({ question: `Is ${SECRET}?` }), true);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith({
      title: 'Beekeeper has a question',
      body: 'Open the bar to answer.',
      question: true,
    });
  });

  it.each([
    ['succeeded', 'Task finished'],
    ['failed', "Beekeeper couldn't finish the task"],
    ['cancelled', 'Task stopped'],
  ] as const)(
    'is told in words that say nothing of it when it %s, with an answer and with none',
    (state, title) => {
      const { change, notify } = setup();
      change(view({ state, answer: SECRET, endedAt: 9 }), true);
      expect(notify).toHaveBeenCalledWith({ title, body: 'Open the bar to see what it did.' });
      const { change: again, notify: second } = setup();
      again(view({ state, instruction: SECRET, endedAt: 9 }), true);
      expect(second).toHaveBeenCalledWith({ title, body: 'Open the bar to see what it did.' });
    },
  );

  it('puts none of its words in any notification, and is told once for each question and once at its end', () => {
    const { change, notify } = setup();
    change(view({ question: SECRET }), true);
    change(view({ question: SECRET, steps: [] }), true);
    change(view({ question: `${SECRET}?` }), true);
    change(view({ state: 'succeeded', answer: SECRET, endedAt: 9 }), true);
    change(view({ state: 'succeeded', answer: SECRET, endedAt: 9 }), true);
    expect(notify).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(notify.mock.calls)).not.toContain('Elm');
    expect(JSON.stringify(notify.mock.calls)).not.toContain('Maya');
  });

  it('still sends its whole view to the bar: it is shown there, and in no other place', () => {
    const { change, send } = setup(true);
    change(view({ question: SECRET }), true);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ question: SECRET }));
  });

  it('says nothing while the bar is on screen, as any other task does', () => {
    const { change, notify } = setup(true);
    change(view({ question: SECRET }), true);
    change(view({ state: 'succeeded', answer: SECRET, endedAt: 9 }), true);
    expect(notify).not.toHaveBeenCalled();
  });

  it('does not make the next task private: a task that is not keeps its words in the notification', () => {
    const { change, notify } = setup();
    change(view({ id: 't1', question: SECRET }), true);
    change(view({ id: 't2', question: 'Which Priya?' }), false);
    expect(notify).toHaveBeenLastCalledWith({
      title: 'Beekeeper has a question',
      body: 'Which Priya?',
      question: true,
    });
  });
});
