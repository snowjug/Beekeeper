/**
 * The steps of a kept workflow as the page edits them (LE-11), and the workflow that an edit makes of them. An edit says which steps are kept, in what order, by where each stands now, the values that were
 * changed, the name and the purpose: nothing else of a step is taken from it, and a value is taken only for an argument that the step has as a literal, and of the kind that it is. What a step that was
 * changed says and may do is what its tool says of the new values.
 */
import { z } from 'zod';
import { riskRank } from '@shared/guardian/actions';
import {
  isParamRef,
  resolveArgs,
  resolveParams,
  type ArgNode,
  type ParamValue,
  type Workflow,
  type WorkflowStep,
} from '@shared/hive/workflow';
import type { EditField, EditStep, WorkflowEdit } from '@shared/hive/workflowEdit';
import {
  isWorkflowTool,
  reviewWorkflow,
  WORKFLOW_TOOLS,
  type DescribeStep,
} from '@shared/hive/workflowReview';
import { valuesForReview } from './transfer';

export interface EditDeps {
  describe: DescribeStep;
  /** The schema of the arguments of a tool, or nothing for a tool that there is not. */
  schemaOf: (tool: string) => z.ZodType | undefined;
}

type Schema = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is Schema =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The JSON Schema of the arguments of a tool: what it says of each property, and which it must have. */
function argumentsOf(schema: z.ZodType | undefined): {
  properties: Schema;
  required: ReadonlySet<string>;
} {
  let converted: unknown = {};
  try {
    if (schema !== undefined) {
      converted = z.toJSONSchema(schema, { target: 'draft-7', io: 'input' });
    }
  } catch {
    // A schema that cannot be told: its values are edited as they are.
  }
  const node = isObject(converted) ? converted : {};
  const required = Array.isArray(node['required']) ? node['required'] : [];
  return {
    properties: isObject(node['properties']) ? node['properties'] : {},
    required: new Set(required.filter((one): one is string => typeof one === 'string')),
  };
}

const numberOr = (value: unknown): number | undefined =>
  typeof value === 'number' && Math.abs(value) < Number.MAX_SAFE_INTEGER ? value : undefined;

/** Whether the argument `key` of a tool takes a few lines of text: its own schema refuses no line break. */
function takesLines(schema: z.ZodType | undefined, key: string): boolean {
  const property =
    schema instanceof z.ZodObject ? (schema.shape[key] as z.ZodType | undefined) : undefined;
  return property?.safeParse('a\nb').success ?? false;
}

/** The field of a literal argument, as its schema describes it; nothing for what is not a text, a number or a switch. */
function fieldOf(key: string, value: ArgNode, schema: unknown, lines: boolean): EditField | null {
  const node = isObject(schema) ? schema : {};
  if (typeof value === 'string') {
    const choices = Array.isArray(node['enum']) ? node['enum'] : [];
    const options = choices.filter((one): one is string => typeof one === 'string');
    if (options.includes(value)) return { key, type: 'choice', value, options };
    return lines || value.includes('\n')
      ? { key, type: 'text', value, multiline: true }
      : { key, type: 'text', value };
  }
  if (typeof value === 'number') {
    const min = numberOr(node['minimum']);
    const max = numberOr(node['maximum']);
    return {
      key,
      type: 'number',
      value,
      ...(min === undefined ? {} : { min }),
      ...(max === undefined ? {} : { max }),
    };
  }
  return typeof value === 'boolean' ? { key, type: 'boolean', value } : null;
}

/** The steps as the page edits them: what each does, as the tool says it with a stand-in for what is asked at a run, its values, and the questions that it asks. */
export function editStepsOf(workflow: Workflow, deps: EditDeps): readonly EditStep[] {
  const resolved = resolveParams(workflow, valuesForReview(workflow.params));
  const review = resolved.ok ? reviewWorkflow(workflow, resolved.values, deps.describe) : null;
  const labels = new Map(workflow.params.map((param) => [param.name, param.label]));
  return workflow.steps.map((step, index) => {
    const schema = deps.schemaOf(step.tool);
    const { properties } = argumentsOf(schema);
    const fields: EditField[] = [];
    const asks: string[] = [];
    for (const [key, value] of Object.entries(step.args)) {
      if (isParamRef(value)) {
        asks.push(labels.get(value.param) ?? value.param);
        continue;
      }
      const field = fieldOf(key, value, properties[key], takesLines(schema, key));
      if (field !== null) fields.push(field);
    }
    return { words: review?.steps[index]?.said ?? '', fields, asks };
  });
}

/** The step with the values that were changed, or nothing when a value is not one that the step may be given. An empty text for an argument that the tool may do without takes it away. */
function changedStep(
  step: WorkflowStep,
  values: Readonly<Record<string, ParamValue>>,
  deps: EditDeps,
  params: Readonly<Record<string, ParamValue>>,
): WorkflowStep | null {
  const args: Record<string, ArgNode> = { ...step.args };
  const changed = new Set<string>();
  const { required } = argumentsOf(deps.schemaOf(step.tool));
  for (const [key, value] of Object.entries(values)) {
    if (!Object.hasOwn(step.args, key)) return null;
    const now = step.args[key];
    if (typeof now !== typeof value) return null;
    if (now === value) continue;
    changed.add(key);
    if (value === '' && !required.has(key)) delete args[key];
    else args[key] = value;
  }
  if (changed.size === 0) return step;
  // What the user changed is theirs: it is not said to be copied from anywhere.
  const derived = step.derived.filter((place) => !changed.has(place.split('/')[1] ?? ''));
  const resolved = resolveArgs(args, params);
  const said = resolved === null ? null : deps.describe(step.tool, resolved);
  // A step may allow itself what its tool says of the new values, up to what the tool may do in a workflow; the window shows the step, and the review refuses it above that.
  const maxRisk =
    said !== null &&
    !('problem' in said) &&
    isWorkflowTool(step.tool) &&
    riskRank(said.risk) > riskRank(step.maxRisk) &&
    riskRank(said.risk) <= riskRank(WORKFLOW_TOOLS[step.tool])
      ? WORKFLOW_TOOLS[step.tool]
      : step.maxRisk;
  return { ...step, args, intent: '', derived, maxRisk };
}

/** The names of the parameters that the arguments of the steps refer to. */
function referred(steps: readonly WorkflowStep[]): ReadonlySet<string> {
  const names = new Set<string>();
  const walk = (node: ArgNode): void => {
    if (isParamRef(node)) {
      names.add(node.param);
    } else if (Array.isArray(node)) {
      node.forEach((item) => walk(item as ArgNode));
    } else if (typeof node === 'object' && node !== null) {
      Object.values(node as Readonly<Record<string, ArgNode>>).forEach(walk);
    }
  };
  for (const step of steps) Object.values(step.args).forEach(walk);
  return names;
}

/** A name of a step that none of `steps` has: `s1`, `s2`, and so on. */
function stepId(steps: readonly WorkflowStep[]): string {
  const taken = new Set(steps.map((step) => step.id));
  let number = steps.length + 1;
  while (taken.has(`s${number}`)) number += 1;
  return `s${number}`;
}

/**
 * The workflow that an edit makes of `workflow`, with `added` after its steps; nothing when the edit does not fit it: a step that it has not, one twice, or a value that is not one of its arguments. What
 * comes of it is still to be read as every workflow is (`parseWorkflow`) and reviewed.
 */
export function editedWorkflow(
  workflow: Workflow,
  edit: Pick<WorkflowEdit, 'name' | 'description' | 'steps'>,
  deps: EditDeps,
  added: readonly WorkflowStep[] = [],
): Workflow | null {
  const params = valuesForReview(workflow.params);
  const taken = new Set<number>();
  const steps: WorkflowStep[] = [];
  for (const item of edit.steps) {
    const step = workflow.steps[item.from];
    if (step === undefined || taken.has(item.from)) return null;
    taken.add(item.from);
    const next = changedStep(step, item.values, deps, params);
    if (next === null) return null;
    steps.push(next);
  }
  for (const step of added) steps.push({ ...step, id: stepId(steps) });
  const names = referred(steps);
  return {
    ...workflow,
    name: edit.name.trim(),
    description: edit.description.trim(),
    params: workflow.params.filter((param) => names.has(param.name)),
    steps,
  };
}
