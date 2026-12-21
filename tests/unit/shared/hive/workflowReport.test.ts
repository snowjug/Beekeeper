import { describe, expect, it } from 'vitest';
import {
  RUN_ENDINGS,
  STEP_RESULTS,
  type RunEnding,
  type RunRecord,
  type StepResult,
} from '@shared/hive/workflowHistory';
import { reportOf, WORKFLOW_REPORT_ABOUT, type Report } from '@shared/hive/workflowReport';
import { property, type Random } from '../../support/property';

type StepSpec = [stepId: string, result: StepResult, durationMs: number];

let made = 0;

/** A record of a run; the runs of a history are given newest first. */
function run(
  workflowId: string,
  ending: RunEnding,
  steps: StepSpec[],
  durationMs = 100,
): RunRecord {
  made += 1;
  return {
    id: `run-${String(made).padStart(6, '0')}`,
    workflowId,
    digest: 'a'.repeat(64),
    startedAt: 1_700_000_000_000 + made,
    durationMs,
    ending,
    steps: steps.map(([stepId, result, step]) => ({ stepId, result, durationMs: step })),
  };
}

/** The counts of a closed list of words, every word there, as the report has them. */
function counted<Word extends string>(
  words: readonly Word[],
  some: Partial<Record<Word, number>>,
): Record<Word, number> {
  return Object.fromEntries(words.map((word) => [word, some[word] ?? 0])) as Record<Word, number>;
}

const endings = (some: Partial<Record<RunEnding, number>>): Record<RunEnding, number> =>
  counted(RUN_ENDINGS, some);
const results = (some: Partial<Record<StepResult, number>>): Record<StepResult, number> =>
  counted(STEP_RESULTS, some);
const NONE = { count: 0, medianMs: 0, p95Ms: 0, longestMs: 0 };

const ALPHA = 'wf-alpha-01';
const BETA = 'wf-beta-002';

/** Five runs of two workflows, the newest first, with steps that were reached, refused and not reached. */
function history(): RunRecord[] {
  return [
    run(ALPHA, 'done', [
      ['s1', 'done', 100],
      ['s2', 'done', 40],
      ['s3', 'done', 300],
    ]),
    run(BETA, 'too-long', [
      ['x1', 'done', 1000],
      ['x2', 'not-reached', 0],
    ]),
    run(ALPHA, 'failed', [
      ['s1', 'done', 120],
      ['s2', 'failed', 60],
      ['s3', 'not-reached', 0],
    ]),
    run(ALPHA, 'declined', [
      ['s1', 'done', 80],
      ['s2', 'declined', 5000],
      ['s3', 'not-reached', 0],
    ]),
    run(BETA, 'not-allowed', [
      ['x1', 'not-reached', 0],
      ['x2', 'not-reached', 0],
    ]),
  ];
}

describe('reportOf', () => {
  it('is empty for an empty history, and says what it is', () => {
    expect(reportOf([])).toEqual({ about: WORKFLOW_REPORT_ABOUT, runs: 0, workflows: [] });
  });

  it('says that it is a report of failures and durations, and that it never rewrites a workflow', () => {
    expect(WORKFLOW_REPORT_ABOUT).toContain('report of failures and durations');
    expect(WORKFLOW_REPORT_ABOUT).toContain('never rewrites a workflow');
    expect(reportOf(history()).about).toBe(WORKFLOW_REPORT_ABOUT);
  });

  it('counts, for each workflow, its runs by how they ended, and for each of its steps the results and the durations of the runs that reached it', () => {
    const expected: Report = {
      about: WORKFLOW_REPORT_ABOUT,
      runs: 5,
      workflows: [
        {
          workflowId: ALPHA,
          runs: 3,
          endings: endings({ done: 1, failed: 1, declined: 1 }),
          steps: [
            {
              stepId: 's1',
              runs: 3,
              results: results({ done: 3 }),
              durations: { count: 3, medianMs: 100, p95Ms: 120, longestMs: 120 },
            },
            {
              stepId: 's2',
              runs: 3,
              results: results({ done: 1, failed: 1, declined: 1 }),
              durations: { count: 3, medianMs: 60, p95Ms: 5000, longestMs: 5000 },
            },
            {
              stepId: 's3',
              runs: 3,
              results: results({ done: 1, 'not-reached': 2 }),
              durations: { count: 1, medianMs: 300, p95Ms: 300, longestMs: 300 },
            },
          ],
        },
        {
          workflowId: BETA,
          runs: 2,
          endings: endings({ 'too-long': 1, 'not-allowed': 1 }),
          steps: [
            {
              stepId: 'x1',
              runs: 2,
              results: results({ done: 1, 'not-reached': 1 }),
              durations: { count: 1, medianMs: 1000, p95Ms: 1000, longestMs: 1000 },
            },
            {
              stepId: 'x2',
              runs: 2,
              results: results({ 'not-reached': 2 }),
              durations: NONE,
            },
          ],
        },
      ],
    };
    expect(reportOf(history())).toEqual(expected);
  });

  it('counts a step that was reached and took no time among the durations, and one that was not reached among none', () => {
    const report = reportOf([
      run(ALPHA, 'done', [['s1', 'done', 0]]),
      run(ALPHA, 'stopped', [['s1', 'not-reached', 0]]),
      run(ALPHA, 'stopped', [['s1', 'stopped', 0]]),
    ]);
    expect(report.workflows[0]?.steps[0]).toEqual({
      stepId: 's1',
      runs: 3,
      results: results({ done: 1, stopped: 1, 'not-reached': 1 }),
      durations: { count: 2, medianMs: 0, p95Ms: 0, longestMs: 0 },
    });
  });

  it.each<[string, number[], number, number, number]>([
    ['one value', [7], 7, 7, 7],
    ['two values', [9, 1], 1, 9, 9],
    ['three values', [30, 10, 20], 20, 30, 30],
    ['four values: the lower of the two in the middle', [40, 10, 30, 20], 20, 40, 40],
    ['five values', [50, 10, 40, 20, 30], 30, 50, 50],
    ['twenty values: the 19th is the 95th percentile', range(20), 10, 19, 20],
    ['twenty-one values: the 20th', range(21), 11, 20, 21],
    ['a hundred values', range(100), 50, 95, 100],
    ['a hundred and one values', range(101), 51, 96, 101],
    ['values that repeat', [5, 5, 5, 5, 9], 5, 9, 9],
    ['values that are all the same', [3, 3, 3], 3, 3, 3],
  ])(
    'takes the median, the 95th percentile and the longest of %s as the nearest rank',
    (_name, values, median, p95, longest) => {
      const report = reportOf(values.map((ms) => run(ALPHA, 'done', [['s1', 'done', ms]])));
      expect(report.workflows[0]?.steps[0]?.durations).toEqual({
        count: values.length,
        medianMs: median,
        p95Ms: p95,
        longestMs: longest,
      });
    },
  );

  it('puts the workflows in the order of their ids (by code unit, not by the language of the machine) and the steps in the order that the workflow has them, the ones that tie by id', () => {
    const ids = ['wf-b0000001', 'wf-B0000002', 'wf-a0000003', 'wf-_0000004', 'wf-00000005'];
    const sorted = ['wf-00000005', 'wf-B0000002', 'wf-_0000004', 'wf-a0000003', 'wf-b0000001'];
    const steps = (): StepSpec[] => [
      ['zeta', 'done', 1],
      ['alpha', 'done', 1],
      ['mid_9', 'done', 1],
    ];
    const report = reportOf(ids.map((id) => run(id, 'done', steps())));
    expect(report.workflows.map((one) => one.workflowId)).toEqual(sorted);
    for (const one of report.workflows) {
      expect(one.steps.map((step) => step.stepId)).toEqual(['zeta', 'alpha', 'mid_9']);
    }
    // A step that an older run has in another place stands where it first stands, and two that stand in the same place are in the order of their ids.
    const odd = reportOf([
      run(ALPHA, 'done', [
        ['b', 'done', 1],
        ['a', 'done', 1],
      ]),
      run(ALPHA, 'done', [
        ['a', 'done', 1],
        ['b', 'done', 1],
      ]),
      run(ALPHA, 'done', [
        ['c', 'done', 1],
        ['a', 'done', 1],
        ['b', 'done', 1],
      ]),
    ]);
    expect(odd.workflows[0]?.steps.map((step) => step.stepId)).toEqual(['a', 'b', 'c']);
    // A step says in how many runs it stands, and not how many runs the workflow has.
    expect(odd.workflows[0]?.runs).toBe(3);
    expect(odd.workflows[0]?.steps.map((step) => step.runs)).toEqual([3, 3, 1]);
  });

  it('keeps an id that names a property of an object as the id that it is, and changes nothing that every object has', () => {
    const report = reportOf([
      run('__proto__', 'done', [['constructor', 'done', 5]]),
      run('constructor', 'failed', [['constructor', 'failed', 7]]),
      run('__proto__', 'refused', [['constructor', 'refused', 9]]),
    ]);
    expect(report.workflows.map((one) => one.workflowId)).toEqual(['__proto__', 'constructor']);
    expect(report.workflows[0]).toMatchObject({
      runs: 2,
      endings: endings({ done: 1, refused: 1 }),
    });
    expect(report.workflows[0]?.steps).toEqual([
      {
        stepId: 'constructor',
        runs: 2,
        results: results({ done: 1, refused: 1 }),
        durations: { count: 2, medianMs: 5, p95Ms: 9, longestMs: 9 },
      },
    ]);
    expect(report.workflows[1]?.runs).toBe(1);
    expect(Object.keys({})).toEqual([]);
    expect(Object.hasOwn(Object.prototype, 'done')).toBe(false);
  });

  it('reads a history that is frozen and changes nothing in it, and is not changed by what is done to the report', () => {
    const runs = history();
    for (const one of runs) {
      for (const step of one.steps) Object.freeze(step);
      Object.freeze(one.steps);
      Object.freeze(one);
    }
    Object.freeze(runs);
    const before = JSON.stringify(runs);
    const report = reportOf(runs);
    expect(JSON.stringify(runs)).toBe(before);
    const other = reportOf(runs);
    expect(other).toEqual(report);
    expect(other).not.toBe(report);
    expect(other.workflows).not.toBe(report.workflows);
  });
});

function range(count: number): number[] {
  return Array.from({ length: count }, (_unused, at) => at + 1);
}

// --- Properties ------------------------------------------------------------------------------------------------------------------------------------------------------

const POOL = ['wf-pool-0001', 'wf-pool-0002', 'constructor', '__proto__', 'wf-pool-0005'];
const STEP_POOL = ['open', 'type_1', 'constructor', 'save-it', 'x', 'm', 'z9'];

/** The steps of a workflow are always the same ones, in the same order; a run reaches some of them. */
function stepsOfWorkflow(workflow: string): string[] {
  const at = POOL.indexOf(workflow);
  return STEP_POOL.slice(at % 3, (at % 3) + 2 + (at % 4));
}

function randomHistory(random: Random): RunRecord[] {
  return random.list(0, 40, () => {
    const workflow = random.pick(POOL);
    const specs = stepsOfWorkflow(workflow).map((stepId): StepSpec => {
      const result = random.pick(STEP_RESULTS);
      return [stepId, result, result === 'not-reached' ? 0 : random.int(0, 5000)];
    });
    return run(workflow, random.pick(RUN_ENDINGS), specs, random.int(0, 100_000));
  });
}

function shuffled<T>(random: Random, items: readonly T[]): T[] {
  const copy = [...items];
  for (let at = copy.length - 1; at > 0; at -= 1) {
    const other = random.int(0, at);
    const held = copy[at] as T;
    copy[at] = copy[other] as T;
    copy[other] = held;
  }
  return copy;
}

const KEYS = new Set([
  'about',
  'runs',
  'workflows',
  'workflowId',
  'endings',
  'steps',
  'stepId',
  'results',
  'durations',
  'count',
  'medianMs',
  'p95Ms',
  'longestMs',
  ...RUN_ENDINGS,
  ...STEP_RESULTS,
]);

/** Every key is of the fixed list, every number whole and not negative, and every string the text of the report or an id that the history has. */
function numbersAndIds(value: unknown, key: string, runs: readonly RunRecord[]): void {
  if (typeof value === 'number') {
    expect(Number.isSafeInteger(value) && value >= 0, `${key}: ${value}`).toBe(true);
  } else if (typeof value === 'string') {
    if (key === 'about') expect(value).toBe(WORKFLOW_REPORT_ABOUT);
    else if (key === 'workflowId') expect(runs.some((one) => one.workflowId === value)).toBe(true);
    else if (key === 'stepId') {
      expect(runs.some((one) => one.steps.some((step) => step.stepId === value))).toBe(true);
    } else throw new Error(`a text under ${key}`);
  } else if (Array.isArray(value)) {
    for (const item of value as unknown[]) numbersAndIds(item, key, runs);
  } else if (typeof value === 'object' && value !== null) {
    for (const [name, inner] of Object.entries(value)) {
      expect(KEYS.has(name), `a key ${name}`).toBe(true);
      numbersAndIds(inner, name, runs);
    }
  } else {
    throw new Error(`a ${typeof value} under ${key}`);
  }
}

/** The smallest value that at least `percent` of the values are not above (the nearest rank, from its definition). */
function smallestCovering(values: readonly number[], percent: number): number {
  const candidates = [...values].sort((a, b) => a - b);
  for (const candidate of candidates) {
    if (values.filter((value) => value <= candidate).length * 100 >= percent * values.length) {
      return candidate;
    }
  }
  throw new Error('no value');
}

describe('reportOf: properties', () => {
  property('counts add up, whatever the history', (random) => {
    const runs = randomHistory(random);
    const report = reportOf(runs);
    expect(report.runs).toBe(runs.length);
    expect(report.workflows.reduce((all, one) => all + one.runs, 0)).toBe(runs.length);
    expect(new Set(report.workflows.map((one) => one.workflowId)).size).toBe(
      report.workflows.length,
    );
    for (const one of report.workflows) {
      const own = runs.filter((record) => record.workflowId === one.workflowId);
      expect(one.runs).toBe(own.length);
      expect(Object.keys(one.endings)).toEqual([...RUN_ENDINGS]);
      expect(Object.values(one.endings).reduce((all, count) => all + count, 0)).toBe(own.length);
      for (const ending of RUN_ENDINGS) {
        expect(one.endings[ending]).toBe(own.filter((record) => record.ending === ending).length);
      }
      expect(new Set(one.steps.map((step) => step.stepId)).size).toBe(one.steps.length);
      for (const step of one.steps) {
        const seen = own.flatMap((record) =>
          record.steps.filter((entry) => entry.stepId === step.stepId),
        );
        expect(step.runs).toBe(seen.length);
        expect(Object.keys(step.results)).toEqual([...STEP_RESULTS]);
        expect(Object.values(step.results).reduce((all, count) => all + count, 0)).toBe(
          seen.length,
        );
        for (const result of STEP_RESULTS) {
          expect(step.results[result]).toBe(seen.filter((entry) => entry.result === result).length);
        }
        const reached = seen.filter((entry) => entry.result !== 'not-reached');
        expect(step.durations.count).toBe(reached.length);
        expect(step.durations.count).toBe(step.runs - step.results['not-reached']);
        const times = reached.map((entry) => entry.durationMs);
        if (times.length === 0) {
          expect(step.durations).toEqual(NONE);
        } else {
          expect(step.durations.medianMs).toBe(smallestCovering(times, 50));
          expect(step.durations.p95Ms).toBe(smallestCovering(times, 95));
          expect(step.durations.longestMs).toBe(Math.max(...times));
          expect(step.durations.medianMs).toBeLessThanOrEqual(step.durations.p95Ms);
          expect(step.durations.p95Ms).toBeLessThanOrEqual(step.durations.longestMs);
        }
      }
    }
  });

  property('is the same report in whatever order the runs are given', (random) => {
    const runs = randomHistory(random);
    const report = reportOf(runs);
    expect(reportOf(shuffled(random, runs))).toEqual(report);
    expect(reportOf([...runs].reverse())).toEqual(report);
    expect(reportOf(runs)).toEqual(report);
    const ids = report.workflows.map((one) => one.workflowId);
    expect(ids).toEqual([...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  });

  property(
    'is made of numbers and ids only: nothing in it but the words that the history had',
    (random) => {
      const runs = randomHistory(random);
      numbersAndIds(reportOf(runs), 'report', runs);
    },
  );

  property(
    'does not count a run twice or leave one out: the report of two histories of different workflows is the two reports in one',
    (random) => {
      const runs = randomHistory(random);
      const first = runs.filter((record) => POOL.indexOf(record.workflowId) % 2 === 0);
      const second = runs.filter((record) => POOL.indexOf(record.workflowId) % 2 === 1);
      const together = reportOf(runs);
      const parts = [...reportOf(first).workflows, ...reportOf(second).workflows].sort((a, b) =>
        a.workflowId < b.workflowId ? -1 : 1,
      );
      expect(together.workflows).toEqual(parts);
    },
  );
});
