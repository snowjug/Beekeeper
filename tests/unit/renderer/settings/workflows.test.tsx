import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Param } from '@shared/hive/workflow';
import type { WorkflowItem, WorkflowRunAnswer, WorkflowsView } from '@shared/hive/workflowPage';
import { WorkflowsSection } from '@renderer/settings/sections/WorkflowsSection';
import { KEEP_WORDS } from '@renderer/assistant/cards/tasks';
import { RUN_REFUSAL_WORDS, STORE_STATE_WORDS } from '@renderer/settings/lib/workflows';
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

function view(over: Partial<WorkflowsView> = {}): WorkflowsView {
  return {
    state: 'ready',
    enabled: true,
    private: false,
    dropped: 0,
    revision: 1,
    workflows: [],
    confirming: false,
    ...over,
  } as WorkflowsView;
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

  // c-wire 151215 F1 [P1]: the card said, for a list that is full, "Delete one in Settings > Workflows first", and the page has no control that deletes. The words follow what the page has.
  it('has no control that deletes a workflow, and the card that says that the list is full sends the user to the folder and not to a control that is not here', async () => {
    const h = await mount({ main: view({ workflows: [workflow(1), workflow(2)] }) });
    expect(await screen.findByText('Workflow 1')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /delete|remove|clear/i })).toBeNull();
    expect(KEEP_WORDS.full).not.toMatch(/delete one in settings/i);
    expect(KEEP_WORDS.full).toContain('cannot delete one yet');
    expect(KEEP_WORDS.full).toContain('%APPDATA%\\Beekeeper\\workflows');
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
