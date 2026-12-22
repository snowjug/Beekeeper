/**
 * What a workflow may use, and what a review of it says. Two things, both of them data and a few plain functions, for the main process fills in the one thing that only
 * it knows (what a step would do, as the tool itself plans it) and a page shows what comes out.
 *
 * - The allow-list of tools (`WORKFLOW_TOOLS`) is DATA: a tool that is not in it is not run in a workflow, whatever the file says, and each has the riskiest request that it
 *   may make. It holds what the user can write down in full (open an app or a site, the volume, the brightness, a note, a timer, a reminder, a sum), and nothing that
 *   works the screen, hands over a file, closes or removes something, or sends a word that a model wrote to a service. A step that is not allowed, or whose request is
 *   riskier than the step allows itself, is a step that does not run.
 * - The review (`reviewWorkflow`) says each step in the words of the tool's OWN plan, for the arguments as they would be at the run (the values of the parameters put in). It
 *   never says what the author wrote of a step (`intent`): that is text that anyone can write, and a review that repeated it would show a step as harmless that is not. What
 *   a tool says is put on one line and the whole of what it carries (the text of a note) is shown whole, or the step is not run, and what a model copied is listed as data.
 */
import { riskRank, type Risk } from '../guardian/actions';
import { asAsked, askedLineCut } from '../guardian/text';
import {
  literalAt,
  literalPlaces,
  resolveArgs,
  WORKFLOW_LIMITS,
  type ParamValues,
  type ResolvedArgs,
  type StepRisk,
  type Workflow,
  type WorkflowSource,
} from './workflow';

/**
 * The tools that a workflow may use, each with the riskiest request that it may make (the highest risk that Guardian gives the step that the tool plans). Version 1 holds
 * the tools of the lowest risks whose arguments the user can state in full. What is left out is left out on purpose: closing a program, locking or powering off the PC,
 * deleting notes, the weather and the dictionary (they send a word to a service), and every tool that works the screen.
 */
export const WORKFLOW_TOOLS = {
  open_app: 'low',
  open_website: 'low',
  search_web: 'low',
  play_youtube: 'low',
  open_windows_settings: 'low',
  set_volume: 'low',
  set_brightness: 'low',
  set_dark_mode: 'low',
  start_timer: 'low',
  set_alarm: 'low',
  set_reminder: 'low',
  add_note: 'low',
  calculate: 'observe',
  convert_units: 'observe',
  get_time: 'observe',
} as const satisfies Readonly<Record<string, StepRisk>>;

export type WorkflowToolName = keyof typeof WORKFLOW_TOOLS;

export function isWorkflowTool(name: string): name is WorkflowToolName {
  return Object.hasOwn(WORKFLOW_TOOLS, name);
}

/** What the tool itself says of a step, as the main process asks it: the plan that the tool makes for the arguments, never anything that the workflow says. */
export interface StepDescription {
  /** What the step does, in a line: the summary of the request that the tool plans. */
  readonly said: string;
  /** All of what the step carries that the summary leaves out (the text of a note, a web address), or null. */
  readonly detail: string | null;
  /** The risk of the request that the tool plans. */
  readonly risk: Risk;
}

/** The main process's answer for a step: what it would do for these arguments, or that it cannot say (the arguments are not the tool's). */
export type DescribeStep = (
  tool: string,
  args: ResolvedArgs,
) => StepDescription | { readonly problem: string };

/**
 * Why a step does not run as it stands: its tool is not allowed; it allows itself more than its tool may do; what it would do cannot be said (the arguments are not
 * the tool's, a value is missing, or what it says or carries is too long to be shown whole); or the request that the tool plans is riskier than the step allows itself.
 */
export type StepProblem =
  'tool-not-allowed' | 'above-the-tool' | 'cannot-say' | 'riskier-than-allowed';

/** A literal that a model copied from what it read, shown as data for the user to confirm. */
export interface CopiedLiteral {
  readonly place: string;
  /** The literal as text, whole, with nothing in it that no reader sees (see `asAsked`). */
  readonly shown: string;
}

export interface ReviewedStep {
  /** From 1. */
  readonly position: number;
  readonly id: string;
  readonly tool: string;
  /** What the tool says that the step does (one line), or empty when that is not said. */
  readonly said: string;
  /** What the step carries that the line leaves out, whole, or null. */
  readonly detail: string | null;
  /** The risk of the request that the tool plans, or null when that is not said. */
  readonly risk: Risk | null;
  readonly maxRisk: StepRisk;
  readonly copied: readonly CopiedLiteral[];
  readonly problem: StepProblem | null;
}

export interface WorkflowReview {
  readonly name: string;
  readonly description: string;
  /** Where the workflow came from: what the review lists as copied is, for one that was `imported`, every text and number that the file holds. */
  readonly source: WorkflowSource;
  readonly steps: readonly ReviewedStep[];
  /** Every step runs as it stands. */
  readonly runnable: boolean;
  /** How many literals a model copied, over all of the steps: each is to be confirmed, one by one. In a workflow that was imported it is every text and number of it: nobody vouches for the file's word that a model copied none. */
  readonly copiedCount: number;
  /**
   * A workflow that holds a literal that a model copied is never offered on a schedule, and neither is one that was imported: what a file says of
   * its own literals (that a model copied none) is said by whoever wrote it, and nothing vouches for it.
   */
  readonly schedulable: boolean;
}

const SAID_CHARS = 300;

/**
 * A literal as the user is shown it: what no reader sees is left out, and what a reader sees by its effect stays (the half-space of Persian, the joiners of an emoji of several): it is
 * the text that the gate lets through and the step is given, and a window that left them out would show another text than the one that is kept (c-sec 192847 F1).
 */
function shownLiteral(value: string | number | boolean | null): string {
  return asAsked(String(value));
}

/** What a step is, as the tool says it: asked only for a tool that is allowed, and never trusted to answer well (what it says is cut to a line, and has nothing in it that no reader sees). */
function reviewStep(
  step: Workflow['steps'][number],
  position: number,
  values: ParamValues,
  describe: DescribeStep,
  imported: boolean,
): ReviewedStep {
  const copied: CopiedLiteral[] = [];
  // What a file says of which literals a model copied is not believed: in an imported workflow every text and number is asked about, and `derived` is not read.
  for (const place of imported ? literalPlaces(step.args) : step.derived) {
    const literal = literalAt(step.args, place);
    if (literal !== undefined) copied.push({ place, shown: shownLiteral(literal) });
  }
  const base = { position, id: step.id, tool: step.tool, maxRisk: step.maxRisk, copied };
  const refused = (problem: StepProblem): ReviewedStep => ({
    ...base,
    said: '',
    detail: null,
    risk: null,
    problem,
  });
  if (!isWorkflowTool(step.tool)) return refused('tool-not-allowed');
  if (riskRank(step.maxRisk) > riskRank(WORKFLOW_TOOLS[step.tool]))
    return refused('above-the-tool');
  const args = resolveArgs(step.args, values);
  if (args === null) return refused('cannot-say');
  let described: ReturnType<DescribeStep>;
  try {
    described = describe(step.tool, args);
  } catch {
    return refused('cannot-say');
  }
  if ('problem' in described) return refused('cannot-say');
  // What the line would leave off cannot be read, so a summary that is longer than the line is not cut: the step is not run, for the user would confirm what they were not shown.
  const said = askedLineCut(described.said, SAID_CHARS);
  if (said.cut) return refused('cannot-say');
  const detail = described.detail === null ? null : asAsked(described.detail);
  if (detail !== null && Array.from(detail).length > WORKFLOW_LIMITS.textChars)
    return refused('cannot-say');
  const risk = described.risk;
  return {
    ...base,
    said: said.text,
    detail,
    risk,
    problem: riskRank(risk) > riskRank(step.maxRisk) ? 'riskier-than-allowed' : null,
  };
}

/**
 * The review of a workflow for the values that the parameters were given: every step, in order, as the tool says it. The workflow runs only when `runnable` is true, and the
 * confirmation of the user is for this review: what a page shows of a step is here, and a page shows nothing that is not.
 */
export function reviewWorkflow(
  workflow: Workflow,
  values: ParamValues,
  describe: DescribeStep,
): WorkflowReview {
  const imported = workflow.source === 'imported';
  const steps = workflow.steps.map((step, index) =>
    reviewStep(step, index + 1, values, describe, imported),
  );
  const copiedCount = steps.reduce((count, step) => count + step.copied.length, 0);
  return {
    name: workflow.name,
    description: workflow.description,
    source: workflow.source,
    steps,
    runnable: steps.every((step) => step.problem === null),
    copiedCount,
    schedulable: copiedCount === 0 && workflow.source !== 'imported',
  };
}
