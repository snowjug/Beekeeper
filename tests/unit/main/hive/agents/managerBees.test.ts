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
import { TaskManager, type TaskManagerDeps } from '@main/hive/queen/manager';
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
  options: { activity?: TaskManagerDeps['activity']; onFinalTurn?: () => void } = {},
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
    // The last turn of the Queen: what she says, after the part was handed over.
    () => {
      options.onFinalTurn?.();
      return says('Done.');
    },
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
    ...(options.activity === undefined ? {} : { activity: options.activity }),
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

const usage = (
  requests: number,
  inputTokens: number,
  outputTokens: number,
  costUsd = 0,
  unpricedRequests = 0,
) => ({
  requests,
  inputTokens,
  outputTokens,
  costUsd,
  unpricedRequests,
});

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

  // AG-15, AG-16: what the requests to the models came to is added to the view of the task: the Queen's own on the task, each bee's on the bee.
  it('adds up what each bee and the Queen asked of the models, each in its own place, as numbers', async () => {
    const clock = { now: 1_000_000 };
    const { tasks, views } = manager(
      (run) => () => {
        run.emit({ type: 'agent-started', id: 'scout-1', role: 'scout', name: 'Scout Bee' });
        run.emit({ type: 'usage', agent: 'scout-1', usage: usage(1, 100, 10, 0.25) });
        run.emit({ type: 'usage', agent: 'scout-1', usage: usage(1, 50, 5, 0.25, 1) });
        run.emit({ type: 'usage', usage: usage(2, 70, 7, 0.5) });
        run.emit({ type: 'usage', agent: 'nobody-9', usage: usage(1, 9, 9, 9) });
        run.emit({ type: 'agent-finished', id: 'scout-1', state: 'done' });
        return Promise.resolve(answer('Ok.'));
      },
      clock,
    );
    tasks.start('Plan my morning');
    await tasks.idle();

    const last = views.at(-1);
    expect(last?.agents?.[0]?.usage).toEqual(usage(2, 150, 15, 0.5, 1));
    expect(last?.usage).toEqual(usage(2, 70, 7, 0.5));
  });

  it('keeps each view as it was: what a bee asked later is not in the views that were told before', async () => {
    const clock = { now: 1_000_000 };
    const { tasks, views } = manager(
      (run) => () => {
        run.emit({ type: 'agent-started', id: 'scout-1', role: 'scout', name: 'Scout Bee' });
        run.emit({ type: 'usage', agent: 'scout-1', usage: usage(1, 100, 10, 0.25) });
        run.emit({ type: 'usage', agent: 'scout-1', usage: usage(1, 50, 5, 0.25) });
        return Promise.resolve(answer('Ok.'));
      },
      clock,
    );
    tasks.start('Plan my morning');
    await tasks.idle();

    const seen = views.flatMap((view) =>
      view.agents?.[0]?.usage === undefined ? [] : [view.agents[0].usage.requests],
    );
    // The first view that has a count keeps it as it was, whatever came after; the next has both requests, and the views after those are as they were.
    expect(seen.slice(0, 2)).toEqual([1, 2]);
    expect(Math.max(...seen)).toBe(2);
    expect([...seen].sort()).toEqual(seen);
  });

  it('has no usage on a task that was not counted', async () => {
    const clock = { now: 1_000_000 };
    const { tasks, views } = manager(() => () => Promise.resolve(answer('Ok.')), clock);
    tasks.start('Plan my morning');
    await tasks.idle();
    expect(views.at(-1)?.usage).toBeUndefined();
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

// AG-15: a page that is told when the history is given the end of a task must see the task among those that ended: it is listed before the history is told, so that it does not leave the page for a moment.
describe('the task that ended, as it is listed when the history is given its end', () => {
  it('is already listed as ended, so that a snapshot that the history makes at that moment has it', async () => {
    const holder: { tasks?: TaskManager } = {};
    let listed: string[] | undefined;
    const { tasks } = manager(
      () => () => Promise.resolve(answer('Ok.')),
      { now: 1_000_000 },
      {
        activity: {
          recording: () => () => {
            listed = (holder.tasks?.overview() ?? []).map((one) => one.view.state);
          },
        },
      },
    );
    holder.tasks = tasks;

    tasks.start('Plan my morning');
    await tasks.idle();

    expect(listed).toEqual(['succeeded']);
  });
});

// AG-15: a task that began in public and was made private by Guardian when a part of it was handed to a bee during a private session (the tree of the request keeps it) is private for everything that
// looks at tasks: the monitor of the Hive, what is kept of the tasks that ended, the history and the listeners.
describe('a task that Guardian made private when a part was handed to a bee', () => {
  const clock = () => ({ now: 1_000_000 });
  const recording = (recorded: string[]): TaskManagerDeps['activity'] => ({
    recording: () => (view) => {
      recorded.push(view.id);
    },
  });

  it('is private from then on for the overview', async () => {
    let during: boolean[] = [];
    const { tasks } = manager(
      (run) => () => {
        // The session began while the task ran, and the part was handed to a bee in it: Guardian made the whole request private.
        run.task.tree.markPrivate();
        during = tasks.overview().map((one) => one.isPrivate);
        return Promise.resolve(answer('Ok.'));
      },
      clock(),
    );

    tasks.start('Plan my morning');
    await tasks.idle();

    expect(during).toEqual([true]);
  });

  it('is told to the listeners as a private one from then on, and not only at the end', async () => {
    const told: boolean[] = [];
    let heardBefore = -1;
    const { tasks } = manager(
      (run) => () => {
        run.task.tree.markPrivate();
        heardBefore = told.length;
        return Promise.resolve(answer('Ok.'));
      },
      clock(),
    );
    tasks.onChange((_view, info) => told.push(info.isPrivate));

    tasks.start('Plan my morning');
    await tasks.idle();

    expect(told.length).toBeGreaterThan(heardBefore);
    expect(told.slice(heardBefore).every((isPrivate) => isPrivate)).toBe(true);
  });

  it('is not kept when it ends, and is not recorded', async () => {
    const recorded: string[] = [];
    const { tasks } = manager(
      (run) => () => {
        run.task.tree.markPrivate();
        return Promise.resolve(answer('Ok.'));
      },
      clock(),
      { activity: recording(recorded) },
    );

    tasks.start('Plan my morning');
    await tasks.idle();

    expect(recorded).toEqual([]);
    expect(tasks.overview()).toEqual([]);
    expect(tasks.list()).toEqual([]);
  });

  it('is not kept or recorded when it was made private after the last thing that was told of it', async () => {
    const recorded: string[] = [];
    const held: { run?: DelegationRun } = {};
    const { tasks, handed } = manager(() => () => Promise.resolve(answer('Ok.')), clock(), {
      activity: recording(recorded),
      // The Queen is about to say her last words, and nothing is told of the task between that and its end.
      onFinalTurn: () => held.run?.task.tree.markPrivate(),
    });
    tasks.onChange(() => {
      held.run = handed[0];
    });

    tasks.start('Plan my morning');
    await tasks.idle();

    expect(held.run).toBeDefined();
    expect(recorded).toEqual([]);
    expect(tasks.overview()).toEqual([]);
    expect(tasks.list()).toEqual([]);
  });

  it('is kept and recorded as before when nothing made it private', async () => {
    const recorded: string[] = [];
    const told: boolean[] = [];
    const { tasks } = manager(() => () => Promise.resolve(answer('Ok.')), clock(), {
      activity: recording(recorded),
    });
    tasks.onChange((_view, info) => told.push(info.isPrivate));

    tasks.start('Plan my morning');
    await tasks.idle();

    expect(told.every((isPrivate) => !isPrivate)).toBe(true);
    expect(recorded).toHaveLength(1);
    expect(tasks.overview().map((one) => one.isPrivate)).toEqual([false]);
    expect(tasks.list()).toHaveLength(1);
  });
});

// AG-14: a bee is not changed while it works. What it was given (its tools, its words, its steps) was taken when it began, and a change of the settings does not reach it: the task that has a bee of
// the user at work, when that bee is changed or taken away, is stopped, and the card says why.
describe('a bee of the user that is at work when it is changed or taken away', () => {
  const clock = () => ({ now: 1_000_000 });
  const started = {
    type: 'agent-started' as const,
    id: 'bk3j9x-1',
    role: 'bk3j9x',
    name: 'Standup (custom bee)',
  };

  /** A bee that works until the task is stopped, and says so when it is. */
  function working(options: { ends?: boolean } = {}) {
    let signal: AbortSignal | undefined;
    const made = manager(
      (run) => async () => {
        signal = run.task.signal;
        run.emit(started);
        if (options.ends === true) {
          run.emit({ type: 'agent-finished', id: 'bk3j9x-1', state: 'done' });
          return answer('It ended.');
        }
        await new Promise<void>((resolve) => {
          if (run.task.signal.aborted) resolve();
          run.task.signal.addEventListener('abort', () => resolve(), { once: true });
        });
        return answer('Stopped.');
      },
      clock(),
    );
    return { ...made, aborted: () => signal?.aborted ?? false };
  }

  it('stops the task, and says why on the card', async () => {
    const { tasks, aborted } = working();
    tasks.start('Plan my morning');
    await new Promise((resolve) => setTimeout(resolve, 5));

    const stopped = tasks.revokeBees(new Set(['bk3j9x']));
    await tasks.idle();

    expect(stopped).toBe(true);
    expect(aborted()).toBe(true);
    const last = tasks.list()[0];
    expect(last).toMatchObject({ state: 'cancelled' });
    expect(last?.notice).toBe(
      'A bee of your own that was at work in this task was changed or taken away, so the task was stopped.',
    );
  });

  it('leaves the task alone, and it goes on to its end, when the bee has done its part and only the Queen is still at work', async () => {
    let told: boolean | undefined;
    const { tasks } = manager(
      (run) => () => {
        run.emit(started);
        run.emit({ type: 'agent-finished', id: 'bk3j9x-1', state: 'done' });
        return Promise.resolve(answer('It ended.'));
      },
      clock(),
      {
        // The Queen is about to say her last words: the bee is done, and the task is still on.
        onFinalTurn: () => {
          told = tasks.revokeBees(new Set(['bk3j9x']));
        },
      },
    );

    tasks.start('Plan my morning');
    await tasks.idle();

    expect(told).toBe(false);
    expect(tasks.list()[0]).toMatchObject({ state: 'succeeded' });
  });

  it('does not stop again, and does not change what the card says, a task that was stopped already and is only being cleaned up', async () => {
    const { tasks } = working();
    tasks.start('Plan my morning');
    await new Promise((resolve) => setTimeout(resolve, 5));
    const id = tasks.current()?.id ?? '';

    expect(id).not.toBe('');
    expect(tasks.control(id, 'cancel')).toBe(true);
    // The stop is seen at once; the run ends a moment later.
    expect(tasks.revokeBees(new Set(['bk3j9x']))).toBe(false);
    await tasks.idle();

    expect(tasks.list()[0]).toMatchObject({ state: 'cancelled' });
    expect(tasks.list()[0]?.notice ?? '').not.toMatch(/bee of your own/);
  });

  it('leaves the task alone when it is another bee that was changed, when the bee is not at work any more, and when there is no task', async () => {
    const other = working();
    other.tasks.start('Plan my morning');
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(other.tasks.revokeBees(new Set(['bk3j9y']))).toBe(false);
    expect(other.tasks.revokeBees(new Set())).toBe(false);
    expect(other.aborted()).toBe(false);
    // Let it go: the same task is stopped by the bee that is at work, so that the test ends.
    other.tasks.revokeBees(new Set(['bk3j9x']));
    await other.tasks.idle();

    const done = working({ ends: true });
    done.tasks.start('Plan my morning');
    await done.tasks.idle();
    expect(done.tasks.revokeBees(new Set(['bk3j9x']))).toBe(false);

    expect(
      manager(() => () => Promise.resolve(answer('x')), clock()).tasks.revokeBees(
        new Set(['bk3j9x']),
      ),
    ).toBe(false);
  });
});
