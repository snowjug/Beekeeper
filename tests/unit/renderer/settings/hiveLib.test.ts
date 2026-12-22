import { describe, expect, it } from 'vitest';
import type { LiveAgent, LiveStep, LiveTask, PublicLiveTask } from '@shared/hive/activity';
import {
  agentCells,
  costText,
  durationText,
  offsetText,
  pickTask,
  roleName,
  stepsOf,
  tokensText,
  usageText,
} from '@renderer/settings/lib/hive';

// AG-15, UX-11: the words and the choices of the page of the Hive, as pure functions.

describe('what a role is called in the figures of the history', () => {
  const mine = [
    { id: 'bk3j9x', name: 'Standup' },
    { id: 'bk3j9y', name: 'Umbrella' },
  ];

  it('is the fixed words of the Queen and of each built-in bee, whatever bees the user made', () => {
    expect(roleName({ role: 'queen', name: 'Queen' }, mine)).toBe('Queen');
    expect(roleName({ role: 'scout', name: 'Scout Bee' }, mine)).toBe('Scout Bee');
    expect(roleName({ role: 'worker', name: 'Worker Bee' }, [])).toBe('Worker Bee');
  });

  it('is the name that the user gave to a bee that is still theirs, said as the cards say it, and not a name that a bee of theirs was given once', () => {
    expect(roleName({ role: 'bk3j9x', name: 'A bee of your own' }, mine)).toBe(
      'Standup (custom bee)',
    );
    expect(roleName({ role: 'bk3j9y', name: 'A bee of your own' }, mine)).toBe(
      'Umbrella (custom bee)',
    );
  });

  it('says that a bee was removed when its id is no longer among the bees of the user, and puts no name of another in its place', () => {
    expect(roleName({ role: 'bk3j9z', name: 'A bee of your own' }, mine)).toBe(
      'A bee that was removed',
    );
    expect(roleName({ role: 'bk3j9x', name: 'A bee of your own' }, [])).toBe(
      'A bee that was removed',
    );
  });
});

const usage = (extra: Partial<NonNullable<LiveAgent['usage']>> = {}) => ({
  requests: 2,
  inputTokens: 1_000,
  outputTokens: 234,
  costUsd: 0.0042,
  unpricedRequests: 0,
  ...extra,
});

const step = (id: string, extra: Partial<LiveStep> = {}): LiveStep => ({
  id,
  tool: 'x',
  summary: `Step ${id}`,
  state: 'done',
  at: 1_000,
  ...extra,
});

const bee = (id: string, role: LiveAgent['role'], extra: Partial<LiveAgent> = {}): LiveAgent => ({
  id,
  role,
  name: role === 'scout' ? 'Scout Bee' : 'Worker Bee',
  state: 'done',
  startedAt: 1_000,
  endedAt: 4_000,
  steps: 1,
  ...extra,
});

function task(id: string, extra: Partial<PublicLiveTask> = {}): PublicLiveTask {
  return {
    private: false,
    id,
    instruction: `Task ${id}`,
    state: 'running',
    startedAt: 1_000,
    stepCount: 0,
    steps: [],
    agents: [],
    ...extra,
  };
}

describe('how long something took', () => {
  it.each([
    [0, 'under 1 s'],
    [999, 'under 1 s'],
    [1_000, '1 s'],
    [59_400, '59 s'],
    [59_600, '1 min'],
    [61_000, '1 min 1 s'],
    [125_000, '2 min 5 s'],
    [3_600_000, '1 h'],
    [3_725_000, '1 h 2 min'],
    [-5, 'under 1 s'],
  ])('%d ms is %s', (ms, text) => {
    expect(durationText(ms)).toBe(text);
  });

  it('is a dash for what is not known', () => {
    expect(durationText(null)).toBe('—');
    expect(durationText(Number.NaN)).toBe('—');
    expect(durationText(Number.POSITIVE_INFINITY)).toBe('—');
  });

  it('says when a step came, from the start of the task, as the card in the bar does', () => {
    expect(offsetText(1_000, 5_000)).toBe('+4s');
    expect(offsetText(1_000, 66_000)).toBe('+1m 05s');
    expect(offsetText(5_000, 1_000)).toBe('+0s');
  });
});

describe('what the models were asked, in words', () => {
  it('says that none was asked when none was', () => {
    expect(usageText(undefined)).toBe('No model was asked');
    expect(usageText(usage({ requests: 0 }))).toBe('No model was asked');
  });

  it('counts the requests and the tokens, and says what they cost as an estimate', () => {
    expect(usageText(usage())).toBe('2 requests, 1,234 tokens, about $0.0042');
    expect(usageText(usage({ requests: 1, costUsd: 0 }))).toBe('1 request, 1,234 tokens, $0.00');
  });

  it('says what could not be priced, and that there is no estimate when nothing could', () => {
    expect(usageText(usage({ unpricedRequests: 1 }))).toBe(
      '2 requests, 1,234 tokens, about $0.0042, not counting 1 request with no price',
    );
    expect(usageText(usage({ unpricedRequests: 2, costUsd: 0 }))).toBe(
      '2 requests, 1,234 tokens, no price entered, so no estimate',
    );
  });

  it('has the figures for a table: the tokens and the cost, and a dash for a model that was not asked', () => {
    expect(tokensText(usage())).toBe('1,234');
    expect(tokensText(undefined)).toBe('—');
    expect(tokensText(usage({ requests: 0 }))).toBe('—');
    expect(costText(usage())).toBe('about $0.0042');
    expect(costText(usage({ costUsd: 0 }))).toBe('$0.00');
    expect(costText(usage({ unpricedRequests: 1 }))).toBe(
      'about $0.0042, not counting 1 request with no price',
    );
    expect(costText(usage({ unpricedRequests: 2, costUsd: 0 }))).toBe('no price');
    expect(costText(undefined)).toBe('—');
  });
});

describe('the bees of a task, as the cells of the hive', () => {
  it('has the Queen first, with the steps that no bee took, and then each bee in the order that it was asked', () => {
    const live = task('t', {
      stepCount: 4,
      steps: [
        step('a'),
        step('b', { agent: 'scout-1' }),
        step('c', { agent: 'worker-1' }),
        step('d'),
      ],
      agents: [
        bee('scout-1', 'scout', { usage: usage() }),
        bee('worker-1', 'worker', { state: 'working', endedAt: undefined }),
      ],
      usage: usage({ requests: 3 }),
    });

    const cells = agentCells(live);

    expect(cells.map((cell) => [cell.id, cell.name, cell.steps])).toEqual([
      ['queen', 'Queen', 2],
      ['scout-1', 'Scout Bee', 1],
      ['worker-1', 'Worker Bee', 1],
    ]);
    expect(cells[0]?.usage?.requests).toBe(3);
    expect(cells[1]?.usage?.requests).toBe(2);
    expect(cells[1]?.ms).toBe(3_000);
    expect(cells[2]?.ms).toBeUndefined();
  });

  it('numbers the bees of one role when a task has more than one of them, and no other', () => {
    const live = task('t', {
      agents: [bee('scout-1', 'scout'), bee('scout-2', 'scout'), bee('worker-1', 'worker')],
    });
    expect(agentCells(live).map((cell) => cell.name)).toEqual([
      'Queen',
      'Scout Bee 1',
      'Scout Bee 2',
      'Worker Bee',
    ]);
  });

  it('is as the task stands for the Queen: working while it runs, paused while it is held, and how it ended after', () => {
    const states = [
      ['running', 'working'],
      ['paused', 'paused'],
      ['succeeded', 'done'],
      ['failed', 'failed'],
      ['cancelled', 'stopped'],
    ] as const;
    for (const [state, cell] of states) {
      expect(agentCells(task('t', { state }))[0]?.state, state).toBe(cell);
    }
  });

  it('counts the steps of the Queen as the steps that are not a bee’s, also when the newest steps are all that is held', () => {
    const live = task('t', {
      stepCount: 140,
      steps: [step('a'), step('b', { agent: 'scout-1' })],
      agents: [bee('scout-1', 'scout', { steps: 60 })],
    });
    // 140 steps were taken, 60 of them by the bee: the Queen took the rest, whether or not they are held.
    expect(agentCells(live)[0]?.steps).toBe(80);
  });

  it('is never less than none for the Queen', () => {
    const live = task('t', { stepCount: 1, agents: [bee('scout-1', 'scout', { steps: 5 })] });
    expect(agentCells(live)[0]?.steps).toBe(0);
  });
});

describe('the steps that are shown', () => {
  const live = task('t', {
    steps: [
      step('a'),
      step('b', { agent: 'scout-1' }),
      step('c'),
      step('d', { agent: 'worker-1' }),
    ],
  });

  it('are all of them when no agent is chosen', () => {
    expect(stepsOf(live, null).map((s) => s.id)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('are those of the Queen when she is chosen: the steps that no bee took', () => {
    expect(stepsOf(live, 'queen').map((s) => s.id)).toEqual(['a', 'c']);
  });

  it('are those of one bee when it is chosen, and none for a bee that is not there', () => {
    expect(stepsOf(live, 'scout-1').map((s) => s.id)).toEqual(['b']);
    expect(stepsOf(live, 'scout-9')).toEqual([]);
  });
});

describe('which task is shown', () => {
  const tasks: LiveTask[] = [
    task('done-1', { state: 'succeeded' }),
    task('run', { state: 'running' }),
    { private: true, id: 'private', state: 'running' },
    task('done-0', { state: 'failed' }),
  ];

  it('is the one that was chosen, when it is still there', () => {
    expect(pickTask(tasks, 'done-0')).toBe(3);
  });

  it('is the first that is under way when nothing was chosen, or the choice is gone', () => {
    expect(pickTask(tasks, null)).toBe(1);
    expect(pickTask(tasks, 'gone')).toBe(1);
  });

  it('counts a task that is held as under way', () => {
    expect(pickTask([task('a', { state: 'failed' }), task('b', { state: 'paused' })], null)).toBe(
      1,
    );
  });

  it('is the newest when none is under way, and none at all when there is no task', () => {
    expect(
      pickTask([task('a', { state: 'failed' }), task('b', { state: 'succeeded' })], null),
    ).toBe(0);
    expect(pickTask([], null)).toBe(-1);
    expect(pickTask([], 'a')).toBe(-1);
  });

  it('never takes a private task for the one that was chosen: it is told by its place, and not by an id that it does not have', () => {
    expect(pickTask(tasks, 'private')).toBe(1);
  });
});
