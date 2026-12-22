/**
 * A finished task as the draft of a workflow. This is the SCHEMA-ONLY collector of the design: it has the calls that the task made (as the text of their arguments), the user's own words (the request, the
 * changes of it, the answers to the questions that were asked), and the schemas of the tools, and nothing else. It reads no memory, calls no handler and runs nothing, and what comes of it is a draft that
 * goes through the same strict parser as every workflow (`parseWorkflow`) and is shown to the user before it is kept.
 *
 * A model chose the arguments of those calls, and a model may have copied them from what it read (a page, a window, a file, a memory). Saving the task must not make such a text look as if the user wrote it, so
 * every literal is looked for in the user's own words: one that stands there is theirs, and one that does not is listed in `derived` (the review shows it as data and asks the user to confirm it, and a workflow that
 * has one is never offered on a schedule). What a schema offers as a choice (`engine: 'bing'`) is the model's pick among fixed values and copies nothing, and is not listed. What counts as the same value is
 * decided on the value as the tool USES it, kind by kind, by the one table of `provenance.ts` (`REPORT` is not the user's `report` for a search, and is for the name of an app, which the tool lower-cases;
 * a full-width `Ａ` in an address is not an `A`, for the tool keeps them apart), and a literal that cannot be decided is not the user's own. A task in which a model was given the memories of the user keeps no
 * step that has a literal that is not the user's own, so that nothing that a memory says reaches the file of the workflows (it is not sealed as the memory is, and a forget does not reach it).
 */
import { z } from 'zod';
import { asRead } from '@shared/guardian/text';
import {
  parseWorkflow,
  WORKFLOW_LIMITS,
  type ArgNode,
  type ArgObject,
  type ResolvedArgs,
  type Workflow,
  type WorkflowSource,
} from '@shared/hive/workflow';
import { isWorkflowTool, WORKFLOW_TOOLS, type DescribeStep } from '@shared/hive/workflowReview';
import { riskRank } from '@shared/guardian/actions';
import type { StepStatus } from '../tools/executor';
import { isUsersOwn, kindAt, type ValueKind } from './provenance';

export { isUsersOwn };

export interface RecordedCall {
  readonly tool: string;
  /** The text of the arguments, as the model sent it; `OVERSIZED_ARGUMENTS` when there were more than a workflow could hold. */
  readonly arguments: string;
  readonly status: StepStatus;
}

/**
 * What is recorded as the arguments of a call that had more than a workflow could hold: a text that is no JSON, so that the collector leaves the call out as one that could not be read. It is not the empty
 * text, which is a call with no arguments (`{}`, what a tool that takes none is sent): `{"focus":"date"}` and 50,000 spaces is a call that is not that, and was kept as one (c-cor 093351 F1).
 */
export const OVERSIZED_ARGUMENTS = 'the arguments were too long to keep';

/**
 * The most characters of the arguments of a call that are kept for a draft of a workflow. A step of a workflow holds at most twenty texts of 2,000 characters, so a call with more is not one that a workflow
 * could hold: it is kept as `OVERSIZED_ARGUMENTS`, and the collector says that it could not be read, and the memory that the calls take is bounded (ten tasks of forty calls).
 */
export const MAX_RECORDED_ARGUMENT_CHARS = 50_000;

export interface TaskRecord {
  /** What the user asked. */
  readonly instruction: string;
  /**
   * A model was given what the memories of the user say, at some time in the task. What the user did not say may then be what a memory says, which a workflow must not keep (a file of the workflows is
   * not sealed as the memory is, and it outlives a forget): a step with a literal that is not the user's own is left out of the draft (`memory`).
   */
  readonly memoriesGiven: boolean;
  /** What else the user said to the task: the changes of the request and the answers to its questions. */
  readonly words: readonly string[];
  readonly calls: readonly RecordedCall[];
}

export type SkipReason =
  'not-done' | 'not-allowed' | 'one-time' | 'bad-arguments' | 'cannot-say' | 'too-many' | 'memory';

export interface Skipped {
  /** From 1: the place of the call in the task. */
  readonly position: number;
  readonly tool: string;
  readonly reason: SkipReason;
}

export type Collected =
  | { readonly ok: true; readonly workflow: Workflow; readonly skipped: readonly Skipped[] }
  | {
      readonly ok: false;
      readonly reason: 'nothing' | 'invalid';
      readonly skipped: readonly Skipped[];
    };

export interface CollectDeps {
  /** The schema of the arguments of a tool, or nothing for a tool that is not offered. */
  schemaOf: (tool: string) => z.ZodType | undefined;
  /** What a step would do, as the tool's own plan says it: its risk is the ceiling of the step. */
  describe: DescribeStep;
  /** What kind of value a place of the arguments of a tool holds (the table of `provenance.ts` when it is not given): a literal at a place that has no kind is not the user's own. */
  kindOf?: (tool: string, place: string) => ValueKind | undefined;
}

/** What a step of a moment that passes cannot be: an alarm or a reminder names one moment, and the workflow would run again after it. */
export const ONE_TIME_TOOLS: ReadonlySet<string> = new Set(['set_alarm', 'set_reminder']);

const MAX_NAME_CHARS = 60;
const NO_NAME = 'Saved task';

type Schema = Record<string, unknown>;

function isSchema(value: unknown): value is Schema {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Whether a node of a JSON Schema offers fixed values only (an enum, a constant, or a union of such). */
function offersChoices(node: Schema): boolean {
  if (Array.isArray(node['enum']) || 'const' in node) return true;
  const options = node['anyOf'] ?? node['oneOf'];
  return (
    Array.isArray(options) &&
    options.length > 0 &&
    options.every((option) => isSchema(option) && offersChoices(option))
  );
}

/** The node of a JSON Schema that a place (`/b/1`) of the arguments is, or nothing when the schema does not say. */
function nodeOf(schema: Schema, place: readonly string[]): Schema | undefined {
  let node: Schema = schema;
  for (const part of place) {
    const properties: unknown = node['properties'];
    const items: unknown = node['items'];
    if (isSchema(properties) && isSchema(properties[part])) node = properties[part];
    else if (isSchema(items) && /^\d+$/.test(part)) node = items;
    else return undefined;
  }
  return node;
}

function jsonSchemaOf(schema: z.ZodType | undefined): Schema {
  if (schema === undefined) return {};
  try {
    const converted: unknown = z.toJSONSchema(schema, { target: 'draft-7', io: 'input' });
    return isSchema(converted) ? converted : {};
  } catch {
    return {};
  }
}

/**
 * The places of the arguments of a tool that hold a free text or number, and not a choice among fixed values nor a flag: the literals that the draft has to say the kind of (`provenance.ts`). The
 * places of an object are those of its properties; what else a schema has (a list) is one place.
 */
export function freeValuePlaces(schema: z.ZodType | undefined): string[] {
  const places: string[] = [];
  const walk = (node: Schema, place: string): void => {
    if (offersChoices(node) || node['type'] === 'boolean' || node['type'] === 'null') return;
    const properties = node['properties'];
    if (isSchema(properties)) {
      for (const [key, inner] of Object.entries(properties)) {
        if (isSchema(inner)) walk(inner, `${place}/${key}`);
      }
      return;
    }
    if (place !== '') places.push(place);
  };
  walk(jsonSchemaOf(schema), '');
  return places;
}

/**
 * The places of the literals of the arguments that a model made, in order: the text and numbers that are not the user's own and that a schema does not offer as a choice. A literal is the user's own
 * when it is the same value, of the kind that its place holds (`kindOf`), as one that stands in their words; a place that has no kind is not decided, and what is not decided is not theirs.
 */
function derivedPlaces(
  tool: string,
  args: ArgObject,
  schema: Schema,
  words: readonly string[],
  kindOf: (tool: string, place: string) => ValueKind | undefined,
): string[] {
  const places: string[] = [];
  const walk = (node: ArgNode, place: readonly string[]): void => {
    if (Array.isArray(node)) {
      node.forEach((item, index) => walk(item as ArgNode, [...place, String(index)]));
      return;
    }
    if (typeof node === 'object' && node !== null) {
      for (const [key, inner] of Object.entries(node as { readonly [key: string]: ArgNode })) {
        walk(inner, [...place, key]);
      }
      return;
    }
    if (typeof node !== 'string' && typeof node !== 'number') return;
    const described = nodeOf(schema, place);
    if (described !== undefined && offersChoices(described)) return;
    const at = `/${place.join('/')}`;
    const kind = kindOf(tool, at);
    if (kind === undefined || !isUsersOwn(node, words, kind)) places.push(at);
  };
  walk(args, []);
  // The parser puts the places of a step in order, whatever order they are given in.
  return places;
}

function nameOf(instruction: string): string {
  const one = normalizedForName(instruction);
  return one === '' ? NO_NAME : one;
}

function normalizedForName(text: string): string {
  const flat = asRead(text).replace(/\s+/g, ' ').trim();
  const characters = Array.from(flat);
  return characters.length > MAX_NAME_CHARS
    ? `${characters
        .slice(0, MAX_NAME_CHARS - 1)
        .join('')
        .trimEnd()}\u2026`
    : flat;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

interface Candidate {
  readonly step: {
    readonly id: string;
    readonly tool: string;
    readonly args: unknown;
    readonly maxRisk: string;
    readonly derived: readonly string[];
  };
}

function skip(position: number, tool: string, reason: SkipReason): Skipped {
  return { position, tool, reason };
}

export function collectWorkflow(
  record: TaskRecord,
  deps: CollectDeps,
  source: WorkflowSource = 'saved-task',
): Collected {
  const words = [record.instruction, ...record.words];
  const skipped: Skipped[] = [];
  const kept: Candidate[] = [];

  for (const [index, recorded] of record.calls.entries()) {
    const position = index + 1;
    const { tool } = recorded;
    if (recorded.status !== 'done') {
      skipped.push(skip(position, tool, 'not-done'));
      continue;
    }
    if (!isWorkflowTool(tool)) {
      skipped.push(skip(position, tool, 'not-allowed'));
      continue;
    }
    if (ONE_TIME_TOOLS.has(tool)) {
      skipped.push(skip(position, tool, 'one-time'));
      continue;
    }
    let sent: unknown;
    try {
      sent = JSON.parse(recorded.arguments.trim() === '' ? '{}' : recorded.arguments);
    } catch {
      skipped.push(skip(position, tool, 'bad-arguments'));
      continue;
    }
    const schema = deps.schemaOf(tool);
    const accepted = schema === undefined ? null : schema.safeParse(sent);
    if (accepted === null || !accepted.success || !isPlainObject(accepted.data)) {
      skipped.push(skip(position, tool, 'bad-arguments'));
      continue;
    }
    // What the tool was given is what the workflow keeps: the arguments as the schema read them, as plain data.
    const args = JSON.parse(JSON.stringify(accepted.data)) as ResolvedArgs;
    const said = deps.describe(tool, args);
    if ('problem' in said) {
      skipped.push(skip(position, tool, 'cannot-say'));
      continue;
    }
    if (riskRank(said.risk) > riskRank(WORKFLOW_TOOLS[tool])) {
      skipped.push(skip(position, tool, 'not-allowed'));
      continue;
    }
    const derived = derivedPlaces(tool, args, jsonSchemaOf(schema), words, deps.kindOf ?? kindAt);
    // A task that a model was given the memories in: what the user did not say may be what a memory says, and a workflow is kept in a file that the memory's seal and its forget do not reach.
    if (record.memoriesGiven && derived.length > 0) {
      skipped.push(skip(position, tool, 'memory'));
      continue;
    }
    const candidate: Candidate = {
      step: {
        id: `s${kept.length + 1}`,
        tool,
        args,
        maxRisk: said.risk,
        derived,
      },
    };
    // One step at a time through the parser that reads every workflow: a step that it does not read (a text with a hidden character in it, one that is too long) is left out, and does not spoil the others.
    const alone = parseWorkflow({
      format: 'beekeeper-workflow',
      version: 1,
      name: 'x',
      steps: [candidate.step],
      source: 'saved-task',
    });
    if (!alone.ok) {
      skipped.push(skip(position, tool, 'bad-arguments'));
      continue;
    }
    if (kept.length >= WORKFLOW_LIMITS.steps) {
      skipped.push(skip(position, tool, 'too-many'));
      continue;
    }
    kept.push(candidate);
  }

  if (kept.length === 0) return { ok: false, reason: 'nothing', skipped };
  const parsed = parseWorkflow({
    format: 'beekeeper-workflow',
    version: 1,
    name: nameOf(record.instruction),
    steps: kept.map((one) => one.step),
    source,
  });
  if (!parsed.ok) return { ok: false, reason: 'invalid', skipped };
  return { ok: true, workflow: parsed.workflow, skipped };
}
