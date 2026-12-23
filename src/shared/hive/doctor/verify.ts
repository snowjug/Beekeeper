/**
 * Whether a fix worked: two questions, and never one. Did the approved change happen (the program is gone)? And did what the user complained of move (the memory
 * in use went down, by about what the fix was expected to free)? A change that happened and that left the figures where they were is told as that, and a figure
 * that fell while the change did not happen is not credited to it. What is said is what was observed after the fix: it is no proof that the fix was the cause.
 */
import { formatPercent } from './text';
import { THRESHOLDS } from './thresholds';
import type { Expectation, ProposalView } from './fixes';
import { METRIC_LABELS, type MetricKey } from './readings';

/**
 * Did the change happen: confirmed (it is as the fix meant it), already (it was so before the fix began, so the fix cannot be credited), not-confirmed (it is not
 * so), unknown (it could not be looked at).
 */
export const COMPLETIONS = ['confirmed', 'already', 'not-confirmed', 'unknown'] as const;
export type Completion = (typeof COMPLETIONS)[number];

/** What the figures did: moved the way that the fix meant, by enough (improved); stayed (unchanged); moved the other way (worse); improved and something else got worse (mixed); cannot be said (inconclusive). */
export const OUTCOMES = ['improved', 'unchanged', 'worse', 'mixed', 'inconclusive'] as const;
export type Outcome = (typeof OUTCOMES)[number];

/** What was measured after the fix. */
export interface Observed {
  completion: Completion;
  /** The metric of the plan, measured again; null when it could not be. */
  after: number | null;
  /** The guard of the plan, measured again; null when it could not be, or when there is none. */
  guardAfter: number | null;
}

export interface VerifyResult {
  completion: Completion;
  outcome: Outcome;
  metric: MetricKey | null;
  before: number | null;
  after: number | null;
  guard: { metric: MetricKey; before: number | null; after: number | null; worse: boolean } | null;
}

/** What came of a fix that was taken up: whether the change happened, what the figures did, and what may follow. */
export interface AppliedFix {
  proposal: ProposalView;
  completion: Completion;
  /** Null when there is nothing to compare: the change did not happen, or its end is not known. */
  verify: VerifyResult | null;
  /** The work was cut off, or its end could not be read: it may be done in part. */
  partly: boolean;
  /** Some of the processes of the program ended and some are still running: the change was made in part, which is known, and is no change that did not happen. */
  someEnded?: true;
  /** The program has more processes than one fix takes up: those that were asked closed, and more may still be running. */
  uncovered?: true;
  /** An offer that follows from what happened (forcing a program that did not close), as a new offer of the same scope. */
  followUp: ProposalView | null;
}

export function judge(plan: Expectation, observed: Observed): VerifyResult {
  const { symptom } = plan;
  const guard =
    symptom?.guard === undefined
      ? null
      : {
          metric: symptom.guard.metric,
          before: symptom.guard.before,
          after: observed.guardAfter,
          worse:
            symptom.guard.before !== null &&
            observed.guardAfter !== null &&
            observed.guardAfter - symptom.guard.before > symptom.guard.maxWorsen,
        };
  const base = {
    completion: observed.completion,
    metric: symptom?.metric ?? null,
    before: symptom?.before ?? null,
    after: observed.after,
    guard,
  };
  if (observed.completion !== 'confirmed' || symptom === null) {
    return { ...base, outcome: 'inconclusive' };
  }
  if (symptom.before === null || observed.after === null) {
    return { ...base, outcome: 'inconclusive' };
  }
  const improvement = symptom.before - observed.after;
  const needed = Math.max(symptom.noise, THRESHOLDS.workedShare * symptom.expected);
  if (improvement >= needed) {
    return { ...base, outcome: guard?.worse === true ? 'mixed' : 'improved' };
  }
  return { ...base, outcome: improvement <= -symptom.noise ? 'worse' : 'unchanged' };
}

const asPercent = (value: number | null): string =>
  value === null ? 'not known' : formatPercent(value);

/** What a person is told of the result, in plain words and the numbers that were measured. */
export function describeVerify(result: VerifyResult): string {
  const label = result.metric === null ? '' : METRIC_LABELS[result.metric];
  const lower = label === '' ? '' : `${label.charAt(0).toLowerCase()}${label.slice(1)}`;
  const figures = `${asPercent(result.before)} before, ${asPercent(result.after)} now`;
  switch (result.outcome) {
    case 'improved':
      return `${label} went from ${asPercent(result.before)} to ${asPercent(result.after)}.`;
    case 'unchanged':
      return `${label} is about the same: ${figures}.`;
    case 'worse':
      return `${label} is higher now: ${figures}.`;
    case 'mixed': {
      const guard = result.guard;
      const price =
        guard === null
          ? ''
          : ` But ${METRIC_LABELS[guard.metric].toLowerCase()} is higher: ${asPercent(guard.before)} before, ${asPercent(guard.after)} now.`;
      return `${label} went from ${asPercent(result.before)} to ${asPercent(result.after)}.${price}`;
    }
    case 'inconclusive':
      switch (result.completion) {
        case 'not-confirmed':
          return 'It did not end, so there is nothing to compare.';
        case 'unknown':
          return 'I could not tell whether it was done, so I cannot say whether it helped.';
        case 'already':
          return 'It had already ended before I tried, so I cannot say that closing it helped.';
        case 'confirmed':
          return lower === ''
            ? 'There is nothing to measure for this, so I cannot say whether it helped.'
            : `I could not measure ${lower} again, so I cannot say whether it helped.`;
      }
  }
}
