import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Param } from '@shared/hive/workflow';
import {
  WORKFLOW_CHANGE_REFUSALS,
  type HistoryPage,
  type WorkflowChangeAnswer,
  type WorkflowItem,
  type WorkflowRunAnswer,
  type WorkflowsView,
} from '@shared/hive/workflowPage';
import { WorkflowsSection } from '@renderer/settings/sections/WorkflowsSection';
import { KEEP_WORDS } from '@renderer/assistant/cards/tasks';
import {
  changeRefusalWords,
  droppedWords,
  RUN_REFUSAL_WORDS,
  STORE_STATE_WORDS,
  type WorkflowChange,
} from '@renderer/settings/lib/workflows';
import {
  clearToasts,
  gate,
  makeView,
  renderWithController,
  startController,
  type Handlers,
} from './support';

// Phase 6, UX-13: the page of the workflows. It lists what is kept, and asks the main process to run one; every confirmation is a window of Windows, so this page confirms nothing.

afterEach(() => {
  clearToasts();
  vi.restoreAllMocks();
});

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const ago = (span: number): number => Date.now() - span - 5_000;

function workflow(n: number, over: Partial<WorkflowItem> = {}): WorkflowItem {
  return {
    id: `wf-00000${n}`,
    name: `Workflow ${n}`,
    description: '',
    digest: 'd'.repeat(64),
    source: 'saved-task',
    stepCount: 2,
    paramCount: 0,
    createdAt: ago(2 * HOUR),
    updatedAt: ago(2 * HOUR),
    params: [],
    ...over,
  };
}

/** The history as the page is told of it: off, with no run, unless the test says otherwise. */
function historyOf(over: Partial<HistoryPage> = {}): HistoryPage {
  return {
    state: 'ready',
    enabled: false,
    dropped: 0,
    total: 0,
    runs: [],
    trouble: [],
    stamp: 'ready|0|0|',
    ...over,
  };
}

function view(over: Partial<WorkflowsView> = {}): WorkflowsView {
  return {
    state: 'ready',
    enabled: true,
    private: false,
    dropped: 0,
    revision: 1,
    workflows: [],
    history: historyOf(),
    confirming: false,
    ...over,
  };
}

const SWITCH = 'Keep tasks as workflows, and run them';
const HISTORY = 'Keep a history of the runs';

interface MountOptions {
  enabled?: boolean;
  history?: boolean;
  main?: WorkflowsView;
  run?: (input: {
    id: string;
    values: Record<string, unknown>;
  }) => WorkflowRunAnswer | Promise<WorkflowRunAnswer>;
  handlers?: Handlers;
}

async function mount(options: MountOptions = {}) {
  const main = { view: options.main ?? view() };
  const h = await startController({
    view: makeView((draft) => {
      draft.workflows.enabled = options.enabled ?? true;
      draft.workflows.history = options.history ?? false;
    }),
    handlers: {
      'workflows:view': () => main.view,
      'workflows:run': ((input: { id: string; values: Record<string, unknown> }) =>
        options.run === undefined ? { ok: true, taskId: 'task-1' } : options.run(input)) as never,
      ...options.handlers,
    },
  });
  renderWithController(<WorkflowsSection />, h.controller);
  return { ...h, view: main };
}

/** What happens when a window of Windows opens: the focus leaves the page. A button that was disabled cannot be blurred in jsdom, so another element takes the focus; what is returned puts it away. */
function loseFocus(): () => void {
  const elsewhere = document.createElement('button');
  document.body.append(elsewhere);
  elsewhere.focus();
  return () => elsewhere.remove();
}

const switchNamed = (name: string) => screen.getByRole('switch', { name });
const runButton = (name: string) => screen.getByRole('button', { name: `Run: ${name}` });

describe('Workflows page: the switches', () => {
  it('are off by default, send one minimal patch each time, and keep the history switch from being used while workflows are off', async () => {
    const user = userEvent.setup();
    const h = await mount({ enabled: false });
    const toggle = switchNamed(SWITCH);
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(switchNamed(HISTORY)).toBeDisabled();
    await user.click(toggle);
    expect(h.inputsOf('settings:update')).toEqual([{ workflows: { enabled: true } }]);
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'));
    expect(switchNamed(HISTORY)).toBeEnabled();
    await user.click(switchNamed(HISTORY));
    expect(h.inputsOf('settings:update')).toEqual([
      { workflows: { enabled: true } },
      { workflows: { history: true } },
    ]);
    h.stop();
  });

  it('show nothing of the workflows and ask for nothing while workflows are off', async () => {
    const h = await mount({ enabled: false, main: view({ workflows: [workflow(1)] }) });
    expect(screen.queryByText('Workflow 1')).toBeNull();
    expect(screen.queryByRole('list')).toBeNull();
    expect(h.inputsOf('workflows:view')).toEqual([]);
    h.emit('workflows:changed', view({ workflows: [workflow(1)] }));
    expect(screen.queryByText('Workflow 1')).toBeNull();
    h.stop();
  });

  it('say what could not be saved next to the switch', async () => {
    const user = userEvent.setup();
    const h = await mount({
      enabled: false,
      handlers: {
        'settings:update': () => {
          throw new Error(
            'Error invoking remote method: Error: Beekeeper could not save that setting to your disk.',
          );
        },
      },
    });
    await user.click(switchNamed(SWITCH));
    expect(await screen.findByRole('alert')).toHaveTextContent('could not save that setting');
    h.stop();
  });
});

describe('Workflows page: the list', () => {
  it('shows each workflow with its name, how many steps it has, where it came from and how long ago, and asks for the list once', async () => {
    const h = await mount({
      main: view({
        workflows: [
          workflow(1, { stepCount: 1, source: 'written' }),
          workflow(2, { stepCount: 3, source: 'imported', description: 'Opens the day' }),
        ],
      }),
    });
    const list = await screen.findByRole('list', { name: 'Your workflows' });
    const first = within(list).getByText('Workflow 1').closest('li') as HTMLElement;
    expect(first).toHaveTextContent('1 step · written by hand · 2 hours ago');
    const second = within(list).getByText('Workflow 2').closest('li') as HTMLElement;
    expect(second).toHaveTextContent('3 steps · imported from a file · 2 hours ago');
    expect(second).toHaveTextContent('Opens the day');
    expect(h.inputsOf('workflows:view')).toHaveLength(1);
    h.stop();
  });

  it('shows what a workflow is called as text, whatever it holds, and nothing of its steps', async () => {
    const hostile = '<img src=x onerror=alert(1)> **bold** \u202eevil';
    const h = await mount({ main: view({ workflows: [workflow(1, { name: hostile })] }) });
    expect(await screen.findByText(hostile)).toBeInTheDocument();
    expect(document.querySelector('img')).toBeNull();
    h.stop();
  });

  it('says that none is kept, and how one is, when the list is empty', async () => {
    const h = await mount();
    expect(await screen.findByText(/No workflow is kept yet/)).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Your workflows' })).toBeNull();
    h.stop();
  });

  it('takes the list that the main process sends when it changes', async () => {
    const h = await mount();
    await screen.findByText(/No workflow is kept yet/);
    h.emit('workflows:changed', view({ workflows: [workflow(1)] }));
    expect(await screen.findByText('Workflow 1')).toBeInTheDocument();
    h.emit('workflows:changed', view({ workflows: [] }));
    await waitFor(() => expect(screen.queryByText('Workflow 1')).toBeNull());
    h.stop();
  });

  it.each(['locked', 'damaged', 'unavailable'] as const)(
    'says where the file stands when it is %s, and lists nothing',
    async (state) => {
      const h = await mount({ main: view({ state, workflows: [] }) });
      expect(await screen.findByText(STORE_STATE_WORDS[state])).toBeInTheDocument();
      expect(screen.queryByText(/No workflow is kept yet/)).toBeNull();
      h.stop();
    },
  );

  // c-wire 151215 F1 [P1]: the card said "Delete one in Settings > Workflows first" while the page had no control that deletes; the page has it now, and the card's words are what the page has.
  it('has a control that deletes a workflow, and one that deletes all of them, and the card that says that the list is full sends the user to them', async () => {
    const h = await mount({ main: view({ workflows: [workflow(1), workflow(2)] }) });
    expect(await screen.findByText('Workflow 1')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete: Workflow 1' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Delete: Workflow 2' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Delete all…' })).toBeEnabled();
    expect(KEEP_WORDS.full).toContain('Delete one in Settings > Workflows');
    expect(KEEP_WORDS.full).not.toMatch(/cannot delete|%APPDATA%/);
    expect(KEEP_WORDS['needs-repair']).toContain('Settings > Workflows can repair the list');
    h.stop();
  });

  it('says that a private session is on, and does not let a workflow be run in it', async () => {
    const h = await mount({ main: view({ private: true, workflows: [workflow(1)] }) });
    expect(await screen.findByText(/A private session is on/)).toBeInTheDocument();
    expect(runButton('Workflow 1')).toBeDisabled();
    h.stop();
  });

  it('says that the workflows could not be asked for, and asks again on Try again', async () => {
    const user = userEvent.setup();
    let calls = 0;
    const h = await mount({
      handlers: {
        'workflows:view': () => {
          calls += 1;
          if (calls === 1) throw new Error('no');
          return view({ workflows: [workflow(1)] });
        },
      },
    });
    expect(await screen.findByText('Your workflows could not be asked for.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Workflow 1')).toBeInTheDocument();
    h.stop();
  });
});

describe('Workflows page: Run', () => {
  it('asks the main process to run the workflow, says that a window of Windows is waiting while it is open, and says nothing when the user did not go on', async () => {
    const user = userEvent.setup();
    const held = gate();
    const h = await mount({
      main: view({ workflows: [workflow(1), workflow(2)] }),
      run: async () => {
        await held.promise;
        return { ok: false, reason: 'declined' };
      },
    });
    await screen.findByText('Workflow 1');
    await user.click(runButton('Workflow 1'));
    expect(h.inputsOf('workflows:run')).toEqual([{ id: 'wf-000001', values: {} }]);
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Waiting for you in the window of Windows',
    );
    expect(runButton('Workflow 1')).toBeDisabled();
    expect(runButton('Workflow 2')).toBeDisabled();
    // The window of Windows has the focus while it is open: when it is closed the page puts it back on the button that asked.
    const elsewhere = loseFocus();
    expect(runButton('Workflow 1')).not.toHaveFocus();
    held.open();
    await waitFor(() => expect(runButton('Workflow 1')).toBeEnabled());
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByText(/nothing was run/i)).toBeNull();
    expect(runButton('Workflow 1')).toHaveFocus();
    elsewhere();
    h.stop();
  });

  it('says nothing when a run was started, and does not ask twice', async () => {
    const user = userEvent.setup();
    const h = await mount({ main: view({ workflows: [workflow(1)] }) });
    await screen.findByText('Workflow 1');
    await user.click(runButton('Workflow 1'));
    await waitFor(() => expect(runButton('Workflow 1')).toBeEnabled());
    expect(h.inputsOf('workflows:run')).toHaveLength(1);
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    h.stop();
  });

  it.each(
    (
      Object.entries(RUN_REFUSAL_WORDS) as Array<[keyof typeof RUN_REFUSAL_WORDS, string | null]>
    ).filter(([, words]) => words !== null),
  )('says in words why nothing was run when the answer is %s', async (reason, words) => {
    const user = userEvent.setup();
    const h = await mount({
      main: view({ workflows: [workflow(1)] }),
      run: () => ({ ok: false, reason }),
    });
    await screen.findByText('Workflow 1');
    await user.click(runButton('Workflow 1'));
    expect(await screen.findByText(words as string)).toBeInTheDocument();
    h.stop();
  });

  it('says that something went wrong when the request fails, and is ready for another press', async () => {
    const user = userEvent.setup();
    const h = await mount({
      main: view({ workflows: [workflow(1)] }),
      run: () => {
        throw new Error('The workflows could not do that.');
      },
    });
    await screen.findByText('Workflow 1');
    await user.click(runButton('Workflow 1'));
    expect(await screen.findByText(RUN_REFUSAL_WORDS.unavailable as string)).toBeInTheDocument();
    expect(runButton('Workflow 1')).toBeEnabled();
    h.stop();
  });

  it('does not allow a run while a window of the workflows is open somewhere else', async () => {
    const h = await mount({ main: view({ workflows: [workflow(1)], confirming: true }) });
    await screen.findByText('Workflow 1');
    expect(runButton('Workflow 1')).toBeDisabled();
    h.emit('workflows:changed', view({ workflows: [workflow(1)], confirming: false }));
    await waitFor(() => expect(runButton('Workflow 1')).toBeEnabled());
    h.stop();
  });

  it('keeps the words of a refusal under the workflow that was run, and not under another', async () => {
    const user = userEvent.setup();
    const h = await mount({
      main: view({ workflows: [workflow(1), workflow(2)] }),
      run: () => ({ ok: false, reason: 'missing' }),
    });
    await screen.findByText('Workflow 2');
    await user.click(runButton('Workflow 2'));
    const words = await screen.findByText(RUN_REFUSAL_WORDS.missing as string);
    expect(words.closest('li')).toHaveTextContent('Workflow 2');
    expect(screen.getAllByText(RUN_REFUSAL_WORDS.missing as string)).toHaveLength(1);
    h.stop();
  });
});

describe('Workflows page: the values of a run', () => {
  const PARAMS: Param[] = [
    { type: 'text', name: 'who', label: 'Whom do you call?', default: 'Maya' },
    { type: 'number', name: 'times', label: 'How many times?', min: 1, max: 9 },
    { type: 'boolean', name: 'loud', label: 'Loud?', default: false },
    {
      type: 'choice',
      name: 'app',
      label: 'Which app?',
      options: ['notepad', 'calc'],
      default: 'calc',
    },
  ];

  it('asks for the values first, in fields that the parameters describe, and runs with what was typed and chosen', async () => {
    const user = userEvent.setup();
    const h = await mount({
      main: view({ workflows: [workflow(1, { params: PARAMS, paramCount: 4 })] }),
    });
    await screen.findByText('Workflow 1');
    await user.click(runButton('Workflow 1'));
    expect(h.inputsOf('workflows:run')).toEqual([]);

    const who = screen.getByLabelText('Whom do you call?');
    expect(who).toHaveValue('Maya');
    await user.clear(who);
    await user.type(who, 'Leo');
    const times = screen.getByLabelText('How many times?');
    expect(times).toHaveAttribute('min', '1');
    expect(times).toHaveAttribute('max', '9');
    await user.type(times, '3');
    await user.click(screen.getByLabelText('Loud?'));
    expect(screen.getByRole('combobox', { name: 'Which app?' })).toHaveValue('calc');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Which app?' }), 'notepad');
    expect(
      screen.getByText(
        'Pressing Run opens a window of Windows that shows every step and asks you to confirm.',
      ),
    ).toBeInTheDocument();

    await user.click(runButton('Workflow 1'));
    await waitFor(() => expect(h.inputsOf('workflows:run')).toHaveLength(1));
    expect(h.inputsOf('workflows:run')[0]).toEqual({
      id: 'wf-000001',
      values: { who: 'Leo', times: 3, loud: true, app: 'notepad' },
    });
    h.stop();
  });

  it('starts a field that has no default as nothing typed: a checkbox that is not checked, a text and a number that are empty and a choice that is the first', async () => {
    const user = userEvent.setup();
    const bare: Param[] = [
      { type: 'boolean', name: 'quiet', label: 'Quiet?' },
      { type: 'text', name: 'who', label: 'Whom?' },
      { type: 'number', name: 'times', label: 'How often?' },
      { type: 'choice', name: 'app', label: 'Which one?', options: ['notepad', 'calc'] },
    ];
    const h = await mount({
      main: view({ workflows: [workflow(1, { params: bare, paramCount: 4 })] }),
    });
    await screen.findByText('Workflow 1');
    await user.click(runButton('Workflow 1'));
    expect(screen.getByLabelText('Quiet?')).not.toBeChecked();
    expect(screen.getByLabelText('Whom?')).toHaveValue('');
    expect(screen.getByLabelText('How often?')).toHaveValue(null);
    expect(screen.getByRole('combobox', { name: 'Which one?' })).toHaveValue('notepad');
    await user.click(runButton('Workflow 1'));
    await waitFor(() => expect(h.inputsOf('workflows:run')).toHaveLength(1));
    expect(h.inputsOf('workflows:run')[0]).toEqual({
      id: 'wf-000001',
      values: { quiet: false, app: 'notepad' },
    });
    h.stop();
  });

  it('leaves out a field that is empty, so that the workflow takes its default or says that a value is missing, and a number that is not one', async () => {
    const user = userEvent.setup();
    const h = await mount({
      main: view({ workflows: [workflow(1, { params: PARAMS, paramCount: 4 })] }),
    });
    await screen.findByText('Workflow 1');
    await user.click(runButton('Workflow 1'));
    await user.clear(screen.getByLabelText('Whom do you call?'));
    await user.click(runButton('Workflow 1'));
    await waitFor(() => expect(h.inputsOf('workflows:run')).toHaveLength(1));
    expect(h.inputsOf('workflows:run')[0]).toEqual({
      id: 'wf-000001',
      values: { loud: false, app: 'calc' },
    });
    h.stop();
  });
});

/** The answers of the four changes that cannot be taken back, as the main process gives them: one function for the channels of all four, which is told which was asked. */
function changing(
  answer: (
    channel: string,
    input: Record<string, unknown>,
  ) => WorkflowChangeAnswer | Promise<WorkflowChangeAnswer>,
): Handlers {
  const take = (channel: string) =>
    ((input: Record<string, unknown>) => answer(channel, input)) as never;
  return {
    'workflows:delete': take('workflows:delete'),
    'workflows:clear': take('workflows:clear'),
    'workflows:repair': take('workflows:repair'),
    'workflows:startFresh': take('workflows:startFresh'),
  };
}

const deleteButton = (name: string) => screen.getByRole('button', { name: `Delete: ${name}` });
const DELETE_ALL = 'Delete all…';

// Phase 6, UX-13: delete one workflow. The page asks with the revision of the list that it shows, the user confirms in a window of Windows, and a press is never dropped without a word: while a
// change is asked about every control is off (c-ui 161119 F2 for the memory page), and what came of it is told beside the control that was pressed (F1).
describe('Workflows page: Delete', () => {
  it('asks for the deletion with the id and the revision of the list that it shows, says that a window of Windows is waiting, keeps every control off meanwhile, and takes the list that comes after', async () => {
    const user = userEvent.setup();
    const held = gate();
    const h = await mount({
      main: view({ revision: 7, workflows: [workflow(1), workflow(2)] }),
      handlers: changing(async () => {
        await held.promise;
        return { ok: true };
      }),
    });
    await screen.findByText('Workflow 1');
    await user.click(deleteButton('Workflow 1'));

    expect(h.inputsOf('workflows:delete')).toEqual([{ id: 'wf-000001', revision: 7 }]);
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Waiting for you in the window of Windows that asks whether to delete it.',
    );
    for (const name of ['Workflow 1', 'Workflow 2']) {
      expect(deleteButton(name)).toBeDisabled();
      expect(runButton(name)).toBeDisabled();
    }
    expect(screen.getByRole('button', { name: DELETE_ALL })).toBeDisabled();
    // The second workflow cannot be asked about while the first is: the control is off, and a press on it asks nothing.
    await user.click(deleteButton('Workflow 2'));
    expect(h.inputsOf('workflows:delete')).toHaveLength(1);

    const elsewhere = loseFocus();
    held.open();
    h.view.view = view({ revision: 8, workflows: [workflow(2)] });
    h.emit('workflows:changed', view({ revision: 8, workflows: [workflow(2)] }));
    await waitFor(() => expect(screen.queryByText('Workflow 1')).toBeNull());
    await waitFor(() => expect(deleteButton('Workflow 2')).toBeEnabled());
    // The workflow that was deleted took its button with it: the focus is on the next one, and not lost.
    expect(deleteButton('Workflow 2')).toHaveFocus();
    expect(screen.queryByRole('status')).toBeNull();
    elsewhere();
    h.stop();
  });

  it('puts the focus on the notice that none is kept when the last workflow was deleted', async () => {
    const user = userEvent.setup();
    const h = await mount({
      main: view({ workflows: [workflow(1)] }),
      handlers: changing(() => ({ ok: true })),
    });
    await screen.findByText('Workflow 1');
    h.view.view = view({ revision: 2, workflows: [] });
    const elsewhere = loseFocus();
    await user.click(deleteButton('Workflow 1'));
    const notice = await screen.findByText(/No workflow is kept yet/);
    await waitFor(() => expect(notice.closest('[tabindex="-1"]')).toHaveFocus());
    elsewhere();
    h.stop();
  });

  it('says nothing when the user did not confirm, leaves the workflow, and puts the focus back on the button that was pressed', async () => {
    const user = userEvent.setup();
    const h = await mount({
      main: view({ workflows: [workflow(1)] }),
      handlers: changing(() => ({ ok: false, reason: 'declined' })),
    });
    await screen.findByText('Workflow 1');
    const elsewhere = loseFocus();
    await user.click(deleteButton('Workflow 1'));
    await waitFor(() => expect(deleteButton('Workflow 1')).toBeEnabled());
    expect(deleteButton('Workflow 1')).toHaveFocus();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByText(/nothing was deleted/i)).toBeNull();
    expect(h.inputsOf('workflows:view')).toHaveLength(1);
    elsewhere();
    h.stop();
  });

  it.each(WORKFLOW_CHANGE_REFUSALS.filter((reason) => reason !== 'declined'))(
    'says in words, under the workflow that was pressed and nowhere else, why nothing was deleted when the answer is %s',
    async (reason) => {
      const user = userEvent.setup();
      const h = await mount({
        main: view({ workflows: [workflow(1), workflow(2)] }),
        handlers: changing(() => ({ ok: false, reason })),
      });
      await screen.findByText('Workflow 2');
      await user.click(deleteButton('Workflow 2'));
      const words = changeRefusalWords('delete', reason) as string;
      const found = await screen.findByText(words);
      expect(found.closest('li')).toHaveTextContent('Workflow 2');
      expect(screen.getAllByText(words)).toHaveLength(1);
      expect(deleteButton('Workflow 2')).toBeEnabled();
      h.stop();
    },
  );

  it.each(['changed', 'unknown'] as const)(
    'asks for the list again when the answer is %s, so that what is drawn is what is there, and not when it is a refusal that says nothing of the list',
    async (reason) => {
      const user = userEvent.setup();
      const h = await mount({
        main: view({ workflows: [workflow(1)] }),
        handlers: changing(() => ({ ok: false, reason })),
      });
      await screen.findByText('Workflow 1');
      expect(h.inputsOf('workflows:view')).toHaveLength(1);
      await user.click(deleteButton('Workflow 1'));
      await waitFor(() => expect(h.inputsOf('workflows:view')).toHaveLength(2));
      h.stop();
    },
  );

  it('does not ask for the list again after a failure that says nothing of it', async () => {
    const user = userEvent.setup();
    const h = await mount({
      main: view({ workflows: [workflow(1)] }),
      handlers: changing(() => ({ ok: false, reason: 'failed' })),
    });
    await screen.findByText('Workflow 1');
    await user.click(deleteButton('Workflow 1'));
    await screen.findByText(changeRefusalWords('delete', 'failed') as string);
    expect(h.inputsOf('workflows:view')).toHaveLength(1);
    h.stop();
  });

  it('says that something went wrong when the request fails, and is ready for another press', async () => {
    const user = userEvent.setup();
    const h = await mount({
      main: view({ workflows: [workflow(1)] }),
      handlers: changing(() => {
        throw new Error('The workflows could not do that.');
      }),
    });
    await screen.findByText('Workflow 1');
    await user.click(deleteButton('Workflow 1'));
    expect(
      await screen.findByText(changeRefusalWords('delete', 'unavailable') as string),
    ).toBeInTheDocument();
    expect(deleteButton('Workflow 1')).toBeEnabled();
    h.stop();
  });

  it('cannot be pressed in a private session, or while a window of the workflows is open somewhere else', async () => {
    const h = await mount({
      main: view({ private: true, workflows: [workflow(1)] }),
    });
    await screen.findByText('Workflow 1');
    expect(deleteButton('Workflow 1')).toBeDisabled();
    expect(screen.getByRole('button', { name: DELETE_ALL })).toBeDisabled();
    h.emit('workflows:changed', view({ confirming: true, workflows: [workflow(1)] }));
    await waitFor(() => expect(deleteButton('Workflow 1')).toBeDisabled());
    h.emit('workflows:changed', view({ workflows: [workflow(1)] }));
    await waitFor(() => expect(deleteButton('Workflow 1')).toBeEnabled());
    h.stop();
  });
});

describe('Workflows page: Delete all', () => {
  it('asks with the revision of the list that it shows, says that a window of Windows is waiting, and takes the empty list that comes after, with the focus on the notice that none is kept', async () => {
    const user = userEvent.setup();
    const held = gate();
    const h = await mount({
      main: view({ revision: 4, workflows: [workflow(1), workflow(2)] }),
      handlers: changing(async () => {
        await held.promise;
        return { ok: true };
      }),
    });
    await screen.findByText('Workflow 1');
    await user.click(screen.getByRole('button', { name: DELETE_ALL }));

    expect(h.inputsOf('workflows:clear')).toEqual([{ revision: 4 }]);
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Waiting for you in the window of Windows that asks about it.',
    );
    expect(deleteButton('Workflow 1')).toBeDisabled();
    expect(screen.getByRole('button', { name: DELETE_ALL })).toBeDisabled();

    const elsewhere = loseFocus();
    held.open();
    h.view.view = view({ revision: 5, workflows: [] });
    h.emit('workflows:changed', view({ revision: 5, workflows: [] }));
    const notice = await screen.findByText(/No workflow is kept yet/);
    await waitFor(() => expect(notice.closest('[tabindex="-1"]')).toHaveFocus());
    expect(screen.queryByRole('button', { name: DELETE_ALL })).toBeNull();
    elsewhere();
    h.stop();
  });

  it('says nothing when the user did not confirm, and puts the focus back on the button', async () => {
    const user = userEvent.setup();
    const h = await mount({
      main: view({ workflows: [workflow(1)] }),
      handlers: changing(() => ({ ok: false, reason: 'declined' })),
    });
    await screen.findByText('Workflow 1');
    const elsewhere = loseFocus();
    await user.click(screen.getByRole('button', { name: DELETE_ALL }));
    await waitFor(() => expect(screen.getByRole('button', { name: DELETE_ALL })).toBeEnabled());
    expect(screen.getByRole('button', { name: DELETE_ALL })).toHaveFocus();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('Workflow 1')).toBeInTheDocument();
    elsewhere();
    h.stop();
  });

  it.each(WORKFLOW_CHANGE_REFUSALS.filter((reason) => reason !== 'declined'))(
    'says in words, above the list and under none of the workflows, why nothing was deleted when the answer is %s',
    async (reason) => {
      const user = userEvent.setup();
      const h = await mount({
        main: view({ workflows: [workflow(1)] }),
        handlers: changing(() => ({ ok: false, reason })),
      });
      await screen.findByText('Workflow 1');
      await user.click(screen.getByRole('button', { name: DELETE_ALL }));
      const found = await screen.findByText(changeRefusalWords('clear', reason) as string);
      expect(found.closest('li')).toBeNull();
      expect(screen.getByRole('button', { name: DELETE_ALL })).toBeEnabled();
      h.stop();
    },
  );
});

describe('Workflows page: Repair', () => {
  it('says how many records of the file could not be read, and asks for the repair with the revision that it shows', async () => {
    const user = userEvent.setup();
    const held = gate();
    const h = await mount({
      main: view({ revision: 9, dropped: 2, workflows: [workflow(1)] }),
      handlers: changing(async () => {
        await held.promise;
        return { ok: true };
      }),
    });
    expect(await screen.findByText(droppedWords(2))).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Repair…' }));

    expect(h.inputsOf('workflows:repair')).toEqual([{ revision: 9 }]);
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Waiting for you in the window of Windows that asks about it.',
    );
    expect(screen.getByRole('button', { name: 'Repair…' })).toBeDisabled();
    expect(deleteButton('Workflow 1')).toBeDisabled();
    held.open();
    h.view.view = view({ revision: 10, dropped: 0, workflows: [workflow(1)] });
    h.emit('workflows:changed', view({ revision: 10, dropped: 0, workflows: [workflow(1)] }));
    await waitFor(() => expect(screen.queryByText(droppedWords(2))).toBeNull());
    expect(screen.queryByRole('button', { name: 'Repair…' })).toBeNull();
    h.stop();
  });

  it('says the count in the singular for one record, and offers no repair when every record could be read', async () => {
    const h = await mount({ main: view({ dropped: 1, workflows: [workflow(1)] }) });
    expect(await screen.findByText(droppedWords(1))).toHaveTextContent('1 record in the file');
    h.emit('workflows:changed', view({ dropped: 0, workflows: [workflow(1)] }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Repair…' })).toBeNull());
    h.stop();
  });

  it('puts the focus back on the button when the user did not confirm, and says in words why nothing was repaired when it was not made', async () => {
    const user = userEvent.setup();
    const answers: WorkflowChangeAnswer[] = [
      { ok: false, reason: 'declined' },
      { ok: false, reason: 'unreadable' },
    ];
    const h = await mount({
      main: view({ dropped: 3, workflows: [] }),
      handlers: changing(() => answers.shift() as WorkflowChangeAnswer),
    });
    await screen.findByText(droppedWords(3));
    const elsewhere = loseFocus();
    await user.click(screen.getByRole('button', { name: 'Repair…' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Repair…' })).toBeEnabled());
    expect(screen.getByRole('button', { name: 'Repair…' })).toHaveFocus();
    expect(screen.queryByRole('status')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Repair…' }));
    expect(
      await screen.findByText(changeRefusalWords('repair', 'unreadable') as string),
    ).toBeInTheDocument();
    elsewhere();
    h.stop();
  });

  it('cannot be pressed in a private session', async () => {
    const h = await mount({ main: view({ private: true, dropped: 1, workflows: [] }) });
    await screen.findByText(droppedWords(1));
    expect(screen.getByRole('button', { name: 'Repair…' })).toBeDisabled();
    h.stop();
  });
});

describe('Workflows page: Start again', () => {
  it('is offered for a file that is damaged, and asks for it with the revision that the page shows', async () => {
    const user = userEvent.setup();
    const h = await mount({ main: view({ revision: 3, state: 'damaged', workflows: [] }) });
    expect(await screen.findByText(STORE_STATE_WORDS.damaged)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Start again…' }));
    expect(h.inputsOf('workflows:startFresh')).toEqual([{ revision: 3 }]);
    h.stop();
  });

  it.each(['locked', 'unavailable'] as const)(
    'is not offered for a file that is %s: it may be fine at the next look, and nothing is put aside for that',
    async (state) => {
      const h = await mount({ main: view({ state, workflows: [] }) });
      await screen.findByText(STORE_STATE_WORDS[state]);
      expect(screen.queryByRole('button', { name: 'Start again…' })).toBeNull();
      h.stop();
    },
  );

  it('puts the focus back on the button when the user did not confirm, and is ready again when it was made', async () => {
    const user = userEvent.setup();
    const answers: WorkflowChangeAnswer[] = [{ ok: false, reason: 'declined' }, { ok: true }];
    const h = await mount({
      main: view({ state: 'damaged', workflows: [] }),
      handlers: changing(() => answers.shift() as WorkflowChangeAnswer),
    });
    await screen.findByText(STORE_STATE_WORDS.damaged);
    const elsewhere = loseFocus();
    await user.click(screen.getByRole('button', { name: 'Start again…' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start again…' })).toBeEnabled());
    expect(screen.getByRole('button', { name: 'Start again…' })).toHaveFocus();

    h.view.view = view({ revision: 2, workflows: [] });
    await user.click(screen.getByRole('button', { name: 'Start again…' }));
    await screen.findByText(/No workflow is kept yet/);
    expect(screen.queryByText(STORE_STATE_WORDS.damaged)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Start again…' })).toBeNull();
    elsewhere();
    h.stop();
  });

  it('cannot be pressed in a private session', async () => {
    const h = await mount({ main: view({ private: true, state: 'damaged', workflows: [] }) });
    await screen.findByText(STORE_STATE_WORDS.damaged);
    expect(screen.getByRole('button', { name: 'Start again…' })).toBeDisabled();
    h.stop();
  });
});

describe('Workflows page: the words of a change that was not made', () => {
  const CHANGES: readonly WorkflowChange[] = ['delete', 'clear', 'repair', 'startFresh'];

  it.each(CHANGES)(
    'has words for every reason of the closed list for %s, and none for the user’s own Cancel',
    (change) => {
      for (const reason of WORKFLOW_CHANGE_REFUSALS) {
        const words = changeRefusalWords(change, reason);
        if (reason === 'declined') {
          expect(words, `${change} ${reason}`).toBeNull();
        } else {
          expect(typeof words, `${change} ${reason}`).toBe('string');
          expect((words as string).length, `${change} ${reason}`).toBeGreaterThan(20);
        }
      }
    },
  );

  it('says what was not done in the words of the change', () => {
    expect(changeRefusalWords('delete', 'failed')).toBe(
      'The change could not be written to your disk, so nothing was deleted.',
    );
    expect(changeRefusalWords('clear', 'unreadable')).toContain('so nothing was deleted');
    expect(changeRefusalWords('repair', 'unavailable')).toContain('the list was not repaired');
    expect(changeRefusalWords('startFresh', 'busy')).toContain('the file was not put aside');
    expect(changeRefusalWords('clear', 'not-needed')).toBe('There is no workflow to delete.');
    expect(changeRefusalWords('repair', 'not-needed')).toContain('nothing to repair');
    expect(changeRefusalWords('startFresh', 'not-needed')).toContain('not damaged');
  });

  it('says that a delete would lose the records that could not be read, and where to begin', () => {
    expect(changeRefusalWords('delete', 'needs-repair')).toContain('Repair the list first');
  });
});
