import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Param } from '@shared/hive/workflow';
import {
  WORKFLOW_CHANGE_REFUSALS,
  WORKFLOW_DRAFT_REFUSALS,
  WORKFLOW_PHRASE_REFUSALS,
  WORKFLOW_UNDO_REFUSALS,
  type HistoryPage,
  type HistoryRunItem,
  type WorkflowChangeAnswer,
  type WorkflowAdaptAnswer,
  type WorkflowDraftAnswer,
  type WorkflowItem,
  type WorkflowPhraseAnswer,
  type WorkflowRunAnswer,
  type WorkflowScheduleAnswer,
  type WorkflowTriggerAnswer,
  type WorkflowUndoAnswer,
  type WorkflowsView,
} from '@shared/hive/workflowPage';
import type {
  EditableWorkflow,
  WorkflowEdit,
  WorkflowEditableAnswer,
  WorkflowEditAnswer,
} from '@shared/hive/workflowEdit';
import type { ScheduleRule } from '@shared/hive/workflowSchedule';
import type { WorkflowExportAnswer, WorkflowImportAnswer } from '@shared/hive/workflowTransfer';
import { WorkflowsSection } from '@renderer/settings/sections/WorkflowsSection';
import { Revealed } from '@renderer/settings/sections/workflows/Revealed';
import { KEEP_WORDS } from '@renderer/assistant/cards/tasks';
import {
  ADAPT_REFUSAL_WORDS,
  changeRefusalWords,
  DRAFT_REFUSAL_WORDS,
  droppedWords,
  durationWords,
  EDIT_REFUSAL_WORDS,
  EDITABLE_WORDS,
  ENDING_WORDS,
  EXPORT_REFUSAL_WORDS,
  HISTORY_STATE_WORDS,
  historyDroppedWords,
  IMPORT_KEPT_WORDS,
  IMPORT_REFUSAL_WORDS,
  PHRASE_REFUSAL_WORDS,
  RECORD_REFUSAL_WORDS,
  RECORD_START_WORDS,
  RUN_REFUSAL_WORDS,
  SCHEDULE_REFUSAL_WORDS,
  STORE_STATE_WORDS,
  stepsWords,
  TRIGGER_REFUSAL_WORDS,
  troubleWords,
  UNDO_REFUSAL_WORDS,
  undoneWords,
  type WorkflowChange,
} from '@renderer/settings/lib/workflows';
import {
  clearToasts,
  gate,
  makeView,
  renderWithController,
  startController,
  toastTitles,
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
    undoable: 0,
    schedulable: false,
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

/** Run n of the history: the newer the run, the lower its number. */
function runItem(n: number, over: Partial<HistoryRunItem> = {}): HistoryRunItem {
  return {
    id: `run-00000${n}`,
    name: `Workflow ${n}`,
    startedAt: ago(n * HOUR),
    durationMs: 3_000,
    ending: 'done',
    stepsDone: 2,
    stepCount: 2,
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
    drafting: false,
    offersPaused: false,
    puttingBack: false,
    recording: null,
    ...over,
  };
}

const SWITCH = 'Keep tasks as workflows, and run them';
const HISTORY = 'Keep a history of the runs';

interface MountOptions {
  enabled?: boolean;
  history?: boolean;
  offers?: boolean;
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
      draft.workflows.offers = options.offers ?? false;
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
const exportButton = (name: string) => screen.getByRole('button', { name: `Export: ${name}` });
const undoButton = (name: string) => screen.getByRole('button', { name: `Undo: ${name}` });
const importButton = () => screen.getByRole('button', { name: 'Import a workflow…' });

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

  it('show nothing of the workflows while they are off and nothing was ever kept', async () => {
    const h = await mount({ enabled: false, main: view() });
    await waitFor(() => expect(h.inputsOf('workflows:view')).toHaveLength(1));
    expect(screen.queryByRole('list')).toBeNull();
    expect(screen.queryByText(/Workflows are off/)).toBeNull();
    h.stop();
  });

  it('list what was kept before while they are off, to delete, with nothing to run, export or import (c-wire 202037 F4)', async () => {
    const user = userEvent.setup();
    const h = await mount({
      enabled: false,
      main: view({ workflows: [workflow(1)] }),
      handlers: {
        'workflows:delete': () => {
          h.view.view = view({ revision: 2 });
          h.emit('workflows:changed', h.view.view);
          return { ok: true };
        },
      },
    });
    await screen.findByText('Workflow 1');
    expect(screen.getByText(/Workflows are off/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Run: Workflow 1' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Export: Workflow 1' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Import a workflow…' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Delete all…' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Delete: Workflow 1' }));
    const none = await screen.findByText('No workflow is kept.');
    await waitFor(() => expect(none.closest('[tabindex="-1"]')).toHaveFocus());
    expect(h.inputsOf('workflows:delete')).toEqual([{ id: workflow(1).id, revision: 1 }]);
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

  it('brings the words of a refusal into view, for the row can be at the foot of the window, and leaves the focus where it is, without scrolling away from them (c-ui 055353 F1)', async () => {
    const user = userEvent.setup();
    const shown: string[] = [];
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    Element.prototype.scrollIntoView = function (this: Element): void {
      shown.push(this.textContent ?? '');
    };
    try {
      const h = await mount({
        main: view({ workflows: [workflow(1)] }),
        run: () => ({ ok: false, reason: 'busy' }),
      });
      await screen.findByText('Workflow 1');
      await user.click(runButton('Workflow 1'));
      await screen.findByText(RUN_REFUSAL_WORDS.busy as string);
      expect(shown).toContain(RUN_REFUSAL_WORDS.busy);
      await waitFor(() => expect(focus.mock.lastCall).toEqual([{ preventScroll: true }]));
      expect(focus.mock.contexts.at(-1)).toBe(runButton('Workflow 1'));
      expect(runButton('Workflow 1')).toHaveFocus();
      h.stop();
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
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
    // The label that is drawn names the choice as it names the other fields: pressing it goes to the box (c-ui 055353 F2).
    await user.click(screen.getByText('Which one?', { selector: 'label' }));
    expect(screen.getByRole('combobox', { name: 'Which one?' })).toHaveFocus();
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

/** The answers of the six changes that cannot be taken back, as the main process gives them: one function for the channels of all six, which is told which was asked. */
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
    'workflows:clearHistory': take('workflows:clearHistory'),
    'workflows:startFreshHistory': take('workflows:startFreshHistory'),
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

  it.each(['unknown', 'phrase-kept'] as const)(
    'keeps the warning of a deletion that came to %s when the row that was pressed is gone (c-adv 214847 F4, c-win 095501 F2)',
    async (reason) => {
      const user = userEvent.setup();
      const h = await mount({
        main: view({ workflows: [workflow(1)] }),
        handlers: changing(() => {
          h.view.view = view({ revision: 2 });
          return { ok: false, reason };
        }),
      });
      await screen.findByText('Workflow 1');
      await user.click(deleteButton('Workflow 1'));
      await screen.findByText(/No workflow is kept yet/);
      expect(screen.getAllByText(changeRefusalWords('delete', reason) as string)).toHaveLength(1);
      h.stop();
    },
  );

  it('puts the focus on the warning of a deletion whose row is gone, and not on the next row, so that it is in sight (c-ui 155849 F1)', async () => {
    const user = userEvent.setup();
    const h = await mount({
      main: view({ workflows: [workflow(1), workflow(2)] }),
      handlers: changing(() => {
        h.view.view = view({ revision: 2, workflows: [workflow(2)] });
        return { ok: false, reason: 'phrase-kept' };
      }),
    });
    await screen.findByText('Workflow 1');
    await user.click(deleteButton('Workflow 1'));
    const warning = await screen.findByText(changeRefusalWords('delete', 'phrase-kept') as string);
    await waitFor(() => expect(warning.closest('[tabindex="-1"]')).toHaveFocus());
    h.stop();
  });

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
    'says in words, above the button that asked and under none of the workflows, why nothing was deleted when the answer is %s',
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
      // After the list, which may be long, and before the button (c-ui c9ccbd2 F2).
      const list = screen.getByRole('list', { name: 'Your workflows' });
      const button = screen.getByRole('button', { name: DELETE_ALL });
      expect(list.compareDocumentPosition(found) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(found.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(button).toBeEnabled();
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
    // The button is still there: the focus is on it, not on the words.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Repair…' })).toHaveFocus());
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

const CLEAR_HISTORY = 'Delete history…';
const START_HISTORY_AGAIN = 'Start the history again…';
const HISTORY_HEADING = 'History of the runs';

/** A history that is on and holds these runs (their numbers), newest first, as the page is told of it. */
function keeping(...numbers: number[]): HistoryPage {
  return historyOf({
    enabled: true,
    total: numbers.length,
    runs: numbers.map((n) => runItem(n)),
    stamp: `ready|0|${numbers.length}|run-00000${numbers[0] ?? ''}`,
  });
}

// Phase 6, LE-14 and LE-16: the history of the runs on the page. The runs have no text of their own: the name is the one that the workflow has now, and the rest is words of closed lists and
// numbers. Deleting the history and starting a damaged file again are asked for with the stamp that the page saw, and confirmed in a window of Windows that this page cannot press.
describe('Workflows page: the history of the runs', () => {
  it('lists the runs newest first, each with the name of its workflow, how it ended, how many steps went well, how long it took and when, and says how many are kept', async () => {
    const h = await mount({
      main: view({
        workflows: [workflow(1), workflow(2)],
        history: historyOf({
          enabled: true,
          total: 2,
          runs: [runItem(1, { ending: 'failed', stepsDone: 1, durationMs: 65_000 }), runItem(2)],
        }),
      }),
    });
    const list = await screen.findByRole('list', { name: 'Runs of your workflows' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('Workflow 1');
    expect(rows[0]).toHaveTextContent(
      'A step did not work · 1 of 2 steps done · 1 min 5 s · 1 hour ago',
    );
    expect(rows[1]).toHaveTextContent('Workflow 2');
    expect(rows[1]).toHaveTextContent('Done · 2 of 2 steps done · 3 seconds · 2 hours ago');
    expect(screen.getByText('2 runs kept.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: HISTORY_HEADING })).toBeInTheDocument();
    h.stop();
  });

  it('says that the workflow is not in the list for a run whose workflow was deleted, and shows a name as the text that it is', async () => {
    const h = await mount({
      main: view({
        history: historyOf({
          enabled: true,
          total: 2,
          runs: [
            runItem(2, { name: null }),
            runItem(1, { name: '<b>Tidy</b> <script>x</script>' }),
          ],
        }),
      }),
    });
    await screen.findByText('A workflow that is not in the list');
    expect(screen.getByText('<b>Tidy</b> <script>x</script>')).toBeInTheDocument();
    expect(document.querySelector('script')).toBeNull();
    expect(document.querySelector('b')).toBeNull();
    h.stop();
  });

  it('says that the newest are listed when more runs are kept than are listed', async () => {
    const h = await mount({
      main: view({
        history: historyOf({
          enabled: true,
          total: 120,
          runs: Array.from({ length: 50 }, (_unused, at) => runItem(at + 1)),
        }),
      }),
    });
    expect(
      await screen.findByText('120 runs kept, and the newest 50 are listed.'),
    ).toBeInTheDocument();
    h.stop();
  });

  it('says for each workflow in which step, counted from 1, and in how many of its runs a step did not work', async () => {
    const h = await mount({
      main: view({
        workflows: [workflow(1), workflow(2), workflow(3)],
        history: historyOf({
          enabled: true,
          total: 1,
          runs: [runItem(1)],
          trouble: [
            { id: 'wf-000001', name: 'Workflow 1', step: 3, notWorking: 2, runs: 5 },
            { id: 'wf-000002', name: 'Workflow 2', step: 1, notWorking: 4, runs: 4 },
            { id: 'wf-000003', name: 'Workflow 3', step: 2, notWorking: 1, runs: 1 },
          ],
        }),
      }),
    });
    const list = await screen.findByRole('list', { name: 'Steps that did not work' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent('Workflow 1');
    expect(rows[0]).toHaveTextContent('Step 3 did not work in 2 of its 5 runs.');
    expect(rows[1]).toHaveTextContent('Step 1 did not work in all 4 runs.');
    expect(rows[2]).toHaveTextContent('Step 2 did not work in its only run.');
    h.stop();
  });

  it('shows no list of steps that did not work when there is none', async () => {
    const h = await mount({ main: view({ history: keeping(1) }) });
    await screen.findByRole('list', { name: 'Runs of your workflows' });
    expect(screen.queryByRole('list', { name: 'Steps that did not work' })).toBeNull();
    h.stop();
  });

  it('says that no run is kept yet when the history is on and empty, and offers nothing to delete', async () => {
    const h = await mount({ main: view({ history: historyOf({ enabled: true }) }) });
    expect(await screen.findByText(/No run is kept yet/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: HISTORY_HEADING })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: CLEAR_HISTORY })).toBeNull();
    expect(screen.queryByRole('list', { name: 'Runs of your workflows' })).toBeNull();
    h.stop();
  });

  it('says nothing of the history when it is off and holds nothing, and shows what it holds when it is off and keeps runs, so that they can be deleted', async () => {
    const h = await mount({ main: view({ workflows: [workflow(1)] }) });
    await screen.findByText('Workflow 1');
    expect(screen.queryByRole('heading', { name: HISTORY_HEADING })).toBeNull();
    h.emit(
      'workflows:changed',
      view({ workflows: [workflow(1)], history: { ...keeping(1), enabled: false } }),
    );
    expect(await screen.findByRole('list', { name: 'Runs of your workflows' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: CLEAR_HISTORY })).toBeEnabled();
    h.stop();
  });

  it('shows the history that was kept while workflows are off, to delete it (c-wire 202037 F4)', async () => {
    const h = await mount({ enabled: false, main: view({ history: keeping(1) }) });
    expect(await screen.findByRole('heading', { name: HISTORY_HEADING })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: CLEAR_HISTORY })).toBeEnabled();
    h.stop();
  });

  it('shows nothing of a history that holds nothing while workflows are off, on or off', async () => {
    const h = await mount({
      enabled: false,
      main: view({ history: historyOf({ enabled: true }) }),
    });
    await waitFor(() => expect(h.inputsOf('workflows:view')).toHaveLength(1));
    expect(screen.queryByRole('heading', { name: HISTORY_HEADING })).toBeNull();
    h.stop();
  });

  it('takes the runs that come with the next view: a run that was recorded is listed as soon as the page is told', async () => {
    const h = await mount({ main: view({ history: historyOf({ enabled: true }) }) });
    await screen.findByText(/No run is kept yet/);
    h.emit('workflows:changed', view({ history: keeping(2, 1) }));
    const list = await screen.findByRole('list', { name: 'Runs of your workflows' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(screen.queryByText(/No run is kept yet/)).toBeNull();
    h.stop();
  });

  it('says that the history is off, and why nothing is listed, when it is off and its file has records that could not be read', async () => {
    const h = await mount({ main: view({ history: historyOf({ dropped: 2 }) }) });
    expect(await screen.findByText(historyDroppedWords(2))).toBeInTheDocument();
    expect(screen.getByText(/The history is off, so no run is kept/)).toBeInTheDocument();
    // They are in the file, so they can be deleted though no run is listed (c-wire 073434 F2).
    expect(screen.getByRole('button', { name: CLEAR_HISTORY })).toBeEnabled();
    h.stop();
  });

  it.each([
    [1, '1 record in the file of the history could not be read and is left out.'],
    [3, '3 records in the file of the history could not be read and are left out.'],
  ] as const)(
    'says that the records that could not be read are left out, and that the next run that is kept writes the file again without them (%i)',
    async (count, start) => {
      const h = await mount({
        main: view({ history: { ...keeping(1), dropped: count } }),
      });
      const notice = await screen.findByText(historyDroppedWords(count));
      expect(notice).toHaveTextContent(start);
      expect(notice).toHaveTextContent('The next run that is kept writes the file again');
      expect(screen.getByRole('list', { name: 'Runs of your workflows' })).toBeInTheDocument();
      h.stop();
    },
  );

  describe('Delete history', () => {
    it('asks for the deletion with the stamp of the history that it shows, says that a window of Windows is waiting, keeps every control off meanwhile, and takes the history that comes after', async () => {
      const user = userEvent.setup();
      const held = gate();
      const h = await mount({
        main: view({ workflows: [workflow(1)], history: keeping(1) }),
        handlers: changing(async () => {
          await held.promise;
          return { ok: true };
        }),
      });
      await user.click(await screen.findByRole('button', { name: CLEAR_HISTORY }));

      expect(h.inputsOf('workflows:clearHistory')).toEqual([{ stamp: 'ready|0|1|run-000001' }]);
      expect(await screen.findByRole('status')).toHaveTextContent(
        'Waiting for you in the window of Windows that asks about it.',
      );
      expect(screen.getByRole('button', { name: CLEAR_HISTORY })).toBeDisabled();
      expect(screen.getByRole('button', { name: DELETE_ALL })).toBeDisabled();
      expect(deleteButton('Workflow 1')).toBeDisabled();
      expect(runButton('Workflow 1')).toBeDisabled();

      const elsewhere = loseFocus();
      held.open();
      const after = view({ workflows: [workflow(1)], history: historyOf({ enabled: true }) });
      h.view.view = after;
      h.emit('workflows:changed', after);
      const notice = await screen.findByText(/No run is kept yet/);
      await waitFor(() => expect(notice.closest('[tabindex="-1"]')).toHaveFocus());
      expect(screen.queryByRole('button', { name: CLEAR_HISTORY })).toBeNull();
      expect(screen.getByRole('button', { name: DELETE_ALL })).toBeEnabled();
      elsewhere();
      h.stop();
    });

    it('keeps the warning of a deletion of the history whose outcome is not known when the block that held it is gone (c-cor 063119 F2)', async () => {
      const user = userEvent.setup();
      const off = (page: HistoryPage): HistoryPage => ({ ...page, enabled: false });
      const h = await mount({
        main: view({ workflows: [workflow(1)], history: off(keeping(1)) }),
        handlers: changing(() => {
          h.view.view = view({ workflows: [workflow(1)], history: historyOf() });
          return { ok: false, reason: 'unknown' };
        }),
      });
      await user.click(await screen.findByRole('button', { name: CLEAR_HISTORY }));
      await waitFor(() => expect(screen.queryByText(HISTORY_HEADING)).toBeNull());
      expect(
        screen.getAllByText(changeRefusalWords('clearHistory', 'unknown') as string),
      ).toHaveLength(1);
      h.stop();
    });

    it('puts the focus on the list of the workflows when the history is off and the deletion leaves the block with nothing to say, so that the focus goes with no button that is gone', async () => {
      const user = userEvent.setup();
      const off = (page: HistoryPage): HistoryPage => ({ ...page, enabled: false });
      const h = await mount({
        main: view({ workflows: [workflow(1)], history: off(keeping(1)) }),
        handlers: changing(() => ({ ok: true })),
      });
      const button = await screen.findByRole('button', { name: CLEAR_HISTORY });
      h.view.view = view({ workflows: [workflow(1)], history: historyOf() });
      const elsewhere = loseFocus();
      await user.click(button);
      await waitFor(() => expect(screen.queryByRole('button', { name: CLEAR_HISTORY })).toBeNull());
      expect(screen.queryByText('History of the runs')).toBeNull();
      await waitFor(() =>
        expect(screen.getByRole('list', { name: 'Your workflows' })).toHaveFocus(),
      );
      elsewhere();
      h.stop();
    });

    it('asks for nothing about the workflows: the history is the only thing that is asked to be deleted', async () => {
      const user = userEvent.setup();
      const h = await mount({
        main: view({ workflows: [workflow(1)], history: keeping(1) }),
        handlers: changing(() => ({ ok: false, reason: 'declined' })),
      });
      await user.click(await screen.findByRole('button', { name: CLEAR_HISTORY }));
      await waitFor(() => expect(h.inputsOf('workflows:clearHistory')).toHaveLength(1));
      for (const channel of ['delete', 'clear', 'repair', 'startFresh', 'startFreshHistory']) {
        expect(h.inputsOf(`workflows:${channel}` as never), channel).toEqual([]);
      }
      await waitFor(() => expect(deleteButton('Workflow 1')).toBeEnabled());
      h.stop();
    });

    it('says why the history was not deleted by the button that asked, below the runs, and brings it into view (c-ui 131038 F1)', async () => {
      const user = userEvent.setup();
      const shown: string[] = [];
      Element.prototype.scrollIntoView = function (this: Element): void {
        shown.push(this.textContent ?? '');
      };
      try {
        const h = await mount({
          main: view({ history: keeping(1) }),
          handlers: changing(() => ({ ok: false, reason: 'failed' })),
        });
        await user.click(await screen.findByRole('button', { name: CLEAR_HISTORY }));
        const words = changeRefusalWords('clearHistory', 'failed') as string;
        const notice = await screen.findByText(words);
        const runs = screen.getByRole('list', { name: 'Runs of your workflows' });
        expect(
          runs.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
        expect(shown).toContain(words);
        h.stop();
      } finally {
        delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
      }
    });

    it('says nothing when the user did not confirm, and puts the focus back on the button', async () => {
      const user = userEvent.setup();
      const h = await mount({
        main: view({ history: keeping(1) }),
        handlers: changing(() => ({ ok: false, reason: 'declined' })),
      });
      const button = await screen.findByRole('button', { name: CLEAR_HISTORY });
      const elsewhere = loseFocus();
      await user.click(button);
      await waitFor(() =>
        expect(screen.getByRole('button', { name: CLEAR_HISTORY })).toBeEnabled(),
      );
      expect(screen.getByRole('button', { name: CLEAR_HISTORY })).toHaveFocus();
      expect(screen.queryByRole('status')).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.getByRole('list', { name: 'Runs of your workflows' })).toBeInTheDocument();
      elsewhere();
      h.stop();
    });

    it.each(WORKFLOW_CHANGE_REFUSALS.filter((reason) => reason !== 'declined'))(
      'says in words, in the history and under none of the runs, why nothing was deleted when the answer is %s',
      async (reason) => {
        const user = userEvent.setup();
        const h = await mount({
          main: view({ workflows: [workflow(1)], history: keeping(1) }),
          handlers: changing(() => ({ ok: false, reason })),
        });
        await user.click(await screen.findByRole('button', { name: CLEAR_HISTORY }));
        const found = await screen.findByText(changeRefusalWords('clearHistory', reason) as string);
        expect(found.closest('li')).toBeNull();
        const section = screen.getByRole('heading', { name: HISTORY_HEADING }).closest('section');
        expect(found.closest('section')).toBe(section);
        expect(screen.getByRole('button', { name: CLEAR_HISTORY })).toBeEnabled();
        h.stop();
      },
    );

    it('says that something went wrong when the request fails, and is ready for another press', async () => {
      const user = userEvent.setup();
      const h = await mount({
        main: view({ history: keeping(1) }),
        handlers: changing(() => {
          throw new Error('The history could not do that.');
        }),
      });
      await user.click(await screen.findByRole('button', { name: CLEAR_HISTORY }));
      expect(
        await screen.findByText(changeRefusalWords('clearHistory', 'unavailable') as string),
      ).toBeInTheDocument();
      expect(screen.getByRole('button', { name: CLEAR_HISTORY })).toBeEnabled();
      h.stop();
    });

    it('cannot be pressed in a private session', async () => {
      const h = await mount({ main: view({ private: true, history: keeping(1) }) });
      await screen.findByRole('list', { name: 'Runs of your workflows' });
      expect(screen.getByRole('button', { name: CLEAR_HISTORY })).toBeDisabled();
      h.stop();
    });

    it('cannot be pressed while a window of the workflows is open', async () => {
      const h = await mount({ main: view({ confirming: true, history: keeping(1) }) });
      await screen.findByRole('list', { name: 'Runs of your workflows' });
      expect(screen.getByRole('button', { name: CLEAR_HISTORY })).toBeDisabled();
      h.stop();
    });
  });

  describe('Start the history again', () => {
    it('is offered for a history whose file is damaged, and asks for it with the stamp that the page shows', async () => {
      const user = userEvent.setup();
      const h = await mount({
        main: view({ history: historyOf({ state: 'damaged', stamp: 'damaged|0|0|' }) }),
      });
      expect(await screen.findByText(HISTORY_STATE_WORDS.damaged)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: CLEAR_HISTORY })).toBeNull();
      await user.click(screen.getByRole('button', { name: START_HISTORY_AGAIN }));
      expect(h.inputsOf('workflows:startFreshHistory')).toEqual([{ stamp: 'damaged|0|0|' }]);
      expect(h.inputsOf('workflows:startFresh')).toEqual([]);
      h.stop();
    });

    it.each(['locked', 'unavailable'] as const)(
      'is not offered for a file that is %s: it may be fine at the next look, and nothing is put aside for that',
      async (state) => {
        const h = await mount({ main: view({ history: historyOf({ state }) }) });
        await screen.findByText(HISTORY_STATE_WORDS[state]);
        expect(screen.queryByRole('button', { name: START_HISTORY_AGAIN })).toBeNull();
        expect(screen.queryByRole('button', { name: CLEAR_HISTORY })).toBeNull();
        h.stop();
      },
    );

    it('is a different button from the one that starts the list of workflows again, when both files are damaged, and presses only its own', async () => {
      const user = userEvent.setup();
      const h = await mount({
        main: view({
          state: 'damaged',
          revision: 4,
          history: historyOf({ state: 'damaged', stamp: 'damaged|0|0|' }),
        }),
      });
      await screen.findByText(HISTORY_STATE_WORDS.damaged);
      expect(screen.getByRole('button', { name: 'Start again…' })).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: START_HISTORY_AGAIN }));
      expect(h.inputsOf('workflows:startFreshHistory')).toHaveLength(1);
      expect(h.inputsOf('workflows:startFresh')).toEqual([]);
      h.stop();
    });

    it('puts the focus back on the button when the user did not confirm, and is ready again when it was made', async () => {
      const user = userEvent.setup();
      const answers: WorkflowChangeAnswer[] = [{ ok: false, reason: 'declined' }, { ok: true }];
      const h = await mount({
        main: view({ history: historyOf({ enabled: true, state: 'damaged' }) }),
        handlers: changing(() => answers.shift() as WorkflowChangeAnswer),
      });
      await screen.findByText(HISTORY_STATE_WORDS.damaged);
      const elsewhere = loseFocus();
      await user.click(screen.getByRole('button', { name: START_HISTORY_AGAIN }));
      await waitFor(() =>
        expect(screen.getByRole('button', { name: START_HISTORY_AGAIN })).toBeEnabled(),
      );
      expect(screen.getByRole('button', { name: START_HISTORY_AGAIN })).toHaveFocus();

      h.view.view = view({ history: historyOf({ enabled: true }) });
      await user.click(screen.getByRole('button', { name: START_HISTORY_AGAIN }));
      await screen.findByText(/No run is kept yet/);
      expect(screen.queryByText(HISTORY_STATE_WORDS.damaged)).toBeNull();
      expect(screen.queryByRole('button', { name: START_HISTORY_AGAIN })).toBeNull();
      elsewhere();
      h.stop();
    });

    it('puts the focus on the list of the workflows when the history is off and what is begun again has nothing to say, so that it does not go with the button that is gone', async () => {
      const user = userEvent.setup();
      const h = await mount({
        main: view({ workflows: [workflow(1)], history: historyOf({ state: 'damaged' }) }),
        handlers: changing(() => ({ ok: true })),
      });
      await screen.findByText(HISTORY_STATE_WORDS.damaged);
      h.view.view = view({ workflows: [workflow(1)], history: historyOf() });
      const elsewhere = loseFocus();
      await user.click(screen.getByRole('button', { name: START_HISTORY_AGAIN }));
      await waitFor(() => expect(screen.queryByText(HISTORY_STATE_WORDS.damaged)).toBeNull());
      expect(screen.queryByText('History of the runs')).toBeNull();
      await waitFor(() =>
        expect(screen.getByRole('list', { name: 'Your workflows' })).toHaveFocus(),
      );
      elsewhere();
      h.stop();
    });

    it('cannot be pressed in a private session', async () => {
      const h = await mount({
        main: view({ private: true, history: historyOf({ state: 'damaged' }) }),
      });
      await screen.findByText(HISTORY_STATE_WORDS.damaged);
      expect(screen.getByRole('button', { name: START_HISTORY_AGAIN })).toBeDisabled();
      h.stop();
    });
  });
});

describe('Workflows page: the words of the history', () => {
  it.each([
    [0, 'under a second'],
    [999, 'under a second'],
    [1_000, '1 second'],
    [1_499, '1 second'],
    [1_500, '2 seconds'],
    [59_400, '59 seconds'],
    [59_600, '1 min'],
    [60_000, '1 min'],
    [65_000, '1 min 5 s'],
    [3_599_000, '59 min 59 s'],
    [3_600_000, '1 h 0 min'],
    [3_660_000, '1 h 1 min'],
    [7_325_000, '2 h 2 min'],
  ])('says how long a run took: %i ms is %s', (ms, words) => {
    expect(durationWords(ms)).toBe(words);
  });

  it('says how many of the steps went well, in the singular for one step', () => {
    expect(stepsWords(2, 4)).toBe('2 of 4 steps done');
    expect(stepsWords(0, 1)).toBe('0 of 1 step done');
    expect(stepsWords(1, 1)).toBe('1 of 1 step done');
  });

  it('says in which step, and in how many runs, a step did not work', () => {
    const one = { id: 'wf-000001', name: 'x' };
    expect(troubleWords({ ...one, step: 2, notWorking: 1, runs: 1 })).toBe(
      'Step 2 did not work in its only run.',
    );
    expect(troubleWords({ ...one, step: 3, notWorking: 2, runs: 2 })).toBe(
      'Step 3 did not work in all 2 runs.',
    );
    expect(troubleWords({ ...one, step: 1, notWorking: 2, runs: 5 })).toBe(
      'Step 1 did not work in 2 of its 5 runs.',
    );
  });

  it('has words of its own for each way that a run ends, and each is different', () => {
    const words = Object.values(ENDING_WORDS);
    expect(words).toHaveLength(9);
    expect(new Set(words).size).toBe(9);
    expect(ENDING_WORDS.done).toBe('Done');
  });

  it('says in the singular and the plural how many records were left out', () => {
    expect(historyDroppedWords(1)).toContain(
      '1 record in the file of the history could not be read and is left out',
    );
    expect(historyDroppedWords(2)).toContain(
      '2 records in the file of the history could not be read and are left out',
    );
    expect(historyDroppedWords(1)).toContain('without it.');
    expect(historyDroppedWords(2)).toContain('without them.');
  });
});

describe('Workflows page: the words of a change that was not made', () => {
  const CHANGES: readonly WorkflowChange[] = [
    'delete',
    'clear',
    'repair',
    'startFresh',
    'clearHistory',
    'startFreshHistory',
  ];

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
    expect(changeRefusalWords('delete', 'phrase-kept')).toContain('The workflow was deleted, but');
    expect(changeRefusalWords('clear', 'phrase-kept')).toContain('The workflows were deleted, but');
  });

  it('says what was not done, and of what, in the words of the history for its two changes, and in the words of the list for the four of the workflows', () => {
    expect(changeRefusalWords('clearHistory', 'failed')).toBe(
      'The change could not be written to your disk, so nothing was deleted.',
    );
    expect(changeRefusalWords('clearHistory', 'private')).toBe(
      'A private session is on, so nothing was deleted. End it to change the history.',
    );
    expect(changeRefusalWords('delete', 'private')).toBe(
      'A private session is on, so nothing was deleted. End it to change your workflows.',
    );
    expect(changeRefusalWords('clearHistory', 'unreadable')).toBe(
      'The file of the history cannot be read right now, so nothing was deleted.',
    );
    expect(changeRefusalWords('clear', 'unreadable')).toBe(
      'The file of your workflows cannot be read right now, so nothing was deleted.',
    );
    expect(changeRefusalWords('startFreshHistory', 'unreadable')).toBe(
      'The file of the history cannot be read right now, so the file was not put aside.',
    );
    const changed = changeRefusalWords('clearHistory', 'changed') as string;
    expect(changed).toContain('(the history changed, or a stop,');
    expect(changed).toContain('so nothing was deleted. The history below is as it is now.');
    expect(changeRefusalWords('delete', 'changed')).toContain('(the list changed, or a stop,');
    expect(changeRefusalWords('clearHistory', 'unknown')).toContain(
      'The history below is what the file holds now.',
    );
    expect(changeRefusalWords('repair', 'unknown')).toContain(
      'The list below is what the file holds now.',
    );
    expect(changeRefusalWords('clearHistory', 'not-needed')).toBe('There is no run to delete.');
    expect(changeRefusalWords('startFreshHistory', 'busy')).toContain('the file was not put aside');
    expect(changeRefusalWords('startFreshHistory', 'not-needed')).toBe(
      'The file of the history is not damaged, so it was not put aside.',
    );
  });

  it('says that a delete would lose the records that could not be read, and where to begin', () => {
    expect(changeRefusalWords('delete', 'needs-repair')).toContain('Repair the list first');
  });
});

describe('Workflows page: Export', () => {
  const exporting = (
    answer: (id: string) => WorkflowExportAnswer | Promise<WorkflowExportAnswer>,
  ) =>
    ({
      'workflows:export': ((input: { id: string }) => answer(input.id)) as never,
    }) satisfies Handlers;

  it('asks the main process to export the workflow, says that a window of Windows is waiting while the user names the file, and says nothing when they closed it', async () => {
    const user = userEvent.setup();
    const held = gate();
    const h = await mount({
      main: view({ workflows: [workflow(1), workflow(2)] }),
      handlers: exporting(async () => {
        await held.promise;
        return { ok: false, reason: 'declined' };
      }),
    });
    await screen.findByText('Workflow 1');
    await user.click(exportButton('Workflow 1'));
    expect(h.inputsOf('workflows:export')).toEqual([{ id: 'wf-000001' }]);
    expect(await screen.findByRole('status')).toHaveTextContent('in which you name the file');
    expect(exportButton('Workflow 1')).toHaveAccessibleDescription(
      'Waiting for you in the window of Windows in which you name the file.',
    );
    for (const name of ['Workflow 1', 'Workflow 2']) {
      expect(exportButton(name)).toBeDisabled();
      expect(runButton(name)).toBeDisabled();
      expect(deleteButton(name)).toBeDisabled();
    }
    const elsewhere = loseFocus();
    expect(exportButton('Workflow 1')).not.toHaveFocus();
    held.open();
    await waitFor(() => expect(exportButton('Workflow 1')).toBeEnabled());
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByText(/nothing was exported/i)).toBeNull();
    expect(exportButton('Workflow 1')).toHaveFocus();
    elsewhere();
    h.stop();
  });

  it('says that the file was written, under the workflow that was exported and no other, and never says where', async () => {
    const user = userEvent.setup();
    const h = await mount({
      main: view({ workflows: [workflow(1), workflow(2)] }),
      handlers: exporting(() => ({ ok: true })),
    });
    await screen.findByText('Workflow 2');
    await user.click(exportButton('Workflow 2'));
    const words = await screen.findByText('Exported to the file that you chose.');
    expect(words.closest('li')).toHaveTextContent('Workflow 2');
    expect(screen.getAllByText('Exported to the file that you chose.')).toHaveLength(1);
    expect(words.closest('[role="status"]')?.querySelector('.text-success')).not.toBeNull();
    h.stop();
  });

  it.each(
    (
      Object.entries(EXPORT_REFUSAL_WORDS) as Array<
        [keyof typeof EXPORT_REFUSAL_WORDS, string | null]
      >
    ).filter(([, words]) => words !== null),
  )('says in words why nothing was exported when the answer is %s', async (reason, words) => {
    const user = userEvent.setup();
    const h = await mount({
      main: view({ workflows: [workflow(1)] }),
      handlers: exporting(() => ({ ok: false, reason })),
    });
    await screen.findByText('Workflow 1');
    await user.click(exportButton('Workflow 1'));
    const found = await screen.findByText(words as string);
    expect(found).toBeInTheDocument();
    expect(found.closest('[role="status"]')?.querySelector('.text-success')).toBeNull();
    h.stop();
  });

  it('says that something went wrong when the request fails, and is ready for another press', async () => {
    const user = userEvent.setup();
    const h = await mount({
      main: view({ workflows: [workflow(1)] }),
      handlers: exporting(() => {
        throw new Error('The workflows could not do that.');
      }),
    });
    await screen.findByText('Workflow 1');
    await user.click(exportButton('Workflow 1'));
    expect(await screen.findByText(EXPORT_REFUSAL_WORDS.unavailable as string)).toBeInTheDocument();
    expect(exportButton('Workflow 1')).toBeEnabled();
    h.stop();
  });

  it('is allowed in a private session, which keeps nothing, and not while a window of the workflows is open', async () => {
    const h = await mount({ main: view({ private: true, workflows: [workflow(1)] }) });
    await screen.findByText('Workflow 1');
    expect(exportButton('Workflow 1')).toBeEnabled();
    expect(runButton('Workflow 1')).toBeDisabled();
    expect(deleteButton('Workflow 1')).toBeDisabled();
    h.emit(
      'workflows:changed',
      view({ private: true, workflows: [workflow(1)], confirming: true }),
    );
    await waitFor(() => expect(exportButton('Workflow 1')).toBeDisabled());
    h.stop();
  });

  it('says nothing of an import that was refused once something is exported', async () => {
    const user = userEvent.setup();
    const h = await mount({
      main: view({ workflows: [workflow(1)] }),
      handlers: {
        ...exporting(() => ({ ok: true })),
        'workflows:import': (() => ({ ok: false, reason: 'unreadable' })) as never,
      },
    });
    await screen.findByText('Workflow 1');
    await user.click(importButton());
    await screen.findByText(IMPORT_REFUSAL_WORDS.unreadable as string);
    await user.click(exportButton('Workflow 1'));
    await screen.findByText('Exported to the file that you chose.');
    expect(screen.queryByText(IMPORT_REFUSAL_WORDS.unreadable as string)).toBeNull();
    h.stop();
  });

  it('is not a run: the words of a run are not left under the workflow once it is exported', async () => {
    const user = userEvent.setup();
    const h = await mount({
      main: view({ workflows: [workflow(1)] }),
      run: () => ({ ok: false, reason: 'missing' }),
      handlers: exporting(() => ({ ok: true })),
    });
    await screen.findByText('Workflow 1');
    await user.click(runButton('Workflow 1'));
    await screen.findByText(RUN_REFUSAL_WORDS.missing as string);
    await user.click(exportButton('Workflow 1'));
    await screen.findByText('Exported to the file that you chose.');
    expect(screen.queryByText(RUN_REFUSAL_WORDS.missing as string)).toBeNull();
    h.stop();
  });
});

describe('Workflows page: the words of a transfer', () => {
  it('say, for each answer, what was not done, and nothing is said when the user closed the window', () => {
    expect(EXPORT_REFUSAL_WORDS.declined).toBeNull();
    expect(IMPORT_REFUSAL_WORDS.declined).toBeNull();
    for (const [reason, words] of Object.entries(EXPORT_REFUSAL_WORDS)) {
      // A file that was put in place and that the disk did not confirm is `failed` as well: it is not said that nothing was exported (c-win 074035 F1).
      if (reason !== 'declined' && reason !== 'failed') {
        expect(words, reason).toMatch(/nothing was exported/);
      }
    }
    expect(EXPORT_REFUSAL_WORDS.failed).toMatch(/not known that it was kept\. Check the file/);
    for (const [reason, words] of Object.entries(IMPORT_REFUSAL_WORDS)) {
      if (reason === 'declined' || reason === 'unknown') continue;
      expect(words, reason).toMatch(/nothing was imported|Delete one, then import this again/);
    }
    expect(Object.values(IMPORT_REFUSAL_WORDS).filter((words) => words !== null)).toEqual([
      ...new Set(Object.values(IMPORT_REFUSAL_WORDS).filter((words) => words !== null)),
    ]);
    expect(IMPORT_KEPT_WORDS.saved).not.toBe(IMPORT_KEPT_WORDS.unchanged);
  });
});

describe('Workflows page: Import', () => {
  const importing = (answer: () => WorkflowImportAnswer | Promise<WorkflowImportAnswer>) =>
    ({ 'workflows:import': answer as never }) satisfies Handlers;

  it('asks the main process to import, sends nothing of a file, says that windows of Windows are waiting, and says nothing when the user did not go on', async () => {
    const user = userEvent.setup();
    const held = gate();
    const h = await mount({
      main: view({ workflows: [workflow(1)] }),
      handlers: importing(async () => {
        await held.promise;
        return { ok: false, reason: 'declined' };
      }),
    });
    await screen.findByText('Workflow 1');
    await user.click(importButton());
    expect(h.inputsOf('workflows:import')).toEqual([undefined]);
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Waiting for you in the windows of Windows.',
    );
    expect(importButton()).toBeDisabled();
    expect(runButton('Workflow 1')).toBeDisabled();
    expect(exportButton('Workflow 1')).toBeDisabled();
    expect(deleteButton('Workflow 1')).toBeDisabled();
    const elsewhere = loseFocus();
    expect(importButton()).not.toHaveFocus();
    held.open();
    await waitFor(() => expect(importButton()).toBeEnabled());
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByText(/nothing was imported/i)).toBeNull();
    expect(importButton()).toHaveFocus();
    elsewhere();
    h.stop();
  });

  it.each([
    ['saved', IMPORT_KEPT_WORDS.saved],
    ['unchanged', IMPORT_KEPT_WORDS.unchanged],
  ] as const)('says, when the workflow was kept as %s, what that means', async (kept, words) => {
    const user = userEvent.setup();
    const h = await mount({ handlers: importing(() => ({ ok: true, id: 'wf-000009', kept })) });
    await screen.findByText(/No workflow is kept yet/);
    await user.click(importButton());
    const found = await screen.findByText(words);
    expect(found).toBeInTheDocument();
    expect(found.closest('[role="status"]')).not.toBeNull();
    expect(found.closest('[role="status"]')?.querySelector('.text-success')).not.toBeNull();
    h.stop();
  });

  it.each(
    (
      Object.entries(IMPORT_REFUSAL_WORDS) as Array<
        [keyof typeof IMPORT_REFUSAL_WORDS, string | null]
      >
    ).filter(([, words]) => words !== null),
  )('says in words why nothing was imported when the answer is %s', async (reason, words) => {
    const user = userEvent.setup();
    const h = await mount({ handlers: importing(() => ({ ok: false, reason })) });
    await screen.findByText(/No workflow is kept yet/);
    await user.click(importButton());
    const found = await screen.findByText(words as string);
    expect(found).toBeInTheDocument();
    expect(found.closest('[role="status"]')?.querySelector('.text-success')).toBeNull();
    h.stop();
  });

  it('says that something went wrong when the request fails, and is ready for another press', async () => {
    const user = userEvent.setup();
    const h = await mount({
      handlers: importing(() => {
        throw new Error('The workflows could not do that.');
      }),
    });
    await screen.findByText(/No workflow is kept yet/);
    await user.click(importButton());
    expect(await screen.findByText(IMPORT_REFUSAL_WORDS.unavailable as string)).toBeInTheDocument();
    expect(importButton()).toBeEnabled();
    h.stop();
  });

  it('takes away what was said of the last import as soon as another is asked for', async () => {
    const user = userEvent.setup();
    const held = gate();
    let asked = 0;
    const h = await mount({
      handlers: importing(async () => {
        asked += 1;
        if (asked === 1) return { ok: false, reason: 'unreadable' };
        await held.promise;
        return { ok: false, reason: 'declined' };
      }),
    });
    await screen.findByText(/No workflow is kept yet/);
    await user.click(importButton());
    expect(await screen.findByText(IMPORT_REFUSAL_WORDS.unreadable as string)).toBeInTheDocument();

    await user.click(importButton());
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Waiting for you in the windows of Windows.',
    );
    expect(screen.queryByText(IMPORT_REFUSAL_WORDS.unreadable as string)).toBeNull();
    held.open();
    await waitFor(() => expect(importButton()).toBeEnabled());
    // It does not come back when the second import ends with nothing to say of it.
    expect(screen.queryByText(IMPORT_REFUSAL_WORDS.unreadable as string)).toBeNull();
    h.stop();
  });

  it('takes away what was said under a workflow as soon as an import is asked for', async () => {
    const user = userEvent.setup();
    const held = gate();
    const h = await mount({
      main: view({ workflows: [workflow(1)] }),
      handlers: {
        'workflows:run': (() => ({ ok: false, reason: 'busy' })) as never,
        ...importing(async () => {
          await held.promise;
          return { ok: false, reason: 'declined' };
        }),
      },
    });
    await screen.findByText('Workflow 1');
    await user.click(runButton('Workflow 1'));
    expect(await screen.findByText(RUN_REFUSAL_WORDS.busy as string)).toBeInTheDocument();

    await user.click(importButton());
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Waiting for you in the windows of Windows.',
    );
    expect(screen.queryByText(RUN_REFUSAL_WORDS.busy as string)).toBeNull();
    held.open();
    await waitFor(() => expect(importButton()).toBeEnabled());
    h.stop();
  });

  it('is not allowed in a private session or while a window of the workflows is open, and is not there when the file of the workflows cannot be used', async () => {
    const h = await mount({ main: view({ private: true }) });
    await screen.findByText(/No workflow is kept yet/);
    expect(importButton()).toBeDisabled();
    h.emit('workflows:changed', view({ confirming: true }));
    await waitFor(() => expect(importButton()).toBeDisabled());
    h.emit('workflows:changed', view());
    await waitFor(() => expect(importButton()).toBeEnabled());
    h.emit('workflows:changed', view({ state: 'damaged' }));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Import a workflow…' })).toBeNull(),
    );
    h.stop();
  });

  it('says that a file is not trusted, and what the user sees before it is kept', async () => {
    const h = await mount();
    expect(await screen.findByText(/A file that you bring in is not trusted/)).toBeInTheDocument();
    h.stop();
  });

  it('clears what was said of the last import when something else is asked', async () => {
    const user = userEvent.setup();
    const h = await mount({
      main: view({ workflows: [workflow(1)] }),
      handlers: importing(() => ({ ok: false, reason: 'unreadable' })),
    });
    await screen.findByText('Workflow 1');
    await user.click(importButton());
    await screen.findByText(IMPORT_REFUSAL_WORDS.unreadable as string);
    await user.click(runButton('Workflow 1'));
    await waitFor(() => expect(runButton('Workflow 1')).toBeEnabled());
    expect(screen.queryByText(IMPORT_REFUSAL_WORDS.unreadable as string)).toBeNull();
    h.stop();
  });

  it('clears what was said of the last import when a change that cannot be taken back is asked', async () => {
    const user = userEvent.setup();
    const h = await mount({
      main: view({ workflows: [workflow(1)] }),
      handlers: {
        ...importing(() => ({ ok: false, reason: 'unreadable' })),
        ...changing(() => ({ ok: false, reason: 'declined' })),
      },
    });
    await screen.findByText('Workflow 1');
    await user.click(importButton());
    await screen.findByText(IMPORT_REFUSAL_WORDS.unreadable as string);
    await user.click(deleteButton('Workflow 1'));
    await waitFor(() => expect(deleteButton('Workflow 1')).toBeEnabled());
    expect(screen.queryByText(IMPORT_REFUSAL_WORDS.unreadable as string)).toBeNull();
    h.stop();
  });
});

// Phase 6, LE-15: what the last run of a workflow changed can be put back, from the row of the workflow. The page names the workflow and nothing else; Guardian's register is asked in the main process, after
// the user confirms in a window of Windows; the row says how many changes can be put back and, when they were, how many were not.
describe('Workflows page: Undo', () => {
  const undoing = (answer: (id: string) => WorkflowUndoAnswer | Promise<WorkflowUndoAnswer>) =>
    ({
      'workflows:undoRun': ((input: { id: string }) => answer(input.id)) as never,
    }) satisfies Handlers;

  it('is offered for a workflow that has changes of its last run that can be put back, says how many beside the workflow, and is not offered for the others', async () => {
    const h = await mount({
      main: view({
        workflows: [workflow(1, { undoable: 2 }), workflow(2), workflow(3, { undoable: 1 })],
      }),
    });
    await screen.findByText('Workflow 1');
    expect(undoButton('Workflow 1')).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Undo: Workflow 2' })).toBeNull();
    expect(undoButton('Workflow 3')).toBeEnabled();
    expect(undoButton('Workflow 1').closest('li')).toHaveTextContent(
      '2 changes of its last run can be put back',
    );
    expect(undoButton('Workflow 3').closest('li')).toHaveTextContent(
      '1 change of its last run can be put back',
    );
    expect(screen.getByText('Workflow 2').closest('li')).not.toHaveTextContent('put back');
    h.stop();
  });

  it('ends what is being put back with Esc or Stop on this page, for the Esc of the bar does not reach it, and takes no Esc for a stop otherwise (c-wire 073434 F1)', async () => {
    const user = userEvent.setup();
    const held = gate();
    const h = await mount({
      main: view({ workflows: [workflow(1, { undoable: 1 })] }),
      handlers: {
        ...undoing(async () => {
          await held.promise;
          return { ok: true, undone: 0, left: 1, stopped: true };
        }),
        'guardian:stop': () => ({ cancelled: 1, incomplete: false, durationMs: 1 }),
      },
    });
    await screen.findByText('Workflow 1');
    // What Esc was taken by marks it, so that it does not leave full screen as well (UX-10).
    const pressed: KeyboardEvent[] = [];
    const keep = (event: KeyboardEvent): void => {
      pressed.push(event);
    };
    window.addEventListener('keydown', keep);
    await user.keyboard('{Escape}');
    expect(h.inputsOf('guardian:stop')).toHaveLength(0);
    await user.click(undoButton('Workflow 1'));
    await screen.findByRole('button', { name: 'Stop' });
    await user.keyboard('{Escape}');
    expect(pressed.map((event) => event.defaultPrevented)).toEqual([false, true]);
    window.removeEventListener('keydown', keep);
    await user.click(screen.getByRole('button', { name: 'Stop' }));
    expect(h.inputsOf('guardian:stop')).toHaveLength(2);
    held.open();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull());
    await user.keyboard('{Escape}');
    expect(h.inputsOf('guardian:stop')).toHaveLength(2);
    h.stop();
  });

  it('ends an export that waits for another program with Esc on this page (c-win 203320 F1)', async () => {
    const user = userEvent.setup();
    const held = gate();
    const h = await mount({
      main: view({ workflows: [workflow(1)] }),
      handlers: {
        'workflows:export': (async () => {
          await held.promise;
          return { ok: false, reason: 'declined' };
        }) as never,
        'guardian:stop': () => ({ cancelled: 1, incomplete: false, durationMs: 1 }),
      },
    });
    await screen.findByText('Workflow 1');
    await user.click(screen.getByRole('button', { name: 'Export: Workflow 1' }));
    await user.keyboard('{Escape}');
    expect(h.inputsOf('guardian:stop')).toHaveLength(1);
    await act(async () => {
      held.open();
      await held.promise;
    });
    await user.keyboard('{Escape}');
    expect(h.inputsOf('guardian:stop')).toHaveLength(1);
    h.stop();
  });

  it('keeps Esc ending what is being put back after the page was left for another one, and takes no Esc for a stop once it has ended', async () => {
    const user = userEvent.setup();
    const held = gate();
    const h = await mount({
      main: view({ workflows: [workflow(1, { undoable: 1 })] }),
      handlers: {
        ...undoing(async () => {
          await held.promise;
          return { ok: true, undone: 0, left: 1, stopped: true };
        }),
        'guardian:stop': () => ({ cancelled: 1, incomplete: false, durationMs: 1 }),
      },
    });
    await screen.findByText('Workflow 1');
    await user.click(undoButton('Workflow 1'));
    await screen.findByRole('button', { name: 'Stop' });
    cleanup();
    await user.keyboard('{Escape}');
    expect(h.inputsOf('guardian:stop')).toHaveLength(1);
    await act(async () => {
      held.open();
      await held.promise;
    });
    await user.keyboard('{Escape}');
    expect(h.inputsOf('guardian:stop')).toHaveLength(1);
    h.stop();
  });

  it('says that not everything could be stopped when a stop from this page says so', async () => {
    const user = userEvent.setup();
    const held = gate();
    const h = await mount({
      main: view({ workflows: [workflow(1, { undoable: 1 })] }),
      handlers: {
        ...undoing(async () => {
          await held.promise;
          return { ok: true, undone: 0, left: 1, stopped: true };
        }),
        'guardian:stop': () => ({ cancelled: 0, incomplete: true, durationMs: 1 }),
      },
    });
    await screen.findByText('Workflow 1');
    await user.click(undoButton('Workflow 1'));
    await user.click(await screen.findByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(toastTitles()).toContain('Not everything could be stopped'));
    await act(async () => {
      held.open();
      await held.promise;
    });
    h.stop();
  });

  it('says that the changes are being put back, not that a window waits, once the question is answered (c-cor 092836 F2)', async () => {
    const user = userEvent.setup();
    const held = gate();
    const h = await mount({
      main: view({ workflows: [workflow(1, { undoable: 1 })] }),
      handlers: undoing(async () => {
        await held.promise;
        return { ok: true, undone: 1, left: 0 };
      }),
    });
    await screen.findByText('Workflow 1');
    await user.click(undoButton('Workflow 1'));
    expect(await screen.findByRole('status')).toHaveTextContent('Waiting for you in the window');
    h.emit(
      'workflows:changed',
      view({ workflows: [workflow(1, { undoable: 1 })], puttingBack: true }),
    );
    expect(screen.getByRole('status')).toHaveTextContent(
      'Putting back what the run changed: Esc or Stop ends it.',
    );
    await act(async () => {
      held.open();
      await held.promise;
    });
    h.stop();
  });

  it('asks the main process with the id of the workflow that was pressed and nothing else, says that a window of Windows is waiting, keeps every control off meanwhile, says nothing when the user closed it, and puts the focus back', async () => {
    const user = userEvent.setup();
    const held = gate();
    const h = await mount({
      main: view({ workflows: [workflow(1, { undoable: 1 }), workflow(2, { undoable: 2 })] }),
      handlers: undoing(async () => {
        await held.promise;
        return { ok: false, reason: 'declined' };
      }),
    });
    await screen.findByText('Workflow 2');
    await user.click(undoButton('Workflow 2'));
    expect(h.inputsOf('workflows:undoRun')).toEqual([{ id: 'wf-000002' }]);
    expect(await screen.findByRole('status')).toHaveTextContent('whether to put back what the run');
    expect(undoButton('Workflow 2')).toHaveAccessibleDescription(
      'Waiting for you in the window of Windows that asks whether to put back what the run changed.',
    );
    for (const name of ['Workflow 1', 'Workflow 2']) {
      expect(undoButton(name)).toBeDisabled();
      expect(runButton(name)).toBeDisabled();
      expect(exportButton(name)).toBeDisabled();
      expect(deleteButton(name)).toBeDisabled();
    }
    expect(importButton()).toBeDisabled();
    const elsewhere = loseFocus();
    held.open();
    await waitFor(() => expect(undoButton('Workflow 2')).toBeEnabled());
    expect(undoButton('Workflow 1')).toBeEnabled();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByText(/nothing was put back/i)).toBeNull();
    expect(undoButton('Workflow 2')).toHaveFocus();
    elsewhere();
    h.stop();
  });

  it.each([
    [{ ok: true, undone: 2, left: 0 }, 'Put back 2 changes.'],
    [{ ok: true, undone: 1, left: 0 }, 'Put back 1 change.'],
    [
      { ok: true, undone: 1, left: 2 },
      'Put back 1 of 3 changes. 2 were left as they are (changed again since, too old, or not possible).',
    ],
    [
      { ok: true, undone: 0, left: 1 },
      'Nothing was put back: 1 was left as it is (changed again since, too old, or not possible).',
    ],
    [
      { ok: true, undone: 1, left: 2, stopped: true },
      'Put back 1 of 3 changes, and then it was stopped. 2 were left as they are.',
    ],
    [
      { ok: true, undone: 0, left: 2, stopped: true },
      'Nothing was put back: it was stopped first.',
    ],
  ] as const)(
    'says what came of it, under the workflow that was pressed and no other: %j',
    async (answer, words) => {
      const user = userEvent.setup();
      const h = await mount({
        main: view({ workflows: [workflow(1, { undoable: 2 }), workflow(2, { undoable: 1 })] }),
        handlers: undoing(() => answer),
      });
      await screen.findByText('Workflow 2');
      await user.click(undoButton('Workflow 2'));
      const found = await screen.findByText(words);
      expect(found.closest('li')).toHaveTextContent('Workflow 2');
      expect(screen.getAllByText(words)).toHaveLength(1);
      h.stop();
    },
  );

  it('takes a success as a success and a change that left everything as it was as a warning', async () => {
    const user = userEvent.setup();
    const answers: WorkflowUndoAnswer[] = [
      { ok: true, undone: 1, left: 0 },
      { ok: true, undone: 0, left: 1 },
      { ok: true, undone: 1, left: 2, stopped: true },
    ];
    const h = await mount({
      main: view({ workflows: [workflow(1, { undoable: 1 })] }),
      handlers: undoing(() => answers.shift() as WorkflowUndoAnswer),
    });
    await screen.findByText('Workflow 1');
    await user.click(undoButton('Workflow 1'));
    const done = await screen.findByText('Put back 1 change.');
    expect(done.closest('[role="status"]')?.querySelector('.text-success')).not.toBeNull();
    await user.click(undoButton('Workflow 1'));
    const left = await screen.findByText(/Nothing was put back: 1 was left as it is/);
    expect(left.closest('[role="status"]')).not.toBeNull();
    expect(left.closest('[role="status"]')?.querySelector('.text-success')).toBeNull();
    await user.click(undoButton('Workflow 1'));
    const stopped = await screen.findByText(/and then it was stopped/);
    expect(stopped.closest('[role="status"]')).not.toBeNull();
    expect(stopped.closest('[role="status"]')?.querySelector('.text-success')).toBeNull();
    h.stop();
  });

  it.each(WORKFLOW_UNDO_REFUSALS.filter((reason) => reason !== 'declined'))(
    'says in words, under the workflow that was pressed, why nothing was put back when the answer is %s',
    async (reason) => {
      const user = userEvent.setup();
      const h = await mount({
        main: view({ workflows: [workflow(1, { undoable: 2 })] }),
        handlers: undoing(() => ({ ok: false, reason })),
      });
      await screen.findByText('Workflow 1');
      await user.click(undoButton('Workflow 1'));
      const found = await screen.findByText(UNDO_REFUSAL_WORDS[reason] as string);
      expect(found.closest('li')).toHaveTextContent('Workflow 1');
      expect(undoButton('Workflow 1')).toBeEnabled();
      h.stop();
    },
  );

  it.each(['changed', 'not-needed'] as const)(
    'asks for the list again when the answer is %s, so that what is drawn is what is there, and not when it is another refusal',
    async (reason) => {
      const user = userEvent.setup();
      const answers: WorkflowUndoAnswer[] = [
        { ok: false, reason },
        { ok: false, reason: 'busy' },
      ];
      const h = await mount({
        main: view({ workflows: [workflow(1, { undoable: 2 })] }),
        handlers: undoing(() => answers.shift() as WorkflowUndoAnswer),
      });
      await screen.findByText('Workflow 1');
      expect(h.inputsOf('workflows:view')).toHaveLength(1);
      await user.click(undoButton('Workflow 1'));
      await waitFor(() => expect(h.inputsOf('workflows:view')).toHaveLength(2));
      await user.click(undoButton('Workflow 1'));
      await screen.findByText(UNDO_REFUSAL_WORDS.busy as string);
      expect(h.inputsOf('workflows:view')).toHaveLength(2);
      h.stop();
    },
  );

  it('says that something went wrong when the request fails, and is ready for another press', async () => {
    const user = userEvent.setup();
    const h = await mount({
      main: view({ workflows: [workflow(1, { undoable: 1 })] }),
      handlers: undoing(() => {
        throw new Error('The workflows could not do that.');
      }),
    });
    await screen.findByText('Workflow 1');
    await user.click(undoButton('Workflow 1'));
    const found = await screen.findByText(UNDO_REFUSAL_WORDS.unavailable as string);
    expect(found.closest('li')).toHaveTextContent('Workflow 1');
    expect(undoButton('Workflow 1')).toBeEnabled();
    h.stop();
  });

  it('cannot be pressed in a private session or while a window of the workflows is open somewhere else', async () => {
    const h = await mount({
      main: view({ private: true, workflows: [workflow(1, { undoable: 1 })] }),
    });
    await screen.findByText('Workflow 1');
    expect(undoButton('Workflow 1')).toBeDisabled();
    h.emit(
      'workflows:changed',
      view({ confirming: true, workflows: [workflow(1, { undoable: 1 })] }),
    );
    await waitFor(() => expect(undoButton('Workflow 1')).toBeDisabled());
    h.emit('workflows:changed', view({ workflows: [workflow(1, { undoable: 1 })] }));
    await waitFor(() => expect(undoButton('Workflow 1')).toBeEnabled());
    h.stop();
  });

  it('goes when all the changes were put back, and the focus goes to Run, which is still there', async () => {
    const user = userEvent.setup();
    const held = gate();
    const h = await mount({
      main: view({ workflows: [workflow(1, { undoable: 1 })] }),
      handlers: undoing(async () => {
        await held.promise;
        return { ok: true, undone: 1, left: 0 };
      }),
    });
    await screen.findByText('Workflow 1');
    await user.click(undoButton('Workflow 1'));
    const elsewhere = loseFocus();
    held.open();
    const after = view({ workflows: [workflow(1)] });
    h.view.view = after;
    h.emit('workflows:changed', after);
    await screen.findByText('Put back 1 change.');
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Undo: Workflow 1' })).toBeNull(),
    );
    await waitFor(() => expect(runButton('Workflow 1')).toHaveFocus());
    elsewhere();
    h.stop();
  });

  it('clears what was said of the last import when something is put back', async () => {
    const user = userEvent.setup();
    const h = await mount({
      main: view({ workflows: [workflow(1, { undoable: 1 })] }),
      handlers: {
        'workflows:import': (() => ({ ok: false, reason: 'unreadable' })) as never,
        ...undoing(() => ({ ok: true, undone: 1, left: 0 })),
      },
    });
    await screen.findByText('Workflow 1');
    await user.click(importButton());
    await screen.findByText(IMPORT_REFUSAL_WORDS.unreadable as string);
    await user.click(undoButton('Workflow 1'));
    await screen.findByText('Put back 1 change.');
    expect(screen.queryByText(IMPORT_REFUSAL_WORDS.unreadable as string)).toBeNull();
    h.stop();
  });
});

describe('Workflows page: the words of an undo', () => {
  it.each([
    [1, 0, 'Put back 1 change.'],
    [3, 0, 'Put back 3 changes.'],
    [
      2,
      1,
      'Put back 2 of 3 changes. 1 was left as it is (changed again since, too old, or not possible).',
    ],
    [
      1,
      3,
      'Put back 1 of 4 changes. 3 were left as they are (changed again since, too old, or not possible).',
    ],
    [
      0,
      2,
      'Nothing was put back: 2 were left as they are (changed again since, too old, or not possible).',
    ],
    [
      0,
      1,
      'Nothing was put back: 1 was left as it is (changed again since, too old, or not possible).',
    ],
  ])('says how many were put back and how many were left: %i and %i', (undone, left, words) => {
    expect(undoneWords(undone, left)).toBe(words);
  });

  it.each([
    [0, 2, 'Nothing was put back: it was stopped first.'],
    [1, 2, 'Put back 1 of 3 changes, and then it was stopped. 2 were left as they are.'],
    [2, 1, 'Put back 2 of 3 changes, and then it was stopped. 1 was left as it is.'],
  ])(
    'says that it was stopped, with how many were put back before: %i and %i',
    (undone, left, words) => {
      expect(undoneWords(undone, left, true)).toBe(words);
    },
  );

  it('has words for every reason of the closed list, none for the user’s own Cancel, and each different', () => {
    expect(UNDO_REFUSAL_WORDS.declined).toBeNull();
    const words = WORKFLOW_UNDO_REFUSALS.filter((reason) => reason !== 'declined').map(
      (reason) => UNDO_REFUSAL_WORDS[reason],
    );
    for (const text of words) {
      expect(typeof text).toBe('string');
      expect(text as string).toMatch(/nothing was put back|nothing of the last run/i);
    }
    expect(new Set(words).size).toBe(words.length);
  });
});

describe('Workflows page: the voice command of a workflow (LE-06)', () => {
  type Input = { id: string; phrase: string | null };
  const speaking = (answer: (input: Input) => WorkflowPhraseAnswer) =>
    ({ 'workflows:setPhrase': ((input: Input) => answer(input)) as never }) satisfies Handlers;
  const voiceButton = (name: string) =>
    screen.getByRole('button', { name: `Voice command: ${name}` });
  const field = (name: string) =>
    screen.getByRole('textbox', { name: `Voice command for ${name}` });
  /** A form of a voice command, open or not (the page has a field of its own for a draft as well). */
  const form = () => screen.queryByRole('textbox', { name: /^Voice command for / });

  it('shows what to say for a workflow that has a voice command, and offers to add one to a workflow that has none', async () => {
    const h = await mount({
      main: view({ workflows: [workflow(1, { phrase: 'start my day' }), workflow(2)] }),
    });
    await screen.findByText('Workflow 1');
    expect(screen.getByText('Say “start my day” to ask for it.').closest('li')).toHaveTextContent(
      'Workflow 1',
    );
    expect(voiceButton('Workflow 1')).toHaveTextContent('Change…');
    expect(voiceButton('Workflow 2')).toHaveTextContent('Add a voice command…');
    h.stop();
  });

  it('saves what is typed when Enter is pressed, says so under its workflow, and puts the focus back on the button that opened the form', async () => {
    const user = userEvent.setup();
    const h = await mount({
      main: view({ workflows: [workflow(1)] }),
      handlers: speaking(() => ({ ok: true })),
    });
    await screen.findByText('Workflow 1');
    await user.click(voiceButton('Workflow 1'));
    expect(field('Workflow 1')).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    await user.type(field('Workflow 1'), 'start my day{Enter}');

    expect(h.inputsOf('workflows:setPhrase')).toEqual([
      { id: 'wf-000001', phrase: 'start my day' },
    ]);
    expect(await screen.findByText('The voice command was saved.')).toBeVisible();
    expect(form()).toBeNull();
    await waitFor(() => expect(voiceButton('Workflow 1')).toHaveFocus());
    h.stop();
  });

  it.each(WORKFLOW_PHRASE_REFUSALS)(
    'says why it was not saved (%s), and keeps what was typed',
    async (reason) => {
      const user = userEvent.setup();
      const h = await mount({
        main: view({ workflows: [workflow(1)] }),
        handlers: speaking(() => ({ ok: false, reason })),
      });
      await screen.findByText('Workflow 1');
      await user.click(voiceButton('Workflow 1'));
      await user.type(field('Workflow 1'), 'start my day{Enter}');

      expect(await screen.findByText(PHRASE_REFUSAL_WORDS[reason])).toBeVisible();
      expect(field('Workflow 1')).toHaveValue('start my day');
      h.stop();
    },
  );

  it('takes it away with Remove, and leaves it as it is on Cancel or Escape', async () => {
    const user = userEvent.setup();
    const h = await mount({
      main: view({ workflows: [workflow(1, { phrase: 'start my day' })] }),
      handlers: speaking(() => ({ ok: true })),
    });
    await screen.findByText('Workflow 1');

    await user.click(voiceButton('Workflow 1'));
    expect(field('Workflow 1')).toHaveValue('start my day');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(voiceButton('Workflow 1'));
    // The Escape that ends the composition of a character is the input method's: the form stays.
    fireEvent.keyDown(field('Workflow 1'), { key: 'Escape', isComposing: true });
    expect(form()).toBeInTheDocument();
    await user.type(field('Workflow 1'), ' again{Escape}');
    expect(form()).toBeNull();
    expect(h.inputsOf('workflows:setPhrase')).toEqual([]);

    await user.click(voiceButton('Workflow 1'));
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    expect(h.inputsOf('workflows:setPhrase')).toEqual([{ id: 'wf-000001', phrase: null }]);
    expect(await screen.findByText('The voice command was taken away.')).toBeVisible();
    h.stop();
  });

  it('cannot be changed in a private session', async () => {
    const h = await mount({ main: view({ private: true, workflows: [workflow(1)] }) });
    await screen.findByText('Workflow 1');
    expect(voiceButton('Workflow 1')).toBeDisabled();
    h.stop();
  });
});

describe('Workflows page: a new workflow from words (LE-05)', () => {
  type Input = { description: string };
  const drafting = (answer: (input: Input) => WorkflowDraftAnswer | Promise<WorkflowDraftAnswer>) =>
    ({ 'workflows:draft': ((input: Input) => answer(input)) as never }) satisfies Handlers;
  const field = () => screen.getByRole('textbox', { name: 'A new workflow from your words' });
  const draftButton = () => screen.getByRole('button', { name: 'Draft it…' });

  it('asks for a draft of what was written, says that it was kept, and empties the field with the focus back on it', async () => {
    const user = userEvent.setup();
    const h = await mount({
      handlers: drafting(() => ({ ok: true, id: 'wf-000001', kept: 'saved' })),
    });
    await screen.findByText(/No workflow is kept yet/);
    expect(draftButton()).toBeDisabled();
    await user.type(field(), '  open notepad  ');
    await user.click(draftButton());

    expect(h.inputsOf('workflows:draft')).toEqual([{ description: 'open notepad' }]);
    expect(await screen.findByText(IMPORT_KEPT_WORDS.saved)).toBeVisible();
    expect(field()).toHaveValue('');
    await waitFor(() => expect(field()).toHaveFocus());
    h.stop();
  });

  it('keeps what was typed while a draft was being kept: only what was sent is taken out of the field', async () => {
    const user = userEvent.setup();
    let answer: (value: WorkflowDraftAnswer) => void = () => undefined;
    const h = await mount({
      handlers: drafting(() => new Promise<WorkflowDraftAnswer>((resolve) => (answer = resolve))),
    });
    await screen.findByText(/No workflow is kept yet/);
    await user.type(field(), 'open notepad');
    await user.click(draftButton());
    // The model has answered, and the window and the disk are waited for: the field can be typed in again.
    await user.type(field(), ' and mail');
    await act(async () => {
      answer({ ok: true, id: 'wf-000001', kept: 'saved' });
      await Promise.resolve();
    });

    expect(await screen.findByText(IMPORT_KEPT_WORDS.saved)).toBeInTheDocument();
    expect(field()).toHaveValue('open notepad and mail');
    h.stop();
  });

  it.each(WORKFLOW_DRAFT_REFUSALS.filter((reason) => reason !== 'declined'))(
    'says why nothing was kept (%s), and keeps what was written',
    async (reason) => {
      const user = userEvent.setup();
      const h = await mount({ handlers: drafting(() => ({ ok: false, reason })) });
      await screen.findByText(/No workflow is kept yet/);
      await user.type(field(), 'open notepad');
      await user.click(draftButton());

      expect(await screen.findByText(DRAFT_REFUSAL_WORDS[reason] as string)).toBeVisible();
      expect(field()).toHaveValue('open notepad');
      h.stop();
    },
  );

  it('says what came of a draft under its form, brings it into view and keeps the focus from scrolling away from it (c-ui 131038 F2)', async () => {
    const user = userEvent.setup();
    const shown: string[] = [];
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    Element.prototype.scrollIntoView = function (this: Element): void {
      shown.push(this.textContent ?? '');
    };
    try {
      const h = await mount({ handlers: drafting(() => ({ ok: false, reason: 'no-model' })) });
      await screen.findByText(/No workflow is kept yet/);
      await user.type(field(), 'open notepad');
      await user.click(draftButton());
      const words = DRAFT_REFUSAL_WORDS['no-model'] as string;
      const notice = await screen.findByText(words);
      expect(notice.closest('form')).toBe(field().closest('form'));
      expect(shown).toContain(words);
      await waitFor(() => expect(field()).toHaveFocus());
      expect(focus.mock.lastCall).toEqual([{ preventScroll: true }]);
      h.stop();
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it('brings new words into view, and not the same ones again', () => {
    const shown: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element): void {
      shown.push(this.textContent ?? '');
    };
    try {
      const { rerender } = render(<Revealed said={{ tone: 'warning', text: 'No model' }} />);
      rerender(<Revealed said={{ tone: 'warning', text: 'No model' }} />);
      rerender(<Revealed said={{ tone: 'success', text: 'Kept' }} />);
      expect(shown).toEqual(['No model', 'Kept']);
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it('says nothing of a window that the user closed, and says why the model did not answer in its words', async () => {
    const user = userEvent.setup();
    const answers: WorkflowDraftAnswer[] = [
      { ok: false, reason: 'declined' },
      { ok: false, reason: 'model', message: 'The monthly spending limit is reached.' },
    ];
    const h = await mount({ handlers: drafting(() => answers.shift() as WorkflowDraftAnswer) });
    await screen.findByText(/No workflow is kept yet/);
    await user.type(field(), 'open notepad');
    await user.click(draftButton());
    await waitFor(() => expect(draftButton()).toBeEnabled());
    expect(screen.queryByText(/nothing was kept/i)).toBeNull();
    await user.click(draftButton());
    expect(
      await screen.findByText('The monthly spending limit is reached. Nothing was kept.'),
    ).toBeVisible();
    h.stop();
  });

  it('offers Stop while the model is asked, keeps every other control off, and takes Esc for a stop only then', async () => {
    const user = userEvent.setup();
    const h = await mount({
      main: view({ drafting: true, workflows: [workflow(1)] }),
      handlers: { 'guardian:stop': () => ({ cancelled: 1, incomplete: false, durationMs: 1 }) },
    });
    await screen.findByText('Workflow 1');
    expect(
      screen.getByText('Asking the model for the steps. Esc or Stop ends it.'),
    ).toBeInTheDocument();
    expect(field()).toBeDisabled();
    expect(runButton('Workflow 1')).toBeDisabled();
    expect(importButton()).toBeDisabled();
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Stop' }));
    expect(h.inputsOf('guardian:stop')).toHaveLength(2);
    // The Escape that ends the composition of a character is the input method's.
    fireEvent.keyDown(window, { key: 'Escape', isComposing: true });
    expect(h.inputsOf('guardian:stop')).toHaveLength(2);
    // Esc that is taken for the stop says so, so that it does not also leave full screen.
    expect(fireEvent.keyDown(window, { key: 'Escape' })).toBe(false);
    expect(h.inputsOf('guardian:stop')).toHaveLength(3);

    h.emit('workflows:changed', view({ workflows: [workflow(1)] }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull());
    await user.keyboard('{Escape}');
    expect(h.inputsOf('guardian:stop')).toHaveLength(3);
    expect(runButton('Workflow 1')).toBeEnabled();
    h.stop();
  });

  it('is not offered with the workflows off, and cannot be asked in a private session', async () => {
    const off = await mount({ enabled: false, main: view({ workflows: [workflow(1)] }) });
    await screen.findByText('Workflow 1');
    expect(screen.queryByRole('textbox')).toBeNull();
    off.stop();
    document.body.innerHTML = '';

    const user = userEvent.setup();
    const h = await mount({ main: view({ private: true }) });
    await screen.findByText(/No workflow is kept yet/);
    await user.type(field(), 'open notepad');
    expect(draftButton()).toBeDisabled();
    h.stop();
  });
});

describe('Workflows page: the time of a workflow (LE-07)', () => {
  type Input = { id: string; rule: ScheduleRule | null };
  const timing = (answer: (input: Input) => WorkflowScheduleAnswer) =>
    ({ 'workflows:setSchedule': ((input: Input) => answer(input)) as never }) satisfies Handlers;
  const timeButton = (name: string) => screen.getByRole('button', { name: `Time: ${name}` });
  const DAILY = { rule: { kind: 'daily', at: '08:00' } as const, words: 'every day at 8:00' };

  it('says when a workflow is offered, or that it is not while the offers are off, and offers a time only where one may be given', async () => {
    const main = view({
      workflows: [
        workflow(1, { schedulable: true, schedule: DAILY }),
        workflow(2, { schedulable: true }),
        workflow(3),
      ],
    });
    const h = await mount({ offers: true, main });
    await screen.findByText('Workflow 3');
    expect(screen.getByText('Offered every day at 8:00.').closest('li')).toHaveTextContent(
      'Workflow 1',
    );
    expect(timeButton('Workflow 1')).toHaveTextContent('Change time…');
    expect(timeButton('Workflow 2')).toHaveTextContent('Offer it at a time…');
    expect(screen.queryByRole('button', { name: 'Time: Workflow 3' })).toBeNull();
    expect(switchNamed('Offer workflows when they are due')).toBeChecked();
    h.stop();
    document.body.innerHTML = '';

    const off = await mount({ main });
    await screen.findByText('Workflow 3');
    expect(
      screen.getByText('Its time is every day at 8:00. Turn the offers on above to be told.'),
    ).toBeInTheDocument();
    off.stop();
  });

  it('saves a time of each day, then of some days, and takes it away, and says each under its workflow', async () => {
    const user = userEvent.setup();
    const h = await mount({
      offers: true,
      main: view({ workflows: [workflow(1, { schedulable: true })] }),
      handlers: timing(() => ({ ok: true })),
    });
    await screen.findByText('Workflow 1');
    await user.click(timeButton('Workflow 1'));
    expect(screen.getByRole('combobox', { name: 'How often to offer Workflow 1' })).toHaveFocus();
    fireEvent.change(screen.getByLabelText('Time for Workflow 1'), { target: { value: '07:30' } });
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('The time was saved.')).toBeVisible();
    await waitFor(() => expect(timeButton('Workflow 1')).toHaveFocus());

    await user.click(timeButton('Workflow 1'));
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'How often to offer Workflow 1' }),
      'weekly',
    );
    await user.click(screen.getByRole('checkbox', { name: 'Friday' }));
    await user.click(screen.getByRole('checkbox', { name: 'Saturday' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(h.inputsOf('workflows:setSchedule')).toEqual([
      { id: 'wf-000001', rule: { kind: 'daily', at: '07:30' } },
      { id: 'wf-000001', rule: { kind: 'weekly', at: '08:00', days: [1, 2, 3, 4, 6] } },
    ]);

    h.emit(
      'workflows:changed',
      view({ workflows: [workflow(1, { schedulable: true, schedule: DAILY })] }),
    );
    await user.click(await screen.findByText('Change time…'));
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    expect(h.inputsOf('workflows:setSchedule').at(-1)).toEqual({ id: 'wf-000001', rule: null });
    expect(await screen.findByText('The time was taken away.')).toBeVisible();
    h.stop();
  });

  it('keeps the form and says why when a time was not saved, closes it on Escape, and asks nothing with no day chosen', async () => {
    const user = userEvent.setup();
    const h = await mount({
      main: view({ workflows: [workflow(1, { schedulable: true })] }),
      handlers: timing(() => ({ ok: false, reason: 'too-many' })),
    });
    await screen.findByText('Workflow 1');
    await user.click(timeButton('Workflow 1'));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(SCHEDULE_REFUSAL_WORDS['too-many'])).toBeVisible();
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();

    await user.selectOptions(screen.getByRole('combobox'), 'weekly');
    for (const day of ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']) {
      await user.click(screen.getByRole('checkbox', { name: day }));
    }
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(h.inputsOf('workflows:setSchedule')).toHaveLength(1);
    h.stop();
  });

  it('says that an emergency stop holds the offers back, while they are on', async () => {
    const main = view({ offersPaused: true, workflows: [workflow(1)] });
    const h = await mount({ offers: true, main });
    await screen.findByText('Workflow 1');
    expect(screen.getByText(/An emergency stop holds back the offers/)).toBeInTheDocument();
    h.stop();
    document.body.innerHTML = '';

    const off = await mount({ main });
    await screen.findByText('Workflow 1');
    expect(screen.queryByText(/An emergency stop holds back the offers/)).toBeNull();
    off.stop();
  });
});

describe('Workflows page: a workflow handed to Beekeeper to work out (LE-04, LE-09)', () => {
  it('offers it only where it may be, asks the main process, and says what came of it on the row', async () => {
    const user = userEvent.setup();
    let answer: WorkflowAdaptAnswer = { ok: true, taskId: 'task-1' };
    const h = await mount({
      main: view({ workflows: [workflow(1, { schedulable: true }), workflow(2)] }),
      handlers: { 'workflows:adapt': () => answer },
    });
    await screen.findByText('Workflow 2');
    expect(screen.queryByRole('button', { name: 'Work it out: Workflow 2' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Work it out: Workflow 1' }));
    expect(h.inputsOf('workflows:adapt')).toEqual([{ id: 'wf-000001' }]);
    expect(await screen.findByText('The task started: its card is in the bar.')).toBeVisible();
    answer = { ok: false, reason: 'no-model' };
    await user.click(screen.getByRole('button', { name: 'Work it out: Workflow 1' }));
    expect(await screen.findByText(ADAPT_REFUSAL_WORDS['no-model'] ?? '')).toBeVisible();
    h.stop();
  });
});

describe('Workflows page: learning a workflow by watching (LE-01, LE-02)', () => {
  const recordButton = () => screen.getByRole('button', { name: 'Record what you do…' });
  const recording = (state: 'recording' | 'ended', apps: number) =>
    view({ recording: { state, since: Date.now(), apps } });

  it('asks to record, shows what has been noticed while it does, and keeps it on Stop and review', async () => {
    const user = userEvent.setup();
    const h = await mount({
      handlers: {
        'workflows:record': () => ({ ok: true }),
        'workflows:reviewRecording': () => ({ ok: true, id: 'wf-000009', kept: 'saved' }),
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Record what you do…' }));
    expect(h.inputsOf('workflows:record')).toHaveLength(1);
    h.emit('workflows:changed', recording('recording', 0));
    expect(await screen.findByText('Recording what you do. No program yet.')).toBeVisible();
    h.emit('workflows:changed', recording('recording', 2));
    expect(
      await screen.findByText('Recording what you do. 2 programs noticed so far.'),
    ).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Stop and review…' }));
    expect(h.inputsOf('workflows:reviewRecording')).toHaveLength(1);
    expect(await screen.findByText(IMPORT_KEPT_WORDS.saved)).toBeVisible();
    h.emit('workflows:changed', view());
    expect(recordButton()).toBeEnabled();
    h.stop();
  });

  it('keeps a recording that was not kept, to review again or to discard, and says why', async () => {
    const user = userEvent.setup();
    let reason: 'declined' | 'nothing' = 'declined';
    const h = await mount({
      main: recording('ended', 1),
      handlers: {
        'workflows:reviewRecording': () => ({ ok: false, reason }),
        'workflows:discardRecording': () => undefined,
      },
    });
    // The page fades in: the panel is visible once it has.
    await waitFor(() =>
      expect(
        screen.getByText('A recording waits to be reviewed. 1 program noticed.'),
      ).toBeVisible(),
    );
    await user.click(screen.getByRole('button', { name: 'Review…' }));
    expect(screen.queryByRole('alert')).toBeNull();
    reason = 'nothing';
    await user.click(screen.getByRole('button', { name: 'Review…' }));
    const words = await screen.findByText(RECORD_REFUSAL_WORDS.nothing ?? '');
    expect(words).toBeVisible();
    // By the panel that was pressed, above the import.
    expect(
      words.compareDocumentPosition(screen.getByRole('button', { name: 'Import a workflow…' })) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Discard' }));
    expect(h.inputsOf('workflows:discardRecording')).toHaveLength(1);
    h.stop();
  });

  it('says why a recording did not begin, and cannot begin one in a private session', async () => {
    const user = userEvent.setup();
    const h = await mount({
      handlers: { 'workflows:record': () => ({ ok: false, reason: 'unavailable' }) },
    });
    await user.click(await screen.findByRole('button', { name: 'Record what you do…' }));
    expect(await screen.findByText(RECORD_START_WORDS.unavailable ?? '')).toBeVisible();
    h.emit('workflows:changed', view({ private: true }));
    await waitFor(() => expect(recordButton()).toBeDisabled());
    h.stop();
  });
});

describe('Workflows page: editing a workflow (LE-11)', () => {
  const DIGEST = 'a'.repeat(64);
  const editable = (over: Partial<EditableWorkflow> = {}): EditableWorkflow => ({
    digest: DIGEST,
    name: 'Workflow 1',
    description: 'For the morning',
    steps: [
      {
        words: 'Open notepad',
        fields: [{ key: 'name', type: 'text', value: 'notepad' }],
        asks: [],
      },
      {
        words: 'Change the volume',
        fields: [
          { key: 'action', type: 'choice', value: 'set', options: ['set', 'mute'] },
          { key: 'percent', type: 'number', value: 20, min: 0, max: 100 },
        ],
        asks: [],
      },
      {
        words: 'Remind you to drink',
        fields: [{ key: 'repeating', type: 'boolean', value: false }],
        asks: ['What to drink'],
      },
    ],
    canAdd: true,
    ...over,
  });
  const reading = (
    answer: WorkflowEditableAnswer = { ok: true, workflow: editable() },
    edited: (input: WorkflowEdit) => WorkflowEditAnswer = () => ({ ok: true, kept: 'saved' }),
  ) =>
    ({
      'workflows:editable': (() => answer) as never,
      'workflows:edit': ((input: WorkflowEdit) => edited(input)) as never,
    }) satisfies Handlers;
  const editButton = () => screen.getByRole('button', { name: 'Edit: Workflow 1' });
  const nameField = () => screen.getByRole('textbox', { name: 'Name' });
  const saveButton = () => screen.getByRole('button', { name: 'Save changes…' });
  const open = async (handlers: Handlers, main = view({ workflows: [workflow(1)] })) => {
    const user = userEvent.setup();
    const h = await mount({ main, handlers });
    await screen.findByText('Workflow 1');
    await user.click(editButton());
    return { user, h };
  };

  it('shows the steps in the words of their tools, with their values and what they ask for, and the focus on the name', async () => {
    const { h } = await open(reading());
    await waitFor(() => expect(nameField()).toHaveFocus());
    expect(h.inputsOf('workflows:editable')).toEqual([{ id: 'wf-000001' }]);
    expect(screen.getByRole('textbox', { name: 'What it is for' })).toHaveValue('For the morning');
    const steps = within(screen.getByRole('list', { name: 'Steps' })).getAllByRole('listitem');
    expect(steps).toHaveLength(3);
    expect(steps[0]).toHaveTextContent('Step 1: Open notepad');
    expect(steps[2]).toHaveTextContent('Asks for: What to drink');
    expect(screen.getByRole('textbox', { name: 'Name of step 1' })).toHaveValue('notepad');
    expect(screen.getByRole('combobox', { name: 'Action of step 2' })).toHaveValue('set');
    expect(screen.getByRole('spinbutton', { name: 'Level (%) of step 2' })).toHaveValue(20);
    expect(screen.getByRole('checkbox', { name: 'Repeating of step 3' })).not.toBeChecked();
    expect(screen.queryByRole('button', { name: 'Edit: Workflow 1' })).toBeNull();
    h.stop();
  });

  it('keeps the line breaks of a text of a few lines when it is changed (c-cor 175930 F4)', async () => {
    const note = editable({
      steps: [
        {
          words: 'Save a note',
          fields: [{ key: 'text', type: 'text', value: 'water\nfeed the cat', multiline: true }],
          asks: [],
        },
      ],
    });
    const { user, h } = await open(reading({ ok: true, workflow: note }));
    await waitFor(() => expect(nameField()).toHaveFocus());
    const text = screen.getByRole('textbox', { name: 'Text of step 1' });
    expect(text).toHaveValue('water\nfeed the cat');
    await user.type(text, ' twice');
    await user.click(saveButton());
    expect(h.inputsOf('workflows:edit')).toMatchObject([
      { steps: [{ from: 0, values: { text: 'water\nfeed the cat twice' } }] },
    ]);
    h.stop();
  });

  it('asks to keep the steps in their new order, without the removed one, with the values that were changed and the words for new ones', async () => {
    const { user, h } = await open(reading());
    await waitFor(() => expect(nameField()).toHaveFocus());
    await user.clear(nameField());
    await user.type(nameField(), 'Evening ');
    await user.click(screen.getByRole('button', { name: 'Move step 2 up' }));
    // The focus goes with the step: it is first now, so its button up is off and the one down has it.
    expect(screen.getByRole('button', { name: 'Move step 1 down' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Remove step 3' }));
    expect(screen.getByRole('button', { name: 'Remove step 2' })).toHaveFocus();
    const level = screen.getByRole('spinbutton', { name: 'Level (%) of step 1' });
    await user.clear(level);
    await user.type(level, '30');
    expect(screen.getByRole('list', { name: 'Steps' })).toHaveTextContent('(as it was; changed)');
    await user.type(screen.getByRole('textbox', { name: 'New steps, in your words' }), 'then mute');
    await user.click(saveButton());
    expect(h.inputsOf('workflows:edit')).toEqual([
      {
        id: 'wf-000001',
        digest: DIGEST,
        name: 'Evening',
        description: 'For the morning',
        steps: [
          { from: 1, values: { percent: 30 } },
          { from: 0, values: {} },
        ],
        add: 'then mute',
      },
    ]);
    expect(await screen.findByText('The changes were saved.')).toBeVisible();
    await waitFor(() => expect(editButton()).toHaveFocus());
    expect(screen.queryByRole('form', { name: 'Edit Workflow 1' })).toBeNull();
    h.stop();
  });

  it('keeps the form and says why when the change cannot be kept, and closes it when the workflow changed meanwhile', async () => {
    let reason: 'not-runnable' | 'changed' | 'declined' = 'not-runnable';
    const { user, h } = await open(reading(undefined, () => ({ ok: false, reason })));
    await waitFor(() => expect(nameField()).toHaveFocus());
    await user.click(saveButton());
    expect(await screen.findByText(EDIT_REFUSAL_WORDS['not-runnable'] ?? '')).toBeVisible();
    reason = 'declined';
    await user.click(saveButton());
    await waitFor(() => expect(saveButton()).toBeEnabled());
    expect(screen.queryByText(EDIT_REFUSAL_WORDS['not-runnable'] ?? '')).toBeNull();
    reason = 'changed';
    await user.click(saveButton());
    expect(await screen.findByText(EDIT_REFUSAL_WORDS.changed ?? '')).toBeVisible();
    expect(screen.queryByRole('textbox', { name: 'Name' })).toBeNull();
    expect(h.inputsOf('workflows:edit')).toHaveLength(3);
    h.stop();
  });

  it('gives the focus back to Save when a refusal leaves the form open (c-ui 185127 F2)', async () => {
    const { user, h } = await open(
      reading(undefined, () => {
        // Chrome takes the focus from a button that is disabled while it saves; jsdom does not.
        (document.activeElement as HTMLElement | null)?.blur();
        return { ok: false, reason: 'not-runnable' };
      }),
    );
    await waitFor(() => expect(nameField()).toHaveFocus());
    await user.click(saveButton());
    await waitFor(() => expect(saveButton()).toHaveFocus());
    h.stop();
  });

  it('points out a step that keeps not working on the row and on that step in the editor', async () => {
    const failing = { step: 2, notWorking: 2, runs: 3 };
    const { h } = await open(reading(), view({ workflows: [workflow(1, { failing })] }));
    await waitFor(() => expect(nameField()).toHaveFocus());
    const steps = within(screen.getByRole('list', { name: 'Steps' })).getAllByRole('listitem');
    expect(steps[1]).toHaveTextContent(
      'Step 2 did not work in 2 of its last 3 runs. Change it, or remove it.',
    );
    expect(steps[0]).not.toHaveTextContent('did not work');
    h.stop();
    document.body.innerHTML = '';

    const closed = await mount({
      main: view({ workflows: [workflow(1, { failing: { step: 1, notWorking: 2, runs: 2 } })] }),
    });
    expect(await screen.findByText('Step 1 did not work in its last 2 runs.')).toBeInTheDocument();
    closed.stop();
  });

  it('closes on Escape or Cancel with nothing asked, and cannot save with no step left and no words', async () => {
    const { user, h } = await open(reading());
    await waitFor(() => expect(nameField()).toHaveFocus());
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('textbox', { name: 'Name' })).toBeNull();
    await waitFor(() => expect(editButton()).toHaveFocus());
    await user.click(editButton());
    await waitFor(() => expect(nameField()).toHaveFocus());
    for (const n of [3, 2, 1]) {
      await user.click(screen.getByRole('button', { name: `Remove step ${n}` }));
    }
    expect(saveButton()).toBeDisabled();
    expect(screen.getByRole('textbox', { name: 'New steps, in your words' })).toHaveFocus();
    expect(screen.getByText(/No step is left/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(h.inputsOf('workflows:edit')).toEqual([]);
    h.stop();
  });

  it('says why the steps cannot be read', async () => {
    const { user, h } = await open(reading({ ok: false, reason: 'missing' }));
    expect(await screen.findByText(EDITABLE_WORDS.missing)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByText(EDITABLE_WORDS.missing)).toBeNull();
    h.stop();
  });

  it('takes Esc for a stop while an edit of values alone is written, too (c-cor 175930 F8)', async () => {
    const written = gate();
    const { user, h } = await open({
      ...reading(),
      'workflows:edit': (async () => {
        await written.promise;
        return { ok: false, reason: 'declined' };
      }) as never,
      'guardian:stop': () => ({ cancelled: 1, incomplete: false, durationMs: 1 }),
    });
    await waitFor(() => expect(nameField()).toHaveFocus());
    await user.type(nameField(), ' again');
    await user.click(saveButton());
    await user.keyboard('{Escape}');
    expect(h.inputsOf('guardian:stop')).toHaveLength(1);
    await act(async () => {
      written.open();
      await written.promise;
    });
    await user.keyboard('{Escape}');
    expect(h.inputsOf('guardian:stop')).toHaveLength(1);
    h.stop();
  });

  it('offers Stop while a model is asked for new steps, says so on the workflow only, and takes Esc for a stop', async () => {
    const dialog = gate();
    const { user, h } = await open({
      ...reading(),
      'workflows:edit': (async () => {
        await dialog.promise;
        return { ok: false, reason: 'stopped' };
      }) as never,
      'guardian:stop': () => ({ cancelled: 1, incomplete: false, durationMs: 1 }),
    });
    await waitFor(() => expect(nameField()).toHaveFocus());
    await user.type(screen.getByRole('textbox', { name: 'New steps, in your words' }), 'more');
    await user.click(saveButton());
    h.emit('workflows:changed', view({ drafting: true, workflows: [workflow(1)] }));
    expect(
      await screen.findByText('Asking the model for the new steps. Esc or Stop ends it.'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Asking the model for the steps. Esc or Stop ends it.')).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Stop' })).toHaveLength(1);
    await user.keyboard('{Escape}');
    expect(h.inputsOf('guardian:stop').length).toBeGreaterThan(0);
    expect(nameField()).toBeInTheDocument();
    h.emit('workflows:changed', view({ workflows: [workflow(1)] }));
    await act(async () => {
      dialog.open();
      await dialog.promise;
    });
    expect(await screen.findByText(EDIT_REFUSAL_WORDS.stopped ?? '')).toBeVisible();
    expect(saveButton()).toBeEnabled();
    h.stop();
  });
});

describe('Workflows page: what a workflow is offered at besides a time (LE-08)', () => {
  type Input = { id: string; program: string | null };
  const triggerButton = (name: string) => screen.getByRole('button', { name: `Trigger: ${name}` });
  const kindBox = (name: string) => screen.getByRole('combobox', { name: `What offers ${name}` });
  const DOWNLOADS = { kind: 'folder' as const, words: 'when a new file is in “Downloads”' };
  const WORD = { kind: 'program' as const, words: 'when winword.exe opens a window' };
  const answering = (answer: (input: Input) => WorkflowTriggerAnswer) =>
    ({
      'workflows:setTrigger': ((input: Input) => answer(input)) as never,
      'workflows:programs': () => ['notepad.exe', 'winword.exe'],
    }) satisfies Handlers;
  const one = (over: Partial<WorkflowItem> = {}) =>
    view({ workflows: [workflow(1, { schedulable: true, ...over })] });

  it('says what offers a workflow, or would while the offers are off, and offers a trigger only where one may be given', async () => {
    const main = view({
      workflows: [
        workflow(1, { schedulable: true, trigger: DOWNLOADS }),
        workflow(2, { schedulable: true }),
        workflow(3),
        workflow(4, { trigger: WORD }),
      ],
    });
    const h = await mount({ offers: true, main });
    await screen.findByText('Workflow 4');
    expect(screen.getByText(`Offered ${DOWNLOADS.words}.`).closest('li')).toHaveTextContent(
      'Workflow 1',
    );
    expect(triggerButton('Workflow 1')).toHaveTextContent('Change trigger…');
    expect(triggerButton('Workflow 2')).toHaveTextContent('Offer it when something happens…');
    expect(screen.queryByRole('button', { name: 'Trigger: Workflow 3' })).toBeNull();
    // One that may not be given a trigger still shows the one that it has, so that it can be taken away.
    expect(triggerButton('Workflow 4')).toHaveTextContent('Change trigger…');
    h.stop();
    document.body.innerHTML = '';

    const off = await mount({ main });
    await screen.findByText('Workflow 4');
    expect(
      screen.getByText(
        `It would be offered ${DOWNLOADS.words}. Turn the offers on above to be told.`,
      ),
    ).toBeInTheDocument();
    off.stop();
    document.body.innerHTML = '';

    const lost = await mount({
      offers: true,
      main: one({ trigger: { ...DOWNLOADS, unwatched: true } }),
    });
    expect(
      await screen.findByText(
        `It is to be offered ${DOWNLOADS.words}, but that folder cannot be watched just now. Beekeeper keeps trying.`,
      ),
    ).toBeInTheDocument();
    lost.stop();
  });

  it('opens the window of the folders, says that it waits, and says under the workflow that the trigger was saved', async () => {
    const user = userEvent.setup();
    const dialog = gate();
    const h = await mount({
      offers: true,
      main: one(),
      handlers: {
        'workflows:chooseFolder': (async () => {
          await dialog.promise;
          return { ok: true };
        }) as never,
      },
    });
    await screen.findByText('Workflow 1');
    await user.click(triggerButton('Workflow 1'));
    expect(kindBox('Workflow 1')).toHaveFocus();
    expect(kindBox('Workflow 1')).toHaveValue('folder');
    await user.click(screen.getByRole('button', { name: 'Choose folder…' }));
    expect(h.inputsOf('workflows:chooseFolder')).toEqual([{ id: 'wf-000001' }]);
    expect(screen.getByText(/in which you choose the folder/)).toBeInTheDocument();
    // The window is modal: nothing of the page is pressed while it is open.
    expect(runButton('Workflow 1')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Choose folder…' })).toBeDisabled();

    await act(async () => {
      dialog.open();
      await dialog.promise;
    });
    expect(await screen.findByText('The trigger was saved.')).toBeVisible();
    expect(screen.queryByRole('combobox')).toBeNull();
    await waitFor(() => expect(triggerButton('Workflow 1')).toHaveFocus());
    h.stop();
  });

  it('keeps the form and says nothing when no folder was chosen, with the focus back on the button that opened the window', async () => {
    const user = userEvent.setup();
    const dialog = gate();
    const h = await mount({
      main: one(),
      handlers: {
        'workflows:chooseFolder': (async () => {
          await dialog.promise;
          return { ok: false, reason: 'declined' };
        }) as never,
      },
    });
    await screen.findByText('Workflow 1');
    await user.click(triggerButton('Workflow 1'));
    await user.click(screen.getByRole('button', { name: 'Choose folder…' }));
    const away = loseFocus();
    await act(async () => {
      dialog.open();
      await dialog.promise;
    });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Choose folder…' })).toHaveFocus(),
    );
    expect(screen.queryByText(/Nothing was saved|was saved\./)).toBeNull();
    expect(screen.queryByText(/in which you choose the folder/)).toBeNull();
    away();
    h.stop();
  });

  it('lists the programs that have a window, gives the workflow the one chosen, and takes a trigger away', async () => {
    const user = userEvent.setup();
    const h = await mount({
      offers: true,
      main: one(),
      handlers: answering(() => ({ ok: true })),
    });
    await screen.findByText('Workflow 1');
    expect(h.inputsOf('workflows:programs')).toHaveLength(0);
    await user.click(triggerButton('Workflow 1'));
    await user.selectOptions(kindBox('Workflow 1'), 'program');
    const programs = screen.getByRole('combobox', { name: 'Program for Workflow 1' });
    await waitFor(() => expect(programs).toBeEnabled());
    expect(
      within(programs)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['notepad.exe', 'winword.exe']);
    await user.selectOptions(programs, 'winword.exe');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(h.inputsOf('workflows:setTrigger')).toEqual([
      { id: 'wf-000001', program: 'winword.exe' },
    ]);
    expect(await screen.findByText('The trigger was saved.')).toBeVisible();

    h.emit('workflows:changed', one({ trigger: WORD }));
    await user.click(await screen.findByText('Change trigger…'));
    expect(kindBox('Workflow 1')).toHaveValue('program');
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    expect(h.inputsOf('workflows:setTrigger').at(-1)).toEqual({ id: 'wf-000001', program: null });
    expect(await screen.findByText('The trigger was taken away.')).toBeVisible();
    h.stop();
  });

  it('shows the saved program when its trigger is changed, also while it has no window, and saves it unchanged (c-cor 175930 F10)', async () => {
    const user = userEvent.setup();
    const saved = {
      kind: 'program' as const,
      words: 'when zed.exe opens a window',
      program: 'zed.exe',
    };
    const h = await mount({
      main: one({ trigger: saved }),
      handlers: answering(() => ({ ok: true })),
    });
    await screen.findByText('Workflow 1');
    await user.click(triggerButton('Workflow 1'));
    const programs = await screen.findByRole('combobox', { name: 'Program for Workflow 1' });
    await waitFor(() => expect(programs).toHaveValue('zed.exe'));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(h.inputsOf('workflows:setTrigger')).toEqual([{ id: 'wf-000001', program: 'zed.exe' }]);
    h.stop();
  });

  it('says why a trigger was not saved and keeps the form, which Escape closes', async () => {
    const user = userEvent.setup();
    const h = await mount({
      main: one(),
      handlers: answering(() => ({ ok: false, reason: 'too-many' })),
    });
    await screen.findByText('Workflow 1');
    await user.click(triggerButton('Workflow 1'));
    await user.selectOptions(kindBox('Workflow 1'), 'program');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(TRIGGER_REFUSAL_WORDS['too-many'] ?? '')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('combobox')).toBeNull();
    await waitFor(() => expect(triggerButton('Workflow 1')).toHaveFocus());
    h.stop();
  });

  it('asks for a program to be opened first when none has a window', async () => {
    const user = userEvent.setup();
    const h = await mount({ main: one(), handlers: { 'workflows:programs': () => [] } });
    await screen.findByText('Workflow 1');
    await user.click(triggerButton('Workflow 1'));
    await user.selectOptions(kindBox('Workflow 1'), 'program');
    expect(await screen.findByText('Open the program first, then choose it here.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    h.stop();
  });
});
