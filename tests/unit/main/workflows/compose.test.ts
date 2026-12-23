import { describe, expect, it, vi } from 'vitest';
import type { RollbackView, UndoResult } from '@shared/guardian/rollback';
import { workflowDigest, workflowFileText } from '@shared/hive/workflow';
import type { WorkflowsView } from '@shared/hive/workflowPage';
import { isWorkflowTool } from '@shared/hive/workflowReview';
import { commandToolbox } from '@main/hive/tools/toolbox';
import type { WorkflowStartResult } from '@main/hive/queen/manager';
import type { ApprovedRun } from '@main/hive/workflows/approvals';
import type { ConfirmPage } from '@main/workflows/confirmation';
import type { ConfirmPort } from '@main/workflows/confirmer';
import { createWorkflows } from '@main/workflows/compose';
import { WorkflowWriteError } from '@main/workflows/ports';
import { FOLDER_SETTLE_MS, TRIGGER_QUIET_MS, WINDOW_LOOK_MS } from '@main/workflows/triggerWatch';
import { RECORDING_LIMITS } from '@shared/hive/workflowRecording';
import type { Notice } from '@main/notifier';
import type { TransferPorts } from '@main/workflows/transfer';
import { createFakeLogger } from '../commands/helpers';
import { historyText, inputOf } from './historySupport';
import {
  fakeModel,
  fakePhrases,
  fakeRecording,
  fakeSchedules,
  fakeTriggers,
  fakeWatched,
  FakeWorkflowFiles,
  flush,
  gate,
  NOW,
  sha256,
  workflowOf,
} from './support';

// Phase 6, P6-F: the workflows as the application puts them together, over the real store, history, approvals, window and service, with fakes only where Windows begins.

type Handler = (input: unknown, context: { role: string; sender: { id: number } }) => unknown;

function fakeWindows() {
  const opened: Array<{ page: ConfirmPage; signal: AbortSignal }> = [];
  const presses: Array<(pressed: boolean) => void> = [];
  const port: ConfirmPort = {
    ask: (page, _owner, signal) =>
      new Promise<boolean>((resolve) => {
        opened.push({ page, signal });
        presses.push(resolve);
        signal.addEventListener('abort', () => resolve(false), { once: true });
      }),
  };
  return { port, opened, press: (index: number, pressed: boolean) => presses[index]?.(pressed) };
}

/** The windows in which the user names a file, held open until the test chooses, and the files that are read and written. */
function fakeTransfer() {
  const saves: Array<{
    proposed: string;
    signal: AbortSignal;
    choose: (path: string | null) => void;
  }> = [];
  const opens: Array<{ signal: AbortSignal; choose: (path: string | null) => void }> = [];
  const files = new Map<string, string>();
  const ports: TransferPorts = {
    chooseToSave: (proposed, signal) =>
      new Promise((resolve) => saves.push({ proposed, signal, choose: resolve })),
    chooseToOpen: (signal) => new Promise((resolve) => opens.push({ signal, choose: resolve })),
    read: (path) => {
      const text = files.get(path);
      return Promise.resolve(
        text === undefined ? { ok: false, reason: 'unreadable' } : { ok: true, text },
      );
    },
    write: (path, text) => {
      files.set(path, text);
      return Promise.resolve(true);
    },
  };
  return { ports, saves, opens, files };
}

function make(
  start: {
    enabled?: boolean;
    history?: boolean;
    isPrivate?: boolean;
    files?: FakeWorkflowFiles;
  } = {},
) {
  const mode = {
    enabled: start.enabled ?? true,
    history: start.history ?? true,
    isPrivate: start.isPrivate ?? false,
  };
  const files = start.files ?? new FakeWorkflowFiles();
  const views: WorkflowsView[] = [];
  const windows = fakeWindows();
  const transfers = fakeTransfer();
  const registered: {
    entries: RollbackView[];
    asked: string[];
    signals: Array<AbortSignal | undefined>;
  } = { entries: [], asked: [], signals: [] };
  const told = { throws: false };
  const phrases = fakePhrases();
  const schedules = fakeSchedules();
  const triggers = fakeTriggers();
  const watched = fakeWatched();
  const folder = { next: null as string | null };
  const recording = fakeRecording();
  const shownRecording: boolean[] = [];
  const offering = { on: true };
  const notices: Notice[] = [];
  const refusals: string[] = [];
  const clock = { now: NOW, mono: 0, timers: [] as Array<{ run: () => void; ms: number }> };
  const model = fakeModel();
  const logger = createFakeLogger();
  let ids = 0;
  let tokens = 0;
  const workflows = createWorkflows({
    dir: 'not-used',
    enabled: () => mode.enabled,
    history: () => mode.history,
    isPrivate: () => mode.isPrivate,
    phrases: phrases.document,
    reads: (words) => words.toLowerCase() === 'open notepad',
    model: model.port,
    notice: (reason) => void refusals.push(reason),
    schedules: schedules.document,
    triggers: triggers.document,
    watch: watched.ports,
    chooseFolder: () => Promise.resolve(folder.next),
    recording: recording.ports,
    recordingShown: (on) => void shownRecording.push(on),
    planner: {
      available: () => true,
      start: () => ({ ok: false, reason: 'busy', message: 'busy' }),
    },
    offersEnabled: () => offering.on,
    notify: (notice) => void notices.push(notice),
    clock: {
      setTimer: (run, ms) => {
        const timer = { run, ms };
        clock.timers.push(timer);
        return timer;
      },
      clearTimer: (handle) => {
        const at = clock.timers.indexOf(handle as never);
        if (at >= 0) clock.timers.splice(at, 1);
      },
      timeZone: () => 'UTC',
    },
    changed: (view) => {
      views.push(view);
      if (told.throws) throw new Error('the page is gone');
    },
    confirm: windows.port,
    transfer: transfers.ports,
    undo: () => ({
      list: () => registered.entries,
      undoTask: (taskId, options) => {
        registered.asked.push(taskId);
        registered.signals.push(options?.signal);
        const done = registered.entries.filter((one) => one.taskId === taskId);
        registered.entries = registered.entries.filter((one) => one.taskId !== taskId);
        return Promise.resolve(
          done.map((entry): UndoResult => ({ ok: true, entry, said: 'Put back.' })),
        );
      },
    }),
    newId: () => `wf-${String((ids += 1)).padStart(6, '0')}`,
    newToken: () => `token-${(tokens += 1)}-${'x'.repeat(40)}`,
    now: () => clock.now,
    monotonic: () => clock.mono,
    logger,
    files,
    sha256,
  });
  const started: ApprovedRun[] = [];
  const manager = {
    startWorkflow: vi.fn((approved: ApprovedRun): WorkflowStartResult => {
      started.push(approved);
      return {
        ok: true,
        view: { id: 'task-1', instruction: 'x', state: 'running', steps: [], startedAt: NOW },
      };
    }),
    recordOf: vi.fn(() => null),
    cancelWorkflow: vi.fn(() => true),
    captureChanged: vi.fn(),
    current: vi.fn(() => null),
  };
  const handlers = new Map<string, Handler>();
  const router = {
    handle: (channel: string, handler: Handler) => {
      handlers.set(channel, handler);
    },
  };
  const call = (channel: string, input?: unknown, role = 'settings'): unknown => {
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`no handler for ${channel}`);
    return handler(input, { role, sender: { id: 1 } });
  };
  return {
    workflows,
    logger,
    mode,
    files,
    views,
    windows,
    transfers,
    told,
    manager,
    router,
    handlers,
    call,
    started,
    registered,
    model,
    schedules,
    triggers,
    watched,
    folder,
    recording,
    shownRecording,
    phrases,
    offering,
    notices,
    refusals,
    clock,
  };
}

const attached = (world: ReturnType<typeof make>) => {
  world.workflows.attach({ manager: world.manager as never, toolbox: commandToolbox() });
  world.workflows.handle(world.router as never);
};

describe('what the Queen is given', () => {
  it('is the switch as it is when it is asked, and the digest of a workflow as every other part works it out', () => {
    const w = make();
    expect(w.workflows.forQueen.enabled()).toBe(true);
    w.mode.enabled = false;
    expect(w.workflows.forQueen.enabled()).toBe(false);
    const workflow = workflowOf(1);
    expect(w.workflows.forQueen.digestOf(workflow)).toBe(workflowDigest(workflow, sha256));
  });

  it('is a way to the history for a run that begins now and is over later: the record is kept when it is handed in', async () => {
    const w = make();
    const record = w.workflows.forQueen.recording?.();
    expect(record).not.toBeNull();
    record?.(inputOf(1));
    await flush();
    expect(w.workflows.history.view().runs).toHaveLength(1);
    expect(w.workflows.history.view().runs[0]).toMatchObject(inputOf(1));
    expect(w.files.text('workflow-history.json')).toBe(
      historyText([w.workflows.history.view().runs[0]]),
    );
  });

  it.each([
    ['the history is off', { history: false }],
    ['a private session is on', { isPrivate: true }],
  ] as const)('is nothing for a run when %s, and nothing is written', async (_what, change) => {
    const w = make(change);
    expect(w.workflows.forQueen.recording?.()).toBeNull();
    await flush();
    expect(w.workflows.history.view().runs).toHaveLength(0);
    expect(w.files.text('workflow-history.json')).toBeNull();
  });
});

describe('the stages', () => {
  it('answers no channel before the Queen is made, and says so, and answers the twenty-four of them after', () => {
    const w = make();
    expect(() => w.workflows.handle(w.router as never)).toThrow(/before the Queen was made/);
    expect(w.handlers.size).toBe(0);
    attached(w);
    expect([...w.handlers.keys()].sort()).toEqual([
      'workflows:adapt',
      'workflows:chooseFolder',
      'workflows:clear',
      'workflows:clearHistory',
      'workflows:delete',
      'workflows:discardRecording',
      'workflows:draft',
      'workflows:edit',
      'workflows:editable',
      'workflows:export',
      'workflows:import',
      'workflows:programs',
      'workflows:record',
      'workflows:repair',
      'workflows:reviewRecording',
      'workflows:run',
      'workflows:saveTask',
      'workflows:setPhrase',
      'workflows:setSchedule',
      'workflows:setTrigger',
      'workflows:startFresh',
      'workflows:startFreshHistory',
      'workflows:undoRun',
      'workflows:view',
    ]);
  });

  it('keeps the page from being told anything before the Queen is made: there is no view to tell', async () => {
    const w = make();
    await w.workflows.store.save(workflowOf(1));
    w.workflows.modeChanged();
    expect(w.views).toEqual([]);
  });
});

describe('the channels, over the real store and window', () => {
  it('list what is kept, and run it on the yes of the user in the window, through the manager, with the digest that was shown', async () => {
    const w = make();
    attached(w);
    const saved = await w.workflows.store.save(workflowOf(1));
    if (saved.outcome !== 'saved') throw new Error('not saved');
    expect(w.call('workflows:view')).toMatchObject({
      state: 'ready',
      workflows: [{ id: saved.id, name: 'Workflow 1', stepCount: 1, params: [] }],
      history: { state: 'ready', enabled: true, total: 0, runs: [], trouble: [] },
      confirming: false,
    });
    const run = w.call('workflows:run', { id: saved.id, values: {} }) as Promise<unknown>;
    await flush();
    expect(w.windows.opened).toHaveLength(1);
    expect(w.windows.opened[0]?.page.detail).toContain('| Open app-1');
    expect(w.manager.startWorkflow).not.toHaveBeenCalled();
    w.windows.press(0, true);
    await expect(run).resolves.toEqual({ ok: true, taskId: 'task-1' });
    expect(w.started[0]).toMatchObject({ workflowId: saved.id, digest: saved.digest });
  });

  it('refuse a run with the switch off, with no window', async () => {
    const w = make({ enabled: false });
    attached(w);
    await expect(
      w.call('workflows:run', { id: 'wf-000001', values: {} }) as Promise<unknown>,
    ).resolves.toEqual({ ok: false, reason: 'off' });
    expect(w.windows.opened).toHaveLength(0);
  });

  it('list the runs that were kept with the name of their workflow, and delete the history on the yes of the user in the window, for the stamp that the page saw, and tell the page', async () => {
    const w = make();
    attached(w);
    const saved = await w.workflows.store.save(workflowOf(1));
    if (saved.outcome !== 'saved') throw new Error('not saved');
    const record = w.workflows.forQueen.recording?.();
    const run = inputOf(1, (draft) => {
      draft['workflowId'] = saved.id;
    });
    record?.(run);
    await flush();

    const seen = w.call('workflows:view') as WorkflowsView;
    expect(seen.history.runs).toEqual([
      {
        id: expect.any(String) as string,
        name: 'Workflow 1',
        startedAt: run.startedAt,
        durationMs: run.durationMs,
        ending: 'done',
        stepsDone: 2,
        stepCount: 2,
      },
    ]);
    const told = w.views.length;
    const asked = w.call('workflows:clearHistory', {
      stamp: seen.history.stamp,
    }) as Promise<unknown>;
    await flush();
    expect(w.windows.opened).toHaveLength(1);
    expect(w.windows.opened[0]?.page).toMatchObject({
      message: 'Delete the history of the runs?',
      ok: 'Delete history',
    });
    expect(w.workflows.history.view().runs).toHaveLength(1);
    w.windows.press(0, true);
    await expect(asked).resolves.toEqual({ ok: true });

    expect(w.workflows.history.view().runs).toEqual([]);
    expect(JSON.parse(w.files.text('workflow-history.json') as string)).toEqual({
      version: 1,
      runs: [],
    });
    expect(w.views.length).toBeGreaterThan(told);
    expect(w.views.at(-1)?.history).toMatchObject({ total: 0, runs: [] });
    expect(w.workflows.store.get(saved.id)).not.toBeNull();
  });

  it('say in the log when a run could not be put in the history, by a word of a closed list', async () => {
    const w = make();
    attached(w);
    w.files.plan('workflow-history.json', {
      fail: new WorkflowWriteError('io', 'held at C:\\Users\\someone'),
    });
    w.workflows.forQueen.recording?.()?.(inputOf(1));
    await flush();
    expect(w.files.text('workflow-history.json')).toBeNull();
    expect(w.logger.warn).toHaveBeenCalledWith(
      'A run of a workflow could not be put in the history',
      { outcome: 'failed' },
    );
  });

  it('refuse to delete a history that is not the one that the page saw, with no window, and leave it as it is', async () => {
    const w = make();
    attached(w);
    w.workflows.forQueen.recording?.()?.(inputOf(1));
    await flush();
    const old = (w.call('workflows:view') as WorkflowsView).history.stamp;
    w.workflows.forQueen.recording?.()?.(inputOf(2));
    await flush();
    await expect(
      w.call('workflows:clearHistory', { stamp: old }) as Promise<unknown>,
    ).resolves.toEqual({ ok: false, reason: 'changed' });
    expect(w.windows.opened).toHaveLength(0);
    expect(w.workflows.history.view().runs).toHaveLength(2);
  });

  it('put a damaged file of the history aside on the yes of the user, begin the history again, and leave the workflows alone', async () => {
    const w = make();
    w.files.seed('workflow-history.json', 'this is not a history');
    attached(w);
    const saved = await w.workflows.store.save(workflowOf(1));
    if (saved.outcome !== 'saved') throw new Error('not saved');

    const seen = w.call('workflows:view') as WorkflowsView;
    expect(seen.history).toMatchObject({ state: 'damaged', runs: [], total: 0 });
    const asked = w.call('workflows:startFreshHistory', {
      stamp: seen.history.stamp,
    }) as Promise<unknown>;
    await flush();
    expect(w.windows.opened[0]?.page).toMatchObject({
      message: 'Start the history of the runs again?',
    });
    w.windows.press(0, true);
    await expect(asked).resolves.toEqual({ ok: true });

    expect(w.files.aside.map((one) => one.name)).toEqual(['workflow-history.json']);
    expect((w.call('workflows:view') as WorkflowsView).history).toMatchObject({
      state: 'ready',
      total: 0,
    });
    expect(w.workflows.store.list()).toHaveLength(1);
  });
});

describe('the transfer to and from files, over the real store and window', () => {
  it('exports a workflow to the file that the user names, in the one window that the workflows have: nothing else is asked while it is open, and a stop closes it', async () => {
    const w = make();
    attached(w);
    const saved = await w.workflows.store.save(workflowOf(1));
    if (saved.outcome !== 'saved') throw new Error('not saved');
    const exported = w.call('workflows:export', { id: saved.id }) as Promise<unknown>;
    await flush();
    expect(w.transfers.saves.map((one) => one.proposed)).toEqual(['Workflow 1.workflow.json']);
    expect(w.views.at(-1)?.confirming).toBe(true);
    await expect(
      w.call('workflows:run', { id: saved.id, values: {} }) as Promise<unknown>,
    ).resolves.toEqual({ ok: false, reason: 'busy' });
    expect(w.windows.opened).toHaveLength(0);
    w.transfers.saves[0]?.choose('C:\\day.workflow.json');
    await expect(exported).resolves.toEqual({ ok: true });
    expect(w.transfers.files.get('C:\\day.workflow.json')).toBe(
      workflowFileText(workflowOf(1), sha256),
    );
    expect(w.views.at(-1)?.confirming).toBe(false);

    const again = w.call('workflows:export', { id: saved.id }) as Promise<unknown>;
    await flush();
    expect(w.workflows.stopped()).toBe(1);
    expect(w.transfers.saves[1]?.signal.aborted).toBe(true);
    w.transfers.saves[1]?.choose(null);
    await expect(again).resolves.toEqual({ ok: false, reason: 'declined' });
  });

  it('takes away the trigger of a workflow that is not there any more, at the start and once a held file of the triggers can be read (c-cor 175930 F7)', async () => {
    const left = { kind: 'folder', folder: 'C:\\Users\\me\\Old' } as const;
    const w = make();
    const saved = await w.workflows.store.save(workflowOf(1));
    if (saved.outcome !== 'saved') throw new Error('not saved');
    const kept = { kind: 'program', program: 'winword.exe' } as const;
    w.triggers.file = { version: 1, triggers: { [saved.id]: kept, 'wf-000099': left } };
    attached(w);
    await flush();
    expect(w.triggers.file.triggers).toEqual({ [saved.id]: kept });

    const later = make();
    later.triggers.locked = true;
    later.triggers.file = { version: 1, triggers: { 'wf-000099': left } };
    attached(later);
    expect(later.triggers.file.triggers).toEqual({ 'wf-000099': left });
    later.triggers.locked = false;
    later.clock.timers.shift()?.run();
    await flush();
    expect(later.triggers.file.triggers).toEqual({});
  });

  it('takes away the phrase of a workflow that is not there any more, at the start and once a held file of the phrases can be read (c-cor, c-win 095501 F2)', async () => {
    const w = make();
    const saved = await w.workflows.store.save(workflowOf(1));
    if (saved.outcome !== 'saved') throw new Error('not saved');
    w.phrases.file = {
      version: 1,
      phrases: { [saved.id]: 'start my day', 'wf-000099': 'left behind' },
    };
    attached(w);
    await flush();
    expect(w.phrases.file.phrases).toEqual({ [saved.id]: 'start my day' });

    const later = make();
    later.phrases.locked = true;
    later.phrases.file = { version: 1, phrases: { 'wf-000099': 'left behind' } };
    attached(later);
    expect(later.phrases.file.phrases).toEqual({ 'wf-000099': 'left behind' });
    later.phrases.locked = false;
    later.workflows.askByPhrase('left behind');
    await flush();
    expect(later.phrases.file.phrases).toEqual({});
  });

  it('writes nothing when a stop comes as the file was named, before the export goes on (c-adv 074652 F1)', async () => {
    const w = make();
    attached(w);
    const saved = await w.workflows.store.save(workflowOf(1));
    if (saved.outcome !== 'saved') throw new Error('not saved');
    const exported = w.call('workflows:export', { id: saved.id }) as Promise<unknown>;
    await flush();
    w.transfers.saves[0]?.choose('C:\\day.workflow.json');
    w.workflows.stopped();
    await expect(exported).resolves.toEqual({ ok: false, reason: 'declined' });
    expect(w.transfers.files.has('C:\\day.workflow.json')).toBe(false);
  });

  it('imports the file that the user names, and keeps it as an imported workflow when the user confirms it in a window of Windows', async () => {
    const w = make();
    attached(w);
    w.transfers.files.set('C:\\in.workflow.json', workflowFileText(workflowOf(2), sha256));
    const imported = w.call('workflows:import') as Promise<unknown>;
    await flush();
    w.transfers.opens[0]?.choose('C:\\in.workflow.json');
    await flush();
    expect(w.windows.opened).toHaveLength(1);
    expect(w.windows.opened[0]?.page.detail).toContain('| Workflow 2');
    expect(w.workflows.store.list()).toHaveLength(0);
    w.windows.press(0, true);
    await expect(imported).resolves.toMatchObject({ ok: true, kept: 'saved' });
    expect(w.workflows.store.list()).toMatchObject([{ name: 'Workflow 2', source: 'imported' }]);
  });

  it('brings nothing in and takes nothing out with the switch off, and opens no window of either kind', async () => {
    const w = make({ enabled: false });
    attached(w);
    await expect(w.call('workflows:import') as Promise<unknown>).resolves.toEqual({
      ok: false,
      reason: 'off',
    });
    await expect(
      w.call('workflows:export', { id: 'wf-000001' }) as Promise<unknown>,
    ).resolves.toEqual({ ok: false, reason: 'off' });
    expect(w.transfers.opens).toHaveLength(0);
    expect(w.transfers.saves).toHaveLength(0);
  });

  it('closes the window in which the file is named when the mode changes, and keeps nothing', async () => {
    const w = make();
    attached(w);
    const imported = w.call('workflows:import') as Promise<unknown>;
    await flush();
    w.mode.isPrivate = true;
    w.workflows.modeChanged();
    expect(w.transfers.opens[0]?.signal.aborted).toBe(true);
    w.transfers.opens[0]?.choose('C:\\in.workflow.json');
    await expect(imported).resolves.toEqual({ ok: false, reason: 'changed' });
    expect(w.workflows.store.list()).toHaveLength(0);
  });
});

describe('putting back what a run changed, over the real service and window', () => {
  it('counts the changes of the last run that the register holds, puts them back on the yes of the user through the channel, and tells the page when the register changes', async () => {
    const w = make();
    attached(w);
    const saved = await w.workflows.store.save(workflowOf(1));
    if (saved.outcome !== 'saved') throw new Error('not saved');
    const run = w.call('workflows:run', { id: saved.id, values: {} }) as Promise<unknown>;
    await flush();
    w.windows.press(0, true);
    await expect(run).resolves.toEqual({ ok: true, taskId: 'task-1' });

    const change = (id: string): RollbackView => ({
      id,
      kind: 'volume',
      label: 'Volume',
      taskId: 'task-1',
      at: NOW,
      expiresAt: NOW + 3_600_000,
      state: 'ready',
    });
    expect((w.call('workflows:view') as WorkflowsView).workflows[0]?.undoable).toBe(0);
    w.registered.entries = [change('a'), change('b')];
    const told = w.views.length;
    w.workflows.undoChanged();
    expect(w.views.length).toBe(told + 1);
    expect(w.views.at(-1)?.workflows[0]?.undoable).toBe(2);

    const undone = w.call('workflows:undoRun', { id: saved.id }) as Promise<unknown>;
    await flush();
    expect(w.windows.opened).toHaveLength(2);
    expect(w.windows.opened[1]?.page).toMatchObject({ message: 'Put back what this run changed?' });
    expect(w.windows.opened[1]?.page.detail).toContain('2 changes');
    expect(w.registered.asked).toEqual([]);
    w.windows.press(1, true);
    await expect(undone).resolves.toEqual({ ok: true, undone: 2, left: 0 });
    expect(w.registered.asked).toEqual(['task-1']);
    expect(w.registered.signals).toHaveLength(1);
    expect(w.registered.signals[0]).toBeInstanceOf(AbortSignal);
    expect((w.call('workflows:view') as WorkflowsView).workflows[0]?.undoable).toBe(0);
  });

  it('is told to the page by `undoChanged` before the Queen is made as well, with nothing to tell', () => {
    const w = make();
    expect(() => w.workflows.undoChanged()).not.toThrow();
    expect(w.views).toEqual([]);
  });

  it('give a workflow a voice command, and open its window when it is said, over the assistant; nothing is a phrase before the Queen is made', async () => {
    const w = make();
    expect(w.workflows.askByPhrase('begin the morning routine')).toBeNull();
    attached(w);
    const saved = await w.workflows.store.save(workflowOf(1));
    if (saved.outcome !== 'saved') throw new Error('not saved');
    await expect(
      w.call('workflows:setPhrase', { id: saved.id, phrase: 'open notepad' }),
    ).resolves.toEqual({ ok: false, reason: 'reserved' });
    await expect(
      w.call('workflows:setPhrase', { id: saved.id, phrase: 'begin the morning routine' }),
    ).resolves.toEqual({ ok: true });
    expect((w.call('workflows:view') as WorkflowsView).workflows[0]?.phrase).toBe(
      'begin the morning routine',
    );
    expect(w.views.at(-1)?.workflows[0]?.phrase).toBe('begin the morning routine');

    expect(w.workflows.askByPhrase('Begin the morning routine.')).toEqual({
      name: 'Workflow 1',
      refusal: null,
    });
    await flush();
    expect(w.windows.opened).toHaveLength(1);
    expect(w.windows.opened[0]?.page.detail).toContain('| Open app-1');
    w.windows.press(0, true);
    await flush();
    expect(w.started).toHaveLength(1);
  });

  it('tells the page, when a run has begun, how many changes of it can be put back, though the register held them before the page was told of the run', async () => {
    const w = make();
    attached(w);
    const saved = await w.workflows.store.save(workflowOf(1));
    if (saved.outcome !== 'saved') throw new Error('not saved');
    w.registered.entries = [
      {
        id: 'a',
        kind: 'volume',
        label: 'Volume',
        taskId: 'task-1',
        at: NOW,
        expiresAt: NOW + 3_600_000,
        state: 'ready',
      },
    ];
    const run = w.call('workflows:run', { id: saved.id, values: {} }) as Promise<unknown>;
    await flush();
    w.windows.press(0, true);
    await expect(run).resolves.toEqual({ ok: true, taskId: 'task-1' });
    expect(w.views.at(-1)?.workflows[0]?.undoable).toBe(1);
  });
});

describe('what the page is told', () => {
  it('is the view, when a workflow is kept, when a window opens and when it is closed, and not before', async () => {
    const w = make();
    attached(w);
    await w.workflows.store.save(workflowOf(1));
    await flush();
    const afterSave = w.views.length;
    expect(afterSave).toBeGreaterThan(0);
    expect(w.views.at(-1)?.workflows).toHaveLength(1);
    const saved = w.workflows.store.list()[0];
    const run = w.call('workflows:run', { id: saved?.id, values: {} }) as Promise<unknown>;
    await flush();
    expect(w.views.at(-1)?.confirming).toBe(true);
    w.windows.press(0, false);
    await run;
    expect(w.views.at(-1)?.confirming).toBe(false);
  });

  it('is told again, as the view stands, on every change of the mode, and is not changed by a page that cannot be told', () => {
    const w = make();
    attached(w);
    const before = w.views.length;
    w.mode.isPrivate = true;
    w.workflows.modeChanged();
    expect(w.views.length).toBe(before + 1);
    expect(w.views.at(-1)).toMatchObject({ private: true });
    w.told.throws = true;
    w.mode.isPrivate = false;
    expect(() => w.workflows.modeChanged()).not.toThrow();
    expect(w.views.at(-1)).toMatchObject({ private: false });
  });
});

describe('the mode', () => {
  it('is told to the store, the history and the manager at every change, whichever way it was made, and closes the window that is open', async () => {
    const w = make();
    attached(w);
    const saved = await w.workflows.store.save(workflowOf(1));
    if (saved.outcome !== 'saved') throw new Error('not saved');
    const store = vi.spyOn(w.workflows.store, 'modeChanged');
    const history = vi.spyOn(w.workflows.history, 'modeChanged');
    const run = w.call('workflows:run', { id: saved.id, values: {} }) as Promise<unknown>;
    await flush();
    w.mode.enabled = false;
    w.workflows.modeChanged();
    expect(w.windows.opened[0]?.signal.aborted).toBe(true);
    await expect(run).resolves.toEqual({ ok: false, reason: 'changed' });
    expect(store).toHaveBeenCalledTimes(1);
    expect(history).toHaveBeenCalledTimes(1);
    expect(w.manager.captureChanged).toHaveBeenCalledTimes(1);
    expect(w.manager.cancelWorkflow).toHaveBeenCalledTimes(1);
    expect(w.manager.startWorkflow).not.toHaveBeenCalled();
  });

  it('is told to the store and the history before the Queen is made, as well', () => {
    const w = make();
    const store = vi.spyOn(w.workflows.store, 'modeChanged');
    const history = vi.spyOn(w.workflows.history, 'modeChanged');
    w.workflows.modeChanged();
    expect(store).toHaveBeenCalledTimes(1);
    expect(history).toHaveBeenCalledTimes(1);
  });

  // c-cor 150024 F1 [P1]: the switch of the history of the runs was told as the switch of the workflows is, which drops the records of the tasks that finished, makes the task that runs unsavable and closes the window of a keep:
  // turning the history on or off, which changes nothing of what may be run or kept, lost a task that had gone well.
  it('is told only to the history when the switch of the history changes: the window that is open stays open and its run goes on, nothing of the Queen is touched, and the page is told', async () => {
    const w = make();
    attached(w);
    const saved = await w.workflows.store.save(workflowOf(1));
    if (saved.outcome !== 'saved') throw new Error('not saved');
    const store = vi.spyOn(w.workflows.store, 'modeChanged');
    const history = vi.spyOn(w.workflows.history, 'modeChanged');
    const run = w.call('workflows:run', { id: saved.id, values: {} }) as Promise<unknown>;
    await flush();
    const told = w.views.length;

    w.mode.history = false;
    w.workflows.historyChanged();

    expect(history).toHaveBeenCalledTimes(1);
    expect(store).not.toHaveBeenCalled();
    expect(w.manager.captureChanged).not.toHaveBeenCalled();
    expect(w.manager.cancelWorkflow).not.toHaveBeenCalled();
    expect(w.windows.opened[0]?.signal.aborted).toBe(false);
    expect(w.views.length).toBeGreaterThan(told);
    w.windows.press(0, true);
    await expect(run).resolves.toEqual({ ok: true, taskId: 'task-1' });
    expect(w.manager.startWorkflow).toHaveBeenCalledTimes(1);
  });

  it('is told to the history before the Queen is made as well, when the switch of the history changes', () => {
    const w = make();
    const history = vi.spyOn(w.workflows.history, 'modeChanged');
    w.workflows.historyChanged();
    expect(history).toHaveBeenCalledTimes(1);
  });

  it('is a stop that closes the window and says how many it closed', async () => {
    const w = make();
    expect(w.workflows.stopped()).toBe(0);
    attached(w);
    expect(w.workflows.stopped()).toBe(0);
    const saved = await w.workflows.store.save(workflowOf(1));
    if (saved.outcome !== 'saved') throw new Error('not saved');
    const run = w.call('workflows:run', { id: saved.id, values: {} }) as Promise<unknown>;
    await flush();
    expect(w.workflows.stopped()).toBe(1);
    expect(w.windows.opened[0]?.signal.aborted).toBe(true);
    await expect(run).resolves.toMatchObject({ ok: false });
  });

  // c-sec 142849 F1 [P1]: the assistant gives "forget that" to the memory unless something is under way that the stop would end; the window of a workflow is such a thing, and it said nothing.
  it('says that a window is open from the moment it is shown until it is answered', async () => {
    const w = make();
    expect(w.workflows.stoppable()).toBe(false);
    attached(w);
    const saved = await w.workflows.store.save(workflowOf(1));
    if (saved.outcome !== 'saved') throw new Error('not saved');
    expect(w.workflows.stoppable()).toBe(false);
    const run = w.call('workflows:run', { id: saved.id, values: {} }) as Promise<unknown>;
    await flush();
    expect(w.workflows.stoppable()).toBe(true);
    w.windows.press(0, false);
    await run;
    expect(w.workflows.stoppable()).toBe(false);
  });

  it('says that no window is open once a stop has closed it', async () => {
    const w = make();
    attached(w);
    const saved = await w.workflows.store.save(workflowOf(1));
    if (saved.outcome !== 'saved') throw new Error('not saved');
    const run = w.call('workflows:run', { id: saved.id, values: {} }) as Promise<unknown>;
    await flush();
    expect(w.workflows.stoppable()).toBe(true);
    w.workflows.stopped();
    expect(w.workflows.stoppable()).toBe(false);
    await run;
  });

  it('leaves out, and counts, a call of a tool that was not offered, which a model may make up (c-adv 122650 F2)', async () => {
    const w = make();
    attached(w);
    w.model.calls = [{ name: 'get_time', args: { focus: 'time' } }];
    await expect(w.call('workflows:draft', { description: 'tell me the time' })).resolves.toEqual({
      ok: false,
      reason: 'nothing',
    });
    expect(w.windows.opened).toHaveLength(0);

    w.model.calls = [
      { name: 'open_app', args: { name: 'notepad' } },
      { name: 'get_time', args: { focus: 'time' } },
    ];
    const answer = w.call('workflows:draft', { description: 'open notepad' }) as Promise<unknown>;
    await flush();
    expect(w.windows.opened[0]?.page.detail).toContain(
      '1 step of the draft cannot be in a workflow',
    );
    w.windows.press(0, false);
    await answer;
  });

  it('counts the calls that are past the most that are kept among the steps that are left out (c-adv 122650 F3)', async () => {
    const w = make();
    attached(w);
    w.model.calls = Array.from({ length: 101 }, () => ({
      name: 'open_app',
      args: { name: 'notepad' },
    }));
    const answer = w.call('workflows:draft', { description: 'open notepad' }) as Promise<unknown>;
    await flush();
    const shown = w.windows.opened.map((one) => one.page.detail).join('\n');
    expect(shown).toContain('51 steps of the draft cannot be in a workflow');
    w.windows.press(0, false);
    await answer;
  });

  it('drops a draft when the page of the settings is gone, and opens no window about it', async () => {
    const w = make();
    attached(w);
    w.model.calls = [{ name: 'open_app', args: { name: 'notepad' } }];
    const held = gate();
    w.model.wait = held.promise;
    const answer = w.call('workflows:draft', { description: 'open notepad' }) as Promise<unknown>;
    await flush();
    w.workflows.settingsGone();
    held.open();
    await flush();
    expect(w.windows.opened).toHaveLength(0);
    await expect(answer).resolves.toEqual({ ok: false, reason: 'changed' });
    expect(w.workflows.stoppable()).toBe(false);
  });

  it('says that a draft under way is something that a stop would end, and a stop ends it', async () => {
    const w = make();
    attached(w);
    w.model.wait = gate().promise;
    const answer = w.call('workflows:draft', { description: 'open notepad' }) as Promise<unknown>;
    await flush();
    expect(w.workflows.stoppable()).toBe(true);
    expect(w.views.at(-1)?.drafting).toBe(true);
    expect(w.workflows.stopped()).toBe(1);
    await expect(answer).resolves.toEqual({ ok: false, reason: 'stopped' });
    expect(w.workflows.stoppable()).toBe(false);
    expect(w.windows.opened).toHaveLength(0);
  });
});

describe('drafting a workflow from words (LE-05)', () => {
  it('offers a model the tools that a workflow may hold and no other, and keeps what it calls on the yes of the user in the window', async () => {
    const w = make();
    attached(w);
    w.model.calls = [{ name: 'open_app', args: { name: 'notepad' } }];
    const answer = w.call('workflows:draft', { description: 'open notepad' }) as Promise<unknown>;
    await flush();
    const names = w.model.requests[0]?.request.tools?.map((tool) => tool.name) ?? [];
    expect(names).toContain('open_app');
    expect(names.filter((name) => !isWorkflowTool(name))).toEqual([]);
    for (const left of ['set_alarm', 'set_reminder', 'get_time', 'calculate', 'convert_units']) {
      expect(names).not.toContain(left);
    }
    w.windows.press(0, true);
    await expect(answer).resolves.toMatchObject({ ok: true, kept: 'saved' });
    expect(w.workflows.store.list()).toMatchObject([{ name: 'open notepad', source: 'drafted' }]);
  });
});

describe('the time of a workflow (LE-07)', () => {
  /** 23:00 UTC of the day of `NOW`. */
  const DUE = Date.UTC(2023, 10, 14, 23, 0);

  const timedWorld = async () => {
    const w = make();
    attached(w);
    const saved = await w.workflows.store.save(workflowOf(1));
    if (saved.outcome !== 'saved') throw new Error('not saved');
    const rule = { kind: 'daily', at: '23:00' };
    await expect(w.call('workflows:setSchedule', { id: saved.id, rule })).resolves.toEqual({
      ok: true,
    });
    return w;
  };

  it('offers a workflow at its time with a notice, whose click opens its window; a refusal of that window is told', async () => {
    const w = await timedWorld();
    expect(w.clock.timers).toHaveLength(1);
    w.clock.now = DUE;
    w.clock.timers.shift()?.run();
    expect(w.notices).toMatchObject([{ title: 'A workflow is due' }]);
    expect(w.windows.opened).toHaveLength(0);

    w.notices[0]?.onClick?.();
    await flush();
    expect(w.windows.opened[0]?.page.detail).toContain('| Open app-1');
    w.windows.press(0, false);
    await flush();
    w.mode.isPrivate = true;
    w.notices[0]?.onClick?.();
    expect(w.refusals).toEqual(['private']);
  });

  it('holds the offers after an emergency stop, tells the page, lets them go when the offers are turned on again, and works the times out again after sleep', async () => {
    const w = await timedWorld();
    w.workflows.stopped('takeover');
    expect(w.views.at(-1)?.offersPaused).toBe(true);
    expect(w.clock.timers).toHaveLength(0);

    w.workflows.offersChanged();
    expect(w.views.at(-1)?.offersPaused).toBe(false);
    expect(w.clock.timers).toHaveLength(1);
    w.offering.on = false;
    w.workflows.offersChanged();
    expect(w.clock.timers).toHaveLength(0);
    w.offering.on = true;
    w.workflows.offersChanged();

    w.clock.timers.length = 0;
    w.clock.now = DUE + 60_000;
    w.workflows.woke();
    expect(w.notices).toHaveLength(1);
  });

  it('keeps the hold of an emergency stop in the file of the times, for the next start, until the offers are turned on again', async () => {
    const w = await timedWorld();
    w.workflows.stopped('takeover');
    expect(w.schedules.file.held).toBe(true);
    w.workflows.offersChanged();
    expect(w.schedules.file.held).toBeUndefined();

    const next = make();
    next.schedules.file = { ...w.schedules.file, held: true };
    attached(next);
    expect(next.clock.timers).toHaveLength(0);
  });

  it('arms the times of the file at the start, as after a restart of Beekeeper', async () => {
    const w = make();
    w.schedules.file = { version: 1, schedules: { 'wf-000001': { kind: 'daily', at: '23:00' } } };
    attached(w);
    await w.workflows.store.save(workflowOf(1));
    w.clock.now = DUE;
    w.clock.timers.shift()?.run();
    expect(w.notices).toMatchObject([{ title: 'A workflow is due' }]);
    w.workflows.dispose();
  });

  it('arms the times of a file that another program held at the start, once it can be read, and offers nothing that may not be offered', async () => {
    const w = make();
    w.schedules.locked = true;
    w.schedules.file = {
      version: 1,
      schedules: {
        'wf-000001': { kind: 'daily', at: '23:00' },
        'wf-000002': { kind: 'daily', at: '23:00' },
      },
    };
    attached(w);
    await w.workflows.store.save(workflowOf(1));
    await w.workflows.store.save(workflowOf(2, (draft) => void (draft['source'] = 'imported')));
    expect(w.clock.timers).toHaveLength(1);

    w.schedules.locked = false;
    w.clock.timers.shift()?.run();
    expect(w.clock.timers).toHaveLength(1);
    w.clock.now = DUE;
    w.clock.timers.shift()?.run();
    expect(w.notices).toMatchObject([{ body: expect.stringContaining('Workflow 1') as string }]);
    w.workflows.dispose();
    expect(w.clock.timers).toHaveLength(0);
  });
});

describe('what on the PC a workflow is offered at (LE-08)', () => {
  const FOLDER = 'C:\\Users\\me\\Downloads';

  /** Runs the first timer of this wait, as the clock of the PC does when it is due. */
  const fire = (w: ReturnType<typeof make>, ms: number): void => {
    const at = w.clock.timers.findIndex((timer) => timer.ms === ms);
    expect(at).toBeGreaterThanOrEqual(0);
    w.clock.timers.splice(at, 1)[0]?.run();
  };

  const triggeredWorld = async () => {
    const w = make();
    attached(w);
    const saved = await w.workflows.store.save(workflowOf(1));
    if (saved.outcome !== 'saved') throw new Error('not saved');
    return { w, id: saved.id };
  };

  it('offers a workflow when a new file is in the folder chosen in the window, with a notice whose click opens its window', async () => {
    const { w, id } = await triggeredWorld();
    w.folder.next = FOLDER;
    await expect(w.call('workflows:chooseFolder', { id })).resolves.toEqual({ ok: true });
    await flush();
    const folder = w.watched.folders.get(FOLDER);
    folder?.files.push('report.pdf');
    folder?.happened();
    // The folder is looked at once it has been quiet for a moment.
    expect(w.notices).toHaveLength(0);
    fire(w, FOLDER_SETTLE_MS);
    await flush();
    expect(w.notices).toMatchObject([{ title: 'A workflow is due' }]);
    expect(w.windows.opened).toHaveLength(0);

    w.notices[0]?.onClick?.();
    await flush();
    expect(w.windows.opened[0]?.page.detail).toContain('| Open app-1');
    w.windows.press(0, false);
    w.workflows.dispose();
    expect(w.watched.watched.size).toBe(0);
  });

  it('keeps the quiet time of a trigger by a clock that is never set back, whatever the clock of the PC says (c-cor 062114 F2)', async () => {
    const { w, id } = await triggeredWorld();
    w.folder.next = FOLDER;
    await expect(w.call('workflows:chooseFolder', { id })).resolves.toEqual({ ok: true });
    await flush();
    const folder = w.watched.folders.get(FOLDER);
    const arrives = async (name: string): Promise<void> => {
      folder?.files.push(name);
      folder?.happened();
      fire(w, FOLDER_SETTLE_MS);
      await flush();
    };
    await arrives('a.pdf');
    expect(w.notices).toHaveLength(1);
    // The clock of the PC is set back five minutes, and ten minutes pass.
    w.clock.now += TRIGGER_QUIET_MS - 5 * 60_000;
    w.clock.mono += TRIGGER_QUIET_MS;
    await arrives('b.pdf');
    expect(w.notices).toHaveLength(2);
    // Set back an hour right after: the workflow is quiet all the same.
    w.clock.now -= 60 * 60_000;
    await arrives('c.pdf');
    expect(w.notices).toHaveLength(2);
    w.workflows.dispose();
  });

  it('lists the programs that have a window, and offers a workflow when a window of the one chosen opens', async () => {
    const { w, id } = await triggeredWorld();
    w.watched.windows = [
      { id: '1', app: 'explorer.exe' },
      { id: '2', app: null },
      { id: '3', app: 'explorer.exe' },
    ];
    await expect(w.call('workflows:programs')).resolves.toEqual(['explorer.exe']);
    await expect(w.call('workflows:setTrigger', { id, program: 'winword.exe' })).resolves.toEqual({
      ok: true,
    });
    await flush();
    expect(w.notices).toHaveLength(0);
    w.watched.windows.push({ id: '4', app: 'winword.exe' });
    fire(w, WINDOW_LOOK_MS);
    await flush();
    expect(w.notices).toMatchObject([{ title: 'A workflow is due' }]);
    w.workflows.dispose();
    expect(w.clock.timers.map((timer) => timer.ms)).not.toContain(WINDOW_LOOK_MS);
  });

  it('watches only while offers may be made: not with them off, in a private session or after an emergency stop, and not for a deleted workflow', async () => {
    const { w, id } = await triggeredWorld();
    w.folder.next = FOLDER;
    await w.call('workflows:chooseFolder', { id });
    const watched = () => [...w.watched.watched];
    expect(watched()).toEqual([FOLDER]);
    w.offering.on = false;
    w.workflows.offersChanged();
    expect(watched()).toEqual([]);
    w.offering.on = true;
    w.workflows.offersChanged();
    expect(watched()).toEqual([FOLDER]);
    w.mode.isPrivate = true;
    w.workflows.modeChanged();
    expect(watched()).toEqual([]);
    w.mode.isPrivate = false;
    w.workflows.modeChanged();
    expect(watched()).toEqual([FOLDER]);
    w.mode.enabled = false;
    w.workflows.modeChanged();
    expect(watched()).toEqual([]);
    w.mode.enabled = true;
    w.workflows.modeChanged();
    w.workflows.stopped('takeover');
    expect(watched()).toEqual([]);
    w.workflows.offersChanged();
    expect(watched()).toEqual([FOLDER]);

    const removed = w.call('workflows:delete', {
      id,
      revision: w.workflows.store.view().revision,
    }) as Promise<unknown>;
    await flush();
    w.windows.press(w.windows.opened.length - 1, true);
    await expect(removed).resolves.toEqual({ ok: true });
    expect(watched()).toEqual([]);
    expect(w.triggers.file.triggers).toEqual({});
  });

  it('watches for the triggers of a file that another program held at the start, once it can be read, and for none that may not be offered', async () => {
    const w = make();
    w.triggers.locked = true;
    w.triggers.file = {
      version: 1,
      triggers: {
        'wf-000001': { kind: 'folder', folder: FOLDER },
        'wf-000002': { kind: 'folder', folder: 'C:\\Users\\me\\Imported' },
      },
    };
    attached(w);
    await w.workflows.store.save(workflowOf(1));
    await w.workflows.store.save(workflowOf(2, (draft) => void (draft['source'] = 'imported')));
    expect(w.watched.watched.size).toBe(0);
    w.triggers.locked = false;
    w.clock.timers.shift()?.run();
    expect([...w.watched.watched]).toEqual([FOLDER]);
    w.workflows.dispose();
    expect(w.watched.watched.size).toBe(0);
    expect(w.clock.timers).toHaveLength(0);
  });

  it('watches for the triggers once the file of the workflows, held by another program at the start, can be read (c-wire 183321 F3)', async () => {
    const before = make();
    attached(before);
    await before.workflows.store.save(workflowOf(1));
    before.workflows.dispose();

    const files = before.files;
    files.readFails = Object.assign(new Error('busy'), { code: 'EBUSY' });
    const w = make({ files });
    w.triggers.file = { version: 1, triggers: { 'wf-000001': { kind: 'folder', folder: FOLDER } } };
    attached(w);
    expect(w.workflows.store.view().state).toBe('locked');
    expect(w.watched.watched.size).toBe(0);
    w.clock.timers.shift()?.run();
    expect(w.watched.watched.size).toBe(0);
    files.readFails = null;
    w.clock.timers.shift()?.run();
    expect([...w.watched.watched]).toEqual([FOLDER]);
    expect(w.views.at(-1)?.state).toBe('ready');
    w.workflows.dispose();
    expect(w.clock.timers).toHaveLength(0);
  });

  it('says on the page that a folder of a trigger whose watch failed cannot be watched (c-wire 183321 F4)', async () => {
    const w = make();
    w.triggers.file = { version: 1, triggers: { 'wf-000001': { kind: 'folder', folder: FOLDER } } };
    await w.workflows.store.save(workflowOf(1));
    attached(w);
    expect(w.views.at(-1)?.workflows[0]?.trigger?.unwatched).toBeUndefined();
    w.watched.folders.get(FOLDER)?.failed();
    expect(w.views.at(-1)?.workflows[0]?.trigger?.unwatched).toBe(true);
    w.workflows.dispose();
  });
  it('watches for the triggers when the file of the workflows is held only for the first look at the start (c-cor 201503 F2)', async () => {
    const before = make();
    attached(before);
    await before.workflows.store.save(workflowOf(1));
    before.workflows.dispose();

    const files = before.files;
    const read = files.read.bind(files);
    // The first look makes five tries; the program lets go right after it.
    let held = 5;
    files.read = (name) => {
      if (name === 'workflows.json' && held > 0) {
        held -= 1;
        throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      }
      return read(name);
    };
    const w = make({ files });
    w.triggers.file = { version: 1, triggers: { 'wf-000001': { kind: 'folder', folder: FOLDER } } };
    attached(w);
    expect(held).toBe(0);
    for (const timer of w.clock.timers.splice(0)) timer.run();
    expect([...w.watched.watched]).toEqual([FOLDER]);
    w.workflows.dispose();
  });

  it.each([false, true])(
    'watches nothing while the file that keeps a hold cannot be read, and then only without one (held: %s, c-sec 201447 F2)',
    async (held) => {
      const w = make();
      w.schedules.locked = true;
      w.schedules.file = { version: 1, schedules: {}, ...(held ? { held } : {}) };
      w.triggers.file = {
        version: 1,
        triggers: { 'wf-000001': { kind: 'folder', folder: FOLDER } },
      };
      await w.workflows.store.save(workflowOf(1));
      attached(w);
      expect(w.watched.watched.size).toBe(0);
      w.schedules.locked = false;
      for (const timer of w.clock.timers.splice(0)) timer.run();
      expect(w.watched.watched.size).toBe(held ? 0 : 1);
      w.workflows.dispose();
    },
  );

  it('keeps the hold that the file of the times gives back while the start reads the workflows (c-sec 213236 F1)', async () => {
    const before = make();
    attached(before);
    await before.workflows.store.save(workflowOf(1));
    before.workflows.dispose();

    const files = before.files;
    const w = make({ files });
    w.schedules.file = { version: 1, schedules: {}, held: true };
    w.schedules.locked = true;
    // The program that holds the file of the times lets go while the workflows are read for the first time.
    const read = files.read.bind(files);
    files.read = (name) => {
      w.schedules.locked = false;
      return read(name);
    };
    w.triggers.file = { version: 1, triggers: { 'wf-000001': { kind: 'folder', folder: FOLDER } } };
    attached(w);
    for (const timer of w.clock.timers.splice(0)) timer.run();
    expect(w.watched.watched.size).toBe(0);
    w.workflows.dispose();
  });

  it('cancels an export that writes when the switch goes off, though it comes back on (c-win 203320 F2)', async () => {
    const w = make();
    attached(w);
    await w.workflows.store.save(workflowOf(1));
    let stopped = false;
    w.transfers.ports.write = (_path, _text, asked) => {
      for (const enabled of [false, true]) {
        w.mode.enabled = enabled;
        w.workflows.modeChanged();
      }
      stopped = asked?.() ?? false;
      return Promise.resolve(false);
    };
    const exported = w.call('workflows:export', { id: 'wf-000001' }) as Promise<unknown>;
    await flush();
    w.transfers.saves[0]?.choose('C:\\out.json');
    await expect(exported).resolves.toEqual({ ok: false, reason: 'changed' });
    expect(stopped).toBe(true);
  });
});

describe('learning a workflow by watching (LE-01, LE-02)', () => {
  /** Runs the first timer of this wait, as the clock of the PC does when it is due. */
  const fire = (w: ReturnType<typeof make>, ms: number): void => {
    const at = w.clock.timers.findIndex((timer) => timer.ms === ms);
    expect(at).toBeGreaterThanOrEqual(0);
    w.clock.timers.splice(at, 1)[0]?.run();
  };

  const recordingWorld = async () => {
    const w = make();
    attached(w);
    const started = w.call('workflows:record') as Promise<unknown>;
    await flush();
    w.windows.press(0, true);
    await expect(started).resolves.toEqual({ ok: true });
    return w;
  };

  it('watches after the yes, shows it in the tray and in a notice, and keeps what was opened on the yes to its steps', async () => {
    const w = await recordingWorld();
    expect(w.shownRecording).toEqual([true]);
    expect(w.notices).toMatchObject([{ title: 'Beekeeper is recording what you do' }]);
    expect(w.views.at(-1)?.recording).toMatchObject({ state: 'recording', apps: 0 });
    w.recording.windows.push({ id: '9', app: 'notepad.exe' });
    fire(w, RECORDING_LIMITS.lookMs);
    await flush();
    expect(w.views.at(-1)?.recording).toMatchObject({ apps: 1 });

    const kept = w.call('workflows:reviewRecording') as Promise<unknown>;
    await flush();
    expect(w.shownRecording).toEqual([true, false]);
    expect(w.windows.opened[1]?.page.detail).toContain('| Open Notepad');
    w.windows.press(1, true);
    await expect(kept).resolves.toMatchObject({ ok: true, kept: 'saved' });
    expect(w.views.at(-1)?.recording).toBeNull();
    expect(w.workflows.store.list()).toMatchObject([{ source: 'recorded' }]);
  });

  it('ends the watching at a stop of the user, not at the Escape that closes the bar, and keeps what was noticed to be reviewed', async () => {
    const w = await recordingWorld();
    w.workflows.stopped('esc');
    w.workflows.stopped('voice', { dismissal: true });
    await flush();
    expect(w.views.at(-1)?.recording?.state).toBe('recording');
    w.workflows.stopped('ui');
    await flush();
    expect(w.views.at(-1)?.recording?.state).toBe('ended');
    expect(w.shownRecording).toEqual([true, false]);
    w.workflows.dispose();
    expect(w.clock.timers.map((timer) => timer.ms)).not.toContain(RECORDING_LIMITS.lookMs);
  });

  it('is stopped from the tray, says when its ten minutes are over, and is thrown away when a private session begins', async () => {
    const w = await recordingWorld();
    w.workflows.stopRecording();
    await flush();
    expect(w.views.at(-1)?.recording?.state).toBe('ended');

    const again = w.call('workflows:record') as Promise<unknown>;
    await flush();
    w.windows.press(1, true);
    await expect(again).resolves.toEqual({ ok: true });
    fire(w, RECORDING_LIMITS.ms);
    await flush();
    expect(w.notices.at(-1)).toMatchObject({ title: 'The recording ended' });
    w.mode.isPrivate = true;
    w.workflows.modeChanged();
    expect(w.views.at(-1)?.recording).toBeNull();
  });
});
