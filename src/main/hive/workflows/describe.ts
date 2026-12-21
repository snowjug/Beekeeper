/**
 * What a step of a workflow would do, as the tools themselves say it. The review of a workflow (`reviewWorkflow`, shared) is written over one function that
 * only the main process can give: for a tool and the arguments that it would be called with at the run, the plan that the tool makes (the line that Guardian
 * is asked about, what the line leaves out, and the risk of the kind of the step). Nothing of what the workflow says of itself is read here: the author's
 * `intent` never gets this far, and the arguments are checked by the tool's own schema as a model's arguments are.
 */
import { specOf } from '@shared/guardian/actions';
import type { DescribeStep } from '@shared/hive/workflowReview';
import type { Toolbox } from '../tools/toolbox';
import { describeArgsProblem } from '../tools/types';

export interface DescriberDeps {
  toolbox: Toolbox;
  /** The moment that a tool that takes a time is planned in: the same clock that the run uses. */
  now: () => Date;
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
      return {
        said: plan.gate.summary,
        detail: plan.gate.detail ?? null,
        risk: specOf(plan.gate.kind).risk,
      };
    } catch {
      return { problem: 'plan-failed' };
    }
  };
}
