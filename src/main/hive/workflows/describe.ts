/**
 * What a step of a workflow would do, as the tools themselves say it. The review of a workflow (`reviewWorkflow`, shared) is written over one function that
 * only the main process can give: for a tool and the arguments that it would be called with at the run, the plan that the tool makes (the line that Guardian
 * is asked about, what the line leaves out, and the risk of the kind of the step). Nothing of what the workflow says of itself is read here: the author's
 * `intent` never gets this far, and the arguments are checked by the tool's own schema as a model's arguments are.
 */
import { specOf } from '@shared/guardian/actions';
import type { DescribeStep } from '@shared/hive/workflowReview';
import type { Toolbox } from '../tools/toolbox';
import { isBrowserRequest } from '../../memory/typed';
import { describeArgsProblem } from '../tools/types';

export interface DescriberDeps {
  toolbox: Toolbox;
  /** The moment that a tool that takes a time is planned in: the same clock that the run uses. */
  now: () => Date;
}

/**
 * The summary of a request is the label of its KIND ("Change the volume" for a volume of 0 and of 100, "Search the web for ..." for either engine, "Set an alarm for ..." for one that rings once and for
 * one that repeats), and a review that showed the summary alone would show one step for two effects (c-adv 120851 F2). For each tool whose summary leaves out an argument that changes what the step does,
 * this lists the places of what the command is GIVEN (its slots, which are what the tool's plan built from the arguments and nothing else, with the engine that is meant when none was said) that the summary
 * leaves out, and the review tells them after the summary. A test holds that no argument of a tool of the list of the workflows is left out of both: a tool that is added to the list, or an argument that is
 * added to a tool, has to be told by its summary or by this.
 */
const LEFT_OUT_OF_THE_SUMMARY: Readonly<Partial<Record<string, readonly string[]>>> = {
  set_volume: ['action', 'percent', 'direction', 'amount'],
  set_brightness: ['percent', 'direction', 'amount'],
  search_web: ['engine'],
  set_alarm: ['repeating'],
  set_reminder: ['repeating'],
  get_time: ['focus'],
};

/** What the command is given of what the summary leaves out, as `place: value` in the order of the slots, or null when the tool leaves out nothing or its slots are not the place of values. */
function toldAfter(tool: string, slots: unknown): string | null {
  const left = LEFT_OUT_OF_THE_SUMMARY[tool];
  if (left === undefined || typeof slots !== 'object' || slots === null || Array.isArray(slots)) {
    return null;
  }
  const told = Object.entries(slots as Record<string, unknown>)
    .filter(([place]) => left.includes(place))
    .map(([place, value]) => `${place}: ${JSON.stringify(value)}`);
  return told.length === 0 ? null : `With ${told.join(', ')}`;
}

/** What is chosen when the step runs and not when it is reviewed: "my browser" is the browser that Beekeeper remembers for the user at that time, and the review says so. */
function chosenWhenItRuns(tool: string, slots: unknown): string | null {
  if (tool !== 'open_app' || typeof slots !== 'object' || slots === null) return null;
  const { query } = slots as { query?: unknown };
  return typeof query === 'string' && isBrowserRequest(query)
    ? 'The browser that Beekeeper remembers for you when it runs'
    : null;
}

/**
 * The function that the review is made over. It says that it cannot say (with a problem that no word of the workflow is in) for a tool that is not offered, arguments that
 * the tool does not accept, a plan that is a refusal or that leaves the question to the command itself, and a plan that throws.
 */
export function toolboxDescriber(deps: DescriberDeps): DescribeStep {
  return (tool, args) => {
    const found = deps.toolbox.get(tool);
    if (found === undefined) return { problem: 'unknown-tool' };
    const accepted = found.args.safeParse(args);
    if (!accepted.success) return { problem: describeArgsProblem(accepted.error) };
    try {
      const plan = found.plan(accepted.data, { now: deps.now() });
      if (!plan.ok) return { problem: plan.message };
      if (plan.gate === null) return { problem: 'asks-for-itself' };
      const detail = [
        plan.gate.detail ?? null,
        toldAfter(tool, plan.slots),
        chosenWhenItRuns(tool, plan.slots),
      ]
        .filter((part) => part !== null)
        .join('\n');
      return {
        said: plan.gate.summary,
        detail: detail === '' ? null : detail,
        risk: specOf(plan.gate.kind).risk,
      };
    } catch {
      return { problem: 'plan-failed' };
    }
  };
}
