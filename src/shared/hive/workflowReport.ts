/**
 * The report that LE-16 asks for: what the runs that are kept say of the workflows, as counts and times, and nothing more. For each workflow (by its id) how many of its runs ended each way, and for
 * each step of it (by its id) how many times it went each way and how long it took. It is a report of failures and durations and never a rewrite of a workflow: nothing in it is fed back to a
 * planner, and what it is made of is numbers and the ids and words that the history has (no name, no text of a step, no error), so that it can be shown, and exported, as it is.
 *
 * The order is fixed, and it is the same for the same runs in whatever order they are given: the workflows by id, by code unit (and not by the language of the machine), and the steps in the
 * order that the workflow has them (the place at which a step first stands in any run), those that stand in the same place by id.
 *
 * Durations are those of the steps that were reached (every result but `not-reached`); a step that was not reached has none, and is counted in its results all the same. The median, the 95th
 * percentile and the longest are of the nearest rank: the smallest duration that at least half (95 in a hundred, all) of the durations are not above. They are whole milliseconds, from the
 * runs that are kept, which is what is given.
 */
import {
  RUN_ENDINGS,
  STEP_RESULTS,
  type RunEnding,
  type RunRecord,
  type StepResult,
} from './workflowHistory';

export const WORKFLOW_REPORT_ABOUT =
  'A report of failures and durations, counted from the runs that are kept. It never rewrites a workflow: nothing in it changes one.';

export interface StepDurations {
  /** How many steps were reached: the durations below are of these. */
  readonly count: number;
  readonly medianMs: number;
  readonly p95Ms: number;
  readonly longestMs: number;
}

export interface StepReport {
  readonly stepId: string;
  /** How many of the runs of the workflow have this step. */
  readonly runs: number;
  /** How many times the step went each way: every word of `STEP_RESULTS`, in the order of the list. */
  readonly results: Readonly<Record<StepResult, number>>;
  /** All zero when the step was never reached. */
  readonly durations: StepDurations;
}

export interface WorkflowReport {
  readonly workflowId: string;
  readonly runs: number;
  /** How many of the runs ended each way: every word of `RUN_ENDINGS`, in the order of the list. */
  readonly endings: Readonly<Record<RunEnding, number>>;
  readonly steps: readonly StepReport[];
}

export interface Report {
  readonly about: typeof WORKFLOW_REPORT_ABOUT;
  /** How many runs the report is of. */
  readonly runs: number;
  readonly workflows: readonly WorkflowReport[];
}

interface StepTally {
  position: number;
  runs: number;
  results: Record<StepResult, number>;
  times: number[];
}

interface WorkflowTally {
  runs: number;
  endings: Record<RunEnding, number>;
  steps: Map<string, StepTally>;
}

function zeros<Word extends string>(words: readonly Word[]): Record<Word, number> {
  return Object.fromEntries(words.map((word) => [word, 0])) as Record<Word, number>;
}

/** The smallest of the sorted values that at least `percent` in a hundred of them are not above: the value at the rank, counted from 1, that is `percent` of the count, rounded up. */
function nearestRank(sorted: readonly number[], percent: number): number {
  // The rank is from 1 to the count for a list that has a value, and the one who asks has one.
  return sorted[Math.ceil((percent * sorted.length) / 100) - 1] as number;
}

/** The durations of the steps that were reached: the list is sorted where it stands, for it is the one that the step keeps for this, and no one else has it. */
function durationsOf(times: number[]): StepDurations {
  if (times.length === 0) return { count: 0, medianMs: 0, p95Ms: 0, longestMs: 0 };
  times.sort((a, b) => a - b);
  return {
    count: times.length,
    medianMs: nearestRank(times, 50),
    p95Ms: nearestRank(times, 95),
    longestMs: nearestRank(times, 100),
  };
}

// The ids that are compared are the keys of a map, which are never the same.
const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : 1);

/** The report of these runs (the runs that are kept, the newest first or in any order): it reads them and changes nothing in them. */
export function reportOf(runs: readonly RunRecord[]): Report {
  const tallies = new Map<string, WorkflowTally>();
  for (const run of runs) {
    let workflow = tallies.get(run.workflowId);
    if (workflow === undefined) {
      workflow = { runs: 0, endings: zeros(RUN_ENDINGS), steps: new Map() };
      tallies.set(run.workflowId, workflow);
    }
    workflow.runs += 1;
    workflow.endings[run.ending] += 1;
    for (const [position, step] of run.steps.entries()) {
      let tally = workflow.steps.get(step.stepId);
      if (tally === undefined) {
        tally = { position, runs: 0, results: zeros(STEP_RESULTS), times: [] };
        workflow.steps.set(step.stepId, tally);
      }
      tally.position = Math.min(tally.position, position);
      tally.runs += 1;
      tally.results[step.result] += 1;
      if (step.result !== 'not-reached') tally.times.push(step.durationMs);
    }
  }
  const workflows = [...tallies.entries()]
    .sort(([a], [b]) => byCodeUnit(a, b))
    .map(([workflowId, workflow]): WorkflowReport => {
      const steps = [...workflow.steps.entries()]
        .sort(([a, one], [b, other]) => one.position - other.position || byCodeUnit(a, b))
        .map(([stepId, tally]): StepReport => ({
          stepId,
          runs: tally.runs,
          results: tally.results,
          durations: durationsOf(tally.times),
        }));
      return { workflowId, runs: workflow.runs, endings: workflow.endings, steps };
    });
  return { about: WORKFLOW_REPORT_ABOUT, runs: runs.length, workflows };
}
