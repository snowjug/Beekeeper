import { createHash } from 'node:crypto';
import { parseWorkflow, workflowDigest, type Workflow } from '@shared/hive/workflow';
import {
  WorkflowWriteError,
  type StoredWorkflow,
  type WorkflowFileName,
  type WorkflowFiles,
} from '@main/workflows/ports';

export const NOW = 1_700_000_000_000;

export const sha256 = (text: string): string =>
  createHash('sha256').update(text, 'utf8').digest('hex');

export type Json = Record<string, unknown>;

/** The data of a workflow that is valid, as the file holds it: no two numbers give the same workflow. */
export function rawWorkflow(n: number, change: (draft: Json) => void = () => undefined): Json {
  const draft: Json = {
    format: 'beekeeper-workflow',
    version: 1,
    name: `Workflow ${n}`,
    description: `What number ${n} is for`,
    params: [],
    steps: [
      {
        id: 's1',
        tool: 'open_app',
        args: { name: `app-${n}` },
        intent: '',
        maxRisk: 'low',
        derived: [],
      },
    ],
    source: 'written',
  };
  change(draft);
  return draft;
}

export function parsedOf(raw: unknown): Workflow {
  const read = parseWorkflow(raw);
  if (!read.ok) throw new Error(`Not a workflow: ${JSON.stringify(read.problems)}`);
  return read.workflow;
}

export function workflowOf(n: number, change: (draft: Json) => void = () => undefined): Workflow {
  return parsedOf(rawWorkflow(n, change));
}

/** The id that record n has: 9 characters. */
export const idOf = (n: number): string => `wf-${String(n).padStart(6, '0')}`;

export function recordOf(n: number, workflow: Workflow = workflowOf(n)): StoredWorkflow {
  return Object.freeze({
    id: idOf(n),
    workflow,
    digest: workflowDigest(workflow, sha256),
    createdAt: NOW + n,
    updatedAt: NOW + n,
  });
}

export const utf8 = (value: string): Uint8Array => new TextEncoder().encode(value);
export const asText = (bytes: Uint8Array | null): string =>
  Buffer.from(bytes ?? []).toString('utf8');

export function raise(reason: unknown): never {
  throw reason;
}

export async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('It was not refused.');
}

export function raised(action: () => unknown): unknown {
  try {
    action();
  } catch (error) {
    return error;
  }
  throw new Error('It did not throw.');
}

/** An error as Node gives one: a code, and a message that holds a path, which must never be passed on. */
export function errno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: open 'C:\\Users\\someone\\workflows.json'`), { code });
}

/** Lets everything that can run without a timer run: all that waits on a promise that is already settled. */
export const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

export interface Gate {
  promise: Promise<void>;
  open: () => void;
}

export function gate(): Gate {
  let open: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

/** What the next write of a file does: it puts the file in place, fails before that, fails after it, or waits to be let go on. */
export type Plan =
  'ok' | { fail: unknown } | { replaceThenFail: unknown } | { wait: Promise<void> };

/** A folder in memory whose reads and writes can fail, wait, or stop half way. */
export class FakeWorkflowFiles implements WorkflowFiles {
  readonly stored = new Map<WorkflowFileName, Uint8Array>();
  readonly aside: Array<{ name: WorkflowFileName; bytes: Uint8Array }> = [];
  readonly log: string[] = [];
  /** What the next reads do, one for each: `ok` reads the file as it is, anything else is thrown. Once it is used up, `readFails` says. */
  readonly readScript: Array<'ok' | { fail: unknown }> = [];
  readFails: unknown = null;
  staleError: unknown = null;
  moveAsideError: unknown = null;
  staleCalls = 0;
  /** The files whose write asked whether it may put the file in place, in the order of the questions. */
  readonly asked: WorkflowFileName[] = [];
  active = 0;
  maxActive = 0;
  private readonly plans = new Map<WorkflowFileName, Plan[]>();

  plan(name: WorkflowFileName, ...next: Plan[]): void {
    this.plans.set(name, [...(this.plans.get(name) ?? []), ...next]);
  }

  seed(name: WorkflowFileName, text: string | Uint8Array): void {
    this.stored.set(name, typeof text === 'string' ? utf8(text) : new Uint8Array(text));
  }

  text(name: WorkflowFileName = 'workflows.json'): string | null {
    const bytes = this.stored.get(name);
    return bytes === undefined ? null : asText(bytes);
  }

  read(name: WorkflowFileName): Uint8Array | null {
    this.log.push(`read ${name}`);
    const next = this.readScript.shift();
    if (next !== undefined && next !== 'ok') raise(next.fail);
    if (next === undefined && this.readFails !== null) raise(this.readFails);
    const bytes = this.stored.get(name);
    return bytes === undefined ? null : new Uint8Array(bytes);
  }

  async write(name: WorkflowFileName, data: Uint8Array, mayReplace?: () => boolean): Promise<void> {
    this.log.push(`write ${name}`);
    this.active += 1;
    this.maxActive = Math.max(this.maxActive, this.active);
    try {
      const plan = this.plans.get(name)?.shift() ?? 'ok';
      if (plan !== 'ok' && 'wait' in plan) await plan.wait;
      // As the disk adapter does: the one who writes is asked right before the file is put in place, and a no puts nothing in place.
      this.asked.push(name);
      if (mayReplace?.() === false) {
        throw new WorkflowWriteError('refused', `${name} was not put in place`);
      }
      if (plan !== 'ok' && 'fail' in plan) throw plan.fail;
      this.stored.set(name, new Uint8Array(data));
      this.log.push(`replaced ${name}`);
      if (plan !== 'ok' && 'replaceThenFail' in plan) throw plan.replaceThenFail;
    } finally {
      this.active -= 1;
    }
  }

  moveAside(name: WorkflowFileName): void {
    this.log.push(`moveAside ${name}`);
    if (this.moveAsideError !== null) raise(this.moveAsideError);
    const bytes = this.stored.get(name);
    if (bytes === undefined) return;
    this.aside.push({ name, bytes });
    this.stored.delete(name);
  }

  removeStale(): void {
    this.log.push('removeStale');
    this.staleCalls += 1;
    if (this.staleError !== null) raise(this.staleError);
  }

  writes(): string[] {
    return this.log.filter((line) => line.startsWith('write ') || line.startsWith('replaced '));
  }

  reads(): number {
    return this.log.filter((line) => line.startsWith('read ')).length;
  }
}

const LITERAL = 2000;

/** A workflow of `literals` text literals of 2,000 characters, the last of them `last` long, and a description of `describe` characters: large, and valid (at most 98 literals in a step). */
function bulkyRaw(n: number, literals: number, last: number, describe: number): Json {
  const steps: Json[] = [];
  let made = 0;
  while (made < literals) {
    const take = Math.min(literals - made, 98);
    const lists: Record<string, string[]> = {};
    for (const [key, count] of [
      ['a', Math.min(take, 49)],
      ['b', take - 49],
    ] as const) {
      if (count <= 0) continue;
      lists[key] = Array.from({ length: count }, () => {
        made += 1;
        return 'x'.repeat(made === literals ? last : LITERAL);
      });
    }
    steps.push({
      id: `s${steps.length + 1}`,
      tool: 'open_app',
      args: lists,
      intent: '',
      maxRisk: 'low',
      derived: [],
    });
  }
  return rawWorkflow(n, (draft) => {
    draft['steps'] = steps;
    draft['description'] = 'd'.repeat(describe);
  });
}

/**
 * A record (number n) that is large and valid, so that the file of it and of `others` is exactly `target` bytes: the number of literals is searched for with the real size of the
 * file, and the last literal and the description make up what is left.
 */
export function bulkyRecord(
  n: number,
  target: number,
  others: readonly StoredWorkflow[],
  sizeOf: (records: readonly StoredWorkflow[]) => number,
): StoredWorkflow {
  const make = (literals: number, last: number, describe: number): StoredWorkflow =>
    recordOf(n, parsedOf(bulkyRaw(n, literals, last, describe)));
  const size = (literals: number): number => sizeOf([...others, make(literals, 0, 0)]);
  const small = size(1);
  const slope = (size(200) - small) / 199;
  let literals = Math.max(1, Math.floor((target - small) / slope) + 1);
  while (literals > 1 && size(literals) > target) literals -= 1;
  while (size(literals + 1) <= target) literals += 1;
  const gap = target - size(literals);
  const last = Math.min(gap, LITERAL);
  return make(literals, last, gap - last);
}
