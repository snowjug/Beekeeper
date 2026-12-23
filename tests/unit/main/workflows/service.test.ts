import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { RollbackDataByKind, RollbackView, UndoResult } from '@shared/guardian/rollback';
import type { TaskView } from '@shared/hive/task';
import type { WorkflowEdit } from '@shared/hive/workflowEdit';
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
import { AiError, failureMessage } from '@main/ai/errors';
import { RollbackRegistry, type UndoHandlers } from '@main/guardian/rollback';
import { EmergencyStop } from '@main/guardian/stop';
import type { WorkflowStartResult } from '@main/hive/queen/manager';
import { WorkflowApprovals, type ApprovedRun } from '@main/hive/workflows/approvals';
import type { TaskRecord } from '@main/hive/workflows/collect';
import { toolboxDescriber } from '@main/hive/workflows/describe';
import type { ConfirmPage } from '@main/workflows/confirmation';
import { Confirmer, type ConfirmOwner, type ConfirmPort } from '@main/workflows/confirmer';
import { WorkflowFile } from '@main/workflows/file';
import { WorkflowPhrases } from '@main/workflows/phrases';
import { WorkflowSchedules } from '@main/workflows/schedules';
import { WorkflowService, type WorkflowServiceDeps } from '@main/workflows/service';
import { WorkflowTriggers } from '@main/workflows/triggers';
import type { WorkflowStore } from '@main/workflows/store';
import { createFakeLogger, loggedText } from '../commands/helpers';
import { runIdOf, runOf } from './historySupport';
import {
  errno,
  fakeModel,
  fakePhrases,
  fakeRecorder,
  fakeSchedules,
  fakeTriggers,
  FakeWorkflowFiles,
  flush,
  gate,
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
    /** How many stops the history was told of. */
    stops: 0,
  };
  const port = {
    stopped: (): void => {
      held.stops += 1;
    },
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

/** What Guardian recorded that can be put back, as the service sees it: the list, and what putting back what a task changed comes to (every change of it that is ready is put back, or what the test makes it say). */
function fakeUndo() {
  const held = {
    entries: [] as RollbackView[],
    asked: [] as string[],
    /** The signal that each putting back was given. */
    signals: [] as Array<AbortSignal | undefined>,
    results: null as UndoResult[] | null,
    breaks: null as Error | null,
    /** When set, the putting back waits for it, as one that takes time does. */
    gate: null as Promise<void> | null,
  };
  const port = {
    list: (): readonly RollbackView[] => held.entries,
    undoTask: async (taskId: string, options?: { signal?: AbortSignal }): Promise<UndoResult[]> => {
      held.asked.push(taskId);
      held.signals.push(options?.signal);
      if (held.gate !== null) await held.gate;
      if (held.breaks !== null) throw held.breaks;
      if (held.results !== null) return held.results;
      const done = held.entries.filter(
        (entry) => entry.taskId === taskId && (entry.state === 'ready' || entry.state === 'failed'),
      );
      held.entries = held.entries.map((entry) =>
        done.includes(entry) ? { ...entry, state: 'undone' as const } : entry,
      );
      return done.map((entry): UndoResult => ({ ok: true, entry, said: 'Put back.' }));
    },
  };
  return Object.assign(held, { port });
}

/** A change that a task made and that Guardian recorded: the volume, in the state given. */
const changeOf = (
  n: number,
  taskId: string | null,
  state: RollbackView['state'] = 'ready',
): RollbackView => ({
  id: `rb-${n}`,
  kind: 'volume',
  label: 'Volume',
  taskId,
  at: NOW,
  expiresAt: NOW + 3_600_000,
  state,
});

function world(
  start: {
    enabled?: boolean;
    isPrivate?: boolean;
    /** A register of its own (a real one), in the place of the fake. */
    register?: WorkflowServiceDeps['undo'];
  } = {},
) {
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
  /** The folders of triggers that cannot be watched now. */
  const unwatched = new Set<string>();
  const saving: { override: (() => Promise<SaveOutcome>) | null } = { override: null };
  const store = {
    view: () => realStore.view(),
    get: (id: string) => realStore.get(id),
    get generation() {
      return realStore.generation;
    },
    save: (workflow: Parameters<WorkflowStore['save']>[0]) =>
      saving.override === null ? realStore.save(workflow) : saving.override(),
    replace: (id: string, workflow: Parameters<WorkflowStore['save']>[0], digest: string) =>
      realStore.replace(id, workflow, digest),
    delete: (id: string, revision: number) => realStore.delete(id, revision),
    clear: (revision: number) => realStore.clear(revision),
    repair: (revision: number) => realStore.repair(revision),
    startFresh: (revision: number) => realStore.startFresh(revision),
    stopped: () => realStore.stopped(),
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
  const undo = fakeUndo();
  const changed = vi.fn();
  const reveal = vi.fn();
  const phrases = fakePhrases();
  const schedules = fakeSchedules();
  const offers = { set: vi.fn(), paused: vi.fn(() => false) };
  const triggers = fakeTriggers();
  const armTriggers = vi.fn();
  /** What the window of the folders gives: a path, or nothing; it can be held open. */
  const folder = {
    next: null as string | null,
    wait: null as Promise<string | null> | null,
    asked: 0,
    onAsk: null as (() => void) | null,
  };
  /** The programs that have a window now, or null when they cannot be listed. */
  const programs = { next: [] as readonly string[] | null };
  const recorder = fakeRecorder();
  /** The planner: whether a model is ready, what it was given, and whether it takes a task. */
  const planner = { ready: true, refuses: false, started: [] as string[] };
  /** The words that Beekeeper reads as something of its own. */
  const own = new Set(['open notepad', 'stop']);
  const notice = vi.fn();
  const model = fakeModel();
  /** Whether any tool that a draft may be offered is on. */
  const offered = { tools: true };
  const service = new WorkflowService({
    store,
    history: history.port,
    undo: start.register ?? undo.port,
    approvals,
    recorder: recorder.port,
    planner: {
      available: () => planner.ready,
      start: (instruction) => {
        if (planner.refuses) return { ok: false, reason: 'busy', message: 'busy' };
        planner.started.push(instruction);
        return { ok: true, view: taskView('task-7') };
      },
    },
    manager,
    describe: describeStep,
    schemaOf: (tool) => toolbox.get(tool)?.args,
    model: model.port,
    draftTools: () => (offered.tools ? toolbox.definitions() : []),
    confirmer,
    changed,
    reveal,
    enabled: () => mode.enabled,
    isPrivate: () => mode.isPrivate,
    phrases: new WorkflowPhrases(phrases.document),
    schedules: new WorkflowSchedules(schedules.document),
    offers,
    triggers: new WorkflowTriggers(triggers.document),
    armTriggers,
    chooseFolder: () => {
      folder.asked += 1;
      folder.onAsk?.();
      return folder.wait ?? Promise.resolve(folder.next);
    },
    programs: () =>
      programs.next === null
        ? Promise.reject(new Error('no list'))
        : Promise.resolve(programs.next),
    unwatched: (path) => unwatched.has(path),
    reads: (words) => own.has(words.toLowerCase()),
    notice,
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
    undo,
    changed,
    reveal,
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
    phrases,
    notice,
    model,
    offered,
    schedules,
    offers,
    triggers,
    armTriggers,
    unwatched,
    folder,
    programs,
    recorder,
    planner,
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
    // Nothing runs, and the bar is not put in front for nothing.
    expect(w.reveal).not.toHaveBeenCalled();
  });

  it('puts the bar in front once a run has begun, so that its card is seen, and says that it began even if the bar cannot be shown (c-win 170855 F1)', async () => {
    const w = world();
    const id = await w.keep(1);
    const run = w.service.run(id, {}, 'settings');
    await flush();
    expect(w.reveal).not.toHaveBeenCalled();
    w.reveal.mockImplementation(() => {
      throw new Error('no window');
    });
    w.windows.press(0, true);
    await expect(run).resolves.toEqual({ ok: true, taskId: 'task-1' });
    expect(w.manager.startWorkflow).toHaveBeenCalledBefore(w.reveal);
    expect(loggedText(w.logger)).toContain('bar could not be shown');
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
    // A default, like a choice, is a value of the workflow, and the page is handed it: the security notes must say so and not that the page reads no value (c-docs 122300 F1).
    const notes = readFileSync(join(process.cwd(), 'SECURITY.md'), 'utf8').replace(/\s+/g, ' ');
    expect(notes).toContain('what each parameter asks for, with its default and its choices');
    expect(notes).not.toContain('never a step or a value');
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
  /** The same run, of the workflow as it is kept now. */
  const ranNow = (
    w: ReturnType<typeof world>,
    n: number,
    workflowId: string,
    results: readonly string[],
    ending = 'done',
  ): RunRecord => ({
    ...ran(n, workflowId, results, ending),
    digest: w.store.get(workflowId)!.digest,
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

  describe('the step that keeps not working as the workflow stands now (LE-16)', () => {
    /** Run n of the workflow `id` as it is kept now, with these results. */
    const current = (
      w: ReturnType<typeof world>,
      n: number,
      id: string,
      results: readonly string[],
    ): RunRecord =>
      runOf(n, (draft) => {
        draft['workflowId'] = id;
        draft['digest'] = w.store.get(id)!.digest;
        draft['ending'] = results.every((result) => result === 'done') ? 'done' : 'failed';
        draft['steps'] = results.map((result, at) => ({
          stepId: `s${at + 1}`,
          result,
          durationMs: result === 'not-reached' ? 0 : 10,
        }));
      });
    const failingOf = (w: ReturnType<typeof world>) => w.service.view().workflows[0]?.failing;

    it('is told on its workflow when it did not work in two of its newest runs, by its place, with how many runs were looked at', async () => {
      const w = world();
      const id = await w.keep(1);
      w.history.runs = [current(w, 3, id, ['done', 'failed']), current(w, 2, id, ['done', 'done'])];
      expect(failingOf(w)).toBeUndefined();
      w.history.runs.push(current(w, 1, id, ['done', 'refused']));
      expect(failingOf(w)).toEqual({ step: 2, notWorking: 2, runs: 3 });
    });

    it('counts only the newest five runs of the workflow as it is now: not the runs of it before a change, and not older ones', async () => {
      const w = world();
      const id = await w.keep(1);
      // The digest of these is not that of the workflow as it is.
      w.history.runs = [ran(9, id, ['failed']), ran(8, id, ['failed'])];
      expect(failingOf(w)).toBeUndefined();
      w.history.runs = [
        ...[7, 6, 5, 4, 3].map((n) => current(w, n, id, ['done'])),
        current(w, 2, id, ['failed']),
        current(w, 1, id, ['failed']),
      ];
      expect(failingOf(w)).toBeUndefined();
    });
  });

  describe('the step that did not work most often', () => {
    it('is, for each workflow, the step that was refused, denied or failed in the most runs, by its place in the workflow, with how many runs the workflow has', async () => {
      const w = world();
      const id = await w.keep(1);
      w.history.runs = [
        ranNow(w, 5, id, ['done', 'failed', 'done']),
        ranNow(w, 4, id, ['done', 'refused', 'done']),
        ranNow(w, 3, id, ['denied', 'done', 'done']),
        ranNow(w, 2, id, ['done', 'done', 'done']),
        ranNow(w, 1, id, ['done', 'declined', 'not-reached'], 'declined'),
      ];
      expect(w.service.view().history.trouble).toEqual([
        { id, name: 'Workflow 1', step: 2, notWorking: 2, runs: 5 },
      ]);
    });

    it('does not count the runs of a workflow as it was before a change, whose steps are others', async () => {
      const w = world();
      const id = await w.keep(1);
      // The digest of these is not that of the workflow as it is.
      w.history.runs = [ran(2, id, ['done', 'failed']), ran(1, id, ['done', 'failed'])];
      expect(w.service.view().history.trouble).toEqual([]);
      w.history.runs.unshift(ranNow(w, 3, id, ['done', 'failed']));
      expect(w.service.view().history.trouble).toEqual([
        { id, name: 'Workflow 1', step: 2, notWorking: 1, runs: 1 },
      ]);
    });

    it.each(['failed', 'refused', 'denied'] as const)(
      'counts a step that was %s as one that did not work',
      async (result) => {
        const w = world();
        const id = await w.keep(1);
        w.history.runs = [ranNow(w, 2, id, ['done', result]), ranNow(w, 1, id, ['done', result])];
        expect(w.service.view().history.trouble).toEqual([
          { id, name: 'Workflow 1', step: 2, notWorking: 2, runs: 2 },
        ]);
      },
    );

    it('does not count a step that the user said no to or stopped, or one that was not reached, and says nothing for a workflow with no step that did not work', async () => {
      const w = world();
      const id = await w.keep(1);
      w.history.runs = [
        ranNow(w, 3, id, ['declined', 'not-reached'], 'declined'),
        ranNow(w, 2, id, ['done', 'stopped'], 'stopped'),
        ranNow(w, 1, id, ['stopped', 'not-reached'], 'stopped'),
      ];
      expect(w.service.view().history.trouble).toEqual([]);
    });

    it('is the first of the steps that did not work equally often', async () => {
      const w = world();
      const id = await w.keep(1);
      w.history.runs = [ranNow(w, 2, id, ['done', 'failed']), ranNow(w, 1, id, ['failed', 'done'])];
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
        ranNow(w, 3, second, ['failed']),
        ranNow(w, 2, second, ['failed']),
        ranNow(w, 1, first, ['failed']),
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

describe('putting back what the last run of a workflow changed', () => {
  /** Runs the workflow on the yes of the user, as the task `taskId`: that task is what the last run of the workflow is. */
  async function ran(w: ReturnType<typeof world>, id: string, taskId = 'task-1'): Promise<void> {
    w.startResult.next = { ok: true, view: taskView(taskId) };
    const run = w.service.run(id, {}, 'settings');
    await flush();
    w.windows.press(w.windows.opened.length - 1, true);
    await expect(run).resolves.toEqual({ ok: true, taskId });
  }

  /** How many changes of its last run can be put back, for each workflow, as the page is told. */
  const undoables = (w: ReturnType<typeof world>): Record<string, number> =>
    Object.fromEntries(w.service.view().workflows.map((one) => [one.id, one.undoable]));

  /** Asks to put back, and answers the window of Windows with this. */
  async function putBack(w: ReturnType<typeof world>, id: string, pressed: boolean) {
    const before = w.windows.opened.length;
    const asked = w.service.undoRun(id, 'settings');
    await flush();
    expect(w.windows.opened).toHaveLength(before + 1);
    w.windows.press(before, pressed);
    return asked;
  }

  it('tells the page how many changes of the last run can be put back: those that are ready, and those that failed and may be tried again, of the task and of the bees that it handed parts to, and none for a workflow that was not run', async () => {
    const w = world();
    const first = await w.keep(1);
    const second = await w.keep(2);
    w.undo.entries = [
      changeOf(1, 'task-1'),
      changeOf(2, 'task-1', 'failed'),
      changeOf(3, 'task-1/scout-1'),
      changeOf(4, 'task-1', 'undone'),
      changeOf(5, 'task-1', 'stale'),
      changeOf(6, 'task-1', 'expired'),
      changeOf(8, 'task-10'),
      changeOf(9, null),
      changeOf(10, 'task-2'),
    ];
    expect(undoables(w)).toEqual({ [first]: 0, [second]: 0 });
    await ran(w, first);
    // One that is being put back now is not one that can be put back; it is not there while the run is asked for, which would be refused.
    w.undo.entries = [...w.undo.entries, changeOf(7, 'task-1', 'undoing')];
    expect(undoables(w)).toEqual({ [first]: 3, [second]: 0 });
  });

  it('is of the last run only: a workflow that ran again is of its new task, and the changes of the earlier one are not offered', async () => {
    const w = world();
    const id = await w.keep(1);
    w.undo.entries = [changeOf(1, 'task-1'), changeOf(2, 'task-2'), changeOf(3, 'task-2')];
    await ran(w, id, 'task-1');
    expect(undoables(w)[id]).toBe(1);
    await ran(w, id, 'task-2');
    expect(undoables(w)[id]).toBe(2);
  });

  it('does not run a workflow while a change is being put back from Settings > Guardian, though no window of the workflows is open, nor when that began while its window was open (c-cor 072806 F1)', async () => {
    const w = world();
    const id = await w.keep(1);
    w.undo.entries = [changeOf(1, 'task-7', 'undoing')];
    await expect(w.service.run(id, {}, 'settings')).resolves.toEqual({ ok: false, reason: 'busy' });
    expect(w.windows.opened).toHaveLength(0);

    w.undo.entries = [];
    const run = w.service.run(id, {}, 'settings');
    await flush();
    w.undo.entries = [changeOf(1, 'task-7', 'undoing')];
    w.windows.press(0, true);
    await expect(run).resolves.toEqual({ ok: false, reason: 'busy' });
    expect(w.manager.startWorkflow).not.toHaveBeenCalled();
    expect(w.service.puttingBack()).toBe(true);
  });

  it('does not remember a run that did not start', async () => {
    const w = world();
    const id = await w.keep(1);
    w.undo.entries = [changeOf(1, 'task-1')];
    w.startResult.next = { ok: false, reason: 'busy', message: 'Another task is running.' };
    const run = w.service.run(id, {}, 'settings');
    await flush();
    w.windows.press(0, true);
    await expect(run).resolves.toEqual({ ok: false, reason: 'busy' });
    expect(undoables(w)[id]).toBe(0);
    await expect(w.service.undoRun(id, 'settings')).resolves.toEqual({
      ok: false,
      reason: 'missing',
    });
  });

  it('tells the page once the question is answered that the changes are being put back, and when that is over (c-cor 092836 F2)', async () => {
    const w = world();
    const id = await w.keep(1);
    w.undo.entries = [changeOf(1, 'task-1')];
    await ran(w, id);
    let done: () => void = () => undefined;
    w.undo.gate = new Promise((resolve) => (done = resolve));
    const before = w.windows.opened.length;
    const asked = w.service.undoRun(id, 'settings');
    await flush();
    expect(w.service.view().puttingBack).toBe(false);

    w.changed.mockClear();
    w.windows.press(before, true);
    await flush();
    expect(w.changed).toHaveBeenCalled();
    expect(w.service.view().puttingBack).toBe(true);
    w.changed.mockClear();
    done();
    await asked;
    expect(w.changed).toHaveBeenCalled();
    expect(w.service.view().puttingBack).toBe(false);
  });

  it('asks in a native window over the settings window, with how many changes there are and the name of the workflow as data, and puts back what that task changed, and only it, on a yes', async () => {
    const w = world();
    const id = await w.keep(1);
    w.undo.entries = [changeOf(1, 'task-1'), changeOf(2, 'task-1'), changeOf(3, 'task-9')];
    await ran(w, id);
    const before = w.windows.opened.length;

    const asked = w.service.undoRun(id, 'settings');
    await flush();

    expect(w.windows.opened).toHaveLength(before + 1);
    const window = w.windows.opened[before];
    expect(window?.owner).toBe('settings');
    expect(window?.page).toMatchObject({
      message: 'Put back what this run changed?',
      ok: 'Put back',
    });
    expect(window?.page.detail).toContain('2 changes that the last run of this workflow made');
    expect(window?.page.detail).toContain('| Workflow 1');
    expect(w.undo.asked).toEqual([]);
    w.windows.press(before, true);
    await expect(asked).resolves.toEqual({ ok: true, undone: 2, left: 0 });
    expect(w.undo.asked).toEqual(['task-1']);
    expect(w.undo.entries.map((one) => one.state)).toEqual(['undone', 'undone', 'ready']);
    expect(undoables(w)[id]).toBe(0);
    expect(w.confirmer.busy).toBe(false);
  });

  it('puts back nothing on Cancel, and says that the user declined', async () => {
    const w = world();
    const id = await w.keep(1);
    w.undo.entries = [changeOf(1, 'task-1')];
    await ran(w, id);
    await expect(putBack(w, id, false)).resolves.toEqual({ ok: false, reason: 'declined' });
    expect(w.undo.asked).toEqual([]);
    expect(undoables(w)[id]).toBe(1);
  });

  it.each([idOf(99), 'not an id', '', 'x'.repeat(60)])(
    'says missing, and asks nothing, for %j',
    async (id) => {
      const w = world();
      const kept = await w.keep(1);
      w.undo.entries = [changeOf(1, 'task-1')];
      await ran(w, kept);
      const before = w.windows.opened.length;
      await expect(w.service.undoRun(id, 'settings')).resolves.toEqual({
        ok: false,
        reason: 'missing',
      });
      expect(w.windows.opened).toHaveLength(before);
    },
  );

  it('says missing, and asks nothing, for a workflow that was not run since Beekeeper started', async () => {
    const w = world();
    const id = await w.keep(1);
    w.undo.entries = [changeOf(1, 'task-1')];
    await expect(w.service.undoRun(id, 'settings')).resolves.toEqual({
      ok: false,
      reason: 'missing',
    });
    expect(w.windows.opened).toHaveLength(0);
  });

  it('says missing, and asks nothing, for a workflow that was deleted after it was run', async () => {
    const w = world();
    const id = await w.keep(1);
    w.undo.entries = [changeOf(1, 'task-1')];
    await ran(w, id);
    await w.store.delete(id);
    const before = w.windows.opened.length;
    await expect(w.service.undoRun(id, 'settings')).resolves.toEqual({
      ok: false,
      reason: 'missing',
    });
    expect(w.windows.opened).toHaveLength(before);
  });

  it.each([
    ['nothing was recorded of it', []],
    ['all of it was put back, or is too old, or changed again', ['undone', 'stale', 'expired']],
  ] as const)(
    'says that there is nothing to put back, and asks nothing, when %s',
    async (_what, states) => {
      const w = world();
      const id = await w.keep(1);
      w.undo.entries = states.map((state, at) => changeOf(at + 1, 'task-1', state));
      await ran(w, id);
      const before = w.windows.opened.length;
      await expect(w.service.undoRun(id, 'settings')).resolves.toEqual({
        ok: false,
        reason: 'not-needed',
      });
      expect(w.windows.opened).toHaveLength(before);
    },
  );

  it('puts back nothing, and asks nothing, in a private session, and says so', async () => {
    const w = world();
    const id = await w.keep(1);
    w.undo.entries = [changeOf(1, 'task-1')];
    await ran(w, id);
    const before = w.windows.opened.length;
    w.mode.isPrivate = true;
    await expect(w.service.undoRun(id, 'settings')).resolves.toEqual({
      ok: false,
      reason: 'private',
    });
    expect(w.windows.opened).toHaveLength(before);
    expect(w.undo.asked).toEqual([]);
  });

  it('is busy while a window of the workflows is open, shows nothing more, and leaves the window that is open alone', async () => {
    const w = world();
    const id = await w.keep(1);
    w.undo.entries = [changeOf(1, 'task-1')];
    await ran(w, id);
    const run = w.service.run(id, {}, 'settings');
    await flush();
    const open = w.windows.opened.length;

    await expect(w.service.undoRun(id, 'settings')).resolves.toEqual({
      ok: false,
      reason: 'busy',
    });
    expect(w.windows.opened).toHaveLength(open);
    expect(w.windows.opened[open - 1]?.signal.aborted).toBe(false);
    // Busy, and not "there is nothing to put back", also when the run of the workflow left nothing: the window is why.
    w.undo.entries = [];
    await expect(w.service.undoRun(id, 'settings')).resolves.toEqual({
      ok: false,
      reason: 'busy',
    });
    w.windows.press(open - 1, false);
    await run;
  });

  it('is busy, and shows no window, while a task is under way, and is ready when it is over', async () => {
    const w = world();
    const id = await w.keep(1);
    w.undo.entries = [changeOf(1, 'task-1')];
    await ran(w, id);
    const before = w.windows.opened.length;
    w.running.view = taskView('task-1');

    await expect(w.service.undoRun(id, 'settings')).resolves.toEqual({
      ok: false,
      reason: 'busy',
    });
    expect(w.windows.opened).toHaveLength(before);
    expect(w.undo.asked).toEqual([]);

    w.running.view = null;
    await expect(putBack(w, id, true)).resolves.toEqual({ ok: true, undone: 1, left: 0 });
  });

  it('puts back nothing, though the user said yes, when a task began while the window was open', async () => {
    const w = world();
    const id = await w.keep(1);
    w.undo.entries = [changeOf(1, 'task-1')];
    await ran(w, id);
    const before = w.windows.opened.length;

    const asked = w.service.undoRun(id, 'settings');
    await flush();
    w.running.view = taskView('task-9');
    w.windows.press(before, true);

    await expect(asked).resolves.toEqual({ ok: false, reason: 'busy' });
    expect(w.undo.asked).toEqual([]);
    expect(undoables(w)[id]).toBe(1);
  });

  describe('a stop, a private session and a second press, while it is put back', () => {
    /** Presses Put back, and has the putting back wait until `release` is called. */
    async function holding(w: ReturnType<typeof world>, id: string) {
      let release: () => void = () => undefined;
      w.undo.gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const asked = putBack(w, id, true);
      await flush();
      expect(w.undo.signals).toHaveLength(1);
      return { asked, release };
    }

    it('gives it a signal that a stop ends, and says that it was stopped, with what was put back before it', async () => {
      const w = world();
      const id = await w.keep(1);
      w.undo.entries = [changeOf(1, 'task-1'), changeOf(2, 'task-1')];
      await ran(w, id);
      const { asked, release } = await holding(w, id);
      expect(w.undo.signals[0]?.aborted).toBe(false);

      expect(w.service.stopped()).toBe(0);
      expect(w.undo.signals[0]?.aborted).toBe(true);
      w.undo.results = [
        { ok: true, entry: changeOf(2, 'task-1'), said: 'Put back.' },
        { ok: false, reason: 'stopped', message: 'It was stopped.', entry: changeOf(1, 'task-1') },
      ];
      release();
      await expect(asked).resolves.toEqual({ ok: true, undone: 1, left: 1, stopped: true });
    });

    it('says that it was stopped when the register says so of what is left, though the signal of the service was not the one that ended it', async () => {
      const w = world();
      const id = await w.keep(1);
      w.undo.entries = [changeOf(1, 'task-1')];
      w.undo.results = [
        { ok: false, reason: 'stopped', message: 'It was stopped.', entry: changeOf(1, 'task-1') },
      ];
      await ran(w, id);
      await expect(putBack(w, id, true)).resolves.toEqual({
        ok: true,
        undone: 0,
        left: 1,
        stopped: true,
      });
    });

    it('is ended by a private session that begins, and not by the switch that is turned off', async () => {
      for (const [change, aborted] of [
        [
          (w: ReturnType<typeof world>) => {
            w.mode.isPrivate = true;
          },
          true,
        ],
        [
          (w: ReturnType<typeof world>) => {
            w.mode.enabled = false;
          },
          false,
        ],
      ] as const) {
        const w = world();
        const id = await w.keep(1);
        w.undo.entries = [changeOf(1, 'task-1')];
        await ran(w, id);
        const { asked, release } = await holding(w, id);
        change(w);
        w.service.modeChanged();
        expect(w.undo.signals[0]?.aborted).toBe(aborted);
        release();
        await asked;
      }
    });

    it('is not begun a second time while it is under way, and may be asked for again when it is over', async () => {
      const w = world();
      const id = await w.keep(1);
      w.undo.entries = [changeOf(1, 'task-1')];
      await ran(w, id);
      const { asked, release } = await holding(w, id);
      const windows = w.windows.opened.length;

      await expect(w.service.undoRun(id, 'settings')).resolves.toEqual({
        ok: false,
        reason: 'busy',
      });
      // Nor is a workflow run while what a run changed is being put back: the undo would go over what the new run changes.
      await expect(w.service.run(id, {}, 'settings')).resolves.toEqual({
        ok: false,
        reason: 'busy',
      });
      expect(w.windows.opened).toHaveLength(windows);
      release();
      await expect(asked).resolves.toEqual({ ok: true, undone: 1, left: 0 });
      await expect(w.service.undoRun(id, 'settings')).resolves.toEqual({
        ok: false,
        reason: 'not-needed',
      });
    });

    it('is ended whole, with the real register and the real stop, when a stop comes while the first change is being put back: nothing after it is put back', async () => {
      const volume: RollbackDataByKind['volume'] = {
        before: { percent: 65, muted: false },
        after: { percent: 40, muted: false },
      };
      const stop = new EmergencyStop();
      const looked: number[] = [];
      const done: number[] = [];
      let release: () => void = () => undefined;
      const first = new Promise<void>((resolve) => {
        release = resolve;
      });
      const handlers: UndoHandlers = {
        volume: {
          verify: async () => {
            looked.push(looked.length + 1);
            if (looked.length === 1) await first;
            return 'as-left';
          },
          undo: () => {
            done.push(done.length + 1);
            return Promise.resolve();
          },
        },
      };
      let counter = 0;
      const registry = new RollbackRegistry({
        handlers: () => handlers,
        audit: () => ({ append: () => undefined }),
        readOnly: () => false,
        protectedPaths: () => [],
        isPrivate: () => false,
        stop,
        now: () => NOW,
        newId: () => `r${(counter += 1)}`,
        logger: createFakeLogger(),
      });
      for (let n = 0; n < 3; n += 1) {
        registry.record({ kind: 'volume', data: volume, taskId: 'task-1' });
      }
      const w = world({
        register: {
          list: () => registry.list(),
          undoTask: (taskId, options) => registry.undoTask(taskId, options),
        },
      });
      const id = await w.keep(1);
      await ran(w, id);
      expect(w.service.view().workflows[0]?.undoable).toBe(3);

      const asked = w.service.undoRun(id, 'settings');
      await flush();
      w.windows.press(w.windows.opened.length - 1, true);
      await flush();
      expect(looked).toEqual([1]);

      // What the application does for a stop: the register ends the whole series, and the service aborts its signal.
      stop.trigger('esc');
      w.service.stopped();
      release();
      await expect(asked).resolves.toEqual({ ok: true, undone: 0, left: 3, stopped: true });
      expect(done).toEqual([]);
    });
  });

  it('tells the page when a run has begun, so that the count of what can be put back is the new one’s, and not when no run began', async () => {
    const w = world();
    const id = await w.keep(1);
    expect(w.changed).not.toHaveBeenCalled();
    await ran(w, id);
    expect(w.changed).toHaveBeenCalledTimes(1);

    w.startResult.next = { ok: false, reason: 'busy', message: 'Another task is running.' };
    const run = w.service.run(id, {}, 'settings');
    await flush();
    w.windows.press(w.windows.opened.length - 1, true);
    await expect(run).resolves.toEqual({ ok: false, reason: 'busy' });
    expect(w.changed).toHaveBeenCalledTimes(1);
  });

  it('is made with the switch off as well: what a run changed is the user’s to put back', async () => {
    const w = world();
    const id = await w.keep(1);
    w.undo.entries = [changeOf(1, 'task-1')];
    await ran(w, id);
    w.mode.enabled = false;
    await expect(putBack(w, id, true)).resolves.toEqual({ ok: true, undone: 1, left: 0 });
  });

  it('puts back nothing when the workflow was deleted while the window was open, though the user said yes', async () => {
    const w = world();
    const id = await w.keep(1);
    w.undo.entries = [changeOf(1, 'task-1')];
    await ran(w, id);
    const before = w.windows.opened.length;
    const asked = w.service.undoRun(id, 'settings');
    await flush();
    await w.store.delete(id);
    w.windows.press(before, true);
    await expect(asked).resolves.toEqual({ ok: false, reason: 'changed' });
    expect(w.undo.asked).toEqual([]);
  });

  it('says that what was shown is not what is there any more, and puts back nothing, when a private session or the switch closed the window', async () => {
    const w = world();
    const id = await w.keep(1);
    w.undo.entries = [changeOf(1, 'task-1')];
    await ran(w, id);
    const before = w.windows.opened.length;
    const asked = w.service.undoRun(id, 'settings');
    await flush();
    w.service.modeChanged();
    expect(w.windows.opened[before]?.signal.aborted).toBe(true);
    w.windows.press(before, true);
    await expect(asked).resolves.toEqual({ ok: false, reason: 'changed' });
    expect(w.undo.asked).toEqual([]);
  });

  it('says that the user declined, and puts back nothing, when a stop closed the window: Esc or "stop" is the user’s own no', async () => {
    const w = world();
    const id = await w.keep(1);
    w.undo.entries = [changeOf(1, 'task-1')];
    await ran(w, id);
    const before = w.windows.opened.length;
    const asked = w.service.undoRun(id, 'settings');
    await flush();
    expect(w.service.stopped()).toBe(1);
    w.windows.press(before, true);
    await expect(asked).resolves.toEqual({ ok: false, reason: 'declined' });
    expect(w.undo.asked).toEqual([]);
  });

  it('says how many were put back and how many were left as they are, when the register leaves some', async () => {
    const w = world();
    const id = await w.keep(1);
    w.undo.entries = [changeOf(1, 'task-1'), changeOf(2, 'task-1'), changeOf(3, 'task-1')];
    await ran(w, id);
    w.undo.results = [
      { ok: true, entry: changeOf(3, 'task-1'), said: 'Put back.' },
      { ok: false, reason: 'stale', message: 'It was changed again.' },
      { ok: false, reason: 'expired', message: 'Too old.' },
    ];
    await expect(putBack(w, id, true)).resolves.toEqual({ ok: true, undone: 1, left: 2 });
  });

  it('counts what is left against what is there when the putting back begins, and not against what the window asked about', async () => {
    const w = world();
    const id = await w.keep(1);
    w.undo.entries = [changeOf(1, 'task-1'), changeOf(2, 'task-1')];
    await ran(w, id);
    const before = w.windows.opened.length;
    const asked = w.service.undoRun(id, 'settings');
    await flush();
    // The Guardian page put one of them back while the window was open.
    w.undo.entries = [changeOf(1, 'task-1'), changeOf(2, 'task-1', 'undone')];
    w.windows.press(before, true);
    await expect(asked).resolves.toEqual({ ok: true, undone: 1, left: 0 });
  });

  it('says read-only when every change was left for the read-only mode of Guardian, and says how many were left when anything else is mixed in', async () => {
    const w = world();
    const id = await w.keep(1);
    w.undo.entries = [changeOf(1, 'task-1'), changeOf(2, 'task-1')];
    await ran(w, id);
    const refusal = (reason: 'read-only' | 'stale'): UndoResult => ({
      ok: false,
      reason,
      message: 'Left as it is.',
    });
    w.undo.results = [refusal('read-only'), refusal('read-only')];
    await expect(putBack(w, id, true)).resolves.toEqual({ ok: false, reason: 'read-only' });
    w.undo.results = [refusal('read-only'), refusal('stale')];
    await expect(putBack(w, id, true)).resolves.toEqual({ ok: true, undone: 0, left: 2 });
  });

  it('says that there is nothing to put back when the register has nothing of the task by the time that the user said yes', async () => {
    const w = world();
    const id = await w.keep(1);
    w.undo.entries = [changeOf(1, 'task-1')];
    await ran(w, id);
    w.undo.results = [];
    await expect(putBack(w, id, true)).resolves.toEqual({ ok: false, reason: 'not-needed' });
  });

  it('never throws, answers unavailable, and logs by the kind of failure, never by its words', async () => {
    const w = world();
    const id = await w.keep(1);
    w.undo.entries = [changeOf(1, 'task-1')];
    await ran(w, id);
    w.undo.breaks = new Error('boom: C:\\Users\\Priya\\notes.txt');
    await expect(putBack(w, id, true)).resolves.toEqual({ ok: false, reason: 'unavailable' });
    expect(loggedText(w.logger)).toContain('could not be put back');
    expect(loggedText(w.logger)).not.toContain('Priya');
  });

  it('remembers the last run of 100 workflows, and forgets the oldest when another is run', async () => {
    const w = world();
    const ids: string[] = [];
    for (let n = 1; n <= 100; n += 1) {
      ids.push(await w.keep(n));
      w.undo.entries.push(changeOf(n, `task-${n}`));
    }
    for (const [at, id] of ids.entries()) await ran(w, id, `task-${at + 1}`);
    expect(Object.values(undoables(w)).every((count) => count === 1)).toBe(true);

    const last = ids[99] as string;
    await w.store.delete(last);
    const extra = await w.keep(101);
    w.undo.entries.push(changeOf(101, 'task-101'));
    await ran(w, extra, 'task-101');

    const counts = undoables(w);
    expect(counts[ids[0] as string]).toBe(0);
    expect(counts[ids[1] as string]).toBe(1);
    expect(counts[extra]).toBe(1);
    await expect(w.service.undoRun(ids[0] as string, 'settings')).resolves.toEqual({
      ok: false,
      reason: 'missing',
    });
  });

  it('counts a workflow that is run again as the newest, so that another one is forgotten in its place', async () => {
    const w = world();
    const ids: string[] = [];
    for (let n = 1; n <= 100; n += 1) {
      ids.push(await w.keep(n));
      w.undo.entries.push(changeOf(n, `task-${n}`));
    }
    for (const [at, id] of ids.entries()) await ran(w, id, `task-${at + 1}`);
    await ran(w, ids[0] as string, 'task-1');

    await w.store.delete(ids[99] as string);
    const extra = await w.keep(101);
    w.undo.entries.push(changeOf(101, 'task-101'));
    await ran(w, extra, 'task-101');

    const counts = undoables(w);
    expect(counts[ids[0] as string]).toBe(1);
    expect(counts[ids[1] as string]).toBe(0);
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

  it('keeps nothing when a stop comes while it waits for the file, and says that the user declined (c-sec 075450 F1)', async () => {
    const w = world();
    w.records.set('task-9', taskRecord());
    const save = w.service.saveTask('task-9');
    await flush();
    const held = gate();
    w.files.plan('workflows.json', { wait: held.promise });
    w.windows.press(0, true);
    await flush();
    w.service.stopped();
    held.open();
    await expect(save).resolves.toEqual({ ok: false, reason: 'declined' });
    expect(w.store.list()).toHaveLength(0);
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

describe('handing a workflow to Beekeeper to work out (LE-04, LE-09)', () => {
  it('shows the words of the task in a native window, and starts it as a task only on a yes, over the settings', async () => {
    const w = world();
    const id = await w.keep(1);
    const answer = w.service.adapt(id);
    await flush();
    expect(w.windows.opened[0]?.owner).toBe('settings');
    expect(w.windows.opened[0]?.page).toMatchObject({
      message: 'Let Beekeeper work this out?',
      ok: 'Start task',
    });
    expect(w.windows.opened[0]?.page.detail).toContain('| Carry out my routine “Workflow 1”.');
    expect(w.planner.started).toEqual([]);
    w.windows.press(0, true);
    await expect(answer).resolves.toEqual({ ok: true, taskId: 'task-7' });
    expect(w.planner.started).toEqual([expect.stringContaining('1. Open app-1')]);
    expect(w.reveal).toHaveBeenCalled();
    expect(w.manager.startWorkflow).not.toHaveBeenCalled();
  });

  it('starts nothing while off, private or busy, for a workflow that is not there or not eligible, or with no model to plan', async () => {
    const w = world();
    const id = await w.keep(1);
    const imported = await w.keep(2, (draft) => void (draft['source'] = 'imported'));
    w.mode.enabled = false;
    await expect(w.service.adapt(id)).resolves.toEqual({ ok: false, reason: 'off' });
    w.mode.enabled = true;
    w.mode.isPrivate = true;
    await expect(w.service.adapt(id)).resolves.toEqual({ ok: false, reason: 'private' });
    w.mode.isPrivate = false;
    await expect(w.service.adapt('wf-999999')).resolves.toEqual({ ok: false, reason: 'missing' });
    await expect(w.service.adapt(imported)).resolves.toEqual({
      ok: false,
      reason: 'not-eligible',
    });
    w.planner.ready = false;
    await expect(w.service.adapt(id)).resolves.toEqual({ ok: false, reason: 'no-model' });
    w.planner.ready = true;
    w.running.view = taskView('task-2');
    await expect(w.service.adapt(id)).resolves.toEqual({ ok: false, reason: 'busy' });
    expect(w.windows.opened).toHaveLength(0);
  });

  it.each<[string, (w: ReturnType<typeof world>, id: string) => unknown, string]>([
    ['the user says no', (w) => w.windows.press(0, false), 'declined'],
    [
      'a stop comes before the yes is acted on',
      (w) => {
        w.windows.press(0, true);
        w.service.stopped();
      },
      'declined',
    ],
    [
      'the workflow is deleted while the window is open',
      async (w, id) => {
        await w.store.delete(id);
        w.windows.press(0, true);
      },
      'changed',
    ],
  ])('starts nothing when %s', async (_what, then, reason) => {
    const w = world();
    const id = await w.keep(1);
    const answer = w.service.adapt(id);
    await flush();
    await then(w, id);
    await expect(answer).resolves.toEqual({ ok: false, reason });
    expect(w.planner.started).toEqual([]);
  });

  it('says busy when a task began meanwhile', async () => {
    const w = world();
    const id = await w.keep(1);
    w.planner.refuses = true;
    const answer = w.service.adapt(id);
    await flush();
    w.windows.press(0, true);
    await expect(answer).resolves.toEqual({ ok: false, reason: 'busy' });
  });
});

describe('recording what the user does (LE-01, LE-02)', () => {
  const CALLS = [
    { tool: 'open_app', arguments: JSON.stringify({ name: 'Notepad' }), status: 'done' as const },
    {
      tool: 'set_volume',
      arguments: JSON.stringify({ action: 'set', percent: 20 }),
      status: 'done' as const,
    },
  ];
  const shown = (w: ReturnType<typeof world>): string =>
    w.windows.opened.map((one) => one.page.detail).join('\n');
  const press = async (w: ReturnType<typeof world>, yes: boolean): Promise<void> => {
    for (let page = 0; page < w.windows.opened.length; page += 1) {
      w.windows.press(page, yes);
      await flush();
    }
  };

  it('asks in a native window what a recording notes before anything is watched, and watches only on a yes', async () => {
    const w = world();
    const refused = w.service.record();
    await flush();
    expect(w.windows.opened[0]?.owner).toBe('settings');
    expect(w.windows.opened[0]?.page).toMatchObject({
      message: 'Record what you do?',
      ok: 'Start recording',
    });
    expect(shown(w).replace(/\n/g, ' ')).toContain('It does not record keys, clicks, screens');
    w.windows.press(0, false);
    await expect(refused).resolves.toEqual({ ok: false, reason: 'declined' });
    expect(w.recorder.starts).toBe(0);

    const allowed = w.service.record();
    await flush();
    w.windows.press(1, true);
    await expect(allowed).resolves.toEqual({ ok: true });
    expect(w.recorder.starts).toBe(1);
    expect(w.service.view().recording).toMatchObject({ state: 'recording' });
    await expect(w.service.record()).resolves.toEqual({ ok: false, reason: 'busy' });
  });

  it('watches nothing while workflows are off or private, after a stop or a mode that came while asked, and says when it cannot watch', async () => {
    const w = world();
    w.mode.enabled = false;
    await expect(w.service.record()).resolves.toEqual({ ok: false, reason: 'off' });
    w.mode.enabled = true;
    w.mode.isPrivate = true;
    await expect(w.service.record()).resolves.toEqual({ ok: false, reason: 'private' });
    w.mode.isPrivate = false;

    const stopped = w.service.record();
    await flush();
    w.windows.press(0, true);
    w.service.stopped();
    await expect(stopped).resolves.toEqual({ ok: false, reason: 'declined' });
    expect(w.recorder.starts).toBe(0);

    w.recorder.startable = false;
    const blind = w.service.record();
    await flush();
    w.windows.press(1, true);
    await expect(blind).resolves.toEqual({ ok: false, reason: 'unavailable' });
  });

  it('keeps what was noticed only when every step of it is confirmed, as the user’s own, and then forgets the recording', async () => {
    const w = world();
    w.recorder.recorded = CALLS;
    await w.recorder.begin();
    const answer = w.service.reviewRecording();
    await flush();
    expect(w.windows.opened[0]?.page).toMatchObject({
      message: 'Save what you did as a workflow?',
      ok: 'Save workflow',
    });
    await press(w, true);
    await expect(answer).resolves.toMatchObject({ ok: true, kept: 'saved' });
    expect(shown(w)).toContain('| Open Notepad');
    expect(shown(w)).not.toContain('words:');
    const [kept] = w.store.list();
    expect(kept).toMatchObject({ source: 'recorded', stepCount: 2 });
    expect(kept?.name).toMatch(/^Recorded on \d{1,2} \w+/);
    expect(w.store.get(kept!.id)?.workflow.steps.every((one) => one.derived.length === 0)).toBe(
      true,
    );
    expect(w.recorder.current).toBeNull();
    expect(w.manager.startWorkflow).not.toHaveBeenCalled();
  });

  it('leaves the recording to be looked at again when the user says no, and keeps nothing that was thrown away while the window was open', async () => {
    const w = world();
    w.recorder.recorded = CALLS;
    await w.recorder.begin();
    const no = w.service.reviewRecording();
    await flush();
    await press(w, false);
    await expect(no).resolves.toEqual({ ok: false, reason: 'declined' });
    expect(w.recorder.current).toMatchObject({ state: 'ended' });

    const gone = w.service.reviewRecording();
    await flush();
    w.service.discardRecording();
    w.windows.press(w.windows.opened.length - 1, true);
    await flush();
    await expect(gone).resolves.toEqual({ ok: false, reason: 'changed' });
    expect(w.store.list()).toHaveLength(0);
  });

  it('keeps a recording whose programs no app could be found for now, to be reviewed again, and says what was left out of one that is kept (c-wire 183321 F2)', async () => {
    const w = world();
    w.recorder.recorded = [];
    w.recorder.unresolved = 1;
    await w.recorder.begin();
    await expect(w.service.reviewRecording()).resolves.toEqual({
      ok: false,
      reason: 'unresolved',
    });
    expect(w.windows.opened).toHaveLength(0);
    expect(w.recorder.current).not.toBeNull();

    w.recorder.recorded = CALLS;
    const answer = w.service.reviewRecording();
    await flush();
    await press(w, true);
    await expect(answer).resolves.toMatchObject({ ok: true });
    expect(shown(w).replace(/\n/g, ' ')).toContain('1 program that you opened was left out');
    expect(w.recorder.current).toBeNull();
  });

  it('says that there is nothing to keep, or no recording at all, and asks no window then', async () => {
    const w = world();
    await expect(w.service.reviewRecording()).resolves.toEqual({
      ok: false,
      reason: 'not-recording',
    });
    w.recorder.recorded = [];
    await w.recorder.begin();
    await expect(w.service.reviewRecording()).resolves.toEqual({ ok: false, reason: 'nothing' });
    expect(w.windows.opened).toHaveLength(0);
    expect(w.recorder.current).toBeNull();
  });

  it.each([
    ['a stop', (w: ReturnType<typeof world>) => void w.service.stopped()],
    ['Settings closed', (w: ReturnType<typeof world>) => w.service.settingsGone()],
  ])(
    'opens no window about a recording when %s comes while its last looks are made (c-cor 175930 F2)',
    async (_what, come) => {
      const w = world();
      w.recorder.recorded = CALLS;
      await w.recorder.begin();
      let looked: () => void = () => undefined;
      w.recorder.wait = new Promise<void>((resolve) => (looked = resolve));
      const answer = w.service.reviewRecording();
      come(w);
      looked();
      await expect(answer).resolves.toEqual({ ok: false, reason: 'declined' });
      expect(w.windows.opened).toHaveLength(0);
      expect(w.recorder.current).toMatchObject({ state: 'ended' });
    },
  );

  it('throws the recording away when workflows are switched off or a private session begins', async () => {
    const w = world();
    await w.recorder.begin();
    w.service.modeChanged();
    expect(w.recorder.current).not.toBeNull();
    w.mode.isPrivate = true;
    w.service.modeChanged();
    expect(w.recorder.current).toBeNull();
  });
});

describe('editing a workflow (LE-11)', () => {
  /** A workflow of two steps: an app and the volume. */
  const kept = async (w: ReturnType<typeof world>) =>
    w.keep(1, (draft) => {
      draft['steps'] = [
        {
          id: 's1',
          tool: 'open_app',
          args: { name: 'notepad' },
          intent: '',
          maxRisk: 'low',
          derived: [],
        },
        {
          id: 's2',
          tool: 'set_volume',
          args: { action: 'set', percent: 20 },
          intent: '',
          maxRisk: 'low',
          derived: [],
        },
      ];
    });
  const editOf = (w: ReturnType<typeof world>, id: string, over: Partial<WorkflowEdit> = {}) => ({
    id,
    digest: w.store.get(id)!.digest,
    name: 'Morning',
    description: '',
    steps: [
      { from: 1, values: { percent: 40 } },
      { from: 0, values: {} },
    ],
    ...over,
  });
  const shown = (w: ReturnType<typeof world>): string =>
    w.windows.opened.map((one) => one.page.detail).join('\n');

  it('tells the steps with their values and whether new ones can be added, and nothing of them while workflows are off or private', async () => {
    const w = world();
    const id = await kept(w);
    const answer = w.service.editable(id);
    expect(answer).toMatchObject({
      ok: true,
      workflow: {
        digest: w.store.get(id)?.digest,
        name: 'Workflow 1',
        description: 'What number 1 is for',
        canAdd: true,
        steps: [{ words: 'Open notepad' }, { fields: [{ key: 'action' }, { key: 'percent' }] }],
      },
    });
    w.model.available = false;
    expect(w.service.editable(id)).toMatchObject({ ok: true, workflow: { canAdd: false } });
    expect(w.service.editable('wf-999999')).toEqual({ ok: false, reason: 'missing' });
    w.mode.isPrivate = true;
    expect(w.service.editable(id)).toEqual({ ok: false, reason: 'private' });
    w.mode.isPrivate = false;
    w.mode.enabled = false;
    expect(w.service.editable(id)).toEqual({ ok: false, reason: 'off' });
  });

  it('keeps the edit in its place only on a yes in a window that shows every step as it will be, and tells what offers and watches', async () => {
    const w = world();
    const id = await kept(w);
    const answer = w.service.edit(editOf(w, id));
    await flush();
    expect(w.windows.opened[0]?.owner).toBe('settings');
    expect(w.windows.opened[0]?.page).toMatchObject({
      message: 'Save the changes to this workflow?',
      ok: 'Save changes',
    });
    expect(shown(w)).toContain('| Morning');
    expect(shown(w)).toContain('| Change the volume');
    expect(w.store.get(id)?.workflow.name).toBe('Workflow 1');
    w.windows.press(0, true);
    await expect(answer).resolves.toEqual({ ok: true, kept: 'saved' });
    const { workflow } = w.store.get(id)!;
    expect(workflow.name).toBe('Morning');
    expect(workflow.steps.map((one) => [one.id, one.args])).toEqual([
      ['s2', { action: 'set', percent: 40 }],
      ['s1', { name: 'notepad' }],
    ]);
    expect(w.offers.set).toHaveBeenCalled();
    expect(w.armTriggers).toHaveBeenCalled();
    expect(w.changed).toHaveBeenCalled();
    expect(w.manager.startWorkflow).not.toHaveBeenCalled();
  });

  it('asks nothing for an edit that changes nothing', async () => {
    const w = world();
    const id = await kept(w);
    await expect(
      w.service.edit(
        editOf(w, id, {
          name: 'Workflow 1',
          description: 'What number 1 is for',
          steps: [
            { from: 0, values: {} },
            { from: 1, values: { percent: 20 } },
          ],
        }),
      ),
    ).resolves.toEqual({ ok: true, kept: 'unchanged' });
    expect(w.windows.opened).toHaveLength(0);
  });

  it.each<[string, Partial<WorkflowEdit>, string]>([
    ['a step that there is not', { steps: [{ from: 5, values: {} }] }, 'invalid'],
    ['no step at all', { steps: [] }, 'invalid'],
    ['a name that may not be', { name: 'a\u202eb' }, 'invalid'],
    [
      'a value that the tool does not take',
      { steps: [{ from: 1, values: { percent: 900 } }] },
      'not-runnable',
    ],
    ['an older one', { digest: 'e'.repeat(64) }, 'changed'],
  ])('keeps nothing for %s, and asks nothing', async (_what, over, reason) => {
    const w = world();
    const id = await kept(w);
    await expect(w.service.edit(editOf(w, id, over))).resolves.toEqual({ ok: false, reason });
    expect(w.windows.opened).toHaveLength(0);
    expect(w.store.get(id)?.workflow.name).toBe('Workflow 1');
  });

  it.each<[string, (w: ReturnType<typeof world>, id: string) => Promise<unknown> | void, string]>([
    ['the user says no', (w) => w.windows.press(0, false), 'declined'],
    [
      'a private session begins while the window is open',
      (w) => {
        w.mode.isPrivate = true;
        w.windows.press(0, true);
      },
      'changed',
    ],
    [
      'a stop comes before the yes is acted on',
      (w) => {
        w.windows.press(0, true);
        w.service.stopped();
      },
      'declined',
    ],
  ])('keeps nothing when %s', async (_what, then, reason) => {
    const w = world();
    const id = await kept(w);
    const answer = w.service.edit(editOf(w, id));
    await flush();
    await then(w, id);
    await expect(answer).resolves.toEqual({ ok: false, reason });
    expect(w.store.get(id)?.workflow.name).toBe('Workflow 1');
  });

  it('adds the steps that a model drafts from words after the others, shown with the words and the values that are not the user’s', async () => {
    const w = world();
    const id = await kept(w);
    w.model.calls = [{ name: 'set_brightness', args: { action: 'set', percent: 70 } }];
    const answer = w.service.edit(editOf(w, id, { add: 'brighten the screen' }));
    await flush();
    expect(w.model.requests[0]?.request.messages[1]?.content).toBe('brighten the screen');
    for (let page = 0; page < w.windows.opened.length; page += 1) {
      w.windows.press(page, true);
      await flush();
    }
    await expect(answer).resolves.toEqual({ ok: true, kept: 'saved' });
    expect(shown(w)).toContain('For new steps you wrote:\n| brighten the screen');
    expect(shown(w)).toContain('Not from your words:');
    expect(w.store.get(id)?.workflow.steps.map((one) => one.tool)).toEqual([
      'set_volume',
      'open_app',
      'set_brightness',
    ]);
  });

  it('keeps nothing when the model does not answer or is not there, and asks no window', async () => {
    const w = world();
    const id = await kept(w);
    w.model.available = false;
    await expect(w.service.edit(editOf(w, id, { add: 'mute' }))).resolves.toEqual({
      ok: false,
      reason: 'no-model',
    });
    w.model.available = true;
    w.model.fails = new AiError('network', 'down');
    await expect(w.service.edit(editOf(w, id, { add: 'mute' }))).resolves.toMatchObject({
      ok: false,
      reason: 'model',
    });
    expect(w.windows.opened).toHaveLength(0);
  });
});

describe('drafting a workflow from words (LE-05)', () => {
  const SAID = 'open notepad and set the volume to 20';
  const CALLS = [
    { name: 'open_app', args: { name: 'notepad' } },
    { name: 'set_volume', args: { action: 'set', percent: 20 } },
  ];

  const drafting = () => {
    const w = world();
    w.model.calls = [...CALLS];
    return w;
  };
  const shown = (w: ReturnType<typeof world>): string =>
    w.windows.opened.map((one) => one.page.detail).join('\n');

  it('asks a model once with the words and the tools and nothing else, shows the steps over the settings, and keeps them only on a yes', async () => {
    const w = drafting();
    const answer = w.service.draft(SAID);
    await flush();
    expect(w.model.requests).toHaveLength(1);
    const [asked] = w.model.requests;
    expect(asked?.request.messages.map((one) => one.role)).toEqual(['system', 'user']);
    expect(asked?.request.messages[1]?.content).toBe(SAID);
    expect(asked?.request.tools).toEqual(toolbox.definitions());
    expect(asked?.request.memory).toBeUndefined();
    expect(asked?.options).toEqual({ needs: ['tools'], mode: 'deliberate' });
    expect(w.windows.opened[0]?.owner).toBe('settings');
    expect(w.windows.opened[0]?.page).toMatchObject({
      message: 'Save this drafted workflow?',
      ok: 'Save workflow',
    });
    expect(shown(w).replace(/\n/g, ' ')).toContain('Nothing has been run.');
    expect(shown(w)).toContain(`You wrote:\n| ${SAID}`);
    expect(shown(w)).toContain('| Open notepad');
    expect(shown(w)).not.toContain('Chosen by the model');
    expect(w.store.list()).toHaveLength(0);
    w.windows.press(0, true);
    await expect(answer).resolves.toMatchObject({ ok: true, kept: 'saved' });
    expect(w.store.list()).toMatchObject([{ name: SAID, source: 'drafted', stepCount: 2 }]);
    expect(w.manager.startWorkflow).not.toHaveBeenCalled();
  });

  it('says which values the model chose that are not in the words, and how many steps of the draft are left out', async () => {
    const w = world();
    w.model.calls = [
      { name: 'set_volume', args: { action: 'set', percent: 55 } },
      { name: 'set_alarm', args: { at: '2026-12-25T07:00:00Z' } },
    ];
    const answer = w.service.draft('make it a bit louder');
    await flush();
    expect(shown(w)).toContain('1 value was chosen by the model: check it.');
    expect(shown(w)).toContain('Chosen by the model, not from your words:');
    expect(shown(w)).toContain('1 step of the draft cannot be in a workflow, and was left out.');
    w.windows.press(0, false);
    await expect(answer).resolves.toEqual({ ok: false, reason: 'declined' });
    expect(w.store.list()).toHaveLength(0);
  });

  it.each([
    ['calls no tool', []],
    ['calls only what a workflow cannot hold', [{ name: 'set_alarm', args: { at: 'soon' } }]],
  ])('keeps nothing, and opens no window, when the model %s', async (_what, calls) => {
    const w = world();
    w.model.calls = calls;
    await expect(w.service.draft(SAID)).resolves.toEqual({ ok: false, reason: 'nothing' });
    expect(w.windows.opened).toHaveLength(0);
    expect(w.store.list()).toHaveLength(0);
  });

  it.each([
    ['off', (w: ReturnType<typeof world>) => void (w.mode.enabled = false)],
    ['private', (w: ReturnType<typeof world>) => void (w.mode.isPrivate = true)],
    ['no-model', (w: ReturnType<typeof world>) => void (w.model.available = false)],
    ['no-model', (w: ReturnType<typeof world>) => void (w.offered.tools = false)],
  ])('does not ask a model, and answers %s', async (reason, change) => {
    const w = drafting();
    change(w);
    await expect(w.service.draft(SAID)).resolves.toEqual({ ok: false, reason });
    expect(w.model.requests).toHaveLength(0);
  });

  it('does not ask a model while a window of the workflows is open, or while another draft is under way, which the page is told of', async () => {
    const w = drafting();
    const held = gate();
    w.model.wait = held.promise;
    const first = w.service.draft(SAID);
    await flush();
    expect(w.service.view().drafting).toBe(true);
    expect(w.service.isDrafting()).toBe(true);
    await expect(w.service.draft(SAID)).resolves.toEqual({ ok: false, reason: 'busy' });
    w.changed.mockClear();
    held.open();
    await flush();
    expect(w.changed).toHaveBeenCalled();
    expect(w.service.view().drafting).toBe(false);
    await expect(w.service.draft(SAID)).resolves.toEqual({ ok: false, reason: 'busy' });
    expect(w.model.requests).toHaveLength(1);
    w.windows.press(0, false);
    await first;
  });

  it('is ended by a stop, which counts it, and what the model would have answered is not shown', async () => {
    const w = drafting();
    w.model.wait = gate().promise;
    const answer = w.service.draft(SAID);
    await flush();
    expect(w.service.stopped()).toBe(1);
    await expect(answer).resolves.toEqual({ ok: false, reason: 'stopped' });
    expect(w.model.requests[0]?.signal.aborted).toBe(true);
    expect(w.windows.opened).toHaveLength(0);
    expect(w.service.isDrafting()).toBe(false);
    expect(w.service.stopped()).toBe(0);
  });

  it('is dropped when the page that asked for it is gone, and what a model that goes on in spite of it answers is not shown (c-win 120811 F1)', async () => {
    const w = drafting();
    const held = gate();
    w.model.wait = held.promise;
    w.model.deaf = true;
    const answer = w.service.draft(SAID);
    await flush();
    w.service.settingsGone();
    expect(w.model.requests[0]?.signal.aborted).toBe(true);
    held.open();
    await flush();
    expect(w.windows.opened).toHaveLength(0);
    await expect(answer).resolves.toEqual({ ok: false, reason: 'changed' });
    expect(w.store.list()).toHaveLength(0);
    expect(w.service.isDrafting()).toBe(false);
  });

  it('opens no window for a draft that a stop ended once the model had answered (c-adv 122650 F1)', async () => {
    const w = drafting();
    let stopped = false;
    // The page is told that the model is not asked any more, and a stop comes then, before the window is opened.
    w.changed.mockImplementation(() => {
      if (stopped || w.service.isDrafting() || w.model.requests.length === 0) return;
      stopped = true;
      w.service.stopped();
    });
    await expect(w.service.draft(SAID)).resolves.toEqual({ ok: false, reason: 'stopped' });
    expect(stopped).toBe(true);
    expect(w.windows.opened).toHaveLength(0);
    expect(w.store.list()).toHaveLength(0);
  });

  it('is ended when the switch or a private session changes', async () => {
    const w = drafting();
    w.model.wait = gate().promise;
    const answer = w.service.draft(SAID);
    await flush();
    w.mode.isPrivate = true;
    w.service.modeChanged();
    await expect(answer).resolves.toEqual({ ok: false, reason: 'changed' });
    expect(w.windows.opened).toHaveLength(0);
  });

  it('does not look at what a model answers after a stop, even one that goes on in spite of it', async () => {
    const w = drafting();
    const held = gate();
    w.model.wait = held.promise;
    w.model.deaf = true;
    const answer = w.service.draft(SAID);
    await flush();
    w.service.stopped();
    held.open();
    await expect(answer).resolves.toEqual({ ok: false, reason: 'stopped' });
    expect(w.windows.opened).toHaveLength(0);
  });

  it('does not keep a draft when the mode changes while its window is open', async () => {
    const w = drafting();
    const answer = w.service.draft(SAID);
    await flush();
    w.mode.enabled = false;
    w.service.modeChanged();
    await expect(answer).resolves.toEqual({ ok: false, reason: 'changed' });
    expect(w.store.list()).toHaveLength(0);
  });

  it.each(['length', 'filtered'] as const)(
    'makes no draft of an answer that was cut short or held back (%s), for steps may be missing',
    async (finish) => {
      const w = drafting();
      w.model.finish = finish;
      await expect(w.service.draft(SAID)).resolves.toEqual({
        ok: false,
        reason: 'model',
        message: 'The model did not finish its answer.',
      });
      expect(w.windows.opened).toHaveLength(0);
    },
  );

  it('opens no window when a private session began while the model was asked, though nothing was told of it', async () => {
    const w = drafting();
    w.model.asked = () => {
      w.mode.isPrivate = true;
    };
    await expect(w.service.draft(SAID)).resolves.toEqual({ ok: false, reason: 'changed' });
    expect(w.windows.opened).toHaveLength(0);
  });

  it('says why the model did not answer, in words that hold no key', async () => {
    const w = drafting();
    w.model.fails = new AiError('budget', failureMessage('budget', 'x'));
    await expect(w.service.draft(SAID)).resolves.toEqual({
      ok: false,
      reason: 'model',
      message: failureMessage('budget', 'x'),
    });
    w.model.fails = new Error('sk-secret went wrong');
    const answer = await w.service.draft(SAID);
    expect(answer).toEqual({
      ok: false,
      reason: 'model',
      message: failureMessage('server', 'The language model'),
    });
    expect(w.windows.opened).toHaveLength(0);
    expect(loggedText(w.logger)).not.toContain(SAID);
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

    it('deletes nothing when a stop comes after the yes, before the change is made: the window cannot be taken back any more, and the yes is not acted on (c-adv 214847 F2)', async () => {
      const w = world();
      const id = await w.keep(1);
      const asked = w.service.delete(id, seen(w), 'settings');
      await flush();
      w.windows.press(0, true);
      // The window has answered and is closed; the service has not gone on yet.
      let present = false;
      queueMicrotask(() => {
        present = w.store.get(id) !== null;
        w.service.stopped();
      });
      await expect(asked).resolves.toEqual({ ok: false, reason: 'declined' });
      expect(present).toBe(true);
      expect(w.store.get(id)).not.toBeNull();
    });

    it('deletes nothing when a stop comes while the change waits for the file, and says that the user declined (c-sec 075450 F1)', async () => {
      const w = world();
      const id = await w.keep(1);
      const asked = w.service.delete(id, seen(w), 'settings');
      await flush();
      const held = gate();
      w.files.plan('workflows.json', { wait: held.promise });
      w.windows.press(0, true);
      await flush();
      w.service.stopped();
      held.open();
      await expect(asked).resolves.toEqual({ ok: false, reason: 'declined' });
      expect(w.store.get(id)).not.toBeNull();
      expect(w.history.stops).toBe(1);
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

    it('names the records that could not be read, which go too, and the copy that is kept of the file (c-cor 191447 F1)', async () => {
      const first = world();
      await first.keep(1);
      const file = JSON.parse(first.files.text('workflows.json') ?? '') as { records: unknown[] };
      const w = world();
      w.files.seed(
        'workflows.json',
        JSON.stringify({ ...file, records: [...file.records, { id: 'nope' }] }),
      );

      const asked = w.service.clear(seen(w), 'settings');
      await flush();
      expect(w.windows.opened[0]?.page.detail.replace(/\n/g, ' ')).toContain(
        '1 record that could not be read: it goes too, and a copy of the file',
      );
      w.windows.press(0, false);
      await expect(asked).resolves.toEqual({ ok: false, reason: 'declined' });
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

    it('asks for a history that holds only records that could not be read, and names them, for they are in the file too (c-wire 073434 F2)', async () => {
      const w = world();
      w.history.dropped = 2;
      const asked = w.service.clearHistory(stamp(w), 'settings');
      await flush();
      expect(w.windows.opened[0]?.page.detail.replace(/\n/g, ' ')).toContain(
        '2 records that could not be read, which go too',
      );
      w.windows.press(0, true);
      await expect(asked).resolves.toEqual({ ok: true });
      expect(w.history.clears).toBe(1);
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

    it('has nothing to delete, and asks nothing, when no run is kept and no record was left out', async () => {
      const w = world();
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

describe('the voice command of a workflow (LE-06)', () => {
  const PHRASE = 'begin the morning routine';

  const phraseOf = (w: ReturnType<typeof world>, id: string): string | undefined =>
    w.service.view().workflows.find((one) => one.id === id)?.phrase;

  it('is kept for a workflow that is there, shown in its row, and taken away when asked', async () => {
    const w = world();
    const id = await w.keep(1);
    const changes = w.changed.mock.calls.length;

    await expect(w.service.setPhrase(id, `  ${PHRASE}  `)).resolves.toEqual({ ok: true });
    expect(phraseOf(w, id)).toBe(PHRASE);
    expect(w.changed.mock.calls.length).toBe(changes + 1);

    await expect(w.service.setPhrase(id, null)).resolves.toEqual({ ok: true });
    expect(phraseOf(w, id)).toBeUndefined();
    expect(w.phrases.file.phrases).toEqual({});
  });

  it.each([
    ['standup', 'short'],
    [`a ${'b'.repeat(90)}`, 'long'],
    ['open notepad', 'reserved'],
    ['Open Notepad!', 'reserved'],
  ] as const)('is not given when %j is %s', async (phrase, reason) => {
    const w = world();
    const id = await w.keep(1);

    await expect(w.service.setPhrase(id, phrase)).resolves.toEqual({ ok: false, reason });
    expect(phraseOf(w, id)).toBeUndefined();
  });

  it('is not given to two workflows, however it is written, and may be written again for its own', async () => {
    const w = world();
    const first = await w.keep(1);
    const second = await w.keep(2);
    await w.service.setPhrase(first, PHRASE);

    await expect(w.service.setPhrase(second, 'Begin the morning routine.')).resolves.toEqual({
      ok: false,
      reason: 'taken',
    });
    await expect(w.service.setPhrase(first, 'Begin the morning routine.')).resolves.toEqual({
      ok: true,
    });
    expect(phraseOf(w, second)).toBeUndefined();
  });

  it('is not given in a private session, nor to a workflow that is not there, and a file that cannot be written is told', async () => {
    const w = world();
    const id = await w.keep(1);

    w.mode.isPrivate = true;
    await expect(w.service.setPhrase(id, PHRASE)).resolves.toEqual({
      ok: false,
      reason: 'private',
    });
    w.mode.isPrivate = false;
    await expect(w.service.setPhrase('wf-999999', PHRASE)).resolves.toEqual({
      ok: false,
      reason: 'missing',
    });
    w.phrases.locked = true;
    await expect(w.service.setPhrase(id, PHRASE)).resolves.toEqual({
      ok: false,
      reason: 'unavailable',
    });
    expect(w.phrases.file.phrases).toEqual({});
  });

  it('does not say that a phrase was taken away while its file cannot be read, for it is still there', async () => {
    const w = world();
    const id = await w.keep(1);
    await w.service.setPhrase(id, PHRASE);
    w.phrases.locked = true;
    await expect(w.service.setPhrase(id, null)).resolves.toEqual({
      ok: false,
      reason: 'unavailable',
    });
    expect(w.phrases.file.phrases).toEqual({ [id]: PHRASE });
  });

  it('says that a phrase is not on the disk yet when its write did not go, and drops the phrases of workflows that are gone at the next write', async () => {
    const w = world();
    const first = await w.keep(1);
    const second = await w.keep(2);
    await w.service.setPhrase(first, PHRASE);
    await w.store.delete(first);

    w.phrases.unsaved = true;
    await expect(w.service.setPhrase(second, 'begin the evening routine')).resolves.toEqual({
      ok: false,
      reason: 'unsaved',
    });
    expect(Object.keys(w.phrases.file.phrases)).toEqual([second]);
  });

  it('opens the window of the workflow over the bar when it is said, and runs it on a yes', async () => {
    const w = world();
    const id = await w.keep(1);
    await w.service.setPhrase(id, PHRASE);

    expect(w.service.askByPhrase('Hey Beekeeper, begin the morning routine.')).toEqual({
      name: workflowOf(1).name,
      refusal: null,
    });
    await flush();
    expect(w.windows.opened).toHaveLength(1);
    expect(w.windows.opened[0]?.owner).toBe('assistant');
    expect(w.manager.startWorkflow).not.toHaveBeenCalled();

    w.windows.press(0, true);
    await flush();
    expect(w.manager.startWorkflow).toHaveBeenCalledTimes(1);
    expect(w.notice).not.toHaveBeenCalled();
  });

  it('runs nothing on a Cancel, and says nothing of it: the user knows', async () => {
    const w = world();
    const id = await w.keep(1);
    await w.service.setPhrase(id, PHRASE);

    w.service.askByPhrase(PHRASE);
    await flush();
    w.windows.press(0, false);
    await flush();

    expect(w.manager.startWorkflow).not.toHaveBeenCalled();
    expect(w.notice).not.toHaveBeenCalled();
  });

  it('tells a refusal that comes after its window was open, for a reason that the user did not choose', async () => {
    const w = world();
    const id = await w.keep(1);
    await w.service.setPhrase(id, PHRASE);

    w.service.askByPhrase(PHRASE);
    await flush();
    await w.store.delete(id);
    w.windows.press(0, true);
    await flush();

    expect(w.manager.startWorkflow).not.toHaveBeenCalled();
    expect(w.notice).toHaveBeenCalledWith('changed');
  });

  it('says why it cannot be asked for now, with no window: a private session, a task under way, values that must be given', async () => {
    const w = world();
    const id = await w.keep(1);
    await w.service.setPhrase(id, PHRASE);

    w.mode.isPrivate = true;
    expect(w.service.askByPhrase(PHRASE)?.refusal).toBe('private');
    w.mode.isPrivate = false;
    w.running.view = taskView('task-9');
    expect(w.service.askByPhrase(PHRASE)?.refusal).toBe('busy');
    expect(w.windows.opened).toHaveLength(0);
  });

  it('is no phrase while workflows are off, nor once its workflow is gone, nor for other words', async () => {
    const w = world();
    const id = await w.keep(1);
    await w.service.setPhrase(id, PHRASE);

    expect(w.service.askByPhrase('begin the evening routine')).toBeNull();
    w.mode.enabled = false;
    expect(w.service.askByPhrase(PHRASE)).toBeNull();
    w.mode.enabled = true;
    await w.store.delete(id);
    expect(w.service.askByPhrase(PHRASE)).toBeNull();
    expect(w.windows.opened).toHaveLength(0);
  });

  it('is taken away with its workflow when that is deleted, and with all of them when they are', async () => {
    const w = world();
    const first = await w.keep(1);
    const second = await w.keep(2);
    await w.service.setPhrase(first, PHRASE);
    await w.service.setPhrase(second, 'begin the evening routine');

    const one = w.service.delete(first, w.service.view().revision, 'settings');
    await flush();
    w.windows.press(0, true);
    await expect(one).resolves.toEqual({ ok: true });
    expect(Object.keys(w.phrases.file.phrases)).toEqual([second]);

    const all = w.service.clear(w.service.view().revision, 'settings');
    await flush();
    w.windows.press(1, true);
    await expect(all).resolves.toEqual({ ok: true });
    expect(w.phrases.file.phrases).toEqual({});
  });

  it('still deletes the workflow when the file of the phrases cannot be written, and says that the phrase is left: it matches nothing (c-win 095501 F2)', async () => {
    const w = world();
    const id = await w.keep(1);
    await w.service.setPhrase(id, PHRASE);
    w.phrases.locked = true;

    const deleted = w.service.delete(id, w.service.view().revision, 'settings');
    await flush();
    w.windows.press(0, true);
    await expect(deleted).resolves.toEqual({ ok: false, reason: 'phrase-kept' });
    expect(w.store.get(id)).toBeNull();
    expect(w.phrases.file.phrases).toEqual({ [id]: PHRASE });
    expect(w.service.askByPhrase(PHRASE)).toBeNull();
    expect(loggedText(w.logger)).toContain('could not be taken away');
  });

  it.each(['locked', 'unsaved', 'exitCopy'] as const)(
    'still deletes the workflow when the file of the triggers is %s, and says that what it was offered at is left (c-cor 175930 F7, c-cor 201503 F1)',
    async (how) => {
      const w = world();
      const id = await w.keep(1);
      await w.service.setTrigger(id, { kind: 'program', program: 'winword.exe' });
      w.triggers[how] = true;

      const deleted = w.service.delete(id, w.service.view().revision, 'settings');
      await flush();
      w.windows.press(0, true);
      await expect(deleted).resolves.toEqual({ ok: false, reason: 'trigger-kept' });
      expect(w.store.get(id)).toBeNull();
    },
  );

  it('says that phrases are left when all workflows are deleted and the phrases do not reach the disk', async () => {
    const w = world();
    const id = await w.keep(1);
    await w.service.setPhrase(id, PHRASE);
    w.phrases.unsaved = true;

    const all = w.service.clear(w.service.view().revision, 'settings');
    await flush();
    w.windows.press(0, true);
    await expect(all).resolves.toEqual({ ok: false, reason: 'phrase-kept' });
    expect(w.store.list()).toHaveLength(0);
  });
});

describe('the time of a workflow (LE-07)', () => {
  const DAILY = { kind: 'daily', at: '08:00' } as const;
  const timed = (id: string) => ({ ...DAILY, id, workflowId: id, paused: false });

  it('is given to a workflow, said in words on the page, and told to what offers it, and runs nothing', async () => {
    const w = world();
    const id = await w.keep(1);
    expect(w.service.view().workflows[0]).toMatchObject({ schedulable: true });
    expect(w.service.view().workflows[0]?.schedule).toBeUndefined();
    await expect(w.service.setSchedule(id, DAILY)).resolves.toEqual({ ok: true });
    expect(w.service.view().workflows[0]?.schedule).toEqual({
      rule: DAILY,
      words: 'every day at 8:00',
    });
    expect(w.offers.set).toHaveBeenLastCalledWith([timed(id)]);
    expect(w.changed).toHaveBeenCalled();
    expect(w.windows.opened).toHaveLength(0);

    await expect(w.service.setSchedule(id, null)).resolves.toEqual({ ok: true });
    expect(w.service.view().workflows[0]?.schedule).toBeUndefined();
    expect(w.offers.set).toHaveBeenLastCalledWith([]);
  });

  it.each([
    ['came from a file', (draft: Record<string, unknown>) => void (draft['source'] = 'imported')],
    [
      'holds a value that was not in the words of the user',
      (draft: Record<string, unknown>) =>
        void ((draft['steps'] as Array<Record<string, unknown>>)[0]!['derived'] = ['/name']),
    ],
    [
      'takes a value that has no default',
      (draft: Record<string, unknown>) => {
        draft['params'] = [{ name: 'who', label: 'Whom', type: 'text' }];
        draft['steps'] = [
          {
            id: 's1',
            tool: 'add_note',
            args: { text: { param: 'who' } },
            maxRisk: 'low',
            intent: '',
            derived: [],
          },
        ];
      },
    ],
  ])('is not given to a workflow that %s', async (_what, change) => {
    const w = world();
    const id = await w.keep(1, change);
    expect(w.service.view().workflows[0]).toMatchObject({ schedulable: false });
    await expect(w.service.setSchedule(id, DAILY)).resolves.toEqual({
      ok: false,
      reason: 'not-schedulable',
    });
    expect(w.schedules.file.schedules).toEqual({});
  });

  it('is not saved in a private session, for a workflow that is not there, past as many as are offered, or while its file cannot be read; a write that did not go is said', async () => {
    const w = world();
    const id = await w.keep(1);
    const answered = (rule: { kind: 'daily'; at: string } | null = DAILY) =>
      w.service.setSchedule(id, rule);

    w.mode.isPrivate = true;
    await expect(answered()).resolves.toEqual({ ok: false, reason: 'private' });
    w.mode.isPrivate = false;
    await expect(w.service.setSchedule('wf-999999', DAILY)).resolves.toEqual({
      ok: false,
      reason: 'missing',
    });
    w.schedules.locked = true;
    await expect(answered()).resolves.toEqual({ ok: false, reason: 'unavailable' });
    w.schedules.locked = false;
    w.schedules.unsaved = true;
    await expect(answered()).resolves.toEqual({ ok: false, reason: 'unsaved' });
    expect(w.offers.set).toHaveBeenLastCalledWith([timed(id)]);
    w.schedules.unsaved = false;

    const others = await Promise.all(Array.from({ length: 20 }, (_, n) => w.keep(n + 2)));
    for (const other of others.slice(0, 19)) await w.service.setSchedule(other, DAILY);
    await expect(w.service.setSchedule(others[19] as string, DAILY)).resolves.toEqual({
      ok: false,
      reason: 'too-many',
    });
    await expect(answered({ kind: 'daily', at: '09:00' })).resolves.toEqual({ ok: true });
  });

  it('is taken away with its workflow when that is deleted, and with all of them when they are', async () => {
    const w = world();
    const first = await w.keep(1);
    const second = await w.keep(2);
    await w.service.setSchedule(first, DAILY);
    await w.service.setSchedule(second, DAILY);

    const one = w.service.delete(first, w.service.view().revision, 'settings');
    await flush();
    w.windows.press(0, true);
    await expect(one).resolves.toEqual({ ok: true });
    expect(w.offers.set).toHaveBeenLastCalledWith([timed(second)]);

    const all = w.service.clear(w.service.view().revision, 'settings');
    await flush();
    w.windows.press(1, true);
    await expect(all).resolves.toEqual({ ok: true });
    expect(w.schedules.file.schedules).toEqual({});
    expect(w.offers.set).toHaveBeenLastCalledWith([]);
  });

  it('is said to be held back on the page while an emergency stop holds it', () => {
    const w = world();
    expect(w.service.view().offersPaused).toBe(false);
    w.offers.paused.mockReturnValue(true);
    expect(w.service.view().offersPaused).toBe(true);
  });
});

describe('what on the PC a workflow is offered at (LE-08)', () => {
  const PROGRAM = { kind: 'program', program: 'winword.exe' } as const;
  const FOLDER = 'C:\\Users\\me\\Downloads';

  it('is given to a workflow, said in words on the page, handed to what watches, and runs nothing', async () => {
    const w = world();
    const id = await w.keep(1);
    expect(w.service.view().workflows[0]?.trigger).toBeUndefined();
    await expect(w.service.setTrigger(id, PROGRAM)).resolves.toEqual({ ok: true });
    expect(w.service.view().workflows[0]?.trigger).toEqual({
      kind: 'program',
      words: 'when winword.exe opens a window',
      program: 'winword.exe',
    });
    expect(w.triggers.file.triggers).toEqual({ [id]: PROGRAM });
    expect(w.armTriggers).toHaveBeenCalledTimes(1);
    expect(w.changed).toHaveBeenCalled();
    expect(w.windows.opened).toHaveLength(0);
    expect(w.started).toHaveLength(0);

    await expect(w.service.setTrigger(id, null)).resolves.toEqual({ ok: true });
    expect(w.service.view().workflows[0]?.trigger).toBeUndefined();
    expect(w.triggers.file.triggers).toEqual({});
    expect(w.armTriggers).toHaveBeenCalledTimes(2);
  });

  it('is the folder that the user chose in the window of the folders, of which the page is told the name and not where it is', async () => {
    const w = world();
    const id = await w.keep(1);
    w.folder.next = FOLDER;
    await expect(w.service.chooseTriggerFolder(id)).resolves.toEqual({ ok: true });
    expect(w.folder.asked).toBe(1);
    expect(w.triggers.file.triggers).toEqual({ [id]: { kind: 'folder', folder: FOLDER } });
    const view = w.service.view();
    expect(view.workflows[0]?.trigger).toEqual({
      kind: 'folder',
      words: 'when a new file is in “Downloads”',
    });
    expect(JSON.stringify(view)).not.toContain('Users');
    w.unwatched.add(FOLDER);
    expect(w.service.view().workflows[0]?.trigger).toEqual({
      kind: 'folder',
      words: 'when a new file is in “Downloads”',
      unwatched: true,
    });
  });

  it('keeps nothing when no folder is chosen, and opens one window of the folders at a time', async () => {
    const w = world();
    const id = await w.keep(1);
    let choose: (folder: string | null) => void = () => undefined;
    w.folder.wait = new Promise((resolve) => (choose = resolve));
    const first = w.service.chooseTriggerFolder(id);
    await expect(w.service.chooseTriggerFolder(id)).resolves.toEqual({
      ok: false,
      reason: 'declined',
    });
    expect(w.folder.asked).toBe(1);
    choose(null);
    await expect(first).resolves.toEqual({ ok: false, reason: 'declined' });
    expect(w.triggers.file.triggers).toEqual({});
    expect(w.armTriggers).not.toHaveBeenCalled();

    w.folder.wait = null;
    w.folder.next = FOLDER;
    await expect(w.service.chooseTriggerFolder(id)).resolves.toEqual({ ok: true });
  });

  it.each([
    ['a stop', (w: ReturnType<typeof world>) => void w.service.stopped()],
    ['Settings closed', (w: ReturnType<typeof world>) => w.service.settingsGone()],
    [
      'a private session, though it has ended again,',
      (w: ReturnType<typeof world>) => {
        w.mode.isPrivate = true;
        w.service.modeChanged();
        w.mode.isPrivate = false;
      },
    ],
  ])(
    'keeps no trigger when %s comes while its folder is chosen, and no other window opens beside it (c-cor 175930 F3)',
    async (_what, come) => {
      const w = world();
      const id = await w.keep(1);
      let choose: (folder: string | null) => void = () => undefined;
      w.folder.wait = new Promise((resolve) => (choose = resolve));
      const answer = w.service.chooseTriggerFolder(id);
      await flush();
      expect(w.confirmer.busy).toBe(true);
      come(w);
      choose(FOLDER);
      await expect(answer).resolves.toEqual({ ok: false, reason: 'declined' });
      expect(w.triggers.file.triggers).toEqual({});
    },
  );

  it.each([
    ['a stop', (w: ReturnType<typeof world>) => void w.service.stopped()],
    [
      'the switch turned off and on again',
      (w: ReturnType<typeof world>) => {
        w.mode.enabled = false;
        w.service.modeChanged();
        w.mode.enabled = true;
      },
    ],
    [
      'a private session that has ended again',
      (w: ReturnType<typeof world>) => {
        w.mode.isPrivate = true;
        w.service.modeChanged();
        w.mode.isPrivate = false;
      },
    ],
  ])(
    'keeps no trigger when %s comes after the window closed, before what waited for it goes on (c-adv 204640 F1, c-sec 213236 F2)',
    async (_what, come) => {
      const w = world();
      const id = await w.keep(1);
      w.folder.next = FOLDER;
      w.folder.onAsk = () => queueMicrotask(() => queueMicrotask(() => come(w)));
      await expect(w.service.chooseTriggerFolder(id)).resolves.toEqual({
        ok: false,
        reason: 'declined',
      });
      expect(w.triggers.file.triggers).toEqual({});
    },
  );

  it.each([
    ['came from a file', (draft: Record<string, unknown>) => void (draft['source'] = 'imported')],
    [
      'holds a value that was not in the words of the user',
      (draft: Record<string, unknown>) =>
        void ((draft['steps'] as Array<Record<string, unknown>>)[0]!['derived'] = ['/name']),
    ],
  ])(
    'is not given to a workflow that %s, and no window is opened for it',
    async (_what, change) => {
      const w = world();
      const id = await w.keep(1, change);
      await expect(w.service.setTrigger(id, PROGRAM)).resolves.toEqual({
        ok: false,
        reason: 'not-schedulable',
      });
      await expect(w.service.chooseTriggerFolder(id)).resolves.toEqual({
        ok: false,
        reason: 'not-schedulable',
      });
      expect(w.folder.asked).toBe(0);
      expect(w.triggers.file.triggers).toEqual({});
    },
  );

  it('is not saved in a private session, for a workflow that is not there, past as many as are watched for, or while its file cannot be read; a write that did not go is said', async () => {
    const w = world();
    const id = await w.keep(1);
    w.mode.isPrivate = true;
    await expect(w.service.setTrigger(id, PROGRAM)).resolves.toEqual({
      ok: false,
      reason: 'private',
    });
    await expect(w.service.chooseTriggerFolder(id)).resolves.toEqual({
      ok: false,
      reason: 'private',
    });
    expect(w.folder.asked).toBe(0);
    w.mode.isPrivate = false;
    await expect(w.service.setTrigger('wf-999999', PROGRAM)).resolves.toEqual({
      ok: false,
      reason: 'missing',
    });
    w.triggers.locked = true;
    await expect(w.service.setTrigger(id, PROGRAM)).resolves.toEqual({
      ok: false,
      reason: 'unavailable',
    });
    w.triggers.locked = false;
    w.triggers.unsaved = true;
    await expect(w.service.setTrigger(id, PROGRAM)).resolves.toEqual({
      ok: false,
      reason: 'unsaved',
    });
    // It is in use for now all the same: what watches is told.
    expect(w.armTriggers).toHaveBeenCalled();
    w.triggers.unsaved = false;

    const others = await Promise.all(Array.from({ length: 10 }, (_, n) => w.keep(n + 2)));
    for (const other of others.slice(0, 9)) await w.service.setTrigger(other, PROGRAM);
    await expect(w.service.setTrigger(others[9] as string, PROGRAM)).resolves.toEqual({
      ok: false,
      reason: 'too-many',
    });
    await expect(w.service.setTrigger(id, { kind: 'folder', folder: FOLDER })).resolves.toEqual({
      ok: true,
    });
  });

  it('is taken away with its workflow when that is deleted, and with all of them when they are', async () => {
    const w = world();
    const first = await w.keep(1);
    const second = await w.keep(2);
    await w.service.setTrigger(first, PROGRAM);
    await w.service.setTrigger(second, PROGRAM);
    w.armTriggers.mockClear();

    const one = w.service.delete(first, w.service.view().revision, 'settings');
    await flush();
    w.windows.press(0, true);
    await expect(one).resolves.toEqual({ ok: true });
    expect(w.triggers.file.triggers).toEqual({ [second]: PROGRAM });
    expect(w.armTriggers).toHaveBeenCalled();

    const all = w.service.clear(w.service.view().revision, 'settings');
    await flush();
    w.windows.press(1, true);
    await expect(all).resolves.toEqual({ ok: true });
    expect(w.triggers.file.triggers).toEqual({});
  });

  it('lists the programs that have a window by the names of their files, and none when they cannot be listed', async () => {
    const w = world();
    w.programs.next = ['notepad.exe', 'Word.EXE', 'C:\\x\\y.exe', 'not a program'];
    await expect(w.service.programs()).resolves.toEqual(['notepad.exe']);
    w.programs.next = null;
    await expect(w.service.programs()).resolves.toEqual([]);
  });
});
