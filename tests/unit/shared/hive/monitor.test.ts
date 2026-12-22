import { describe, expect, it } from 'vitest';
import { addUsage as meterAdd, emptyUsage as meterEmpty } from '@shared/ai/usage';
import type { AgentView, TaskView, TimelineStep } from '@shared/hive/task';
import {
  addUsage,
  averageMs,
  emptyUsage,
  keepNewest,
  MAX_RECORD_AGENTS,
  QUEEN,
  recordOf,
  statsOf,
  successRate,
  TaskHistoryRecordSchema,
  type TaskHistoryRecord,
} from '@shared/hive/monitor';

// AG-15 and AG-16: what is kept of a task that is over, and what is made of what is kept. The words of a task (what was asked, what was said, what a step did) are never in a record.

const WORDS = ['Zq7instruction', 'Zq7answer', 'Zq7summary', 'Zq7detail', 'Zq7said', 'Zq7notice'];

const step = (extra: Partial<TimelineStep> = {}): TimelineStep => ({
  id: 's1',
  tool: 'Zq7tool',
  summary: 'Zq7summary',
  state: 'done',
  at: 1_100,
  detail: 'Zq7detail',
  ...extra,
});

const bee = (extra: Partial<AgentView> = {}): AgentView => ({
  id: 'scout-1',
  role: 'scout',
  name: 'Scout Bee',
  state: 'done',
  startedAt: 1_200,
  endedAt: 2_200,
  steps: 2,
  ...extra,
});

const usage = (requests: number, input: number, output: number, cost = 0, unpriced = 0) => ({
  requests,
  inputTokens: input,
  outputTokens: output,
  costUsd: cost,
  unpricedRequests: unpriced,
});

function finished(extra: Partial<TaskView> = {}): TaskView {
  return {
    id: 'task-1',
    instruction: 'Zq7instruction',
    state: 'succeeded',
    answer: 'Zq7answer',
    said: ['Zq7said'],
    notice: 'Zq7notice',
    startedAt: 1_000,
    endedAt: 5_000,
    steps: [
      step({ id: 's1' }),
      step({ id: 's2', state: 'denied', agent: 'scout-1' }),
      step({ id: 's3', agent: 'scout-1' }),
      step({ id: 's4', state: 'failed', tool: 'check' }),
    ],
    agents: [bee()],
    usage: usage(3, 300, 90, 0.002),
    ...extra,
  };
}

describe('the record of a task that is over', () => {
  it('holds numbers, closed words and times, for the Queen and for each bee, and nothing else', () => {
    const view = finished({
      agents: [
        bee({ usage: usage(2, 200, 40, 0.001) }),
        bee({
          id: 'worker-1',
          role: 'worker',
          name: 'Worker Bee',
          state: 'failed',
          startedAt: 3_000,
          endedAt: 4_000,
          steps: 1,
        }),
      ],
    });

    expect(recordOf(view)).toEqual({
      id: 'task-1',
      startedAt: 1_000,
      endedAt: 5_000,
      state: 'succeeded',
      steps: 4,
      stepStates: { done: 2, denied: 1, failed: 1 },
      queen: { steps: 2, usage: usage(3, 300, 90, 0.002) },
      agents: [
        { role: 'scout', state: 'done', steps: 2, ms: 1_000, usage: usage(2, 200, 40, 0.001) },
        { role: 'worker', state: 'failed', steps: 1, ms: 1_000 },
      ],
    });
  });

  it('holds none of the words of the task: not what was asked, said, shown or done', () => {
    const record = recordOf(finished({ warning: 'Zq7warning', model: 'Zq7model' }));
    const text = JSON.stringify(record);
    for (const word of [...WORDS, 'Zq7tool', 'Zq7warning', 'Zq7model', 'Scout Bee']) {
      expect(text, word).not.toContain(word);
    }
  });

  it.each([
    ['a task that runs', { state: 'running' as const }],
    ['a task that is paused', { state: 'paused' as const }],
    ['a task with no end', { endedAt: undefined }],
  ])('is not made of %s', (_what, extra) => {
    const view = { ...finished(), ...extra };
    if ('endedAt' in extra) delete view.endedAt;
    expect(recordOf(view)).toBeNull();
  });

  it.each(['succeeded', 'failed', 'cancelled'] as const)('is made of a task that %s', (state) => {
    expect(recordOf(finished({ state }))).toMatchObject({ state });
  });

  it('counts the steps of the Queen apart from those of the bees, and the check of a result as a step of hers', () => {
    const record = recordOf(finished());
    expect(record?.queen.steps).toBe(2);
    expect(record?.agents[0]?.steps).toBe(2);
    expect(record?.steps).toBe(4);
  });

  it('gives a bee that has no end the end of the task, and never a time below nothing', () => {
    const record = recordOf(
      finished({
        agents: [
          bee({ endedAt: undefined, state: 'stopped' }),
          bee({ id: 'scout-2', startedAt: 9_000, endedAt: 8_000 }),
        ],
      }),
    );
    expect(record?.agents.map((agent) => agent.ms)).toEqual([3_800, 0]);
  });

  it('has no bees when the Queen did it all herself, and no usage when none was counted', () => {
    const view = finished({ agents: undefined, usage: undefined });
    delete view.agents;
    delete view.usage;
    expect(recordOf(view)).toEqual({
      id: 'task-1',
      startedAt: 1_000,
      endedAt: 5_000,
      state: 'succeeded',
      steps: 4,
      stepStates: { done: 2, denied: 1, failed: 1 },
      queen: { steps: 2 },
      agents: [],
    });
  });

  it('keeps at most the bees that a task may have, the first ones', () => {
    const many = Array.from({ length: MAX_RECORD_AGENTS + 3 }, (_, at) =>
      bee({ id: `scout-${at + 1}` }),
    );
    expect(recordOf(finished({ agents: many }))?.agents).toHaveLength(MAX_RECORD_AGENTS);
  });
});

describe('usage', () => {
  it('adds up what was asked, the tokens and the cost, and what had no price', () => {
    expect(addUsage(usage(1, 10, 5, 0.5, 0), usage(2, 20, 7, 0.25, 1))).toEqual(
      usage(3, 30, 12, 0.75, 1),
    );
    expect(addUsage(undefined, usage(1, 1, 1))).toEqual(usage(1, 1, 1));
    expect(addUsage(usage(1, 1, 1), undefined)).toEqual(usage(1, 1, 1));
    expect(addUsage(undefined, undefined)).toEqual(emptyUsage());
  });

  it('is nothing when nothing was counted', () => {
    expect(emptyUsage()).toEqual(usage(0, 0, 0, 0, 0));
  });
});

describe('what is made of the records: how each of the bees did', () => {
  const task = (id: string, extra: Partial<TaskHistoryRecord> = {}): TaskHistoryRecord => ({
    id,
    startedAt: 1_000,
    endedAt: 3_000,
    state: 'succeeded',
    steps: 3,
    stepStates: { done: 3 },
    queen: { steps: 1, usage: usage(2, 100, 20, 0.01) },
    agents: [],
    ...extra,
  });

  it('tells the Queen first and then the roles in their order, only those that took a part', () => {
    const stats = statsOf([
      task('a', {
        agents: [
          { role: 'doctor', state: 'done', steps: 1, ms: 500 },
          { role: 'worker', state: 'done', steps: 2, ms: 700 },
        ],
      }),
    ]);
    expect(stats.map((one) => one.role)).toEqual([QUEEN, 'worker', 'doctor']);
    expect(stats.map((one) => one.name)).toEqual(['Queen', 'Worker Bee', 'Doctor Bee']);
  });

  it('counts for the Queen every task and how it ended, her steps, her time and what she used', () => {
    const stats = statsOf([
      task('a'),
      task('b', { state: 'failed', endedAt: 2_000 }),
      task('c', { state: 'cancelled', endedAt: 4_000 }),
    ]);
    expect(stats[0]).toEqual({
      role: QUEEN,
      name: 'Queen',
      tasks: 3,
      succeeded: 1,
      failed: 1,
      stopped: 1,
      steps: 3,
      totalMs: 6_000,
      usage: usage(6, 300, 60, 0.03),
    });
  });

  it('counts for a bee each part that it took, how each ended, its steps, its time and its usage', () => {
    const stats = statsOf([
      task('a', {
        agents: [
          { role: 'scout', state: 'done', steps: 2, ms: 1_000, usage: usage(2, 50, 10, 0.1) },
          { role: 'scout', state: 'failed', steps: 1, ms: 500, usage: usage(1, 20, 5, 0, 1) },
        ],
      }),
      task('b', { agents: [{ role: 'scout', state: 'stopped', steps: 0, ms: 100 }] }),
    ]);
    const scout = stats.find((one) => one.role === 'scout');
    expect(scout).toEqual({
      role: 'scout',
      name: 'Scout Bee',
      tasks: 3,
      succeeded: 1,
      failed: 1,
      stopped: 1,
      steps: 3,
      totalMs: 1_600,
      usage: usage(3, 70, 15, 0.1, 1),
    });
  });

  it('has nothing when there is nothing', () => {
    expect(statsOf([])).toEqual([]);
  });

  it('says how often a role succeeded and how long it takes, and says nothing where nothing was done', () => {
    const [queen] = statsOf([task('a'), task('b', { state: 'failed' }), task('c')]);
    expect(queen).toBeDefined();
    if (queen === undefined) return;
    expect(successRate(queen)).toBeCloseTo(2 / 3, 5);
    expect(averageMs(queen)).toBe(2_000);
    const empty = { ...queen, tasks: 0, succeeded: 0, failed: 0, stopped: 0, totalMs: 0 };
    expect(successRate(empty)).toBeNull();
    expect(averageMs(empty)).toBeNull();
  });
});

describe('what a record is allowed to hold', () => {
  const record = (): TaskHistoryRecord => {
    const made = recordOf(finished({ agents: [bee({ usage: usage(1, 5, 5) })] }));
    if (made === null) throw new Error('test setup');
    return made;
  };

  it('is what recordOf makes', () => {
    expect(TaskHistoryRecordSchema.parse(record())).toEqual(record());
  });

  it.each([
    ['a field that is not one of the record', { ...record(), instruction: 'Zq7' }],
    ['a count below nothing', { ...record(), steps: -1 }],
    ['a count that is not whole', { ...record(), steps: 1.5 }],
    ['an end before the beginning', { ...record(), endedAt: 1 }],
    ['a state that is not one', { ...record(), state: 'running' }],
    [
      'a role that is not one',
      { ...record(), agents: [{ role: 'hacker', state: 'done', steps: 0, ms: 0 }] },
    ],
    [
      'a bee that is not in a state',
      { ...record(), agents: [{ role: 'scout', state: 'weird', steps: 0, ms: 0 }] },
    ],
    ['an id that is not an id', { ...record(), id: 'a b' }],
    [
      'a cost that is not a number',
      { ...record(), queen: { steps: 1, usage: { ...usage(1, 1, 1), costUsd: 'free' } } },
    ],
    [
      'more bees than a task has',
      {
        ...record(),
        agents: Array.from({ length: MAX_RECORD_AGENTS + 1 }, () => ({
          role: 'scout',
          state: 'done',
          steps: 0,
          ms: 0,
        })),
      },
    ],
    ['a count that is beyond any task', { ...record(), steps: 10_000_000 }],
  ])('is not taken when it has %s', (_what, bad) => {
    expect(TaskHistoryRecordSchema.safeParse(bad).success).toBe(false);
  });
});

// AG-14: a bee that the user made has an id of its own (a b and five letters or digits, no word), and its parts are counted as any bee's: never left out of the figures, never with another's.
describe('the bees that the user made, in the history', () => {
  const custom = (id: string, extra: Partial<AgentView> = {}): AgentView =>
    bee({ id: `${id}-1`, role: id, name: 'Zq7custom (custom bee)', ...extra });

  it('are in a record under their id, and nothing of their name', () => {
    const record = recordOf(finished({ agents: [custom('bk3j9x')] }));
    expect(record?.agents.map((agent) => agent.role)).toEqual(['bk3j9x']);
    expect(JSON.stringify(record)).not.toContain('Zq7custom');
  });

  it.each([
    ['queen', false],
    ['Worker', false],
    ['bk3j9', false],
    ['bk3j9xx', false],
    ['standup', false],
    ['ck3j9x', false],
    ['worker', true],
    ['doctor', true],
    ['bk3j9x', true],
    ['b00000', true],
  ])('are told apart in a record: the role %s is taken: %s', (role, taken) => {
    const made = recordOf(finished({ agents: [bee({ role })] }));
    expect(made !== null, role).toBe(taken);
  });

  it('are counted after the built-in ones, each by its id in order, and are given the same words, which are not the words of the user', () => {
    const records = [
      recordOf(finished({ id: 'a', agents: [custom('bk3j9z'), bee({ role: 'worker' })] })),
      recordOf(finished({ id: 'b', agents: [custom('bk3j9a')] })),
      recordOf(finished({ id: 'c', agents: [custom('bk3j9z'), bee({ role: 'scout' })] })),
    ].flatMap((record) => (record === null ? [] : [record]));

    const stats = statsOf(records);

    expect(stats.map((row) => row.role)).toEqual(['queen', 'worker', 'scout', 'bk3j9a', 'bk3j9z']);
    const last = stats.find((row) => row.role === 'bk3j9z');
    expect(last).toMatchObject({ tasks: 2, name: 'A bee of your own' });
    expect(stats.find((row) => row.role === 'bk3j9a')?.tasks).toBe(1);
  });
});

describe('what many small costs come to', () => {
  it('is what the meter counts of the same attempts, to a picodollar: Settings > AI and this page do not drift apart', () => {
    // A request of 1,001 tokens in and 23 out at ten and forty cents a million costs a little above a ten-thousandth of a dollar.
    const attempt = usage(1, 1_001, 23, (1_001 * 0.1 + 23 * 0.4) / 1_000_000);
    let ours = emptyUsage();
    let meter = meterEmpty();
    for (let at = 0; at < 200; at += 1) {
      ours = addUsage(ours, attempt);
      meter = meterAdd(meter, attempt);
    }
    expect(ours.costUsd).toBe(meter.costUsd);
    expect(ours.costUsd).toBeCloseTo(0.02186, 10);
    expect(ours.requests).toBe(meter.requests);
  });

  it('keeps the cost of a record to a picodollar as well, and not to the millionth', () => {
    const record = recordOf(finished({ usage: usage(1, 1_001, 23, 0.0001093) }));
    expect(record?.queen.usage?.costUsd).toBe(0.0001093);
  });
});

describe('the newest records', () => {
  it('keeps the newest, once each, and no more than the bound', () => {
    const make = (id: string, endedAt: number): TaskHistoryRecord => ({
      id,
      startedAt: 0,
      endedAt,
      state: 'succeeded',
      steps: 0,
      stepStates: {},
      queen: { steps: 0 },
      agents: [],
    });
    const kept = keepNewest([make('a', 10), make('b', 30), make('a', 10), make('c', 20)], 2);
    expect(kept.map((one) => one.id)).toEqual(['b', 'c']);
    // Of a repeated id it is the newest that stays, whichever comes first.
    expect(keepNewest([make('a', 50), make('a', 10)], 5).map((one) => one.endedAt)).toEqual([50]);
    expect(keepNewest([make('a', 10), make('a', 50)], 5).map((one) => one.endedAt)).toEqual([50]);
  });
});
