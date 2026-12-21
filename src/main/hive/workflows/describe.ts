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
 * added to a tool, has to be told by its summary or by this. (The moment of an alarm or of a reminder is told by the detail of the tool's own plan, to the second and in UTC.)
 */
const LEFT_OUT_OF_THE_SUMMARY: Readonly<Partial<Record<string, readonly string[]>>> = {
  set_volume: ['action', 'percent', 'direction', 'amount'],
  set_brightness: ['percent', 'direction', 'amount'],
  search_web: ['engine'],
  set_alarm: ['repeating'],
  set_reminder: ['repeating'],
  get_time: ['focus'],
};

/** Whether a line would show a text as another than it is: with its blanks run together or taken off its ends. */
const runsTogether = (text: string): boolean => text.replace(/\s+/g, ' ').trim() !== text;

/**
 * A text as JSON writes it, with each blank that a line would run together or lose written out (`\u0020`, `\u00a0`): a single plain space between two letters is the only blank that is left as it is, so
 * that two texts that differ only in their blanks are two lines.
 */
function exactly(text: string): string {
  const inner = JSON.stringify(text).slice(1, -1);
  const spelled = inner.replace(/\s/gu, (blank, at: number) => {
    const alone =
      blank === ' ' &&
      at > 0 &&
      at < inner.length - 1 &&
      !/\s/u.test(inner.charAt(at - 1)) &&
      !/\s/u.test(inner.charAt(at + 1));
    return alone ? blank : `\\u${blank.charCodeAt(0).toString(16).padStart(4, '0')}`;
  });
  return `"${spelled}"`;
}

/** A value as the review tells it: a text with each blank of it written out, anything else as JSON writes it. */
const written = (value: unknown): string =>
  typeof value === 'string' ? exactly(value) : JSON.stringify(value);

/**
 * What the command is given of what the summary and the detail leave out, as `place: value` in the order of the slots, or null when the tool leaves out nothing or its slots are not the place of values.
 * What is left out is what the list above says, and the text that the command is given that the review would show as another (its blanks run together, since a line is one line): `shown` is what the
 * tool carries in its own detail, which the review shows as it is, and a text that stands there whole is not told again.
 */
function toldAfter(tool: string, slots: unknown, shown: string): string | null {
  if (typeof slots !== 'object' || slots === null || Array.isArray(slots)) return null;
  const left = LEFT_OUT_OF_THE_SUMMARY[tool] ?? [];
  const told = Object.entries(slots as Record<string, unknown>)
    .filter(
      ([place, value]) =>
        left.includes(place) ||
        (typeof value === 'string' && runsTogether(value) && !shown.includes(value)),
    )
    .map(([place, value]) => `${place}: ${written(value)}`);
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
        toldAfter(tool, plan.slots, plan.gate.detail ?? ''),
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
