import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ActivitySnapshot, LiveTask, PublicLiveTask } from '@shared/hive/activity';
import { recordOf, statsOf, type RoleStats, type TaskHistoryRecord } from '@shared/hive/monitor';
import type { TaskView } from '@shared/hive/task';
import { HiveSection } from '@renderer/settings/sections/HiveSection';
import {
  clearToasts,
  gate,
  makeView,
  renderWithController,
  startController,
  toastTitles,
  type Handlers,
} from './support';

// AG-15, AG-16, UX-11: the page of the Hive. It shows the task that runs, its bees as the cells of a hive that can be chosen to see what each of them did, and how the tasks of this session went.

afterEach(() => {
  clearToasts();
  vi.restoreAllMocks();
});

const usage = (extra = {}) => ({
  requests: 2,
  inputTokens: 1_000,
  outputTokens: 234,
  costUsd: 0.0042,
  unpricedRequests: 0,
  ...extra,
});

function live(id: string, extra: Partial<PublicLiveTask> = {}): PublicLiveTask {
  return {
    private: false,
    id,
    instruction: `Check the weather in Paris (${id})`,
    state: 'running',
    startedAt: 1_000_000,
    stepCount: 4,
    steps: [
      { id: 's1', tool: 'plan', summary: 'Plan the work', state: 'done', at: 1_001_000 },
      {
        id: 's2',
        tool: 'delegate',
        summary: 'Hand a part to a bee',
        state: 'done',
        at: 1_004_000,
      },
      {
        id: 's3',
        tool: 'get weather',
        summary: 'Get the weather in Paris',
        state: 'done',
        at: 1_010_000,
        agent: 'scout-1',
      },
      {
        id: 's4',
        tool: 'open app',
        summary: 'Open the notes',
        state: 'running',
        at: 1_070_000,
        agent: 'worker-1',
      },
    ],
    agents: [
      {
        id: 'scout-1',
        role: 'scout',
        name: 'Scout Bee',
        state: 'done',
        startedAt: 1_005_000,
        endedAt: 1_012_000,
        steps: 1,
        usage: usage(),
      },
      {
        id: 'worker-1',
        role: 'worker',
        name: 'Worker Bee',
        state: 'working',
        startedAt: 1_060_000,
        steps: 1,
      },
    ],
    usage: usage({ requests: 3 }),
    ...extra,
  };
}

const finishedView = (id: string, extra: Partial<TaskView> = {}): TaskView => ({
  id,
  instruction: 'Zq7instruction',
  state: 'succeeded',
  steps: [
    { id: 'a', tool: 'x', summary: 'Zq7summary', state: 'done', at: 2_000 },
    { id: 'b', tool: 'x', summary: 'Zq7summary', state: 'done', at: 3_000, agent: 'scout-1' },
  ],
  agents: [
    {
      id: 'scout-1',
      role: 'scout',
      name: 'Scout Bee',
      state: 'done',
      startedAt: 1_500,
      endedAt: 4_500,
      steps: 1,
      usage: usage({ requests: 1, inputTokens: 100, outputTokens: 20, costUsd: 0.001 }),
    },
  ],
  usage: usage(),
  startedAt: 1_000,
  endedAt: 11_000,
  ...extra,
});

/** The newest first, as the main process gives them: a task that failed in 4 s, and one that went well in 10 s with a scout. */
function records(): TaskHistoryRecord[] {
  const made = [
    recordOf(
      finishedView('task-b', {
        state: 'failed',
        steps: [{ id: 'a', tool: 'x', summary: 'Zq7summary', state: 'done', at: 21_000 }],
        agents: [],
        usage: undefined,
        startedAt: 20_000,
        endedAt: 24_000,
      }),
    ),
    recordOf(finishedView('task-a')),
  ];
  return made.flatMap((record) => (record === null ? [] : [record]));
}

function snap(extra: Partial<ActivitySnapshot> = {}): ActivitySnapshot {
  const kept = extra.recent ?? [];
  return {
    revision: 1,
    recording: true,
    private: false,
    tasks: [],
    recent: kept,
    roles: statsOf(kept),
    kept: kept.length,
    ...extra,
  };
}

/** The page with tasks on (Settings > AI > Plan tasks), as it is when there is something to show. */
async function open(
  snapshot: ActivitySnapshot,
  extra: Handlers = {},
  agentEnabled = true,
): Promise<Awaited<ReturnType<typeof startController>>> {
  const h = await startController({
    section: 'hive',
    view: makeView((view) => {
      view.ai.agentEnabled = agentEnabled;
    }),
    handlers: { 'hive:activity': () => snapshot, ...extra },
  });
  renderWithController(<HiveSection />, h.controller);
  return h;
}

const stepsShown = (): string[] =>
  within(screen.getByRole('list', { name: 'Steps' }))
    .getAllByRole('listitem')
    .map((item) => item.textContent ?? '');

describe('the page of the Hive, while it reads', () => {
  it('says that it reads, and then shows what it was told', async () => {
    const held = gate();
    const h = await open(snap(), {
      'hive:activity': async () => {
        await held.promise;
        return snap();
      },
    });
    expect(await screen.findByText('Reading what the Hive is doing…')).toBeInTheDocument();
    expect(screen.queryByText('No task is running')).toBeNull();

    held.open();
    expect(await screen.findByText('No task is running')).toBeInTheDocument();
    expect(screen.queryByText('Reading what the Hive is doing…')).toBeNull();
    h.stop();
  });

  it('says that it could not read, and reads again when it is asked to', async () => {
    let fail = true;
    const h = await startController({
      section: 'hive',
      handlers: {
        'hive:activity': () => {
          if (fail) throw new Error('busy');
          return snap();
        },
      },
    });
    renderWithController(<HiveSection />, h.controller);
    const notice = await screen.findByRole('alert');
    expect(notice).toHaveTextContent('Could not read what the Hive is doing');

    fail = false;
    await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No task is running')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    h.stop();
  });
});

describe('the task that runs, right now', () => {
  it('says that no task runs, and that the history has nothing yet, when that is so', async () => {
    const h = await open(snap());
    expect(await screen.findByText('No task is running')).toBeInTheDocument();
    expect(screen.getByText('Nothing recorded yet')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Steps' })).toBeNull();
    h.stop();
  });

  it('shows the Queen and each bee as a cell, with how each stands and how much it did', async () => {
    const h = await open(snap({ tasks: [live('task-1')] }));
    const hive = await screen.findByRole('list', { name: 'Agents of this task' });
    const cells = within(hive).getAllByRole('button');

    expect(cells.map((cell) => cell.textContent)).toEqual([
      'All agents',
      expect.stringMatching(/^Queen.*2 steps/),
      expect.stringMatching(/^Scout Bee.*1 step/),
      expect.stringMatching(/^Worker Bee.*1 step/),
    ]);
    // The state is told in words as well as by a mark.
    expect(within(hive).getByRole('button', { name: /^Scout Bee.*Done/ })).toBeInTheDocument();
    expect(within(hive).getByRole('button', { name: /^Worker Bee.*Working/ })).toBeInTheDocument();
    h.stop();
  });

  // c-ui F1, F3, F4: a name of 24 letters, a model of 100 characters and the focus of the keyboard. No layout is drawn here, so the classes that keep them in their cells, and the colour that has the contrast, are what is held.
  describe('long words and the focus of the keyboard', () => {
    const LONG_NAME = `Zq7${'x'.repeat(21)}`;
    const LONG_MODEL = `gpt-${'x'.repeat(96)}`;
    const longTask = () =>
      live('task-1', {
        model: LONG_MODEL,
        agents: [
          {
            id: 'bk3j9x-1',
            role: 'bk3j9x',
            name: `${LONG_NAME} (custom bee)`,
            state: 'working',
            startedAt: 1_060_000,
            steps: 1,
          },
        ],
        steps: [],
        stepCount: 0,
      });

    it('keeps the name of a bee in its cell: it breaks where it must, and the mark and the next cell stay where they are', async () => {
      const h = await open(snap({ tasks: [longTask()] }));
      const cell = await screen.findByRole('button', { name: new RegExp(`^${LONG_NAME}`) });
      const name = within(cell).getByText(`${LONG_NAME} (custom bee)`);
      expect(name.className).toContain('min-w-0');
      expect(name.className).toContain('[overflow-wrap:anywhere]');
      // The row of the name may be narrower than the name, the cell and its place in the grid too.
      expect(name.parentElement?.className).toContain('min-w-0');
      expect(cell.className).toContain('min-w-0');
      expect(cell.parentElement?.className).toContain('min-w-0');
      // The mark is not made smaller by a name that is long.
      expect(name.previousElementSibling?.className).toContain('shrink-0');
      h.stop();
    });

    it('keeps the model of the task in the card: an identifier with no break in it is broken where it must', async () => {
      const h = await open(snap({ tasks: [longTask()] }));
      const model = await screen.findByText(`Model: ${LONG_MODEL}`);
      expect(model.className).toContain('min-w-0');
      expect(model.className).toContain('[overflow-wrap:anywhere]');
      h.stop();
    });

    it('breaks the name of a role in the table of the history as well', async () => {
      const recent = records();
      const h = await open(snap({ recent, roles: statsOf(recent), kept: recent.length }));
      const rows = await screen.findAllByRole('rowheader');
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) expect(row.className).toContain('[overflow-wrap:anywhere]');
      h.stop();
    });

    it('draws the focus of a cell in the colour that is made for it, which has contrast in both themes, and not in the accent colour', async () => {
      const h = await open(snap({ tasks: [longTask()] }));
      const hive = await screen.findByRole('list', { name: 'Agents of this task' });
      for (const cell of within(hive).getAllByRole('button')) {
        expect(cell.className).toContain('focus-visible:outline-[color:var(--bk-focus)]');
        expect(cell.className).not.toContain('outline-accent');
      }
      h.stop();
    });
  });

  it('shows what the task asked of its models, and how long it has gone on, in words that need no clock', async () => {
    const h = await open(snap({ tasks: [live('task-1')] }));
    expect(
      await screen.findByText(/Models asked by the Queen and her bees: 5 requests, 2,468 tokens/),
    ).toBeInTheDocument();
    expect(screen.getByText(/Check the weather in Paris \(task-1\)/)).toBeInTheDocument();
    h.stop();
  });

  it('shows all the steps, each with when it came, and which bee took it', async () => {
    const h = await open(snap({ tasks: [live('task-1')] }));
    await screen.findByRole('list', { name: 'Steps' });
    const steps = stepsShown();
    expect(steps).toHaveLength(4);
    expect(steps[0]).toMatch(/\+1s.*Plan the work/);
    expect(steps[2]).toMatch(/\+10s.*Scout Bee.*Get the weather in Paris/);
    expect(steps[3]).toMatch(/\+1m 10s.*Worker Bee.*Open the notes/);
    // Nothing was cut, so nothing is said of it.
    expect(screen.queryByText(/Showing the newest/)).toBeNull();
    h.stop();
  });

  it('shows the steps of one agent when its cell is chosen, and all of them again when All agents is', async () => {
    const h = await open(snap({ tasks: [live('task-1')] }));
    const user = userEvent.setup();
    const hive = await screen.findByRole('list', { name: 'Agents of this task' });
    const all = within(hive).getByRole('button', { name: 'All agents' });
    const scout = within(hive).getByRole('button', { name: /^Scout Bee/ });
    const queen = within(hive).getByRole('button', { name: /^Queen/ });
    expect(all).toHaveAttribute('aria-pressed', 'true');
    expect(scout).toHaveAttribute('aria-pressed', 'false');

    await user.click(scout);
    expect(scout).toHaveAttribute('aria-pressed', 'true');
    expect(all).toHaveAttribute('aria-pressed', 'false');
    expect(stepsShown()).toHaveLength(1);
    expect(stepsShown()[0]).toMatch(/Get the weather in Paris/);

    await user.click(queen);
    expect(queen).toHaveAttribute('aria-pressed', 'true');
    expect(scout).toHaveAttribute('aria-pressed', 'false');
    const queens = stepsShown();
    expect(queens).toHaveLength(2);
    expect(queens[0]).toMatch(/Plan the work/);
    expect(queens[1]).toMatch(/Hand a part to a bee/);

    await user.click(all);
    expect(all).toHaveAttribute('aria-pressed', 'true');
    expect(stepsShown()).toHaveLength(4);
    // The button that was pressed keeps the focus: the page does not move it.
    expect(all).toHaveFocus();
    h.stop();
  });

  it('is worked with the keyboard: a cell is reached by Tab and chosen with Enter or Space, as a button is', async () => {
    const h = await open(snap({ tasks: [live('task-1')] }));
    const user = userEvent.setup();
    const hive = await screen.findByRole('list', { name: 'Agents of this task' });
    const scout = within(hive).getByRole('button', { name: /^Scout Bee/ });
    const worker = within(hive).getByRole('button', { name: /^Worker Bee/ });

    scout.focus();
    await user.keyboard('{Enter}');
    expect(scout).toHaveAttribute('aria-pressed', 'true');
    await user.tab();
    expect(worker).toHaveFocus();
    await user.keyboard(' ');
    expect(worker).toHaveAttribute('aria-pressed', 'true');
    expect(scout).toHaveAttribute('aria-pressed', 'false');
    h.stop();
  });

  it('shows all the steps again when the cell that was chosen is pressed again', async () => {
    const h = await open(snap({ tasks: [live('task-1')] }));
    const user = userEvent.setup();
    const hive = await screen.findByRole('list', { name: 'Agents of this task' });
    const scout = within(hive).getByRole('button', { name: /^Scout Bee/ });

    await user.click(scout);
    expect(stepsShown()).toHaveLength(1);
    await user.click(scout);

    expect(scout).toHaveAttribute('aria-pressed', 'false');
    expect(within(hive).getByRole('button', { name: 'All agents' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(stepsShown()).toHaveLength(4);
    h.stop();
  });

  it('does not keep an agent that was chosen in a task for the task that is shown after it', async () => {
    const h = await open(snap({ tasks: [live('task-1')] }));
    const user = userEvent.setup();
    const hive = await screen.findByRole('list', { name: 'Agents of this task' });
    await user.click(within(hive).getByRole('button', { name: /^Queen/ }));
    expect(stepsShown()).toHaveLength(2);

    // The task that was shown is gone, and another, which has a Queen as well, takes its place.
    h.emit('hive:activityChanged', snap({ revision: 2, tasks: [live('task-2')] }));

    await waitFor(() => expect(screen.getByText(/\(task-2\)/)).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'All agents' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('button', { name: /^Queen/ })).toHaveAttribute('aria-pressed', 'false');
    expect(stepsShown()).toHaveLength(4);
    h.stop();
  });

  it('shows all the steps when the bee that was chosen is not in the task any more', async () => {
    const h = await open(snap({ tasks: [live('task-1')] }));
    const user = userEvent.setup();
    const hive = await screen.findByRole('list', { name: 'Agents of this task' });
    await user.click(within(hive).getByRole('button', { name: /^Scout Bee/ }));
    expect(stepsShown()).toHaveLength(1);

    h.emit(
      'hive:activityChanged',
      snap({ revision: 2, tasks: [live('task-1', { agents: [], stepCount: 4 })] }),
    );

    await waitFor(() => expect(screen.queryByRole('button', { name: /^Scout Bee/ })).toBeNull());
    expect(screen.getByRole('button', { name: 'All agents' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(stepsShown()).toHaveLength(4);
    h.stop();
  });

  it('follows the task that runs while nothing was chosen, and stays with the task that was looked at once it was', async () => {
    const over = live('task-1', { state: 'succeeded', endedAt: 1_100_000 });
    const h = await open(snap({ tasks: [over] }));
    const user = userEvent.setup();
    await screen.findByText(/\(task-1\)/);

    // Nothing was chosen: the page moves to the task that begins.
    h.emit('hive:activityChanged', snap({ revision: 2, tasks: [live('task-2'), over] }));
    await waitFor(() => expect(screen.getAllByText(/\(task-2\)/).length).toBeGreaterThan(0));
    const list = screen.getByRole('list', { name: 'Tasks' });
    expect(within(list).getAllByRole('button')[0]).toHaveAttribute('aria-pressed', 'true');

    // A bee of that task is looked at: the next task to begin does not take the page away from it.
    const hive = screen.getByRole('list', { name: 'Agents of this task' });
    await user.click(within(hive).getByRole('button', { name: /^Scout Bee/ }));
    h.emit(
      'hive:activityChanged',
      snap({ revision: 3, tasks: [live('task-3'), live('task-2'), over] }),
    );

    await waitFor(() => expect(within(list).getAllByRole('button')).toHaveLength(3));
    const buttons = within(list).getAllByRole('button');
    expect(buttons.map((button) => button.getAttribute('aria-pressed'))).toEqual([
      'false',
      'true',
      'false',
    ]);
    expect(stepsShown()).toHaveLength(1);
    h.stop();
  });

  it('says when it shows only the newest of the steps', async () => {
    const h = await open(snap({ tasks: [live('task-1', { stepCount: 140 })] }));
    expect(await screen.findByText('Showing the newest 4 of 140 steps')).toBeInTheDocument();
    h.stop();
  });

  it('is told of what comes next without losing the agent that was chosen, and shows the new step', async () => {
    const h = await open(snap({ tasks: [live('task-1')] }));
    const user = userEvent.setup();
    const hive = await screen.findByRole('list', { name: 'Agents of this task' });
    await user.click(within(hive).getByRole('button', { name: /^Worker Bee/ }));
    expect(stepsShown()).toHaveLength(1);

    const next = live('task-1', {
      stepCount: 5,
      steps: [
        ...live('task-1').steps,
        {
          id: 's5',
          tool: 'type',
          summary: 'Write the note',
          state: 'running',
          at: 1_090_000,
          agent: 'worker-1',
        },
      ],
    });
    h.emit('hive:activityChanged', snap({ revision: 2, tasks: [next] }));

    await waitFor(() => expect(stepsShown()).toHaveLength(2));
    expect(stepsShown()[1]).toMatch(/Write the note/);
    expect(within(hive).getByRole('button', { name: /^Worker Bee/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    h.stop();
  });

  it('falls back to all the agents when the one that was chosen is not in the task that is shown any more', async () => {
    const h = await open(snap({ tasks: [live('task-1')] }));
    const user = userEvent.setup();
    const hive = await screen.findByRole('list', { name: 'Agents of this task' });
    await user.click(within(hive).getByRole('button', { name: /^Scout Bee/ }));
    expect(stepsShown()).toHaveLength(1);

    h.emit(
      'hive:activityChanged',
      snap({
        revision: 2,
        tasks: [
          live('task-2', { agents: [], steps: live('task-2').steps.slice(0, 2), stepCount: 2 }),
        ],
      }),
    );

    await waitFor(() => expect(stepsShown()).toHaveLength(2));
    expect(screen.getByRole('button', { name: 'All agents' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    h.stop();
  });

  it('numbers the bees of a role when there are two of them', async () => {
    const two = live('task-1');
    two.agents = [
      ...two.agents,
      { ...two.agents[0]!, id: 'scout-2', startedAt: 1_020_000, endedAt: 1_030_000 },
    ];
    const h = await open(snap({ tasks: [two] }));
    const hive = await screen.findByRole('list', { name: 'Agents of this task' });
    expect(within(hive).getByRole('button', { name: /^Scout Bee 1/ })).toBeInTheDocument();
    expect(within(hive).getByRole('button', { name: /^Scout Bee 2/ })).toBeInTheDocument();
    h.stop();
  });

  it('lists the tasks when there are more than one, shows the one that runs, and shows another when it is chosen', async () => {
    const running = live('task-2');
    const over = live('task-1', {
      state: 'succeeded',
      endedAt: 1_100_000,
      instruction: 'Open the report',
      agents: [],
      steps: [
        { id: 'z', tool: 'x', summary: 'Open the report file', state: 'done', at: 1_010_000 },
      ],
      stepCount: 1,
    });
    const h = await open(snap({ tasks: [running, over] }));
    const user = userEvent.setup();
    const list = await screen.findByRole('list', { name: 'Tasks' });
    const buttons = within(list).getAllByRole('button');
    expect(buttons).toHaveLength(2);
    expect(buttons[0]).toHaveAttribute('aria-pressed', 'true');
    expect(buttons[1]).toHaveAttribute('aria-pressed', 'false');
    expect(buttons[0]).toHaveTextContent(/Check the weather in Paris \(task-2\)/);
    expect(buttons[1]).toHaveTextContent(/Open the report/);
    expect(buttons[1]).toHaveTextContent(/Done/);
    expect(stepsShown()).toHaveLength(4);

    await user.click(buttons[1]!);
    expect(buttons[1]).toHaveAttribute('aria-pressed', 'true');
    expect(stepsShown()).toEqual([expect.stringMatching(/Open the report file/)]);
    h.stop();
  });

  it('shows a task that is private as no more than that it is there and how it stands: not its words, nor its bees, nor its steps', async () => {
    const priv: LiveTask = { private: true, id: 'private', state: 'running' };
    const h = await open(snap({ tasks: [priv], private: true, recording: false }));
    expect(await screen.findByText('A private task')).toBeInTheDocument();
    expect(screen.getByText(/A private session is on/)).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Agents of this task' })).toBeNull();
    expect(screen.queryByRole('list', { name: 'Steps' })).toBeNull();
    expect(screen.queryByRole('list', { name: 'Tasks' })).toBeNull();
    h.stop();
  });

  it('lists two private tasks as two lines, each its own', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const priv: LiveTask = { private: true, id: 'private', state: 'succeeded' };
    const h = await open(snap({ tasks: [priv, { ...priv, state: 'failed' }], private: true }));
    const list = await screen.findByRole('list', { name: 'Tasks' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    // React says so on the console when two lines have the same key.
    expect(error).not.toHaveBeenCalled();
    h.stop();
  });

  it('shows a private task beside the others as a line that cannot be chosen', async () => {
    const priv: LiveTask = { private: true, id: 'private', state: 'succeeded' };
    const h = await open(snap({ tasks: [live('task-1'), priv] }));
    const list = await screen.findByRole('list', { name: 'Tasks' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(within(list).getAllByRole('button')).toHaveLength(1);
    expect(within(list).getByText('A private task')).toBeInTheDocument();
    h.stop();
  });

  it('says in a status line how the task stands, and says it again only when that changes: not for each step, nor for each tick of a clock', async () => {
    const h = await open(snap({ tasks: [live('task-1')] }));
    await screen.findByRole('list', { name: 'Steps' });
    const status = screen.getByRole('status', { name: 'Task status' });
    expect(status).toHaveTextContent('The task is working');

    h.emit(
      'hive:activityChanged',
      snap({
        revision: 2,
        tasks: [
          live('task-1', {
            stepCount: 5,
            steps: [
              ...live('task-1').steps,
              { id: 's5', tool: 'x', summary: 'One more', state: 'running', at: 1_090_000 },
            ],
          }),
        ],
      }),
    );
    await waitFor(() => expect(stepsShown()).toHaveLength(5));
    expect(status).toHaveTextContent(/^The task is working$/);

    h.emit(
      'hive:activityChanged',
      snap({ revision: 3, tasks: [live('task-1', { state: 'succeeded', endedAt: 1_100_000 })] }),
    );
    await waitFor(() => expect(status).toHaveTextContent('The task is done'));
    h.stop();
  });

  it('draws no motion of its own for a bee that works when the system asks for less: the pulse is a motion-safe class', async () => {
    const h = await open(snap({ tasks: [live('task-1')] }));
    const hive = await screen.findByRole('list', { name: 'Agents of this task' });
    const pulsing = hive.querySelectorAll('[class*="animate-pulse"]');
    expect(pulsing.length).toBeGreaterThan(0);
    for (const mark of pulsing) {
      expect(mark.className).toContain('motion-safe:animate-pulse');
      expect(mark.className.split(/\s+/)).not.toContain('animate-pulse');
    }
    h.stop();
  });
});

describe('the notice about tasks that are off', () => {
  it('says that there is nothing to show while tasks are off, and where to turn them on', async () => {
    const h = await open(snap(), {}, false);
    expect(
      await screen.findByText(
        /Tasks are off, so nothing shows here yet\. Turn on “Plan tasks” under AI\./,
      ),
    ).toBeInTheDocument();
    h.stop();
  });

  it('says nothing of it when tasks are on', async () => {
    const h = await open(snap());
    await screen.findByText('No task is running');
    expect(screen.queryByText(/Tasks are off/)).toBeNull();
    h.stop();
  });
});

describe('the notices about what is kept', () => {
  it('says that the record is off while the history is, and that tasks still show while they run', async () => {
    const h = await open(snap({ recording: false }));
    expect(await screen.findByText(/The record of how tasks went is off/)).toBeInTheDocument();
    expect(screen.getByText(/off while “Save conversation history” is off/)).toBeInTheDocument();
    h.stop();
  });

  it('says that a private session keeps nothing new, and not that the history is off', async () => {
    const h = await open(snap({ recording: false, private: true, recent: records() }));
    // The records from before it stay listed, so it is not said that nothing is kept.
    expect(
      await screen.findByText('A private session is on: nothing new is kept.'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/The record of how tasks went is off/)).toBeNull();
    h.stop();
  });

  it('says nothing when the record is being kept', async () => {
    const h = await open(snap());
    await screen.findByText('No task is running');
    expect(screen.queryByText(/A private session is on/)).toBeNull();
    expect(screen.queryByText(/The record of how tasks went is off/)).toBeNull();
    h.stop();
  });
});

describe('how the tasks of this session went', () => {
  // c-ui F5: the footer said that saving the history turns the record off, and it is turning it off that stops it.
  it('says in the right direction what the switch of Privacy does to the record', async () => {
    const h = await open(snap({ recent: records() }));
    expect(
      await screen.findByText(
        /Turning off “Save conversation history” in Privacy stops new records, and a private session keeps none/,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Saving conversation history in Privacy turns it off/)).toBeNull();
    h.stop();
  });

  it('says what each role did: how many, how well, how long, how much it took and cost', async () => {
    const h = await open(snap({ recent: records() }));
    const table = await screen.findByRole('table', {
      name: 'How each part did over the tasks of this session',
    });
    const rows = within(table).getAllByRole('row');
    const cells = rows.map((row) =>
      [...row.querySelectorAll('th, td')].map((cell) => cell.textContent),
    );

    expect(cells[0]).toEqual([
      'Who',
      'Taken',
      'Finished well',
      'Average time',
      'Steps',
      'Tokens',
      'Cost',
    ]);
    // The Queen took two tasks and one went well; the scout took one part, which did.
    expect(cells[1]).toEqual(['Queen', '2 tasks', '50%', '7 s', '2', '1,234', 'about $0.0042']);
    expect(cells[2]).toEqual(['Scout Bee', '1 part', '100%', '3 s', '1', '120', 'about $0.0010']);
    h.stop();
  });

  it('names a bee of the user as the cards do, from its settings, and a bee that is gone as one that was removed', async () => {
    const custom = (id: string): TaskHistoryRecord[] =>
      [
        recordOf(
          finishedView(`task-${id}`, {
            agents: [
              {
                id: `${id}-1`,
                role: id,
                name: 'Standup (custom bee)',
                state: 'done',
                startedAt: 1_500,
                endedAt: 4_500,
                steps: 1,
                usage: usage({ requests: 1, inputTokens: 100, outputTokens: 20, costUsd: 0.001 }),
              },
            ],
          }),
        ),
      ].flatMap((record) => (record === null ? [] : [record]));
    const h = await startController({
      section: 'hive',
      view: makeView((view) => {
        view.ai.agentEnabled = true;
        view.ai.customBees = [
          {
            id: 'bk3j9x',
            name: 'Standup',
            purpose: 'Writes my standup.',
            prompt: '',
            kits: ['calc'],
            maxSteps: 4,
            enabled: true,
          },
        ];
      }),
      handlers: {
        'hive:activity': () => snap({ recent: [...custom('bk3j9x'), ...custom('bk3j9y')] }),
      },
    });
    renderWithController(<HiveSection />, h.controller);

    const table = await screen.findByRole('table', {
      name: 'How each part did over the tasks of this session',
    });
    const names = within(table)
      .getAllByRole('rowheader')
      .map((cell) => cell.textContent);
    expect(names).toEqual(['Queen', 'Standup (custom bee)', 'A bee that was removed']);
    h.stop();
  });

  it('shows a dash for what cannot be told of a role that took nothing', async () => {
    const none: RoleStats = {
      role: 'scout',
      name: 'Scout Bee',
      tasks: 0,
      succeeded: 0,
      failed: 0,
      stopped: 0,
      steps: 0,
      totalMs: 0,
      usage: { requests: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, unpricedRequests: 0 },
    };
    const h = await open(snap({ recent: records(), roles: [none] }));
    const table = await screen.findByRole('table', { name: /How each part did/ });
    const row = within(table).getAllByRole('row')[1] as HTMLElement;
    expect([...row.querySelectorAll('th, td')].map((cell) => cell.textContent)).toEqual([
      'Scout Bee',
      '0 parts',
      '—',
      '—',
      '0',
      '—',
      '—',
    ]);
    h.stop();
  });

  it('lists the tasks that ended lately, newest first, in numbers and the words of how each ended', async () => {
    const h = await open(snap({ recent: records() }));
    const list = await screen.findByRole('list', { name: 'Recent tasks' });
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent(/Couldn't finish/);
    expect(items[0]).toHaveTextContent('4 s');
    expect(items[0]).toHaveTextContent('1 step');
    expect(items[0]).toHaveTextContent('no bees');
    expect(items[1]).toHaveTextContent(/Done/);
    expect(items[1]).toHaveTextContent('10 s');
    expect(items[1]).toHaveTextContent('2 steps');
    expect(items[1]).toHaveTextContent('1 bee');
    h.stop();
  });

  it('says what is not in it: no word of what was asked or done, and says how long it is kept', async () => {
    const h = await open(snap({ recent: records() }));
    await screen.findByRole('table', { name: /How each part did/ });
    expect(document.body.textContent).not.toContain('Zq7');
    expect(
      screen.getByText(/only in memory for this session, never written to the disk/i),
    ).toBeInTheDocument();
    h.stop();
  });

  it('says that nothing is recorded when the history is off, and why', async () => {
    const h = await open(snap({ recording: false }));
    await screen.findByText('Nothing recorded yet');
    expect(screen.getByText(/Nothing is being recorded/)).toBeInTheDocument();
    h.stop();
  });

  it('asks twice before it forgets, forgets, and shows that nothing is left', async () => {
    const after = snap({ revision: 5 });
    const h = await open(snap({ recent: records() }), { 'hive:clearActivity': () => after });
    const user = userEvent.setup();
    await screen.findByRole('table', { name: /How each part did/ });

    await user.click(screen.getByRole('button', { name: 'Clear the record' }));
    expect(h.inputsOf('hive:clearActivity')).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Yes, clear it' }));

    await waitFor(() => expect(h.inputsOf('hive:clearActivity')).toEqual([undefined]));
    expect(await screen.findByText('Nothing recorded yet')).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
    expect(toastTitles()).toContain('Cleared the record of the tasks');
    h.stop();
  });

  it('has nothing to clear when nothing is kept', async () => {
    const h = await open(snap());
    await screen.findByText('Nothing recorded yet');
    expect(screen.getByRole('button', { name: 'Clear the record' })).toBeDisabled();
    h.stop();
  });

  it('has nothing to clear when only the task that runs is listed and nothing is kept: a task that runs is not forgotten by a clear', async () => {
    const h = await open(snap({ tasks: [live('task-1')] }));
    await screen.findByText('Nothing recorded yet');
    expect(screen.getByRole('button', { name: 'Clear the record' })).toBeDisabled();
    h.stop();
  });

  it('can forget the tasks that ended when no record was made of them (the history is off): the button is not disabled for that, and the clear is asked', async () => {
    const user = userEvent.setup();
    const ended = live('task-z', { state: 'succeeded', endedAt: 1_100_000 });
    const h = await open(snap({ tasks: [ended], recording: false, kept: 0 }), {
      'hive:clearActivity': () => snap(),
    });
    await screen.findByText('Nothing recorded yet');
    const button = screen.getByRole('button', { name: 'Clear the record' });
    expect(button).toBeEnabled();

    await user.click(button);
    await user.click(screen.getByRole('button', { name: 'Yes, clear it' }));

    await waitFor(() => expect(h.inputsOf('hive:clearActivity')).toHaveLength(1));
    h.stop();
  });
});

describe('what a change of the task does to the page', () => {
  it('does not take a snapshot that is older than the one that is shown', async () => {
    const h = await open(snap({ revision: 5, tasks: [live('task-1')] }));
    await screen.findByRole('list', { name: 'Steps' });
    h.emit('hive:activityChanged', snap({ revision: 4, tasks: [] }));
    expect(screen.getByRole('list', { name: 'Steps' })).toBeInTheDocument();
    expect(screen.queryByText('No task is running')).toBeNull();
    h.stop();
  });
});
