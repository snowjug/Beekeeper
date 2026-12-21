import { describe, expect, it } from 'vitest';
import type { Expectation } from '@shared/hive/doctor/fixes';
import {
  COMPLETIONS,
  describeVerify,
  judge,
  OUTCOMES,
  type Completion,
  type Observed,
} from '@shared/hive/doctor/verify';
import { THRESHOLDS } from '@shared/hive/doctor/thresholds';
import { property } from '../../../support/property';

/** Memory was 93% and a program that holds a quarter of it was to be closed: 26 points are expected to come back, and 3 are noise. */
const MEMORY: Expectation = {
  settleMs: THRESHOLDS.settleMs,
  symptom: { metric: 'memory-used-percent', before: 93, expected: 26, noise: 3 },
};

const seen = (after: number | null, completion: Completion = 'confirmed'): Observed => ({
  completion,
  after,
  guardAfter: null,
});

describe('judging a fix', () => {
  it.each([
    [61, 'improved'],
    [80, 'improved'],
    [80.1, 'unchanged'],
    [90, 'unchanged'],
    [93, 'unchanged'],
    [95.9, 'unchanged'],
    [96, 'worse'],
    [99, 'worse'],
  ])('says that memory that was at 93% and is at %d% is %s', (after, outcome) => {
    expect(judge(MEMORY, seen(after)).outcome).toBe(outcome);
  });

  it('asks only for the size of the noise when the fix is expected to change little', () => {
    const small: Expectation = {
      ...MEMORY,
      symptom: { metric: 'memory-used-percent', before: 93, expected: 2, noise: 3 },
    };
    expect(judge(small, seen(90)).outcome).toBe('improved');
    expect(judge(small, seen(90.5)).outcome).toBe('unchanged');
  });

  it('does not credit a fix with a figure that fell when the change did not happen', () => {
    for (const completion of ['not-confirmed', 'already', 'unknown'] as const) {
      const result = judge(MEMORY, seen(40, completion));
      expect(result.outcome, completion).toBe('inconclusive');
      expect(result.completion).toBe(completion);
    }
  });

  it('cannot say when a figure is missing, before or after, or when nothing is measured for the fix', () => {
    expect(judge(MEMORY, seen(null)).outcome).toBe('inconclusive');
    const unknownBefore: Expectation = {
      ...MEMORY,
      symptom: { metric: 'memory-used-percent', before: null, expected: 26, noise: 3 },
    };
    expect(judge(unknownBefore, seen(50)).outcome).toBe('inconclusive');
    const nothing: Expectation = { settleMs: 0, symptom: null };
    expect(judge(nothing, seen(50))).toMatchObject({
      outcome: 'inconclusive',
      metric: null,
      before: null,
      after: 50,
    });
  });

  it('says that it helped but cost something when what must not get worse did', () => {
    const guarded: Expectation = {
      ...MEMORY,
      symptom: {
        metric: 'memory-used-percent',
        before: 93,
        expected: 26,
        noise: 3,
        guard: { metric: 'cpu-percent', before: 20, maxWorsen: 25 },
      },
    };
    expect(judge(guarded, { completion: 'confirmed', after: 60, guardAfter: 46 })).toMatchObject({
      outcome: 'mixed',
      guard: { metric: 'cpu-percent', before: 20, after: 46, worse: true },
    });
    expect(judge(guarded, { completion: 'confirmed', after: 60, guardAfter: 45 }).outcome).toBe(
      'improved',
    );
    // A guard that could not be measured is not taken for one that got worse.
    expect(judge(guarded, { completion: 'confirmed', after: 60, guardAfter: null })).toMatchObject({
      outcome: 'improved',
      guard: { after: null, worse: false },
    });
    // A guard that got worse does not make a fix that did nothing into one that did.
    expect(judge(guarded, { completion: 'confirmed', after: 93, guardAfter: 80 }).outcome).toBe(
      'unchanged',
    );
  });

  property('never says more than the figures and the change allow', (random) => {
    const expected = random.int(1, 60);
    const noise = random.int(1, 12);
    const before = random.chance(0.1) ? null : random.int(0, 100);
    const plan: Expectation = {
      settleMs: 0,
      symptom: { metric: 'memory-used-percent', before, expected, noise },
    };
    const completion = random.pick(COMPLETIONS);
    const after = random.chance(0.1) ? null : random.int(0, 100);
    const result = judge(plan, seen(after, completion));
    expect(OUTCOMES).toContain(result.outcome);
    if (completion !== 'confirmed' || before === null || after === null) {
      expect(result.outcome).toBe('inconclusive');
      return;
    }
    if (result.outcome === 'improved') {
      expect(before - after).toBeGreaterThanOrEqual(
        Math.max(noise, THRESHOLDS.workedShare * expected),
      );
    }
    if (result.outcome === 'worse') expect(after - before).toBeGreaterThanOrEqual(noise);
    // Lower is never judged worse than higher, the rest being the same.
    const lower = judge(plan, seen(Math.max(0, after - 5)));
    const rank = { worse: 0, unchanged: 1, improved: 2 } as const;
    expect(rank[lower.outcome as keyof typeof rank]).toBeGreaterThanOrEqual(
      rank[result.outcome as keyof typeof rank],
    );
  });
});

describe('what is told of a result', () => {
  const guarded: Expectation = {
    ...MEMORY,
    symptom: {
      metric: 'memory-used-percent',
      before: 93,
      expected: 26,
      noise: 3,
      guard: { metric: 'cpu-percent', before: 20, maxWorsen: 25 },
    },
  };

  it('gives the figures that were measured, in the words of the outcome', () => {
    expect(describeVerify(judge(MEMORY, seen(61)))).toBe('Memory in use went from 93% to 61%.');
    expect(describeVerify(judge(MEMORY, seen(92)))).toBe(
      'Memory in use is about the same: 93% before, 92% now.',
    );
    expect(describeVerify(judge(MEMORY, seen(97)))).toBe(
      'Memory in use is higher now: 93% before, 97% now.',
    );
    expect(
      describeVerify(judge(guarded, { completion: 'confirmed', after: 60, guardAfter: 50 })),
    ).toBe(
      'Memory in use went from 93% to 60%. But processor busy is higher: 20% before, 50% now.',
    );
  });

  it('says why nothing can be said, in the words of what is missing', () => {
    expect(describeVerify(judge(MEMORY, seen(60, 'not-confirmed')))).toBe(
      'It did not end, so there is nothing to compare.',
    );
    expect(describeVerify(judge(MEMORY, seen(60, 'unknown')))).toMatch(
      /could not tell whether it was done/,
    );
    expect(describeVerify(judge(MEMORY, seen(60, 'already')))).toMatch(
      /already ended before I tried/,
    );
    expect(describeVerify(judge(MEMORY, seen(null)))).toBe(
      'I could not measure memory in use again, so I cannot say whether it helped.',
    );
    expect(describeVerify(judge({ settleMs: 0, symptom: null }, seen(60)))).toMatch(
      /nothing to measure/,
    );
  });

  property(
    'is one plain sentence or two, with no figure that is not a number, whatever the result',
    (random) => {
      const plan: Expectation = {
        settleMs: 0,
        symptom: {
          metric: random.pick(['memory-used-percent', 'cpu-percent'] as const),
          before: random.chance(0.2) ? null : random.int(0, 100),
          expected: random.int(1, 60),
          noise: random.int(1, 12),
          guard: {
            metric: 'cpu-percent',
            before: random.chance(0.2) ? null : random.int(0, 100),
            maxWorsen: random.int(1, 30),
          },
        },
      };
      const words = describeVerify(
        judge(plan, {
          completion: random.pick(COMPLETIONS),
          after: random.chance(0.2) ? null : random.int(0, 100),
          guardAfter: random.chance(0.2) ? null : random.int(0, 100),
        }),
      );
      expect(words).not.toMatch(/NaN|undefined|null|\[object/);
      expect(words).not.toMatch(/[\p{Cc}\p{Cf}]/u);
      expect(words.endsWith('.')).toBe(true);
    },
  );
});
