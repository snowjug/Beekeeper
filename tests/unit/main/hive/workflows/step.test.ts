import { describe, expect, it, vi } from 'vitest';
import { GuardianSchema } from '@shared/guardian/policy';
import { AuditLog } from '@main/guardian/audit';
import { Guardian, type GateRequest, type GuardTask } from '@main/guardian/gate';
import { EmergencyStop } from '@main/guardian/stop';
import { TaskTree } from '@main/guardian/tree';
import { underCeiling } from '@main/hive/workflows/step';
import { FakeApprovals } from '../../guardian/fakeApprovals';
import { MemoryAuditStorage } from '../../guardian/support';

// Phase 6, P6-C1: a step of a workflow is run with the task of the run, held to the ceiling that the workflow gave the step, and with the words that the audit log says of it fixed:
// the log is a file that outlives the workflow, and a step's own summary may hold a word that nobody vouches for (the text of a note, a search that was imported).

function fakeTask() {
  const controller = new AbortController();
  const state = { tainted: false };
  const real = {
    taskId: 'task-7',
    signal: controller.signal,
    tree: new TaskTree('task-7'),
    grants: vi.fn((): string[] => ['clipboard.paste']),
    get tainted() {
      return state.tainted;
    },
    authorize: vi.fn((_request: GateRequest) => Promise.resolve({ status: 'denied' })),
    run: vi.fn((_request: GateRequest) => Promise.resolve({ status: 'done' })),
    observe: vi.fn(() => ({ text: 'read' })),
    taint: vi.fn(() => {
      state.tainted = true;
    }),
    taintRead: vi.fn(),
    keepPrivate: vi.fn(),
    end: vi.fn(),
    cancel: vi.fn(),
  };
  return { real, controller, state };
}

const open: GateRequest = { kind: 'app.open', summary: 'Open Notepad', target: { app: 'notepad' } };

describe('the task of a step of a workflow', () => {
  it('is the task: its id, its signal and whether it is tainted are the task’s, now and later', () => {
    const { real, controller, state } = fakeTask();
    const step = underCeiling(real as unknown as GuardTask, {
      ceiling: 'low',
      audit: 'Workflow step 1: open_app',
    });
    expect(step.taskId).toBe('task-7');
    expect(step.signal).toBe(controller.signal);
    expect(step.tainted).toBe(false);
    state.tainted = true;
    expect(step.tainted).toBe(true);
  });

  it('is of the same request as the task: the tree and the permissions are the task’s own', () => {
    const { real } = fakeTask();
    const step = underCeiling(real as unknown as GuardTask, {
      ceiling: 'low',
      audit: 'Workflow step 1: open_app',
    });
    expect(step.tree).toBe(real.tree);
    expect(step.grants()).toEqual(['clipboard.paste']);
  });

  it('gives the ceiling and the words for the log to every request that is authorized, and changes nothing else of it', async () => {
    const { real } = fakeTask();
    const step = underCeiling(real as unknown as GuardTask, {
      ceiling: 'low',
      audit: 'Workflow step 1: open_app',
    });
    const result = await step.authorize({ ...open, detail: 'the address', detailIsWhole: true });
    expect(result).toEqual({ status: 'denied' });
    expect(real.authorize).toHaveBeenCalledWith({
      kind: 'app.open',
      summary: 'Open Notepad',
      detail: 'the address',
      detailIsWhole: true,
      target: { app: 'notepad' },
      ceiling: 'low',
      audit: 'Workflow step 1: open_app',
    });
  });

  it('gives them to every request that is run, with the work and the check that came with it', async () => {
    const { real } = fakeTask();
    const step = underCeiling(real as unknown as GuardTask, {
      ceiling: 'medium',
      audit: 'Workflow step 3: add_note',
    });
    const execute = vi.fn(() => Promise.resolve('saved'));
    const failed = vi.fn(() => false);
    const result = await step.run(open, execute, failed);
    expect(result).toEqual({ status: 'done' });
    expect(real.run).toHaveBeenCalledWith(
      { ...open, ceiling: 'medium', audit: 'Workflow step 3: add_note' },
      execute,
      failed,
    );
  });

  it('puts its own ceiling and words over any that the request had: a tool cannot loosen the ceiling or write the log itself', async () => {
    const { real } = fakeTask();
    const step = underCeiling(real as unknown as GuardTask, {
      ceiling: 'low',
      audit: 'Workflow step 1: open_app',
    });
    await step.authorize({
      ...open,
      ceiling: 'critical',
      audit: 'Look up the weather on the internet',
    });
    expect(real.authorize).toHaveBeenCalledWith(
      expect.objectContaining({ ceiling: 'low', audit: 'Workflow step 1: open_app' }),
    );
  });

  it('does not change the request that it was given: a step may ask more than once, and the request is the tool’s', async () => {
    const { real } = fakeTask();
    const step = underCeiling(real as unknown as GuardTask, {
      ceiling: 'low',
      audit: 'Workflow step 1: open_app',
    });
    const request: GateRequest = { ...open };
    await step.authorize(request);
    expect(request).toEqual(open);
  });

  it('hands the rest of the task over as it is: what is read is watched by the task, a taint and a cancel are the task’s', () => {
    const { real } = fakeTask();
    const step = underCeiling(real as unknown as GuardTask, { ceiling: 'low', audit: 'x' });
    expect(step.observe('text', { source: 'file', label: 'a name', maxChars: 5 })).toEqual({
      text: 'read',
    });
    expect(real.observe).toHaveBeenCalledWith('text', {
      source: 'file',
      label: 'a name',
      maxChars: 5,
    });
    step.taint('a note');
    expect(real.taint).toHaveBeenCalledWith('a note');
    expect(step.tainted).toBe(true);
    step.taintRead('project-files');
    expect(real.taintRead).toHaveBeenCalledWith('project-files');
    step.keepPrivate();
    expect(real.keepPrivate).toHaveBeenCalledTimes(1);
    step.end('ok');
    expect(real.end).toHaveBeenCalledWith('ok');
    step.cancel('esc');
    expect(real.cancel).toHaveBeenCalledWith('esc');
  });
});

describe('the task of a step of a workflow, with the real gate', () => {
  function world() {
    const storage = new MemoryAuditStorage();
    const audit = new AuditLog({ storage, now: () => Date.UTC(2026, 11, 21, 9, 0, 0) });
    const approvals = new FakeApprovals();
    const guardian = new Guardian({
      settings: () =>
        GuardianSchema.parse({
          autonomy: 'allow-list',
          appRules: [{ app: 'notepad', access: 'allow' }],
        }),
      audit,
      stop: new EmergencyStop(),
      approvals,
      privateMode: () => false,
      protectedPaths: () => [],
      newNonce: () => 'abcdef123456',
    });
    const task = guardian.beginTask({
      taskId: 'run-1',
      actor: 'workflow',
      instruction: 'Run of the workflow w1',
    });
    return { task, audit, approvals };
  }

  it('does a step that is within its ceiling, and writes the fixed words in the log in place of the step’s own summary', async () => {
    const { task, audit } = world();
    const step = underCeiling(task, { ceiling: 'low', audit: 'Workflow step 1: open_app' });
    const execute = vi.fn(() => Promise.resolve('opened'));
    const result = await step.run(
      { ...open, summary: 'Open Notepad and paste the secret plan' },
      execute,
    );
    expect(result).toMatchObject({ status: 'done' });
    const written = JSON.stringify(audit.recent(10));
    expect(written).toContain('Workflow step 1: open_app');
    expect(written).not.toContain('secret plan');
  });

  it('refuses a step above its ceiling and does not do it, however the tool wrote the request', async () => {
    const { task, audit, approvals } = world();
    const step = underCeiling(task, { ceiling: 'observe', audit: 'Workflow step 2: open_app' });
    const execute = vi.fn(() => Promise.resolve('opened'));
    const result = await step.run({ ...open, ceiling: 'critical' }, execute);
    expect(result).toMatchObject({ status: 'denied', decision: { code: 'above-the-ceiling' } });
    expect(execute).not.toHaveBeenCalled();
    expect(approvals.asked).toHaveLength(0);
    expect(audit.recent(10).some((line) => line.code === 'above-the-ceiling')).toBe(true);
  });
});
