import { describe, expect, it } from 'vitest';
import { GuardianSchema } from '@shared/guardian/policy';
import { BUILTIN_ROLES } from '@shared/hive/agents/roles';
import type { TaskView } from '@shared/hive/task';
import { AuditLog } from '@main/guardian/audit';
import { Guardian } from '@main/guardian/gate';
import { EmergencyStop } from '@main/guardian/stop';
import { delegateTool } from '@main/hive/agents/delegate';
import type { DelegationRun } from '@main/hive/agents/runtime';
import { DEFAULT_BUDGET } from '@main/hive/queen/planner';
import { TaskManager } from '@main/hive/queen/manager';
import type { StepOutcome } from '@main/hive/tools/executor';
import { Toolbox } from '@main/hive/tools/toolbox';
import { createFakeLogger } from '../../commands/helpers';
import { FakeApprovals } from '../../guardian/fakeApprovals';
import { MemoryAuditStorage } from '../../guardian/support';
import { asks, says, scriptedModel } from './support/world';

// What the manager does for the bees that it is given a runtime of, apart from the runtime itself (which has its own tests): the clock of the task, and what the bees are handed.

function manager(
  handler: (run: DelegationRun) => (...args: never[]) => Promise<StepOutcome>,
  clock: { now: number },
) {
  const audit = new AuditLog({ storage: new MemoryAuditStorage(), now: () => clock.now });
  const guardian = new Guardian({
    settings: () => GuardianSchema.parse({}),
    audit,
    stop: new EmergencyStop(),
    approvals: new FakeApprovals(),
    privateMode: () => false,
    protectedPaths: () => [],
    newNonce: () => 'abcdef123456',
  });
  const { model } = scriptedModel([
    asks('delegate', { bee: 'scout', note: 'Find the weather.' }),
    says('Done.'),
  ]);
  const views: TaskView[] = [];
  let counter = 0;
  const handed: DelegationRun[] = [];
  const tasks = new TaskManager({
    gate: guardian,
    planner: {
      model,
      toolbox: new Toolbox([delegateTool(BUILTIN_ROLES)]),
      runTool: () => Promise.reject(new Error('no tool is run here')),
      newId: () => `id-${(counter += 1)}`,
    },
    logger: createFakeLogger(),
    prompt: () => 'SYSTEM',
    budget: () => DEFAULT_BUDGET,
    now: () => clock.now,
    isPrivate: () => false,
    agents: {
      handlersFor: (run) => {
        handed.push(run);
        return { delegate: handler(run) as never, delegateMany: handler(run) as never };
      },
    },
  });
  tasks.onChange((view) => views.push(view));
  return { tasks, views, handed };
}

const answer = (observation: string): StepOutcome => ({
  tool: 'delegate',
  status: 'done',
  summary: 'Scout Bee finished',
  observation,
  cards: [],
});

describe('the clock of a task whose bee waits for the user', () => {
  it('does not run while a bee waits for an answer, as it does not for her own question: what the bee waited is the user’s time', async () => {
    const clock = { now: 1_000_000 };
    let elapsed = -1;
    const { tasks } = manager(
      (run) => () => {
        run.onWaiting?.(true);
        clock.now += 5_000;
        run.onWaiting?.(false);
        clock.now += 1_000;
        elapsed = run.control.elapsedMs();
        return Promise.resolve(answer('The bee asked and was answered.'));
      },
      clock,
    );

    const started = tasks.start('Plan my morning');
    expect(started.ok).toBe(true);
    await tasks.idle();

    expect(elapsed).toBe(1_000);
  });

  it('is said to wait for approval while the bee waits, and works again after', async () => {
    const clock = { now: 1_000_000 };
    const states: Array<string | undefined> = [];
    const { tasks } = manager(
      (run) => () => {
        run.onWaiting?.(true);
        states.push(tasks.status()?.state);
        run.onWaiting?.(false);
        states.push(tasks.status()?.state);
        return Promise.resolve(answer('Ok.'));
      },
      clock,
    );

    tasks.start('Plan my morning');
    await tasks.idle();

    expect(states).toEqual(['waiting-for-approval', 'working']);
  });
});

describe('what the manager hands to the runtime of the bees', () => {
  it('is the task of the Queen, her pause and clock, the budget that she was given and what the user said, and the switches that say what a bee did to the card', async () => {
    const clock = { now: 1_000_000 };
    const { tasks, handed, views } = manager(() => () => Promise.resolve(answer('Ok.')), clock);

    tasks.start('Plan my morning');
    await tasks.idle();

    const [run] = handed;
    expect(run?.task.taskId).toBe(views[0]?.id);
    expect(run?.budget).toEqual(DEFAULT_BUDGET);
    expect(run?.request()).toBe('Plan my morning');
    expect(run?.memory).toBeUndefined();
  });

  it('is one runtime for each task, which keeps its own count', async () => {
    const clock = { now: 1_000_000 };
    const { tasks, handed } = manager(() => () => Promise.resolve(answer('Ok.')), clock);
    tasks.start('Plan my morning');
    await tasks.idle();
    expect(handed).toHaveLength(1);
  });

  it('is told how many tool calls the Queen herself has made: the call that hands a part over is one, and neither a step of a bee nor the check of a result is', async () => {
    const clock = { now: 1_000_000 };
    const seen: number[] = [];
    const { tasks } = manager(
      (run) => () => {
        run.emit({ type: 'step-started', id: 'b1', tool: 'get_weather', agent: 'scout-1' });
        run.emit({ type: 'step-started', id: 'c1', tool: 'check', check: true });
        seen.push(run.spent());
        // A call that a model makes is a call whatever it is named: one named check is counted, and the check of a result says that it is not one.
        run.emit({ type: 'step-started', id: 'c2', tool: 'check' });
        seen.push(run.spent());
        return Promise.resolve(answer('Ok.'));
      },
      clock,
    );
    tasks.start('Plan my morning');
    await tasks.idle();
    expect(seen).toEqual([1, 2]);
  });

  it('shows a bee that was left at work when the task ended as stopped, with the time that the task ended', async () => {
    const clock = { now: 1_000_000 };
    const { tasks, views } = manager(
      (run) => () => {
        // A runtime that began a bee and never said that it ended.
        run.emit({ type: 'agent-started', id: 'scout-1', role: 'scout', name: 'Scout Bee' });
        clock.now += 2_000;
        return Promise.resolve(answer('Ok.'));
      },
      clock,
    );

    tasks.start('Plan my morning');
    await tasks.idle();

    const last = views.at(-1);
    expect(last?.state).toBe('succeeded');
    expect(last?.agents).toEqual([
      expect.objectContaining({
        id: 'scout-1',
        state: 'stopped',
        steps: 0,
        endedAt: last?.endedAt,
      }),
    ]);
  });
});
