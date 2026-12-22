import { describe, expect, it, vi } from 'vitest';
import type { TaskView } from '@shared/hive/task';
import type {
  ClearHistoryOutcome,
  HistoryState,
  HistoryView,
  RunRecord,
} from '@shared/hive/workflowHistory';
import { HISTORY_PAGE_RUNS, type WorkflowSaveTaskRefusal } from '@shared/hive/workflowPage';
import type { SaveOutcome, StartFreshOutcome } from '@shared/hive/workflowStore';
import { workflowsInvokeSchemas } from '@shared/ipc/areas/workflows.contract';
import { commandToolbox } from '@main/hive/tools/toolbox';
import type { WorkflowStartResult } from '@main/hive/queen/manager';
import { WorkflowApprovals, type ApprovedRun } from '@main/hive/workflows/approvals';
import type { TaskRecord } from '@main/hive/workflows/collect';
import { toolboxDescriber } from '@main/hive/workflows/describe';
import type { ConfirmPage } from '@main/workflows/confirmation';
import { Confirmer, type ConfirmOwner, type ConfirmPort } from '@main/workflows/confirmer';
import { WorkflowFile } from '@main/workflows/file';
import { WorkflowService } from '@main/workflows/service';
import type { WorkflowStore } from '@main/workflows/store';
import { createFakeLogger, loggedText } from '../commands/helpers';
import { runIdOf, runOf } from './historySupport';
import {
  errno,
  FakeWorkflowFiles,
  flush,
  idOf,
  NOW,
  PageStore,
  sha256,
  workflowOf,
} from './support';

// Phase 6, P6-F: the service that runs a workflow and keeps a task as one, on the user's yes in a native window, and follows the mode.

const toolbox = commandToolbox();
const describeStep = toolboxDescriber({ toolbox, now: () => new Date(NOW) });

interface Opened {
  page: ConfirmPage;
  owner: ConfirmOwner;
  signal: AbortSignal;
}

/** A native window that stays open until the test presses a button or the signal closes it, as a real one does. */
function fakeWindows() {
  const opened: Opened[] = [];
  const presses: Array<(pressed: boolean) => void> = [];
  const port: ConfirmPort = {
    ask: (page, owner, signal) =>
      new Promise<boolean>((resolve) => {
        opened.push({ page, owner, signal });
        presses.push(resolve);
        signal.addEventListener('abort', () => resolve(false), { once: true });
      }),
  };
  const press = (index: number, pressed: boolean): void => {
    const resolve = presses[index];
    if (resolve === undefined) throw new Error(`no window ${index}`);
    resolve(pressed);
  };
  return { port, opened, press };
}

const taskView = (id: string): TaskView => ({
  id,
  instruction: 'x',
  state: 'running',
  steps: [],
  startedAt: NOW,
});

/** The history of the runs as the service sees it: what it holds and the state of its file, and what a clear or a start again comes to (it does what it says, or what the test makes it say). */
function fakeHistory(mode: { enabled: boolean; isPrivate: boolean }) {
  const held = {
    state: 'ready' as HistoryState,
    enabled: true,
    dropped: 0,
    runs: [] as RunRecord[],
    clears: 0,
    freshes: 0,
    clearsTo: 'cleared' as ClearHistoryOutcome['outcome'],
    freshensTo: 'started' as StartFreshOutcome['outcome'],
    breaks: null as Error | null,
  };
  const port = {
    view: (): HistoryView => ({
      state: held.state,
      enabled: held.enabled,
      private: mode.isPrivate,
      dropped: held.dropped,
      runs: held.state === 'ready' ? [...held.runs] : [],
    }),
    clear: (): Promise<ClearHistoryOutcome> => {
      held.clears += 1;
      if (held.breaks !== null) return Promise.reject(held.breaks);
      if (held.clearsTo === 'cleared') held.runs = [];
      return Promise.resolve({ outcome: held.clearsTo });
    },
    startFresh: (): Promise<StartFreshOutcome> => {
      held.freshes += 1;
      if (held.breaks !== null) return Promise.reject(held.breaks);
      if (held.freshensTo === 'started') Object.assign(held, { state: 'ready', runs: [] });
      return Promise.resolve({ outcome: held.freshensTo });
    },
  };
  return Object.assign(held, { port });
}

function world(start: { enabled?: boolean; isPrivate?: boolean } = {}) {
  const mode = { enabled: start.enabled ?? true, isPrivate: start.isPrivate ?? false };
  const files = new FakeWorkflowFiles();
  const file = new WorkflowFile({ files, sha256, pause: () => undefined });
  let ids = 0;
  const realStore = new PageStore({
    file,
    sha256,
    newId: () => idOf((ids += 1)),
    now: () => NOW,
    enabled: () => mode.enabled,
    isPrivate: () => mode.isPrivate,
  });
  const modeChanged = vi.fn(() => realStore.modeChanged());
  const saving: { override: (() => Promise<SaveOutcome>) | null } = { override: null };
  const store = {
    view: () => realStore.view(),
    get: (id: string) => realStore.get(id),
    get generation() {
      return realStore.generation;
    },
    save: (workflow: Parameters<WorkflowStore['save']>[0]) =>
      saving.override === null ? realStore.save(workflow) : saving.override(),
    delete: (id: string, revision: number) => realStore.delete(id, revision),
    clear: (revision: number) => realStore.clear(revision),
    repair: (revision: number) => realStore.repair(revision),
    startFresh: (revision: number) => realStore.startFresh(revision),
    modeChanged,
  };
  let tokens = 0;
  const approvals = new WorkflowApprovals({
    now: () => NOW,
    newToken: () => `token-${(tokens += 1)}-${'x'.repeat(40)}`,
    isPrivate: () => mode.isPrivate,
  });
  const withdraw = vi.spyOn(approvals, 'withdraw');
  const records = new Map<string, TaskRecord>();
  const running: { view: TaskView | null } = { view: null };
  const started: ApprovedRun[] = [];
  const startResult: { next: WorkflowStartResult | null } = { next: null };
  const manager = {
    startWorkflow: vi.fn((approved: ApprovedRun): WorkflowStartResult => {
      started.push(approved);
      return startResult.next ?? { ok: true, view: taskView('task-1') };
    }),
    recordOf: vi.fn((id: string) => records.get(id) ?? null),
    cancelWorkflow: vi.fn(() => true),
    captureChanged: vi.fn(),
    current: vi.fn(() => running.view),
  };
  const windows = fakeWindows();
  const confirmer = new Confirmer(windows.port);
  const logger = createFakeLogger();
  const history = fakeHistory(mode);
  const service = new WorkflowService({
    store,
    history: history.port,
    approvals,
    manager,
    describe: describeStep,
    schemaOf: (tool) => toolbox.get(tool)?.args,
    confirmer,
    enabled: () => mode.enabled,
    isPrivate: () => mode.isPrivate,
    logger,
  });
  const keep = async (n: number, change?: Parameters<typeof workflowOf>[1]): Promise<string> => {
    const outcome = await realStore.save(workflowOf(n, change));
    if (outcome.outcome !== 'saved') throw new Error(`not saved: ${outcome.outcome}`);
    return outcome.id;
  };
  return {
    service,
    store: realStore,
    history,
    files,
    mode,
    manager,
    started,
    startResult,
    running,
    records,
    windows,
    confirmer,
    approvals,
    withdraw,
    modeChanged,
    saving,
    logger,
    keep,
  };
}

const DONE = (tool: string, args: unknown) => ({
  tool,
  arguments: JSON.stringify(args),
  status: 'done' as const,
});

const taskRecord = (over: Partial<TaskRecord> = {}): TaskRecord => ({
  instruction: 'open notepad',
  memoriesGiven: false,
  words: [],
  calls: [DONE('open_app', { name: 'notepad' })],
  ...over,
});

describe('running a workflow', () => {
  it('shows the review in a native window over the window that asked, and starts the run on a yes, with the id, the digest and the values that were confirmed', async () => {
    const w = world();
    const id = await w.keep(1);
    const run = w.service.run(id, {}, 'settings');
    await flush();
    expect(w.windows.opened).toHaveLength(1);
    expect(w.windows.opened[0]?.owner).toBe('settings');
    expect(w.windows.opened[0]?.page).toMatchObject({
      message: 'Run this workflow?',
      ok: 'Run workflow',
    });
    expect(w.windows.opened[0]?.page.detail).toContain('| Workflow 1');
    expect(w.windows.opened[0]?.page.detail).toContain('| Open app-1');
    expect(w.manager.startWorkflow).not.toHaveBeenCalled();
    w.windows.press(0, true);
    await expect(run).resolves.toEqual({ ok: true, taskId: 'task-1' });
    expect(w.started).toHaveLength(1);
    expect(w.started[0]).toMatchObject({
      workflowId: id,
      digest: w.store.get(id)?.digest,
      values: {},
      semantics: 1,
    });
    expect(w.started[0]?.workflow).toBe(w.store.get(id)?.workflow);
    expect(w.confirmer.busy).toBe(false);
  });

  it('puts the values of the parameters in the review that is shown and in the run, and uses the default of a parameter that was not given', async () => {
    const w = world();
    const id = await w.keep(2, (draft) => {
      draft['params'] = [
        { name: 'who', label: 'Whom', type: 'text' },
        { name: 'times', label: 'How many', type: 'number', default: 3 },
      ];
      draft['steps'] = [
        {
          id: 's1',
          tool: 'add_note',
          args: { text: { param: 'who' } },
          intent: '',
          maxRisk: 'low',
          derived: [],
        },
        {
          id: 's2',
          tool: 'set_volume',
          args: { action: 'set', percent: { param: 'times' } },
          intent: '',
          maxRisk: 'low',
          derived: [],
        },
      ];
    });
    const given = { who: 'Maya' };
    const run = w.service.run(id, given, 'settings');
    await flush();
    expect(w.windows.opened[0]?.page.detail).toContain('| Maya');
    expect(w.windows.opened[0]?.page.detail).toContain('percent: 3');
    w.windows.press(0, true);
    await run;
    expect(w.started[0]?.values).toEqual({ who: 'Maya', times: 3 });
    expect(w.started[0]?.values).not.toBe(given);
  });

  it('does not start anything when the user does not go on, and is free for the next question', async () => {
    const w = world();
    const id = await w.keep(1);
    const run = w.service.run(id, {}, 'settings');
    await flush();
    w.windows.press(0, false);
    await expect(run).resolves.toEqual({ ok: false, reason: 'declined' });
    expect(w.manager.startWorkflow).not.toHaveBeenCalled();
    const again = w.service.run(id, {}, 'settings');
    await flush();
    expect(w.windows.opened).toHaveLength(2);
    w.windows.press(1, true);
    await expect(again).resolves.toMatchObject({ ok: true });
  });

  it.each([
    ['the switch is off', { enabled: false }, 'off'],
    ['a private session is on', { isPrivate: true }, 'private'],
  ] as const)('shows no window and runs nothing when %s', async (_what, mode, reason) => {
    const w = world();
    const id = await w.keep(1);
    Object.assign(w.mode, mode);
    await expect(w.service.run(id, {}, 'settings')).resolves.toEqual({ ok: false, reason });
    expect(w.windows.opened).toHaveLength(0);
  });

  it('shows no window while a task runs, and shows none for a second question while a window is open', async () => {
    const w = world();
    const id = await w.keep(1);
    w.running.view = taskView('task-9');
    await expect(w.service.run(id, {}, 'settings')).resolves.toEqual({ ok: false, reason: 'busy' });
    w.running.view = null;
    const first = w.service.run(id, {}, 'settings');
    await flush();
    await expect(w.service.run(id, {}, 'assistant')).resolves.toEqual({
      ok: false,
      reason: 'busy',
    });
    expect(w.windows.opened).toHaveLength(1);
    w.windows.press(0, false);
    await first;
  });

  it.each([
    ['an id that no workflow has', 'wf-999999'],
    ['an id that is not one', '../../etc/passwd'],
    ['an id with a hidden character in it', 'wf-000001\u200b'],
    ['an id that is not a text', 42],
  ])('answers missing, with no window, for %s', async (_what, id) => {
    const w = world();
    await w.keep(1);
    await expect(w.service.run(id as string, {}, 'settings')).resolves.toEqual({
      ok: false,
      reason: 'missing',
    });
    expect(w.windows.opened).toHaveLength(0);
  });

  it.each([
    ['a name that the workflow does not have', { nope: 'x' }],
    ['a value of the wrong type', { who: 5 }],
    ['no value for a parameter that has no default', {}],
  ])('answers values, with no window and none of what was sent, for %s', async (_what, given) => {
    const w = world();
    const id = await w.keep(3, (draft) => {
      draft['params'] = [{ name: 'who', label: 'Whom', type: 'text' }];
      draft['steps'] = [
        {
          id: 's1',
          tool: 'add_note',
          args: { text: { param: 'who' } },
          intent: '',
          maxRisk: 'low',
          derived: [],
        },
      ];
    });
    const answer = await w.service.run(id, given, 'settings');
    expect(answer).toEqual({ ok: false, reason: 'values' });
    expect(w.windows.opened).toHaveLength(0);
  });

  it('answers not-runnable, with no window, for a workflow with a step that is not allowed in a workflow', async () => {
    const w = world();
    const id = await w.keep(4, (draft) => {
      draft['steps'] = [
        {
          id: 's1',
          tool: 'close_app',
          args: { name: 'x' },
          intent: '',
          maxRisk: 'low',
          derived: [],
        },
      ];
    });
    await expect(w.service.run(id, {}, 'settings')).resolves.toEqual({
      ok: false,
      reason: 'not-runnable',
    });
    expect(w.windows.opened).toHaveLength(0);
  });

  it('answers too-long, with no window, for a workflow that would take more windows than are shown, and shows a long one in several', async () => {
    const w = world();
    const note = (n: number) => ({
      id: `s${n}`,
      tool: 'add_note',
      args: { text: `${'word '.repeat(196)}${n}` },
      intent: '',
      maxRisk: 'low',
      derived: [],
    });
    const long = await w.keep(5, (draft) => {
      draft['steps'] = Array.from({ length: 12 }, (_, index) => note(index + 1));
    });
    await expect(w.service.run(long, {}, 'settings')).resolves.toEqual({
      ok: false,
      reason: 'too-long',
    });
    expect(w.windows.opened).toHaveLength(0);
    const several = await w.keep(6, (draft) => {
      draft['steps'] = [note(1), note(2)];
    });
    const run = w.service.run(several, {}, 'settings');
    await flush();
    let index = 0;
    while (w.windows.opened[index]?.page.ok === 'Next') {
      w.windows.press(index, true);
      index += 1;
      await flush();
    }
    expect(index).toBeGreaterThan(0);
    expect(w.windows.opened[index]?.page.ok).toBe('Run workflow');
    expect(w.manager.startWorkflow).not.toHaveBeenCalled();
    w.windows.press(index, true);
    await expect(run).resolves.toMatchObject({ ok: true });
  });

  it('does not run what was shown when the workflow was deleted while the window was open', async () => {
    const w = world();
    const id = await w.keep(1);
    const run = w.service.run(id, {}, 'settings');
    await flush();
    await w.store.delete(id);
    expect(w.windows.opened[0]?.signal.aborted).toBe(false);
    w.windows.press(0, true);
    await expect(run).resolves.toEqual({ ok: false, reason: 'changed' });
    expect(w.manager.startWorkflow).not.toHaveBeenCalled();
  });

  it('does not run what was shown when the workflows were cleared, and another one was kept in its place, while the window was open', async () => {
    const w = world();
    const id = await w.keep(1);
    const run = w.service.run(id, {}, 'settings');
    await flush();
    await w.store.clear();
    await w.keep(1);
    w.windows.press(0, true);
    await expect(run).resolves.toEqual({ ok: false, reason: 'changed' });
    expect(w.manager.startWorkflow).not.toHaveBeenCalled();
  });

  it('does not run what was shown when the workflow under the id is another one after the window', async () => {
    const w = world();
    const id = await w.keep(1);
    const other = await w.keep(2);
    const otherRecord = w.store.get(other);
    const original = w.store.get.bind(w.store);
    const run = w.service.run(id, {}, 'settings');
    await flush();
    vi.spyOn(w.store, 'get').mockImplementation((asked) =>
      asked === id ? otherRecord : original(asked),
    );
    w.windows.press(0, true);
    await expect(run).resolves.toEqual({ ok: false, reason: 'changed' });
    expect(w.manager.startWorkflow).not.toHaveBeenCalled();
  });

  it('starts nothing when the window answers busy, and nothing when no approval can be made', async () => {
    const w = world();
    const id = await w.keep(1);
    const ask = vi.spyOn(w.confirmer, 'ask').mockResolvedValue('busy');
    await expect(w.service.run(id, {}, 'settings')).resolves.toEqual({ ok: false, reason: 'busy' });
    expect(w.manager.startWorkflow).not.toHaveBeenCalled();
    ask.mockResolvedValue('yes');
    vi.spyOn(w.approvals, 'issue').mockReturnValue(null);
    await expect(w.service.run(id, {}, 'settings')).resolves.toEqual({
      ok: false,
      reason: 'changed',
    });
    expect(w.manager.startWorkflow).not.toHaveBeenCalled();
  });

  it.each([
    ['the switch is turned off', { enabled: false }],
    ['a private session begins', { isPrivate: true }],
  ] as const)(
    'closes the window and runs nothing when %s while it is open',
    async (_what, change) => {
      const w = world();
      const id = await w.keep(1);
      const run = w.service.run(id, {}, 'settings');
      await flush();
      Object.assign(w.mode, change);
      w.service.modeChanged();
      expect(w.windows.opened[0]?.signal.aborted).toBe(true);
      await expect(run).resolves.toEqual({ ok: false, reason: 'changed' });
      expect(w.manager.startWorkflow).not.toHaveBeenCalled();
    },
  );

  it('does not run what was shown when a private session began and ended while the window was open, whatever the user pressed', async () => {
    const w = world();
    const id = await w.keep(1);
    const run = w.service.run(id, {}, 'settings');
    await flush();
    w.mode.isPrivate = true;
    w.store.view();
    w.mode.isPrivate = false;
    w.store.view();
    w.windows.press(0, true);
    await expect(run).resolves.toEqual({ ok: false, reason: 'changed' });
    expect(w.manager.startWorkflow).not.toHaveBeenCalled();
  });

  it('runs nothing when a stop comes while the window is open, and when it comes right after the yes', async () => {
    const w = world();
    const id = await w.keep(1);
    expect(w.service.stopped()).toBe(0);
    const first = w.service.run(id, {}, 'settings');
    await flush();
    expect(w.service.stopped()).toBe(1);
    expect(w.windows.opened[0]?.signal.aborted).toBe(true);
    await expect(first).resolves.toEqual({ ok: false, reason: 'declined' });
    const second = w.service.run(id, {}, 'settings');
    await flush();
    w.windows.press(1, true);
    w.service.stopped();
    await expect(second).resolves.toEqual({ ok: false, reason: 'declined' });
    expect(w.manager.startWorkflow).not.toHaveBeenCalled();
    expect(w.withdraw).toHaveBeenCalledTimes(3);
  });

  it('says busy when a task began while the window was open, and the manager refused the run', async () => {
    const w = world();
    const id = await w.keep(1);
    const run = w.service.run(id, {}, 'settings');
    await flush();
    w.startResult.next = { ok: false, reason: 'busy', message: 'busy' };
    w.windows.press(0, true);
    await expect(run).resolves.toEqual({ ok: false, reason: 'busy' });
  });

  it('never throws, answers unavailable, and logs by the kind of failure, never by its words', async () => {
    const w = world();
    const id = await w.keep(1);
    vi.spyOn(w.store, 'get').mockImplementation(() => {
      throw new Error('disk gone: C:\\Users\\Priya\\workflows.json');
    });
    await expect(w.service.run(id, {}, 'settings')).resolves.toEqual({
      ok: false,
      reason: 'unavailable',
    });
    expect(loggedText(w.logger)).toContain('could not be run');
    expect(loggedText(w.logger)).not.toContain('Priya');
  });
});

describe('what the page is told of the workflows', () => {
  it('is the summary of each workflow and what its parameters ask for, never a step, and whether a window is open', async () => {
    const w = world();
    const id = await w.keep(2, (draft) => {
      draft['params'] = [{ name: 'who', label: 'Whom', type: 'text', default: 'Maya' }];
      draft['steps'] = [
        {
          id: 's1',
          tool: 'add_note',
          args: { text: { param: 'who' } },
          intent: 'SECRET-INTENT',
          maxRisk: 'low',
          derived: [],
        },
      ];
    });
    const view = w.service.view();
    expect(view).toMatchObject({
      state: 'ready',
      enabled: true,
      private: false,
      confirming: false,
      workflows: [
        {
          id,
          name: 'Workflow 2',
          stepCount: 1,
          paramCount: 1,
          params: [{ name: 'who', label: 'Whom', type: 'text', default: 'Maya' }],
        },
      ],
    });
    const text = JSON.stringify(view);
    expect(text).not.toContain('SECRET-INTENT');
    expect(text).not.toContain('add_note');
    const run = w.service.run(id, {}, 'settings');
    await flush();
    expect(w.service.view().confirming).toBe(true);
    w.windows.press(0, false);
    await run;
    expect(w.service.view().confirming).toBe(false);
  });
});

describe('what the page is told of the history of the runs', () => {
  /** Run `n` of the history, of the workflow with this id: the results of its steps (the id of a step is its place) and how it ended. */
  const ran = (
    n: number,
    workflowId: string,
    results: readonly string[] = ['done', 'done'],
    ending = 'done',
  ): RunRecord =>
    runOf(n, (draft) => {
      draft['workflowId'] = workflowId;
      draft['ending'] = ending;
      draft['steps'] = results.map((result, at) => ({
        stepId: `s${at + 1}`,
        result,
        durationMs: result === 'not-reached' ? 0 : 10,
      }));
    });

  it('lists the runs newest first, each with the name that its workflow has now (none for one that is not in the list), how it ended, how many steps went well and how long it took', async () => {
    const w = world();
    const id = await w.keep(1);
    w.history.runs = [
      ran(3, idOf(9)),
      ran(2, id, ['done', 'failed'], 'failed'),
      ran(1, id, ['done', 'done', 'done']),
    ];
    const page = w.service.view().history;
    expect(page).toMatchObject({ state: 'ready', enabled: true, dropped: 0, total: 3 });
    expect(page.runs).toEqual([
      {
        id: runIdOf(3),
        name: null,
        startedAt: NOW + 3000,
        durationMs: 1003,
        ending: 'done',
        stepsDone: 2,
        stepCount: 2,
      },
      {
        id: runIdOf(2),
        name: 'Workflow 1',
        startedAt: NOW + 2000,
        durationMs: 1002,
        ending: 'failed',
        stepsDone: 1,
        stepCount: 2,
      },
      {
        id: runIdOf(1),
        name: 'Workflow 1',
        startedAt: NOW + 1000,
        durationMs: 1001,
        ending: 'done',
        stepsDone: 3,
        stepCount: 3,
      },
    ]);
  });

  it('is told of no digest, no id of a step and no id of a workflow: numbers, words of closed lists, and the names that the workflows have', async () => {
    const w = world();
    const id = await w.keep(1);
    w.history.runs = [ran(2, idOf(9), ['failed']), ran(1, id, ['failed', 'refused'])];
    const text = JSON.stringify(w.service.view().history);
    expect(text).not.toContain('a1a1');
    expect(text).not.toContain('"s1"');
    expect(text).not.toContain(idOf(9));
    expect(text).not.toContain(`"workflowId"`);
  });

  it('is told of the newest 50 runs, and of how many are kept in all', () => {
    const w = world();
    w.history.runs = Array.from({ length: 60 }, (_unused, at) => runOf(60 - at));
    const page = w.service.view().history;
    expect(HISTORY_PAGE_RUNS).toBe(50);
    expect(page.total).toBe(60);
    expect(page.runs).toHaveLength(50);
    expect(page.runs[0]?.id).toBe(runIdOf(60));
    expect(page.runs[49]?.id).toBe(runIdOf(11));
  });

  it('is told of the state of the file, how many records were left out, and the switch, and of no run when the file cannot be read', () => {
    const w = world();
    w.history.runs = [runOf(1)];
    w.history.dropped = 4;
    w.history.enabled = false;
    expect(w.service.view().history).toMatchObject({
      state: 'ready',
      enabled: false,
      dropped: 4,
      total: 1,
    });
    for (const state of ['locked', 'damaged', 'unavailable'] as const) {
      w.history.state = state;
      expect(w.service.view().history).toMatchObject({ state, total: 0, runs: [], trouble: [] });
    }
  });

  describe('the step that did not work most often', () => {
    it('is, for each workflow, the step that was refused, denied or failed in the most runs, by its place in the workflow, with how many runs the workflow has', async () => {
      const w = world();
      const id = await w.keep(1);
      w.history.runs = [
        ran(5, id, ['done', 'failed', 'done']),
        ran(4, id, ['done', 'refused', 'done']),
        ran(3, id, ['denied', 'done', 'done']),
        ran(2, id, ['done', 'done', 'done']),
        ran(1, id, ['done', 'declined', 'not-reached'], 'declined'),
      ];
      expect(w.service.view().history.trouble).toEqual([
        { id, name: 'Workflow 1', step: 2, notWorking: 2, runs: 5 },
      ]);
    });

    it.each(['failed', 'refused', 'denied'] as const)(
      'counts a step that was %s as one that did not work',
      async (result) => {
        const w = world();
        const id = await w.keep(1);
        w.history.runs = [ran(2, id, ['done', result]), ran(1, id, ['done', result])];
        expect(w.service.view().history.trouble).toEqual([
          { id, name: 'Workflow 1', step: 2, notWorking: 2, runs: 2 },
        ]);
      },
    );

    it('does not count a step that the user said no to or stopped, or one that was not reached, and says nothing for a workflow with no step that did not work', async () => {
      const w = world();
      const id = await w.keep(1);
      w.history.runs = [
        ran(3, id, ['declined', 'not-reached'], 'declined'),
        ran(2, id, ['done', 'stopped'], 'stopped'),
        ran(1, id, ['stopped', 'not-reached'], 'stopped'),
      ];
      expect(w.service.view().history.trouble).toEqual([]);
    });

    it('is the first of the steps that did not work equally often', async () => {
      const w = world();
      const id = await w.keep(1);
      w.history.runs = [ran(2, id, ['done', 'failed']), ran(1, id, ['failed', 'done'])];
      expect(w.service.view().history.trouble).toEqual([
        { id, name: 'Workflow 1', step: 1, notWorking: 1, runs: 2 },
      ]);
    });

    it('puts the workflow with the step that did not work in the most runs first, and leaves out a workflow that is not in the list', async () => {
      const w = world();
      const first = await w.keep(1);
      const second = await w.keep(2);
      w.history.runs = [
        ran(6, idOf(9), ['failed']),
        ran(5, idOf(9), ['failed']),
        ran(4, idOf(9), ['failed']),
        ran(3, second, ['failed']),
        ran(2, second, ['failed']),
        ran(1, first, ['failed']),
      ];
      expect(w.service.view().history.trouble).toEqual([
        { id: second, name: 'Workflow 2', step: 1, notWorking: 2, runs: 2 },
        { id: first, name: 'Workflow 1', step: 1, notWorking: 1, runs: 1 },
      ]);
    });
  });

  describe('the stamp', () => {
    const stampOf = (w: ReturnType<typeof world>): string => w.service.view().history.stamp;

    it('is the same for the same history, and another when a run is recorded, the history is cleared, records were left out or the file is not what it was', () => {
      const w = world();
      w.history.runs = [runOf(1)];
      const before = stampOf(w);
      expect(stampOf(w)).toBe(before);
      w.history.runs = [runOf(2), runOf(1)];
      const recorded = stampOf(w);
      expect(recorded).not.toBe(before);
      w.history.runs = [];
      const cleared = stampOf(w);
      expect(new Set([before, recorded, cleared]).size).toBe(3);
      w.history.dropped = 1;
      expect(stampOf(w)).not.toBe(cleared);
      w.history.dropped = 0;
      w.history.state = 'damaged';
      expect(stampOf(w)).not.toBe(cleared);
    });

    it('is another when the oldest run went out and a new one came in, though the history holds as many runs as it did, and when the newest run is the same and the history holds fewer', () => {
      const w = world();
      w.history.runs = [runOf(3), runOf(2), runOf(1)];
      const before = stampOf(w);
      w.history.runs = [runOf(4), runOf(3), runOf(2)];
      expect(stampOf(w)).not.toBe(before);
      w.history.runs = [runOf(3), runOf(2)];
      expect(stampOf(w)).not.toBe(before);
    });

    it.each(['ready', 'locked', 'damaged', 'unavailable'] as const)(
      'is one that the channels of the history take, when the file is %s',
      (state) => {
        const w = world();
        w.history.runs = Array.from({ length: 200 }, (_unused, at) =>
          runOf(200 - at, (draft) => {
            draft['id'] = `${'Z'.repeat(36)}${String(at).padStart(4, '0')}`;
          }),
        );
        w.history.dropped = 999_999_999;
        w.history.state = state;
        const stamp = stampOf(w);
        for (const channel of ['workflows:clearHistory', 'workflows:startFreshHistory'] as const) {
          expect(workflowsInvokeSchemas[channel].input.safeParse({ stamp }).success).toBe(true);
        }
      },
    );
  });
});

describe('keeping a task as a workflow', () => {
  it('shows the draft in a native window over the assistant and keeps it on a yes, and tells the page the id and nothing of the draft', async () => {
    const w = world();
    w.records.set('task-9', taskRecord());
    const save = w.service.saveTask('task-9');
    await flush();
    expect(w.windows.opened[0]?.owner).toBe('assistant');
    expect(w.windows.opened[0]?.page).toMatchObject({
      message: 'Save this workflow?',
      ok: 'Save workflow',
    });
    expect(w.windows.opened[0]?.page.detail).toContain('| open notepad');
    expect(w.windows.opened[0]?.page.detail).toContain('| Open notepad');
    expect(w.store.list()).toHaveLength(0);
    w.windows.press(0, true);
    const answer = await save;
    expect(answer).toMatchObject({ ok: true, kept: 'saved' });
    expect(Object.keys(answer).sort()).toEqual(['id', 'kept', 'ok']);
    const [kept] = w.store.list();
    expect(kept).toMatchObject({ name: 'open notepad', source: 'saved-task', stepCount: 1 });
    expect((answer as { id: string }).id).toBe(kept?.id);
  });

  it('says that the same workflow is already kept, and writes nothing again', async () => {
    const w = world();
    w.records.set('task-9', taskRecord());
    const first = w.service.saveTask('task-9');
    await flush();
    w.windows.press(0, true);
    await first;
    const second = w.service.saveTask('task-9');
    await flush();
    w.windows.press(1, true);
    await expect(second).resolves.toMatchObject({ ok: true, kept: 'unchanged' });
    expect(w.store.list()).toHaveLength(1);
  });

  it('says in the window how many steps of the task are left out, and why: a step that failed did not finish, and a step that a workflow cannot hold cannot be in one', async () => {
    const w = world();
    w.records.set(
      'task-9',
      taskRecord({
        calls: [
          DONE('open_app', { name: 'notepad' }),
          { tool: 'open_app', arguments: '{"name":"x"}', status: 'failed' },
          DONE('close_app', { name: 'notepad' }),
        ],
      }),
    );
    const save = w.service.saveTask('task-9');
    await flush();
    const told = w.windows.opened[0]?.page.detail ?? '';
    expect(told).toContain('1 step of the task did not finish, and was left out.');
    expect(told).toContain('1 step of the task cannot be in a workflow, and was left out.');
    w.windows.press(0, false);
    await save;
  });

  // c-cor 150024 F2 [P1]
  it('does not say that a step that merely failed cannot be in a workflow', async () => {
    const w = world();
    w.records.set(
      'task-9',
      taskRecord({
        calls: [
          DONE('open_app', { name: 'notepad' }),
          { tool: 'open_app', arguments: '{"name":"x"}', status: 'failed' },
        ],
      }),
    );
    const save = w.service.saveTask('task-9');
    await flush();
    const told = w.windows.opened[0]?.page.detail ?? '';
    expect(told).toContain('1 step of the task did not finish, and was left out.');
    expect(told).not.toContain('cannot be in a workflow');
    w.windows.press(0, false);
    await save;
  });

  it('keeps nothing when the window answers busy', async () => {
    const w = world();
    w.records.set('task-9', taskRecord());
    vi.spyOn(w.confirmer, 'ask').mockResolvedValue('busy');
    await expect(w.service.saveTask('task-9')).resolves.toEqual({ ok: false, reason: 'busy' });
    expect(w.store.list()).toHaveLength(0);
  });

  it('keeps nothing when the user does not go on', async () => {
    const w = world();
    w.records.set('task-9', taskRecord());
    const save = w.service.saveTask('task-9');
    await flush();
    w.windows.press(0, false);
    await expect(save).resolves.toEqual({ ok: false, reason: 'declined' });
    expect(w.store.list()).toHaveLength(0);
  });

  it.each([
    ['the switch is off', { enabled: false }, 'off'],
    ['a private session is on', { isPrivate: true }, 'private'],
  ] as const)('shows no window and keeps nothing when %s', async (_what, mode, reason) => {
    const w = world();
    w.records.set('task-9', taskRecord());
    Object.assign(w.mode, mode);
    await expect(w.service.saveTask('task-9')).resolves.toEqual({ ok: false, reason });
    expect(w.windows.opened).toHaveLength(0);
  });

  it('shows no window for a task that is not there, for one with nothing that can be in a workflow, and while a window is open', async () => {
    const w = world();
    await expect(w.service.saveTask('task-404')).resolves.toEqual({
      ok: false,
      reason: 'no-task',
    });
    w.records.set(
      'task-8',
      taskRecord({ calls: [{ tool: 'open_app', arguments: '{"name":"x"}', status: 'failed' }] }),
    );
    await expect(w.service.saveTask('task-8')).resolves.toEqual({
      ok: false,
      reason: 'nothing',
    });
    expect(w.windows.opened).toHaveLength(0);
    w.records.set('task-9', taskRecord());
    const first = w.service.saveTask('task-9');
    await flush();
    w.manager.recordOf.mockClear();
    await expect(w.service.saveTask('task-9')).resolves.toEqual({ ok: false, reason: 'busy' });
    // Busy is the answer before any work is done for the task.
    expect(w.manager.recordOf).not.toHaveBeenCalled();
    w.windows.press(0, false);
    await first;
  });

  it('keeps nothing when the record of the task was let go of while the window was open (the switch or a private session changed)', async () => {
    const w = world();
    w.records.set('task-9', taskRecord());
    const save = w.service.saveTask('task-9');
    await flush();
    w.records.delete('task-9');
    w.windows.press(0, true);
    await expect(save).resolves.toEqual({ ok: false, reason: 'changed' });
    expect(w.store.list()).toHaveLength(0);
  });

  it.each([
    ['the switch is turned off', { enabled: false }],
    ['a private session begins', { isPrivate: true }],
  ] as const)(
    'closes the window and keeps nothing when %s while it is open',
    async (_what, change) => {
      const w = world();
      w.records.set('task-9', taskRecord());
      const save = w.service.saveTask('task-9');
      await flush();
      Object.assign(w.mode, change);
      w.service.modeChanged();
      expect(w.windows.opened[0]?.signal.aborted).toBe(true);
      await expect(save).resolves.toEqual({ ok: false, reason: 'changed' });
      expect(w.store.list()).toHaveLength(0);
    },
  );

  it.each([
    ['private', 'private'],
    ['full', 'full'],
    ['needs-repair', 'needs-repair'],
    ['unreadable', 'unreadable'],
    ['failed', 'failed'],
    ['unknown', 'unknown'],
    ['invalid', 'unavailable'],
  ] as const)(
    'says %s, as %s, when the store says that it did not keep it',
    async (outcome, reason) => {
      const w = world();
      w.records.set('task-9', taskRecord());
      w.saving.override = () => Promise.resolve({ outcome } as SaveOutcome);
      const save = w.service.saveTask('task-9');
      await flush();
      w.windows.press(0, true);
      const expected: WorkflowSaveTaskRefusal = reason;
      await expect(save).resolves.toEqual({ ok: false, reason: expected });
    },
  );

  it('never throws, answers unavailable, and logs by the kind of failure, never by its words', async () => {
    const w = world();
    w.records.set('task-9', taskRecord());
    w.manager.recordOf.mockImplementation(() => {
      throw new Error('boom: C:\\Users\\Priya\\notes.txt');
    });
    await expect(w.service.saveTask('task-9')).resolves.toEqual({
      ok: false,
      reason: 'unavailable',
    });
    expect(loggedText(w.logger)).toContain('could not be kept as a workflow');
    expect(loggedText(w.logger)).not.toContain('Priya');
  });
});

describe('the mode of the workflows', () => {
  it('closes the window that is open, takes back what waits for a click, and tells the manager and the store, whatever changed', async () => {
    const w = world();
    const id = await w.keep(1);
    const run = w.service.run(id, {}, 'settings');
    await flush();
    w.service.modeChanged();
    expect(w.windows.opened[0]?.signal.aborted).toBe(true);
    await run;
    expect(w.withdraw).toHaveBeenCalledTimes(1);
    expect(w.manager.captureChanged).toHaveBeenCalledTimes(1);
    expect(w.modeChanged).toHaveBeenCalledTimes(1);
  });

  it('ends the run of a workflow that is under way when workflows are not allowed any more, and only then', () => {
    const w = world();
    w.service.modeChanged();
    expect(w.manager.cancelWorkflow).not.toHaveBeenCalled();
    w.mode.enabled = false;
    w.service.modeChanged();
    expect(w.manager.cancelWorkflow).toHaveBeenCalledTimes(1);
    w.mode.enabled = true;
    w.mode.isPrivate = true;
    w.service.modeChanged();
    expect(w.manager.cancelWorkflow).toHaveBeenCalledTimes(2);
  });
});

// Phase 6, P6-D: the four changes that cannot be taken back, asked for by the settings window with the revision of the list that it saw, and made only on a yes in a native window.
describe('changes that cannot be taken back', () => {
  /** What the page saw when it looked: the revision of the list. */
  const seen = (w: ReturnType<typeof world>): number => w.service.view().revision;
  const DAMAGED = 'this is not the file of the workflows';
  const ONE_RECORD_THAT_CANNOT_BE_READ = JSON.stringify({ version: 1, records: [{ id: 'nope' }] });

  describe('deleting one workflow', () => {
    it('asks in a native window over the settings window, with the name of the workflow as data, and deletes that workflow and no other on a yes', async () => {
      const w = world();
      const first = await w.keep(1);
      const second = await w.keep(2);

      const asked = w.service.delete(first, seen(w), 'settings');
      await flush();

      expect(w.windows.opened).toHaveLength(1);
      expect(w.windows.opened[0]?.owner).toBe('settings');
      expect(w.windows.opened[0]?.page).toMatchObject({
        message: 'Delete this workflow?',
        ok: 'Delete workflow',
      });
      expect(w.windows.opened[0]?.page.detail).toContain('| Workflow 1');
      expect(w.store.get(first)).not.toBeNull();
      w.windows.press(0, true);
      await expect(asked).resolves.toEqual({ ok: true });
      expect(w.store.get(first)).toBeNull();
      expect(w.store.get(second)).not.toBeNull();
      expect(w.confirmer.busy).toBe(false);
    });

    it('deletes nothing on Cancel, and says that the user declined', async () => {
      const w = world();
      const id = await w.keep(1);
      const asked = w.service.delete(id, seen(w), 'settings');
      await flush();
      w.windows.press(0, false);
      await expect(asked).resolves.toEqual({ ok: false, reason: 'declined' });
      expect(w.store.get(id)).not.toBeNull();
    });

    it('does not ask, and deletes nothing, for a list that is not the one that the page saw', async () => {
      const w = world();
      const id = await w.keep(1);
      const old = seen(w);
      await w.keep(2);

      await expect(w.service.delete(id, old, 'settings')).resolves.toEqual({
        ok: false,
        reason: 'changed',
      });
      expect(w.windows.opened).toHaveLength(0);
      expect(w.store.list()).toHaveLength(2);
    });

    it.each([idOf(99), 'not an id', '', 'x'.repeat(60)])(
      'says that there is no such workflow, and asks nothing, for %j',
      async (id) => {
        const w = world();
        await w.keep(1);
        await expect(w.service.delete(id, seen(w), 'settings')).resolves.toEqual({
          ok: false,
          reason: 'missing',
        });
        expect(w.windows.opened).toHaveLength(0);
        expect(w.store.list()).toHaveLength(1);
      },
    );

    it('deletes nothing, and asks nothing, in a private session, and says so', async () => {
      const w = world();
      const id = await w.keep(1);
      const old = seen(w);
      w.mode.isPrivate = true;
      await expect(w.service.delete(id, old, 'settings')).resolves.toEqual({
        ok: false,
        reason: 'private',
      });
      expect(w.windows.opened).toHaveLength(0);
      expect(w.store.get(id)).not.toBeNull();
    });

    it('is busy while a window of the workflows is open, shows nothing more, and the window that is open is not touched', async () => {
      const w = world();
      const id = await w.keep(1);
      const run = w.service.run(id, {}, 'settings');
      await flush();
      expect(w.windows.opened).toHaveLength(1);

      await expect(w.service.delete(id, seen(w), 'settings')).resolves.toEqual({
        ok: false,
        reason: 'busy',
      });
      expect(w.windows.opened).toHaveLength(1);
      expect(w.windows.opened[0]?.signal.aborted).toBe(false);
      w.windows.press(0, false);
      await run;
    });

    it('is made with the switch off as well: what the user kept is theirs to delete', async () => {
      const w = world();
      const id = await w.keep(1);
      w.mode.enabled = false;
      const asked = w.service.delete(id, seen(w), 'settings');
      await flush();
      w.windows.press(0, true);
      await expect(asked).resolves.toEqual({ ok: true });
      expect(w.store.get(id)).toBeNull();
    });

    it('deletes nothing when the list changed while the window was open, though the user said yes', async () => {
      const w = world();
      const id = await w.keep(1);
      const asked = w.service.delete(id, seen(w), 'settings');
      await flush();
      await w.keep(2);
      w.windows.press(0, true);
      await expect(asked).resolves.toEqual({ ok: false, reason: 'changed' });
      expect(w.store.get(id)).not.toBeNull();
      expect(w.store.list()).toHaveLength(2);
    });

    it('says that what was shown is not what is there any more, and deletes nothing, when a private session or the switch closed the window', async () => {
      const w = world();
      const id = await w.keep(1);
      const asked = w.service.delete(id, seen(w), 'settings');
      await flush();
      w.service.modeChanged();
      expect(w.windows.opened[0]?.signal.aborted).toBe(true);
      w.windows.press(0, true);
      await expect(asked).resolves.toEqual({ ok: false, reason: 'changed' });
      expect(w.store.get(id)).not.toBeNull();
    });

    it('says that the user declined, and deletes nothing, when a stop closed the window: Esc or "stop" is the user\'s own no', async () => {
      const w = world();
      const id = await w.keep(1);
      const asked = w.service.delete(id, seen(w), 'settings');
      await flush();
      expect(w.service.stopped()).toBe(1);
      w.windows.press(0, true);
      await expect(asked).resolves.toEqual({ ok: false, reason: 'declined' });
      expect(w.store.get(id)).not.toBeNull();
    });

    it('says that what was shown is not what is there any more, and deletes nothing, when another workflow was deleted while the window was open: the store is not even asked', async () => {
      const w = world();
      const id = await w.keep(1);
      const other = await w.keep(2);
      const asks = vi.spyOn(w.store, 'delete');
      const asked = w.service.delete(id, seen(w), 'settings');
      await flush();
      await w.store.delete(other);
      w.windows.press(0, true);
      await expect(asked).resolves.toEqual({ ok: false, reason: 'changed' });
      expect(w.store.get(id)).not.toBeNull();
      expect(w.store.get(other)).toBeNull();
      // The one call is the test's own, for the other workflow: the service did not ask for this one.
      expect(asks).toHaveBeenCalledTimes(1);
    });

    it('never throws, answers unavailable, and logs by the kind of failure, never by its words', async () => {
      const w = world();
      const id = await w.keep(1);
      vi.spyOn(w.store, 'delete').mockRejectedValue(new Error('boom: C:\\Users\\Priya\\notes.txt'));
      const asked = w.service.delete(id, seen(w), 'settings');
      await flush();
      w.windows.press(0, true);
      await expect(asked).resolves.toEqual({ ok: false, reason: 'unavailable' });
      expect(loggedText(w.logger)).toContain('could not be made');
      expect(loggedText(w.logger)).not.toContain('Priya');
    });

    it.each([
      ['missing', 'missing'],
      ['private', 'private'],
      ['changed', 'changed'],
      ['unreadable', 'unreadable'],
      ['needs-repair', 'needs-repair'],
      ['failed', 'failed'],
      ['unknown', 'unknown'],
    ] as const)(
      'says %s, as %s, when the store says that it did not delete it',
      async (outcome, reason) => {
        const w = world();
        const id = await w.keep(1);
        vi.spyOn(w.store, 'delete').mockResolvedValue({ outcome });
        const asked = w.service.delete(id, seen(w), 'settings');
        await flush();
        w.windows.press(0, true);
        await expect(asked).resolves.toEqual({ ok: false, reason });
      },
    );
  });

  describe('deleting all of them', () => {
    it('asks with how many there are, and deletes them all on a yes', async () => {
      const w = world();
      await w.keep(1);
      await w.keep(2);
      await w.keep(3);

      const asked = w.service.clear(seen(w), 'settings');
      await flush();

      expect(w.windows.opened[0]?.owner).toBe('settings');
      expect(w.windows.opened[0]?.page).toMatchObject({
        message: 'Delete all your workflows?',
        ok: 'Delete all',
      });
      expect(w.windows.opened[0]?.page.detail).toContain('3 workflows will be deleted');
      expect(w.store.list()).toHaveLength(3);
      w.windows.press(0, true);
      await expect(asked).resolves.toEqual({ ok: true });
      expect(w.store.list()).toHaveLength(0);
    });

    it('deletes nothing on Cancel', async () => {
      const w = world();
      await w.keep(1);
      const asked = w.service.clear(seen(w), 'settings');
      await flush();
      w.windows.press(0, false);
      await expect(asked).resolves.toEqual({ ok: false, reason: 'declined' });
      expect(w.store.list()).toHaveLength(1);
    });

    it('has nothing to delete, and asks nothing, when none is kept', async () => {
      const w = world();
      await expect(w.service.clear(seen(w), 'settings')).resolves.toEqual({
        ok: false,
        reason: 'not-needed',
      });
      expect(w.windows.opened).toHaveLength(0);
    });

    it('does not ask, and deletes nothing, for a list that is not the one that the page saw, and not in a private session', async () => {
      const w = world();
      await w.keep(1);
      const old = seen(w);
      await w.keep(2);
      await expect(w.service.clear(old, 'settings')).resolves.toEqual({
        ok: false,
        reason: 'changed',
      });
      w.mode.isPrivate = true;
      await expect(w.service.clear(seen(w), 'settings')).resolves.toEqual({
        ok: false,
        reason: 'private',
      });
      expect(w.windows.opened).toHaveLength(0);
      expect(w.store.list()).toHaveLength(2);
    });

    it('deletes nothing when a workflow was kept while the window was open: what was confirmed is not the list', async () => {
      const w = world();
      await w.keep(1);
      const asked = w.service.clear(seen(w), 'settings');
      await flush();
      await w.keep(2);
      w.windows.press(0, true);
      await expect(asked).resolves.toEqual({ ok: false, reason: 'changed' });
      expect(w.store.list()).toHaveLength(2);
    });

    it.each([
      ['private', 'private'],
      ['changed', 'changed'],
      ['unreadable', 'unreadable'],
      ['failed', 'failed'],
      ['unknown', 'unknown'],
    ] as const)(
      'says %s, as %s, when the store says that it did not delete them',
      async (outcome, reason) => {
        const w = world();
        await w.keep(1);
        vi.spyOn(w.store, 'clear').mockResolvedValue({ outcome });
        const asked = w.service.clear(seen(w), 'settings');
        await flush();
        w.windows.press(0, true);
        await expect(asked).resolves.toEqual({ ok: false, reason });
      },
    );
  });

  describe('repairing the list', () => {
    it('asks with how many records could not be read, keeps a copy of the file as it is, and writes the list without them on a yes', async () => {
      const w = world();
      w.files.seed('workflows.json', ONE_RECORD_THAT_CANNOT_BE_READ);
      expect(w.service.view()).toMatchObject({ state: 'ready', dropped: 1 });

      const asked = w.service.repair(seen(w), 'settings');
      await flush();

      expect(w.windows.opened[0]?.owner).toBe('settings');
      expect(w.windows.opened[0]?.page).toMatchObject({
        message: 'Repair the list of workflows?',
        ok: 'Repair',
      });
      expect(w.windows.opened[0]?.page.detail).toContain('1 record in the file');
      expect(w.files.copies).toHaveLength(0);
      w.windows.press(0, true);
      await expect(asked).resolves.toEqual({ ok: true });
      expect(w.files.copies).toHaveLength(1);
      expect(new TextDecoder().decode(w.files.copies[0]?.bytes)).toBe(
        ONE_RECORD_THAT_CANNOT_BE_READ,
      );
      expect(w.service.view()).toMatchObject({ state: 'ready', dropped: 0 });
    });

    it('does nothing on Cancel: the file is as it was and no copy is made', async () => {
      const w = world();
      w.files.seed('workflows.json', ONE_RECORD_THAT_CANNOT_BE_READ);
      const asked = w.service.repair(seen(w), 'settings');
      await flush();
      w.windows.press(0, false);
      await expect(asked).resolves.toEqual({ ok: false, reason: 'declined' });
      expect(w.files.copies).toHaveLength(0);
      expect(w.files.text()).toBe(ONE_RECORD_THAT_CANNOT_BE_READ);
    });

    it('has nothing to repair, and asks nothing, for a list with no record that could not be read', async () => {
      const w = world();
      await w.keep(1);
      await expect(w.service.repair(seen(w), 'settings')).resolves.toEqual({
        ok: false,
        reason: 'not-needed',
      });
      expect(w.windows.opened).toHaveLength(0);
    });

    it('cannot repair a file that cannot be read, and asks nothing', async () => {
      const w = world();
      w.files.readFails = errno('EBUSY');
      expect(w.service.view()).toMatchObject({ state: 'locked' });
      await expect(w.service.repair(seen(w), 'settings')).resolves.toEqual({
        ok: false,
        reason: 'unreadable',
      });
      expect(w.windows.opened).toHaveLength(0);
    });

    it('does not ask for a list that is not the one that the page saw, nor in a private session', async () => {
      const w = world();
      w.files.seed('workflows.json', ONE_RECORD_THAT_CANNOT_BE_READ);
      const old = seen(w);
      w.mode.isPrivate = true;
      await expect(w.service.repair(old, 'settings')).resolves.toEqual({
        ok: false,
        reason: 'private',
      });
      w.mode.isPrivate = false;
      await expect(w.service.repair(old + 1, 'settings')).resolves.toEqual({
        ok: false,
        reason: 'changed',
      });
      expect(w.windows.opened).toHaveLength(0);
      expect(w.files.copies).toHaveLength(0);
    });

    it.each([
      ['not-needed', 'not-needed'],
      ['private', 'private'],
      ['changed', 'changed'],
      ['unreadable', 'unreadable'],
      ['failed', 'failed'],
      ['unknown', 'unknown'],
    ] as const)(
      'says %s, as %s, when the store says that it did not repair it',
      async (outcome, reason) => {
        const w = world();
        w.files.seed('workflows.json', ONE_RECORD_THAT_CANNOT_BE_READ);
        vi.spyOn(w.store, 'repair').mockResolvedValue({ outcome });
        const asked = w.service.repair(seen(w), 'settings');
        await flush();
        w.windows.press(0, true);
        await expect(asked).resolves.toEqual({ ok: false, reason });
      },
    );
  });

  describe('starting the list again', () => {
    it('asks, for a damaged file, puts the file aside and never deletes it, and begins an empty list on a yes', async () => {
      const w = world();
      w.files.seed('workflows.json', DAMAGED);
      expect(w.service.view()).toMatchObject({ state: 'damaged', workflows: [] });

      const asked = w.service.startFresh(seen(w), 'settings');
      await flush();

      expect(w.windows.opened[0]?.owner).toBe('settings');
      expect(w.windows.opened[0]?.page).toMatchObject({
        message: 'Start the workflows again?',
        ok: 'Start again',
      });
      expect(w.files.aside).toHaveLength(0);
      w.windows.press(0, true);
      await expect(asked).resolves.toEqual({ ok: true });
      expect(w.files.aside).toHaveLength(1);
      expect(new TextDecoder().decode(w.files.aside[0]?.bytes)).toBe(DAMAGED);
      expect(w.service.view()).toMatchObject({ state: 'ready', workflows: [] });
    });

    it('puts nothing aside on Cancel', async () => {
      const w = world();
      w.files.seed('workflows.json', DAMAGED);
      const asked = w.service.startFresh(seen(w), 'settings');
      await flush();
      w.windows.press(0, false);
      await expect(asked).resolves.toEqual({ ok: false, reason: 'declined' });
      expect(w.files.aside).toHaveLength(0);
      expect(w.files.text()).toBe(DAMAGED);
    });

    it('has nothing to start again, and asks nothing, for a file that is not damaged: a list, a file that cannot be read now', async () => {
      const w = world();
      await w.keep(1);
      await expect(w.service.startFresh(seen(w), 'settings')).resolves.toEqual({
        ok: false,
        reason: 'not-needed',
      });
      const locked = world();
      locked.files.readFails = errno('EBUSY');
      expect(locked.service.view()).toMatchObject({ state: 'locked' });
      await expect(locked.service.startFresh(seen(locked), 'settings')).resolves.toEqual({
        ok: false,
        reason: 'not-needed',
      });
      expect(w.windows.opened).toHaveLength(0);
      expect(locked.windows.opened).toHaveLength(0);
      expect(w.files.aside).toHaveLength(0);
    });

    it('does not ask in a private session or for a list that is not the one that the page saw', async () => {
      const w = world();
      w.files.seed('workflows.json', DAMAGED);
      const old = seen(w);
      w.mode.isPrivate = true;
      await expect(w.service.startFresh(old, 'settings')).resolves.toEqual({
        ok: false,
        reason: 'private',
      });
      w.mode.isPrivate = false;
      await expect(w.service.startFresh(old + 5, 'settings')).resolves.toEqual({
        ok: false,
        reason: 'changed',
      });
      expect(w.windows.opened).toHaveLength(0);
      expect(w.files.aside).toHaveLength(0);
    });

    it.each([
      ['not-needed', 'not-needed'],
      ['private', 'private'],
      ['changed', 'changed'],
      ['failed', 'failed'],
    ] as const)(
      'says %s, as %s, when the store says that it did not start again',
      async (outcome, reason) => {
        const w = world();
        w.files.seed('workflows.json', DAMAGED);
        vi.spyOn(w.store, 'startFresh').mockResolvedValue({ outcome });
        const asked = w.service.startFresh(seen(w), 'settings');
        await flush();
        w.windows.press(0, true);
        await expect(asked).resolves.toEqual({ ok: false, reason });
      },
    );
  });

  describe('deleting the history of the runs', () => {
    /** What the page saw of the history when it looked. */
    const stamp = (w: ReturnType<typeof world>): string => w.service.view().history.stamp;

    it('asks in a native window over the settings window, with how many runs there are, and clears the history, and only it, on a yes', async () => {
      const w = world();
      const id = await w.keep(1);
      w.history.runs = [runOf(2), runOf(1)];

      const asked = w.service.clearHistory(stamp(w), 'settings');
      await flush();

      expect(w.windows.opened).toHaveLength(1);
      expect(w.windows.opened[0]?.owner).toBe('settings');
      expect(w.windows.opened[0]?.page).toMatchObject({
        message: 'Delete the history of the runs?',
        ok: 'Delete history',
      });
      expect(w.windows.opened[0]?.page.detail).toContain('2 runs will be deleted');
      expect(w.windows.opened[0]?.page.detail).toContain('Your workflows are not deleted');
      expect(w.history.clears).toBe(0);
      w.windows.press(0, true);
      await expect(asked).resolves.toEqual({ ok: true });
      expect(w.history.clears).toBe(1);
      expect(w.history.runs).toEqual([]);
      expect(w.store.get(id)).not.toBeNull();
      expect(w.confirmer.busy).toBe(false);
    });

    it('says one run in the singular', async () => {
      const w = world();
      w.history.runs = [runOf(1)];
      const asked = w.service.clearHistory(stamp(w), 'settings');
      await flush();
      expect(w.windows.opened[0]?.page.detail).toContain('1 run will be deleted');
      w.windows.press(0, false);
      await asked;
    });

    it('deletes nothing on Cancel, and says that the user declined', async () => {
      const w = world();
      w.history.runs = [runOf(1)];
      const asked = w.service.clearHistory(stamp(w), 'settings');
      await flush();
      w.windows.press(0, false);
      await expect(asked).resolves.toEqual({ ok: false, reason: 'declined' });
      expect(w.history.clears).toBe(0);
      expect(w.history.runs).toHaveLength(1);
    });

    it('does not ask, and deletes nothing, for a history that is not the one that the page saw', async () => {
      const w = world();
      w.history.runs = [runOf(1)];
      const old = stamp(w);
      w.history.runs = [runOf(2), runOf(1)];
      await expect(w.service.clearHistory(old, 'settings')).resolves.toEqual({
        ok: false,
        reason: 'changed',
      });
      expect(w.windows.opened).toHaveLength(0);
      expect(w.history.clears).toBe(0);
      expect(w.history.runs).toHaveLength(2);
    });

    it('deletes nothing when a run was recorded while the window was open, though the user said yes: they were shown the runs that were there before it', async () => {
      const w = world();
      w.history.runs = [runOf(1)];
      const asked = w.service.clearHistory(stamp(w), 'settings');
      await flush();
      w.history.runs = [runOf(2), runOf(1)];
      w.windows.press(0, true);
      await expect(asked).resolves.toEqual({ ok: false, reason: 'changed' });
      expect(w.history.clears).toBe(0);
      expect(w.history.runs).toHaveLength(2);
    });

    it('says that the history changed, and not that the user declined, when a run was recorded while the window was open and the user said no', async () => {
      const w = world();
      w.history.runs = [runOf(1)];
      const asked = w.service.clearHistory(stamp(w), 'settings');
      await flush();
      w.history.runs = [runOf(2), runOf(1)];
      w.windows.press(0, false);
      await expect(asked).resolves.toEqual({ ok: false, reason: 'changed' });
    });

    it.each(['0|0|', 'nothing', ''])(
      'does not ask for what is not a stamp that this history made: %j',
      async (text) => {
        const w = world();
        w.history.runs = [runOf(1)];
        await expect(w.service.clearHistory(text, 'settings')).resolves.toEqual({
          ok: false,
          reason: 'changed',
        });
        expect(w.windows.opened).toHaveLength(0);
      },
    );

    it('has nothing to delete, and asks nothing, when no run is kept, even when records were left out', async () => {
      const w = world();
      w.history.dropped = 2;
      await expect(w.service.clearHistory(stamp(w), 'settings')).resolves.toEqual({
        ok: false,
        reason: 'not-needed',
      });
      expect(w.windows.opened).toHaveLength(0);
      expect(w.history.clears).toBe(0);
    });

    it.each(['locked', 'damaged', 'unavailable'] as const)(
      'does not ask, and deletes nothing, when the file of the history is %s: it cannot be read, so it is not cleared',
      async (state) => {
        const w = world();
        w.history.state = state;
        await expect(w.service.clearHistory(stamp(w), 'settings')).resolves.toEqual({
          ok: false,
          reason: 'unreadable',
        });
        expect(w.windows.opened).toHaveLength(0);
        expect(w.history.clears).toBe(0);
      },
    );

    it('deletes nothing, and asks nothing, in a private session, and says so', async () => {
      const w = world();
      w.history.runs = [runOf(1)];
      const old = stamp(w);
      w.mode.isPrivate = true;
      await expect(w.service.clearHistory(old, 'settings')).resolves.toEqual({
        ok: false,
        reason: 'private',
      });
      expect(w.windows.opened).toHaveLength(0);
      expect(w.history.clears).toBe(0);
    });

    it('is busy while a window of the workflows is open, shows nothing more, and leaves the window that is open alone', async () => {
      const w = world();
      const id = await w.keep(1);
      w.history.runs = [runOf(1)];
      const run = w.service.run(id, {}, 'settings');
      await flush();
      expect(w.windows.opened).toHaveLength(1);

      await expect(w.service.clearHistory(stamp(w), 'settings')).resolves.toEqual({
        ok: false,
        reason: 'busy',
      });
      expect(w.windows.opened).toHaveLength(1);
      expect(w.windows.opened[0]?.signal.aborted).toBe(false);
      w.windows.press(0, false);
      await run;
    });

    it('is made with the switch off as well: the runs that were kept are the user’s to delete', async () => {
      const w = world();
      w.history.runs = [runOf(1)];
      w.mode.enabled = false;
      w.history.enabled = false;
      const asked = w.service.clearHistory(stamp(w), 'settings');
      await flush();
      w.windows.press(0, true);
      await expect(asked).resolves.toEqual({ ok: true });
      expect(w.history.runs).toEqual([]);
    });

    it('says that what was shown is not what is there any more, and deletes nothing, when a private session or the switch closed the window', async () => {
      const w = world();
      w.history.runs = [runOf(1)];
      const asked = w.service.clearHistory(stamp(w), 'settings');
      await flush();
      w.service.modeChanged();
      expect(w.windows.opened[0]?.signal.aborted).toBe(true);
      w.windows.press(0, true);
      await expect(asked).resolves.toEqual({ ok: false, reason: 'changed' });
      expect(w.history.clears).toBe(0);
    });

    it('says that the user declined, and deletes nothing, when a stop closed the window: Esc or "stop" is the user’s own no', async () => {
      const w = world();
      w.history.runs = [runOf(1)];
      const asked = w.service.clearHistory(stamp(w), 'settings');
      await flush();
      expect(w.service.stopped()).toBe(1);
      w.windows.press(0, true);
      await expect(asked).resolves.toEqual({ ok: false, reason: 'declined' });
      expect(w.history.clears).toBe(0);
    });

    it('says private when the history says that a private session began after the window was answered: the history refuses it', async () => {
      const w = world();
      w.history.runs = [runOf(1)];
      w.history.clearsTo = 'private';
      const asked = w.service.clearHistory(stamp(w), 'settings');
      await flush();
      w.windows.press(0, true);
      await expect(asked).resolves.toEqual({ ok: false, reason: 'private' });
      expect(w.history.runs).toHaveLength(1);
    });

    it.each(['unreadable', 'failed', 'unknown'] as const)(
      'says %s, as it is, when the history says that it did not clear it',
      async (outcome) => {
        const w = world();
        w.history.runs = [runOf(1)];
        w.history.clearsTo = outcome;
        const asked = w.service.clearHistory(stamp(w), 'settings');
        await flush();
        w.windows.press(0, true);
        await expect(asked).resolves.toEqual({ ok: false, reason: outcome });
      },
    );

    it('never throws, answers unavailable, and logs by the kind of failure, never by its words', async () => {
      const w = world();
      w.history.runs = [runOf(1)];
      w.history.breaks = new Error('boom: C:\\Users\\Priya\\history.json');
      const asked = w.service.clearHistory(stamp(w), 'settings');
      await flush();
      w.windows.press(0, true);
      await expect(asked).resolves.toEqual({ ok: false, reason: 'unavailable' });
      expect(loggedText(w.logger)).toContain('could not be made');
      expect(loggedText(w.logger)).not.toContain('Priya');
    });
  });

  describe('starting the history again', () => {
    const stamp = (w: ReturnType<typeof world>): string => w.service.view().history.stamp;

    it('asks in a native window for a history whose file is damaged, and puts it aside and begins again on a yes, without touching the workflows', async () => {
      const w = world();
      const id = await w.keep(1);
      w.history.state = 'damaged';

      const asked = w.service.startFreshHistory(stamp(w), 'settings');
      await flush();

      expect(w.windows.opened).toHaveLength(1);
      expect(w.windows.opened[0]?.owner).toBe('settings');
      expect(w.windows.opened[0]?.page).toMatchObject({
        message: 'Start the history of the runs again?',
        ok: 'Start again',
      });
      expect((w.windows.opened[0]?.page.detail ?? '').replace(/\s+/g, ' ')).toContain(
        'put aside, never deleted',
      );
      expect(w.history.freshes).toBe(0);
      w.windows.press(0, true);
      await expect(asked).resolves.toEqual({ ok: true });
      expect(w.history.freshes).toBe(1);
      expect(w.history.state).toBe('ready');
      expect(w.store.get(id)).not.toBeNull();
    });

    it('starts nothing on Cancel, and says that the user declined', async () => {
      const w = world();
      w.history.state = 'damaged';
      const asked = w.service.startFreshHistory(stamp(w), 'settings');
      await flush();
      w.windows.press(0, false);
      await expect(asked).resolves.toEqual({ ok: false, reason: 'declined' });
      expect(w.history.freshes).toBe(0);
    });

    it.each(['ready', 'locked', 'unavailable'] as const)(
      'has nothing to do, and asks nothing, when the file is %s: only a damaged one is put aside',
      async (state) => {
        const w = world();
        w.history.state = state;
        await expect(w.service.startFreshHistory(stamp(w), 'settings')).resolves.toEqual({
          ok: false,
          reason: 'not-needed',
        });
        expect(w.windows.opened).toHaveLength(0);
        expect(w.history.freshes).toBe(0);
      },
    );

    it('does not ask for a history that is not the one that the page saw, and does nothing when it changed while the window was open', async () => {
      const w = world();
      w.history.state = 'damaged';
      const old = stamp(w);
      w.history.dropped = 1;
      await expect(w.service.startFreshHistory(old, 'settings')).resolves.toEqual({
        ok: false,
        reason: 'changed',
      });
      expect(w.windows.opened).toHaveLength(0);

      const asked = w.service.startFreshHistory(stamp(w), 'settings');
      await flush();
      w.history.state = 'ready';
      w.windows.press(0, true);
      await expect(asked).resolves.toEqual({ ok: false, reason: 'changed' });
      expect(w.history.freshes).toBe(0);
    });

    it('does nothing, and asks nothing, in a private session, while a window is open, and for a stamp that this history did not make', async () => {
      const w = world();
      w.history.state = 'damaged';
      const old = stamp(w);
      w.mode.isPrivate = true;
      await expect(w.service.startFreshHistory(old, 'settings')).resolves.toEqual({
        ok: false,
        reason: 'private',
      });
      w.mode.isPrivate = false;
      await expect(w.service.startFreshHistory('nothing', 'settings')).resolves.toEqual({
        ok: false,
        reason: 'changed',
      });
      const id = await w.keep(1);
      const run = w.service.run(id, {}, 'settings');
      await flush();
      await expect(w.service.startFreshHistory(old, 'settings')).resolves.toEqual({
        ok: false,
        reason: 'busy',
      });
      w.windows.press(0, false);
      await run;
      expect(w.windows.opened).toHaveLength(1);
      expect(w.history.freshes).toBe(0);
    });

    it.each(['not-needed', 'private', 'failed'] as const)(
      'says %s, as it is, when the history says that it did not start again',
      async (outcome) => {
        const w = world();
        w.history.state = 'damaged';
        w.history.freshensTo = outcome;
        const asked = w.service.startFreshHistory(stamp(w), 'settings');
        await flush();
        w.windows.press(0, true);
        await expect(asked).resolves.toEqual({ ok: false, reason: outcome });
        expect(w.history.state).toBe('damaged');
      },
    );

    it('never throws, answers unavailable, and logs by the kind of failure, never by its words', async () => {
      const w = world();
      w.history.state = 'damaged';
      w.history.breaks = new Error('boom: C:\\Users\\Priya\\history.json');
      const asked = w.service.startFreshHistory(stamp(w), 'settings');
      await flush();
      w.windows.press(0, true);
      await expect(asked).resolves.toEqual({ ok: false, reason: 'unavailable' });
      expect(loggedText(w.logger)).toContain('could not be made');
      expect(loggedText(w.logger)).not.toContain('Priya');
    });
  });
});
