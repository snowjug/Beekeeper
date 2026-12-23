/**
 * The workflow: a task that the user keeps to run again. This file is the whole of its FORMAT and nothing else: what a workflow is made of, how one is read from
 * data that nobody vouches for (a file that was imported, a message from a window, the file of the store), how it is written out the same way every time (canonical
 * JSON), the digest of it, how a parameter is given its value, and how that value takes the place of the node that stands for it. It knows no tool: whether a tool
 * may be used in a workflow, and what a step would do, are asked by the main process at the moment of the review and of the run (`workflowReview.ts`).
 *
 * How it is built, and why:
 * - A parameter is a NODE (`{ param: 'who' }`) that stands for the whole of a value of an argument. A text is never assembled from pieces (there is no `{{who}}`
 *   inside a string), so a value that is given cannot turn into something else than what it is, and a text that looks like a node is only a text.
 * - Nothing is trusted. Every field is checked as it is read, and what is read is COPIED and frozen: the snapshot that a review shows is the snapshot that a run uses,
 *   and what the caller holds afterwards is not it. Unknown fields are refused at every level, every text has a length and no hidden or direction-changing character
 *   (they hide instructions and spoof what a review shows), and the size of everything is bounded, so that a file cannot make the reader slow or the review unreadable.
 * - A problem is a code and a place (`steps[2].args`), a closed list: it never repeats what was sent, for it may be a page of text that was made to be read.
 * - An argument that a model copied from what it read (a page, a window, a file, a memory) is not the user's own words. The step lists the places of such literals
 *   (`derived`), so that a review can show them as data and ask the user to confirm each, and so that a workflow that holds one is never offered on a schedule.
 * - The digest is the SHA-256 of the canonical JSON of what the workflow IS (not of where it came from): it is the same for the same workflow whatever the order of
 *   the keys, and it is the identity that a confirmation is bound to. The hash is handed in (the main process has it; the pages need none).
 */
import type { Risk } from '../guardian/actions';
import { countHidden } from '../guardian/text';

export const WORKFLOW_FORMAT = 'beekeeper-workflow';
export const WORKFLOW_VERSION = 1;

/**
 * Where a workflow came from: a task that was saved, one that the user wrote, one that a model drafted from what the user wrote (LE-05), one that was recorded from what the user did (LE-01, LE-02), or a
 * file that was imported (which is not trusted as the others are).
 */
export const WORKFLOW_SOURCES = [
  'saved-task',
  'written',
  'drafted',
  'recorded',
  'imported',
] as const;
export type WorkflowSource = (typeof WORKFLOW_SOURCES)[number];

export const WORKFLOW_LIMITS = {
  /** The text of a file that is imported or exported, in bytes. */
  fileBytes: 256 * 1024,
  steps: 50,
  params: 12,
  /** The longest text literal, and the longest default or value of a parameter, in characters. */
  textChars: 2000,
  /** The longest name of a workflow, label of a parameter, and choice, in characters. */
  nameChars: 80,
  descriptionChars: 500,
  intentChars: 200,
  /** How many choices a parameter may offer. */
  choices: 12,
  /** How many levels of objects and arrays may stand below the arguments of a step. */
  argDepth: 4,
  /** How many nodes (a value, an array, an object, a reference) the arguments of one step have. */
  argNodes: 100,
  argKeys: 20,
  argItems: 50,
} as const;

/** The risks that a step may allow itself: all but `forbidden`, which nothing may do. */
export const STEP_RISKS = [
  'observe',
  'low',
  'medium',
  'high',
  'critical',
] as const satisfies readonly Risk[];
export type StepRisk = (typeof STEP_RISKS)[number];

/** A value of an argument that is a node for a parameter: the value that the user gives (or the default) takes its place. */
export interface ParamRef {
  readonly param: string;
}
export type ArgLiteral = string | number | boolean | null;
export type ArgNode =
  ArgLiteral | ParamRef | readonly ArgNode[] | { readonly [key: string]: ArgNode };
export type ArgObject = { readonly [key: string]: ArgNode };

interface ParamBase {
  /** What a node refers to it by: lower-case letters, digits and `_`. */
  readonly name: string;
  /** What the run card asks the user for: "Which app?". */
  readonly label: string;
}
export interface TextParam extends ParamBase {
  readonly type: 'text';
  readonly default?: string;
  /** The longest value, in characters (up to the longest text literal). */
  readonly maxChars?: number;
}
export interface NumberParam extends ParamBase {
  readonly type: 'number';
  readonly default?: number;
  readonly min?: number;
  readonly max?: number;
}
export interface BooleanParam extends ParamBase {
  readonly type: 'boolean';
  readonly default?: boolean;
}
export interface ChoiceParam extends ParamBase {
  readonly type: 'choice';
  readonly options: readonly string[];
  readonly default?: string;
}
export type Param = TextParam | NumberParam | BooleanParam | ChoiceParam;
export type ParamValue = string | number | boolean;
export type ParamValues = Readonly<Record<string, ParamValue>>;

export interface WorkflowStep {
  /** Opaque: what a history of runs calls the step by. Unique in the workflow. */
  readonly id: string;
  /** The name of a tool, as a model is shown it. Whether it may be used in a workflow is asked of the allow-list, not here. */
  readonly tool: string;
  readonly args: ArgObject;
  /** What the author meant, for display only: it is never what a review shows of the step, and nothing reads it as an instruction. */
  readonly intent: string;
  /** The riskiest request that the step may make. A step whose request, as the tool plans it, is riskier does not run. */
  readonly maxRisk: StepRisk;
  /** Where the literals that a model copied from what it read stand in `args` (`/text`, `/items/0`): sorted, and each is a literal. */
  readonly derived: readonly string[];
}

export interface Workflow {
  readonly format: typeof WORKFLOW_FORMAT;
  readonly version: typeof WORKFLOW_VERSION;
  readonly name: string;
  readonly description: string;
  readonly params: readonly Param[];
  readonly steps: readonly WorkflowStep[];
  readonly source: WorkflowSource;
}

/** Everything that can be wrong with a workflow, as a closed list. */
export const WORKFLOW_PROBLEMS = [
  'unreadable',
  'too-big',
  'not-json',
  'not-an-object',
  'unknown-field',
  'missing-field',
  'wrong-format',
  'wrong-version',
  'wrong-type',
  'bad-text',
  'too-long',
  'too-many',
  'too-deep',
  'no-steps',
  'bad-name',
  'duplicate',
  'bad-param',
  'bad-reference',
  'unknown-param',
  'unused-param',
  'bad-derived',
  'digest-bad',
  'digest-mismatch',
] as const;
export type WorkflowProblemCode = (typeof WORKFLOW_PROBLEMS)[number];

export interface WorkflowProblem {
  readonly code: WorkflowProblemCode;
  /** Where, from the names of the fields and the numbers of the entries: `steps[2].args/items/0`. Never a word that was sent. */
  readonly at: string;
}

export type ParsedWorkflow =
  | { readonly ok: true; readonly workflow: Workflow }
  | { readonly ok: false; readonly problems: readonly WorkflowProblem[] };

/** The SHA-256 of a text, in lower-case hexadecimal. The main process has it; the format only says what is hashed. */
export type Sha256 = (text: string) => string;

const MAX_PROBLEMS = 20;
const STEP_ID = /^[a-z][a-z0-9_-]{0,39}$/;
const TOOL_NAME = /^[a-z][a-z0-9_]{0,39}$/;
const PARAM_NAME = /^[a-z][a-z0-9_]{0,29}$/;
const ARG_KEY = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const DIGEST = /^[0-9a-f]{64}$/;
/** A place in the arguments of a step: names and numbers, each after a slash (`/items/0`). */
const PLACE = /^(\/[A-Za-z0-9_]+)+$/;
const BROKEN_TEXT = /[\p{Cs}\r]/u;
const LINE_MARKS = /[\n\t]/;
const STEP_RISK_SET: ReadonlySet<string> = new Set(STEP_RISKS);

type Raw = Readonly<Record<string, unknown>>;

function isPlainObject(value: unknown): value is Raw {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** A name that an object of the language already has (`constructor`, `toString`): taken as a key or as the name of a parameter it would be read as what it is not. */
function isReserved(name: string): boolean {
  return name in Object.prototype;
}

function fitsIn(text: string, max: number): boolean {
  if (text.length <= max) return true;
  if (text.length > max * 2) return false;
  return Array.from(text).length <= max;
}

interface TextRule {
  readonly max: number;
  /** One line with nothing at either end, and not empty: a name, a label, a choice. */
  readonly oneLine?: true;
}

/** What is wrong with a text: too long (as a person counts: a character outside the first plane is one), or empty, hidden, broken, or not on one line where it must be. */
function textFault(text: string, rule: TextRule): 'too-long' | 'bad-text' | null {
  if (!fitsIn(text, rule.max)) return 'too-long';
  if (BROKEN_TEXT.test(text) || countHidden(text) > 0) return 'bad-text';
  if (
    rule.oneLine === true &&
    (text.length === 0 || text !== text.trim() || LINE_MARKS.test(text))
  ) {
    return 'bad-text';
  }
  return null;
}

class Reader {
  readonly problems: WorkflowProblem[] = [];

  add(code: WorkflowProblemCode, at: string): void {
    if (this.problems.length < MAX_PROBLEMS) this.problems.push({ code, at });
  }

  /** An object of known fields: unknown ones are a problem (at the object), and every field that is read is read from what the object owns. */
  object(value: unknown, at: string, known: readonly string[]): Raw | null {
    if (!isPlainObject(value)) {
      this.add(value === undefined ? 'missing-field' : 'wrong-type', at);
      return null;
    }
    if (Object.keys(value).some((key) => !known.includes(key))) this.add('unknown-field', at);
    return value;
  }

  text(value: unknown, at: string, rule: TextRule): string | null {
    if (typeof value !== 'string') {
      this.add(value === undefined ? 'missing-field' : 'wrong-type', at);
      return null;
    }
    const fault = textFault(value, rule);
    if (fault !== null) this.add(fault, at);
    return fault === null ? value : null;
  }

  /** A field that may be left out: it is read when it is there. */
  optional<T>(
    raw: Raw,
    key: string,
    at: string,
    read: (value: unknown, at: string) => T | null,
  ): T | undefined | null {
    if (!Object.hasOwn(raw, key)) return undefined;
    return read(raw[key], at === '' ? key : `${at}.${key}`);
  }

  array(value: unknown, at: string, max: number): readonly unknown[] | null {
    if (!Array.isArray(value)) {
      this.add(value === undefined ? 'missing-field' : 'wrong-type', at);
      return null;
    }
    if (value.length > max) {
      this.add('too-many', at);
      return null;
    }
    return value as readonly unknown[];
  }
}

function field(raw: Raw, key: string): unknown {
  return Object.hasOwn(raw, key) ? raw[key] : undefined;
}

// --- The arguments of a step ---------------------------------------------------------------------------------------------------------------------------------

interface ArgContext {
  nodes: number;
  /** The places and names of the nodes of parameters that were found, to be checked against the parameters that are declared. */
  readonly refs: { readonly name: string; readonly at: string }[];
}

export function isParamRef(node: ArgNode): node is ParamRef {
  return (
    typeof node === 'object' &&
    node !== null &&
    !Array.isArray(node) &&
    Object.hasOwn(node, 'param')
  );
}

function readArgNode(
  reader: Reader,
  value: unknown,
  depth: number,
  at: string,
  context: ArgContext,
): ArgNode | undefined {
  context.nodes += 1;
  if (context.nodes > WORKFLOW_LIMITS.argNodes) {
    if (context.nodes === WORKFLOW_LIMITS.argNodes + 1) reader.add('too-many', at);
    return undefined;
  }
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (Number.isFinite(value)) return value;
    reader.add('wrong-type', at);
    return undefined;
  }
  if (typeof value === 'string') {
    const fault = textFault(value, { max: WORKFLOW_LIMITS.textChars });
    if (fault === null) return value;
    reader.add(fault, at);
    return undefined;
  }
  if (Array.isArray(value))
    return readArgArray(reader, value as readonly unknown[], depth, at, context);
  if (isPlainObject(value)) return readArgObjectOrRef(reader, value, depth, at, context);
  reader.add('wrong-type', at);
  return undefined;
}

function readArgArray(
  reader: Reader,
  items: readonly unknown[],
  depth: number,
  at: string,
  context: ArgContext,
): ArgNode | undefined {
  if (depth > WORKFLOW_LIMITS.argDepth) {
    reader.add('too-deep', at);
    return undefined;
  }
  if (items.length > WORKFLOW_LIMITS.argItems) {
    reader.add('too-many', at);
    return undefined;
  }
  const read: ArgNode[] = [];
  let whole = true;
  for (let index = 0; index < items.length; index += 1) {
    const item = readArgNode(reader, items[index], depth + 1, `${at}/${index}`, context);
    if (item === undefined) whole = false;
    else read.push(item);
  }
  return whole ? read : undefined;
}

function readArgObjectOrRef(
  reader: Reader,
  raw: Raw,
  depth: number,
  at: string,
  context: ArgContext,
): ArgNode | undefined {
  if (Object.hasOwn(raw, 'param')) {
    const name = raw['param'];
    if (
      Object.keys(raw).length === 1 &&
      typeof name === 'string' &&
      PARAM_NAME.test(name) &&
      !isReserved(name)
    ) {
      context.refs.push({ name, at });
      return { param: name };
    }
    reader.add('bad-reference', at);
    return undefined;
  }
  return readArgObject(reader, raw, depth, at, context);
}

function readArgObject(
  reader: Reader,
  raw: Raw,
  depth: number,
  at: string,
  context: ArgContext,
): ArgObject | undefined {
  if (depth > WORKFLOW_LIMITS.argDepth) {
    reader.add('too-deep', at);
    return undefined;
  }
  const keys = Object.keys(raw);
  if (keys.length > WORKFLOW_LIMITS.argKeys) {
    reader.add('too-many', at);
    return undefined;
  }
  const read: Record<string, ArgNode> = {};
  let whole = true;
  for (const key of keys) {
    if (!ARG_KEY.test(key) || isReserved(key)) {
      reader.add('bad-name', at);
      whole = false;
      continue;
    }
    const node = readArgNode(reader, raw[key], depth + 1, `${at}/${key}`, context);
    if (node === undefined) whole = false;
    else read[key] = node;
  }
  return whole ? read : undefined;
}

/** The node that a place (`/items/0`) names in the arguments, or undefined. */
function nodeAt(args: ArgObject, place: string): ArgNode | undefined {
  let node: ArgNode | undefined = args;
  for (const part of place.slice(1).split('/')) {
    if (Array.isArray(node)) {
      const items: readonly ArgNode[] = node;
      node = /^(0|[1-9]\d*)$/.test(part) ? items[Number(part)] : undefined;
    } else if (typeof node === 'object' && node !== null && !isParamRef(node)) {
      const keyed = node as { readonly [key: string]: ArgNode };
      node = Object.hasOwn(keyed, part) ? keyed[part] : undefined;
    } else {
      return undefined;
    }
    if (node === undefined) return undefined;
  }
  return node;
}

function isLiteral(node: ArgNode): node is ArgLiteral {
  return node === null || typeof node !== 'object';
}

/** The literal that a place (`/items/0`) names in the arguments of a step, or undefined when it names no literal (a place that is not there, or a node of a parameter, a list, an object). */
export function literalAt(args: ArgObject, place: string): ArgLiteral | undefined {
  if (!PLACE.test(place)) return undefined;
  const node = nodeAt(args, place);
  return node !== undefined && isLiteral(node) ? node : undefined;
}

/**
 * The places of every text and number in the arguments of a step, sorted as the places of `derived` are: what a file that was imported says of which of them a model copied is not believed (a file may say
 * that none was), so each of them is asked about. A parameter is no literal (its value is asked of the user when the workflow is run), and a flag or a null copies no text.
 */
export function literalPlaces(args: ArgObject): string[] {
  const places: string[] = [];
  const walk = (node: ArgNode, place: string): void => {
    if (Array.isArray(node)) {
      node.forEach((item, index) => walk(item as ArgNode, `${place}/${String(index)}`));
    } else if (typeof node === 'object' && node !== null) {
      if (isParamRef(node)) return;
      for (const [key, inner] of Object.entries(node as { readonly [key: string]: ArgNode })) {
        walk(inner, `${place}/${key}`);
      }
    } else if (typeof node === 'string' || typeof node === 'number') {
      places.push(place);
    }
  };
  walk(args, '');
  return places.sort();
}

function readDerived(
  reader: Reader,
  value: unknown,
  args: ArgObject,
  at: string,
): readonly string[] | null {
  const items = reader.array(value, at, WORKFLOW_LIMITS.argNodes);
  if (items === null) return null;
  const places: string[] = [];
  for (const item of items) {
    if (typeof item !== 'string' || literalAt(args, item) === undefined) {
      reader.add('bad-derived', at);
      return null;
    }
    places.push(item);
  }
  places.sort();
  if (places.some((place, index) => index > 0 && place === places[index - 1])) {
    reader.add('bad-derived', at);
    return null;
  }
  return places;
}

// --- The parameters -----------------------------------------------------------------------------------------------------------------------------------------

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function readLabelled(
  reader: Reader,
  raw: Raw,
  at: string,
): { name: string; label: string } | null {
  const name = field(raw, 'name');
  const label = reader.text(field(raw, 'label'), `${at}.label`, {
    max: WORKFLOW_LIMITS.nameChars,
    oneLine: true,
  });
  if (typeof name !== 'string' || !PARAM_NAME.test(name) || isReserved(name)) {
    reader.add(name === undefined ? 'missing-field' : 'bad-name', `${at}.name`);
    return null;
  }
  return label === null ? null : { name, label };
}

function readTextParam(
  reader: Reader,
  raw: Raw,
  at: string,
  base: { name: string; label: string },
): Param | null {
  let maxChars: number | undefined;
  if (Object.hasOwn(raw, 'maxChars')) {
    const limit = raw['maxChars'];
    if (
      typeof limit !== 'number' ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > WORKFLOW_LIMITS.textChars
    ) {
      reader.add('bad-param', `${at}.maxChars`);
      return null;
    }
    maxChars = limit;
  }
  const given = field(raw, 'default');
  let text: string | undefined;
  if (given !== undefined) {
    if (typeof given !== 'string') {
      reader.add('wrong-type', `${at}.default`);
      return null;
    }
    const fault = textFault(given, { max: maxChars ?? WORKFLOW_LIMITS.textChars });
    if (fault !== null) {
      reader.add(fault === 'too-long' ? 'bad-param' : fault, `${at}.default`);
      return null;
    }
    text = given;
  }
  return {
    ...base,
    type: 'text',
    ...(text === undefined ? {} : { default: text }),
    ...(maxChars === undefined ? {} : { maxChars }),
  };
}

function readNumberParam(
  reader: Reader,
  raw: Raw,
  at: string,
  base: { name: string; label: string },
): Param | null {
  const bounds: { min?: number; max?: number } = {};
  for (const key of ['min', 'max'] as const) {
    if (!Object.hasOwn(raw, key)) continue;
    const bound = raw[key];
    if (!isFiniteNumber(bound)) {
      reader.add('bad-param', `${at}.${key}`);
      return null;
    }
    bounds[key] = bound;
  }
  if (bounds.min !== undefined && bounds.max !== undefined && bounds.min > bounds.max) {
    reader.add('bad-param', at);
    return null;
  }
  const given = field(raw, 'default');
  if (given !== undefined) {
    const inside =
      isFiniteNumber(given) &&
      (bounds.min === undefined || given >= bounds.min) &&
      (bounds.max === undefined || given <= bounds.max);
    if (!inside) {
      reader.add(typeof given === 'number' ? 'bad-param' : 'wrong-type', `${at}.default`);
      return null;
    }
  }
  return {
    ...base,
    type: 'number',
    ...(given === undefined ? {} : { default: given }),
    ...bounds,
  };
}

function readBooleanParam(
  reader: Reader,
  raw: Raw,
  at: string,
  base: { name: string; label: string },
): Param | null {
  const given = field(raw, 'default');
  if (given !== undefined && typeof given !== 'boolean') {
    reader.add('wrong-type', `${at}.default`);
    return null;
  }
  return { ...base, type: 'boolean', ...(given === undefined ? {} : { default: given }) };
}

function readChoiceParam(
  reader: Reader,
  raw: Raw,
  at: string,
  base: { name: string; label: string },
): Param | null {
  const items = reader.array(field(raw, 'options'), `${at}.options`, WORKFLOW_LIMITS.choices);
  if (items === null) return null;
  const options: string[] = [];
  for (let index = 0; index < items.length; index += 1) {
    const option = reader.text(items[index], `${at}.options[${index}]`, {
      max: WORKFLOW_LIMITS.nameChars,
      oneLine: true,
    });
    if (option === null) return null;
    options.push(option);
  }
  if (options.length < 2 || new Set(options).size !== options.length) {
    reader.add(options.length < 2 ? 'bad-param' : 'duplicate', `${at}.options`);
    return null;
  }
  const given = field(raw, 'default');
  if (given !== undefined && (typeof given !== 'string' || !options.includes(given))) {
    reader.add(typeof given === 'string' ? 'bad-param' : 'wrong-type', `${at}.default`);
    return null;
  }
  return {
    ...base,
    type: 'choice',
    options,
    ...(given === undefined ? {} : { default: given }),
  };
}

const PARAM_FIELDS: Readonly<Record<string, readonly string[]>> = {
  text: ['name', 'label', 'type', 'default', 'maxChars'],
  number: ['name', 'label', 'type', 'default', 'min', 'max'],
  boolean: ['name', 'label', 'type', 'default'],
  choice: ['name', 'label', 'type', 'options', 'default'],
};

function readParam(reader: Reader, value: unknown, at: string): Param | null {
  if (!isPlainObject(value)) {
    reader.add(value === undefined ? 'missing-field' : 'wrong-type', at);
    return null;
  }
  const type = field(value, 'type');
  const known =
    typeof type === 'string' && Object.hasOwn(PARAM_FIELDS, type) ? PARAM_FIELDS[type] : undefined;
  if (known === undefined) {
    reader.add(type === undefined ? 'missing-field' : 'wrong-type', `${at}.type`);
    return null;
  }
  const raw = reader.object(value, at, known);
  const base = raw === null ? null : readLabelled(reader, raw, at);
  if (raw === null || base === null) return null;
  switch (type) {
    case 'text':
      return readTextParam(reader, raw, at, base);
    case 'number':
      return readNumberParam(reader, raw, at, base);
    case 'boolean':
      return readBooleanParam(reader, raw, at, base);
    default:
      return readChoiceParam(reader, raw, at, base);
  }
}

// --- The steps and the workflow ------------------------------------------------------------------------------------------------------------------------------

const STEP_FIELDS = ['id', 'tool', 'args', 'intent', 'maxRisk', 'derived'] as const;

function readName(reader: Reader, value: unknown, at: string, pattern: RegExp): string | null {
  if (typeof value === 'string' && pattern.test(value)) return value;
  reader.add(value === undefined ? 'missing-field' : 'bad-name', at);
  return null;
}

function readStep(
  reader: Reader,
  value: unknown,
  at: string,
  context: ArgContext,
): WorkflowStep | null {
  const raw = reader.object(value, at, STEP_FIELDS);
  if (raw === null) return null;
  const id = readName(reader, field(raw, 'id'), `${at}.id`, STEP_ID);
  const tool = readName(reader, field(raw, 'tool'), `${at}.tool`, TOOL_NAME);
  const risk = field(raw, 'maxRisk');
  if (typeof risk !== 'string' || !STEP_RISK_SET.has(risk)) {
    reader.add(risk === undefined ? 'missing-field' : 'wrong-type', `${at}.maxRisk`);
  }
  const intent = reader.optional(raw, 'intent', at, (given, place) =>
    reader.text(given, place, { max: WORKFLOW_LIMITS.intentChars }),
  );
  const argsValue = field(raw, 'args');
  let args: ArgObject | undefined;
  if (!isPlainObject(argsValue)) {
    reader.add(argsValue === undefined ? 'missing-field' : 'wrong-type', `${at}.args`);
  } else {
    args = readArgObject(reader, argsValue, 0, `${at}.args`, context);
  }
  let derived: readonly string[] | null = [];
  if (Object.hasOwn(raw, 'derived')) {
    derived =
      args === undefined ? null : readDerived(reader, raw['derived'], args, `${at}.derived`);
  }
  if (
    id === null ||
    tool === null ||
    args === undefined ||
    intent === null ||
    derived === null ||
    typeof risk !== 'string' ||
    !STEP_RISK_SET.has(risk)
  ) {
    return null;
  }
  return { id, tool, args, intent: intent ?? '', maxRisk: risk as StepRisk, derived };
}

const WORKFLOW_FIELDS = [
  'format',
  'version',
  'name',
  'description',
  'params',
  'steps',
  'source',
] as const;

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) deepFreeze(inner);
  }
  return value;
}

function readWorkflow(reader: Reader, input: unknown): Workflow | null {
  const raw = reader.object(input, '', WORKFLOW_FIELDS);
  if (raw === null) return null;
  if (field(raw, 'format') !== WORKFLOW_FORMAT)
    reader.add(field(raw, 'format') === undefined ? 'missing-field' : 'wrong-format', 'format');
  if (field(raw, 'version') !== WORKFLOW_VERSION)
    reader.add(field(raw, 'version') === undefined ? 'missing-field' : 'wrong-version', 'version');
  const name = reader.text(field(raw, 'name'), 'name', {
    max: WORKFLOW_LIMITS.nameChars,
    oneLine: true,
  });
  const description = reader.optional(raw, 'description', '', (given, place) =>
    reader.text(given, place, { max: WORKFLOW_LIMITS.descriptionChars }),
  );
  const source = field(raw, 'source');
  if (typeof source !== 'string' || !(WORKFLOW_SOURCES as readonly string[]).includes(source)) {
    reader.add(source === undefined ? 'missing-field' : 'wrong-type', 'source');
  }
  const params = readParams(reader, raw);
  const steps = readSteps(reader, raw, params);
  if (
    reader.problems.length > 0 ||
    name === null ||
    description === null ||
    params === null ||
    steps === null ||
    typeof source !== 'string'
  ) {
    return null;
  }
  return {
    format: WORKFLOW_FORMAT,
    version: WORKFLOW_VERSION,
    name,
    description: description ?? '',
    params,
    steps,
    source: source as WorkflowSource,
  };
}

function readParams(reader: Reader, raw: Raw): readonly Param[] | null {
  if (!Object.hasOwn(raw, 'params')) return [];
  const items = reader.array(field(raw, 'params'), 'params', WORKFLOW_LIMITS.params);
  if (items === null) return null;
  const params: Param[] = [];
  const names = new Set<string>();
  let whole = true;
  for (let index = 0; index < items.length; index += 1) {
    const param = readParam(reader, items[index], `params[${index}]`);
    if (param === null) {
      whole = false;
    } else if (names.has(param.name)) {
      reader.add('duplicate', `params[${index}].name`);
      whole = false;
    } else {
      names.add(param.name);
      params.push(param);
    }
  }
  return whole ? params : null;
}

function readSteps(
  reader: Reader,
  raw: Raw,
  params: readonly Param[] | null,
): readonly WorkflowStep[] | null {
  const items = reader.array(field(raw, 'steps'), 'steps', WORKFLOW_LIMITS.steps);
  if (items === null) return null;
  if (items.length === 0) {
    reader.add('no-steps', 'steps');
    return null;
  }
  // Nodes are checked against the parameters only when those were read: a parameter that is wrong is said once, and not again at every node that names it.
  const declared = params === null ? null : new Set(params.map((param) => param.name));
  const used = new Set<string>();
  const ids = new Set<string>();
  const steps: WorkflowStep[] = [];
  let whole = true;
  for (let index = 0; index < items.length; index += 1) {
    const context: ArgContext = { nodes: 0, refs: [] };
    const at = `steps[${index}]`;
    const step = readStep(reader, items[index], at, context);
    for (const ref of context.refs) {
      if (declared === null) continue;
      if (declared.has(ref.name)) used.add(ref.name);
      else reader.add('unknown-param', ref.at);
    }
    if (step === null) {
      whole = false;
    } else if (ids.has(step.id)) {
      reader.add('duplicate', `${at}.id`);
      whole = false;
    } else {
      ids.add(step.id);
      steps.push(step);
    }
  }
  // What a step that was not read may have named is not known, so a parameter is called unused only when every step was read.
  if (whole && params !== null) {
    params.forEach((param, index) => {
      if (!used.has(param.name)) reader.add('unused-param', `params[${index}]`);
    });
  }
  return whole ? steps : null;
}

/**
 * A workflow that was read from data of any kind (the file of the store, a message of a window): checked, copied, and frozen, with the fields that may be left out
 * (`description`, `params`, `intent`, `derived`) given their value, so that one workflow has one form. Nothing here throws: what cannot be read is a problem. A workflow
 * whose file would be more than `WORKFLOW_LIMITS.fileBytes` (`workflowFileBytes`) is `too-big`: each text and each list has its limit, and the whole has one too, so that what
 * is accepted is what can be exported and read again.
 */
export function parseWorkflow(input: unknown): ParsedWorkflow {
  const reader = new Reader();
  try {
    const workflow = readWorkflow(reader, input);
    if (workflow !== null && reader.problems.length === 0) {
      if (workflowFileBytes(workflow) > WORKFLOW_LIMITS.fileBytes) return failure('too-big', '');
      return { ok: true, workflow: deepFreeze(workflow) };
    }
  } catch {
    return { ok: false, problems: [{ code: 'unreadable', at: '' }] };
  }
  return { ok: false, problems: deepFreeze([...reader.problems]) };
}

// --- Canonical text and digest -------------------------------------------------------------------------------------------------------------------------------

/** The same text for the same data, whatever the order in which the keys were made: the keys are in order of their code units, nothing is spaced, a key that is undefined is not there. */
export function canonicalJson(value: unknown): string {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'string':
      return JSON.stringify(value);
    case 'boolean':
      return value ? 'true' : 'false';
    case 'number':
      if (!Number.isFinite(value)) throw new TypeError('A number that JSON cannot write');
      return JSON.stringify(value);
    case 'object': {
      if (Array.isArray(value))
        return `[${(value as readonly unknown[]).map(canonicalJson).join(',')}]`;
      const record = value as Record<string, unknown>;
      const keys = Object.keys(record)
        .filter((key) => record[key] !== undefined)
        .sort();
      return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
    }
    default:
      throw new TypeError('A value that JSON cannot write');
  }
}

/** What the digest is made of: what the workflow IS, and not where it came from (`source`), so that an export and the import of it have the same digest. */
export function workflowDigestText(workflow: Workflow): string {
  const { format, version, name, description, params, steps } = workflow;
  return canonicalJson({ format, version, name, description, params, steps });
}

export function workflowDigest(workflow: Workflow, sha256: Sha256): string {
  return sha256(workflowDigestText(workflow));
}

/** What the digest adds to the text of a file: `,"digest":"`, the sixty-four digits of a SHA-256, and the closing quote. */
const DIGEST_LINE_BYTES = ',"digest":"'.length + 64 + 1;

/**
 * How many bytes (UTF-8) the text of the file of a workflow has, with its digest (`workflowFileText`): what a file may be is limited in bytes, and a workflow that its file
 * could not be read again from is not one that is accepted (`parseWorkflow`).
 */
export function workflowFileBytes(workflow: Workflow): number {
  const { format, version, name, description, params, steps } = workflow;
  return (
    new TextEncoder().encode(canonicalJson({ format, version, name, description, params, steps }))
      .length + DIGEST_LINE_BYTES
  );
}

/** The text of a file for the export of a workflow: canonical JSON of the workflow, with its digest (a check that the text was not damaged: it signs nothing) and no source. */
export function workflowFileText(workflow: Workflow, sha256: Sha256): string {
  const { format, version, name, description, params, steps } = workflow;
  return canonicalJson({
    format,
    version,
    name,
    description,
    params,
    steps,
    digest: workflowDigest(workflow, sha256),
  });
}

function failure(code: WorkflowProblemCode, at: string): ParsedWorkflow {
  return { ok: false, problems: [{ code, at }] };
}

/**
 * A workflow from the text of a file. A file is not trusted: its size is checked before it is read (`too-big`), it has no source (what it says of itself is not
 * what it is: the workflow that comes of it is `imported`), and its digest, when it has one, must be that of what it holds. A file with no digest (written by hand) is
 * accepted; whether to run it is for the review to say.
 */
export function parseWorkflowFile(text: string, sha256: Sha256): ParsedWorkflow {
  if (typeof text !== 'string') return failure('wrong-type', '');
  if (
    text.length > WORKFLOW_LIMITS.fileBytes ||
    new TextEncoder().encode(text).length > WORKFLOW_LIMITS.fileBytes
  ) {
    return failure('too-big', '');
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return failure('not-json', '');
  }
  if (!isPlainObject(data)) return failure('not-an-object', '');
  if (Object.hasOwn(data, 'source')) return failure('unknown-field', 'source');
  const { digest, ...rest } = data;
  if (digest !== undefined && (typeof digest !== 'string' || !DIGEST.test(digest)))
    return failure('digest-bad', 'digest');
  const parsed = parseWorkflow({ ...rest, source: 'imported' });
  if (!parsed.ok) return parsed;
  if (digest !== undefined && workflowDigest(parsed.workflow, sha256) !== digest)
    return failure('digest-mismatch', 'digest');
  return parsed;
}

// --- The values of the parameters ----------------------------------------------------------------------------------------------------------------------------

export type ResolveProblemCode =
  'missing' | 'wrong-type' | 'too-long' | 'bad-text' | 'out-of-range' | 'not-an-option' | 'unknown';

export interface ResolveProblem {
  /** The name of a parameter of the workflow, or empty for a name that is none. */
  readonly param: string;
  readonly code: ResolveProblemCode;
}

export type ResolvedParams =
  | { readonly ok: true; readonly values: ParamValues }
  | { readonly ok: false; readonly problems: readonly ResolveProblem[] };

function valueProblem(param: Param, value: unknown): ResolveProblemCode | null {
  switch (param.type) {
    case 'text': {
      if (typeof value !== 'string') return 'wrong-type';
      return textFault(value, { max: param.maxChars ?? WORKFLOW_LIMITS.textChars });
    }
    case 'number':
      if (!isFiniteNumber(value)) return 'wrong-type';
      return (param.min !== undefined && value < param.min) ||
        (param.max !== undefined && value > param.max)
        ? 'out-of-range'
        : null;
    case 'boolean':
      return typeof value === 'boolean' ? null : 'wrong-type';
    default:
      if (typeof value !== 'string') return 'wrong-type';
      return param.options.includes(value) ? null : 'not-an-option';
  }
}

/**
 * The value of every parameter of the workflow: what the user gave, or the default. A value that is missing (no default and none given), of the wrong type, too long,
 * with a hidden character in it, outside the limits, or not one of the choices is a problem, and so is a name that the workflow does not have.
 */
export function resolveParams(
  workflow: Workflow,
  given: Readonly<Record<string, unknown>>,
): ResolvedParams {
  const problems: ResolveProblem[] = [];
  const values: [string, ParamValue][] = [];
  for (const param of workflow.params) {
    const value = Object.hasOwn(given, param.name) ? given[param.name] : param.default;
    if (value === undefined) {
      problems.push({ param: param.name, code: 'missing' });
      continue;
    }
    const problem = valueProblem(param, value);
    if (problem === null) values.push([param.name, value as ParamValue]);
    else problems.push({ param: param.name, code: problem });
  }
  const declared = new Set(workflow.params.map((param) => param.name));
  for (const key of Object.keys(given)) {
    if (!declared.has(key) && problems.length < MAX_PROBLEMS)
      problems.push({ param: PARAM_NAME.test(key) ? key : '', code: 'unknown' });
  }
  return problems.length > 0
    ? { ok: false, problems }
    : { ok: true, values: Object.fromEntries(values) };
}

export type ResolvedArg =
  ArgLiteral | readonly ResolvedArg[] | { readonly [key: string]: ResolvedArg };
export type ResolvedArgs = { readonly [key: string]: ResolvedArg };

function substitute(node: ArgNode, values: ParamValues): ResolvedArg | undefined {
  if (isLiteral(node)) return node;
  if (Array.isArray(node)) {
    const items: ResolvedArg[] = [];
    for (const item of node as readonly ArgNode[]) {
      const resolved = substitute(item, values);
      if (resolved === undefined) return undefined;
      items.push(resolved);
    }
    return items;
  }
  if (isParamRef(node)) {
    const name = node.param;
    return Object.hasOwn(values, name) ? values[name] : undefined;
  }
  const entries: [string, ResolvedArg][] = [];
  for (const [key, inner] of Object.entries(node as { readonly [key: string]: ArgNode })) {
    const resolved = substitute(inner, values);
    if (resolved === undefined) return undefined;
    entries.push([key, resolved]);
  }
  return Object.fromEntries(entries);
}

/**
 * The arguments of a step with the value of each parameter in the place of its node: a fresh object that nothing else holds (the workflow is frozen, a tool may not be).
 * A value is put in as it is and is not read again, so that a text that looks like a node, or like a template, stays a text. Null when a node names a parameter that
 * has no value.
 */
export function resolveArgs(args: ArgObject, values: ParamValues): ResolvedArgs | null {
  return (substitute(args, values) as ResolvedArgs | undefined) ?? null;
}
