import { createHash } from 'node:crypto';
import { parseWorkflow, workflowDigest, type Workflow } from '@shared/hive/workflow';
import type {
  ClearOutcome,
  DeleteOutcome,
  RepairOutcome,
  StartFreshOutcome,
} from '@shared/hive/workflowStore';
import { StoreLockedError } from '@shared/storeLocked';
import type { ChatRequest, FinishReason } from '@main/ai/chat';
import type { RunOptions } from '@main/ai/chatRunner';
import { AiError } from '@main/ai/errors';
import type { DraftModel } from '@main/workflows/draft';
import { emptyPhraseFile, type PhraseDocument } from '@main/workflows/phrases';
import { emptyScheduleFile, type ScheduleDocument } from '@main/workflows/schedules';
import { emptyTriggerFile, type TriggerDocument } from '@main/workflows/triggers';
import type { RecorderPorts, SeenSettings } from '@main/workflows/recorder';
import type { RecordedCall } from '@main/hive/workflows/collect';
import type { RecordingView } from '@shared/hive/workflowRecording';
import type { SeenWindow, TriggerWatchDeps } from '@main/workflows/triggerWatch';
import {
  WorkflowWriteError,
  type StoredWorkflow,
  type WorkflowFileName,
  type WorkflowFiles,
} from '@main/workflows/ports';
import { WorkflowStore } from '@main/workflows/store';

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

/**
 * The document of the phrases, in memory, which can be held by a program as the file of it can (it then reads as empty, as a `JsonStore` does, and takes no change, and tells who listens at the first question after it
 * is let go), whose writes can fail to reach the disk, and which can have a copy made at the end of the program that cannot be taken away.
 */
export function fakePhrases() {
  const held = { file: emptyPhraseFile(), locked: false, unsaved: false, exitCopy: false };
  const listeners: Array<() => void> = [];
  let wasLocked = false;
  const readable = (): boolean => {
    if (held.locked) {
      wasLocked = true;
      return false;
    }
    if (wasLocked) {
      wasLocked = false;
      for (const listener of listeners) listener();
    }
    return true;
  };
  const document: PhraseDocument = {
    get: () => (readable() ? held.file : emptyPhraseFile()),
    update: (mutate) => {
      if (!readable()) throw new StoreLockedError();
      const result = mutate(held.file);
      if (result !== undefined) held.file = result;
      return held.file;
    },
    isReady: readable,
    flush: () => Promise.resolve(!held.unsaved),
    assertNoExitSnapshot: () => {
      if (held.exitCopy) throw new Error('a copy is left');
    },
    onRecovered: (listener) => {
      listeners.push(listener);
      return () => void listeners.splice(listeners.indexOf(listener), 1);
    },
  };
  return Object.assign(held, { document });
}

/** A model that answers a request for a draft (LE-05) with the calls that the test sets, after the gate when there is one; a request that is ended is ended as the runner ends one. */
export function fakeModel() {
  const held = {
    available: true,
    calls: [] as Array<{ name: string; args: unknown }>,
    fails: null as Error | null,
    wait: null as Promise<void> | null,
    /** A model that goes on to answer a request that was ended. */
    deaf: false,
    /** Why the model says that it stopped. */
    finish: 'tool-calls' as FinishReason,
    /** What happens when the model is asked, before it answers. */
    asked: () => undefined as void,
    requests: [] as Array<{ request: ChatRequest; signal: AbortSignal; options?: RunOptions }>,
  };
  const port: DraftModel = {
    isAvailable: () => held.available,
    async *run(request, signal, options) {
      held.requests.push({ request, signal, ...(options === undefined ? {} : { options }) });
      held.asked();
      if (held.wait !== null) {
        const ended = new Promise<void>((resolve) =>
          signal.addEventListener('abort', () => resolve(), { once: true }),
        );
        await (held.deaf ? held.wait : Promise.race([held.wait, ended]));
      }
      if (signal.aborted && !held.deaf) throw new AiError('aborted', 'Cancelled.');
      if (held.fails !== null) throw held.fails;
      for (const [at, call] of held.calls.entries()) {
        const args = JSON.stringify(call.args);
        yield { type: 'tool-call', call: { id: `c${at}`, name: call.name, arguments: args } };
      }
      yield { type: 'done', reason: held.finish };
    },
  };
  return Object.assign(held, { port });
}

/** The document of the times of the workflows (LE-07), in memory, which can be held and can fail to reach the disk as `fakePhrases` can. As a `JsonStore` it is read again at the next question after it was let go, and tells who listens then. */
export function fakeSchedules() {
  const held = { file: emptyScheduleFile(), locked: false, unsaved: false };
  const listeners: Array<() => void> = [];
  let wasLocked = false;
  const readable = (): boolean => {
    if (held.locked) {
      wasLocked = true;
      return false;
    }
    if (wasLocked) {
      wasLocked = false;
      for (const listener of listeners) listener();
    }
    return true;
  };
  const document: ScheduleDocument = {
    get: () => (readable() ? held.file : emptyScheduleFile()),
    update: (mutate) => {
      if (!readable()) throw new StoreLockedError();
      const result = mutate(held.file);
      if (result !== undefined) held.file = result;
      return held.file;
    },
    isReady: readable,
    flush: () => Promise.resolve(!held.unsaved),
    onRecovered: (listener) => {
      listeners.push(listener);
      return () => void listeners.splice(listeners.indexOf(listener), 1);
    },
  };
  return Object.assign(held, { document });
}

/** The document of the triggers of the workflows (LE-08), in memory, which can be held and can fail to reach the disk as `fakeSchedules` can. */
export function fakeTriggers() {
  const held = { file: emptyTriggerFile(), locked: false, unsaved: false, exitCopy: false };
  const listeners: Array<() => void> = [];
  let wasLocked = false;
  const readable = (): boolean => {
    if (held.locked) {
      wasLocked = true;
      return false;
    }
    if (wasLocked) {
      wasLocked = false;
      for (const listener of listeners) listener();
    }
    return true;
  };
  const document: TriggerDocument = {
    get: () => (readable() ? held.file : emptyTriggerFile()),
    update: (mutate) => {
      if (!readable()) throw new StoreLockedError();
      const result = mutate(held.file);
      if (result !== undefined) held.file = result;
      return held.file;
    },
    isReady: readable,
    flush: () => Promise.resolve(!held.unsaved),
    assertNoExitSnapshot: () => {
      if (held.exitCopy) throw new Error('a copy is left');
    },
    onRecovered: (listener) => {
      listeners.push(listener);
      return () => void listeners.splice(listeners.indexOf(listener), 1);
    },
  };
  return Object.assign(held, { document });
}

/** The folders and the windows that the triggers are watched on: no folder has a file and no window is there, unless the test says so. */
export function fakeWatched() {
  const held = {
    folders: new Map<string, { happened: () => void; failed: () => void; files: string[] }>(),
    /** The folders that are watched now. */
    watched: new Set<string>(),
    windows: [] as SeenWindow[],
    looks: 0,
  };
  const ports: Pick<TriggerWatchDeps, 'watchFolder' | 'filesIn' | 'windows'> = {
    watchFolder: (folder, happened, failed) => {
      const files = held.folders.get(folder)?.files ?? [];
      held.folders.set(folder, { happened, failed, files });
      held.watched.add(folder);
      return () => void held.watched.delete(folder);
    },
    filesIn: (folder) => Promise.resolve([...(held.folders.get(folder)?.files ?? [])]),
    windows: () => {
      held.looks += 1;
      return Promise.resolve([...held.windows]);
    },
  };
  return Object.assign(held, { ports });
}

/** A recorder (LE-01, LE-02) that watches nothing: what it noticed is what the test says, and what was asked of it is counted. */
export function fakeRecorder() {
  const held = {
    current: null as RecordingView | null,
    recorded: [] as readonly RecordedCall[],
    /** The programs that were opened for which no app could be found. */
    unresolved: 0,
    startable: true,
    starts: 0,
    /** The last looks of an ending recording take this long. */
    wait: null as Promise<void> | null,
  };
  const port = {
    view: () => held.current,
    start: () => {
      if (!held.startable) return Promise.resolve(false);
      held.starts += 1;
      held.current = { state: 'recording', since: NOW, apps: 0 };
      return Promise.resolve(true);
    },
    finish: async () => {
      if (held.current === null) return null;
      held.current = { ...held.current, state: 'ended' };
      const ended = {
        since: held.current.since,
        calls: held.recorded,
        unresolved: held.unresolved,
      };
      await held.wait;
      return ended;
    },
    discard: () => {
      held.current = null;
    },
  };
  return Object.assign(held, { port, begin: () => port.start() });
}

/** The PC that a recording watches: no window, and settings that stay as they are, unless the test says so. */
export function fakeRecording() {
  const held = {
    windows: [] as Array<{ id: string; app: string | null }>,
    settings: {
      volume: { percent: 40, muted: false },
      brightness: 70,
      theme: 'light',
    } as SeenSettings,
    apps: new Map([['notepad.exe', 'Notepad']]),
  };
  const ports: RecorderPorts = {
    windows: () => Promise.resolve([...held.windows]),
    putAway: () => Promise.resolve([]),
    settings: () => Promise.resolve(held.settings),
    appName: (program) => Promise.resolve(held.apps.get(program) ?? null),
  };
  return Object.assign(held, { ports });
}

/** What the next write of a file does: it puts the file in place, fails before that, fails after it, or waits to be let go on. */
export type Plan =
  'ok' | { fail: unknown } | { replaceThenFail: unknown } | { wait: Promise<void> };

/** A folder in memory whose reads and writes can fail, wait, or stop half way. */
export class FakeWorkflowFiles implements WorkflowFiles {
  readonly stored = new Map<WorkflowFileName, Uint8Array>();
  readonly aside: Array<{ name: WorkflowFileName; bytes: Uint8Array }> = [];
  /** The copies that were kept, in order: the file that was copied, and the bytes that it had then. */
  readonly copies: Array<{ name: WorkflowFileName; bytes: Uint8Array }> = [];
  readonly log: string[] = [];
  /** What the next reads do, one for each: `ok` reads the file as it is, anything else is thrown. Once it is used up, `readFails` says. */
  readonly readScript: Array<'ok' | { fail: unknown }> = [];
  readFails: unknown = null;
  staleError: unknown = null;
  moveAsideError: unknown = null;
  /** Runs once, right before a file is moved aside and after it was looked at: a file that someone else puts in its place at that moment. */
  beforeMove: (() => void) | null = null;
  /** What every copy that is asked fails with, when it is not null: no copy is kept then. */
  copyAsideError: unknown = null;
  /** A copy that is asked waits for this to be settled before it is made. */
  copyWait: Promise<void> | null = null;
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

  moveAside(name: WorkflowFileName, isThis?: (bytes: Uint8Array) => boolean): void {
    this.log.push(`moveAside ${name}`);
    if (this.moveAsideError !== null) raise(this.moveAsideError);
    const bytes = this.stored.get(name);
    if (bytes === undefined) return;
    const run = this.beforeMove;
    this.beforeMove = null;
    run?.();
    const moved = this.stored.get(name);
    if (moved === undefined) return;
    // As the disk adapter does: what is asked about is the file that is moved, and a no gives it its name back.
    if (isThis?.(new Uint8Array(moved)) === false) {
      throw new WorkflowWriteError('refused', `${name} is not the file that was to be put aside`);
    }
    this.aside.push({ name, bytes: moved });
    this.stored.delete(name);
  }

  async copyAside(name: WorkflowFileName): Promise<void> {
    this.log.push(`copyAside ${name}`);
    if (this.copyWait !== null) await this.copyWait;
    // A real copy takes a turn: whatever is asked meanwhile is answered from the file as it is.
    await Promise.resolve();
    if (this.copyAsideError !== null) raise(this.copyAsideError);
    const bytes = this.stored.get(name);
    if (bytes === undefined) return;
    this.copies.push({ name, bytes: new Uint8Array(bytes) });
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

/**
 * A store whose changes that are bound to a revision (`delete`, `clear`, `startFresh`, `repair`) may be asked without one, for the tests that are not about it: the revision is then the one that the
 * store has at the moment that the change is asked, as the page sends the revision of the list that it has just looked at. A test that is about the revision gives it.
 */
export class PageStore extends WorkflowStore {
  override delete(id: string, revision: number = this.revision): Promise<DeleteOutcome> {
    return super.delete(id, revision);
  }

  override clear(revision: number = this.revision): Promise<ClearOutcome> {
    return super.clear(revision);
  }

  override startFresh(revision: number = this.revision): Promise<StartFreshOutcome> {
    return super.startFresh(revision);
  }

  override repair(revision: number = this.revision): Promise<RepairOutcome> {
    return super.repair(revision);
  }
}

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

/** How many literals of 2,000 characters each of the large records has: 160 KB of text, which is less than what a workflow may be (256 KB with its digest). */
const BIG = 80;
/** The most that the last record may have, which makes up what is left: what fits in one step. */
const MOST = 98;

/**
 * Records (numbers from `from` on) that are large and valid, so that the file of them and of `others` is exactly `target` bytes: each is a workflow of 160 KB or a little more, as
 * many of them as fit, and the last has the number of literals, the length of the last literal and the description that make up what is left, all from the real size of the file.
 */
export function bulkyRecords(
  from: number,
  target: number,
  others: readonly StoredWorkflow[],
  sizeOf: (records: readonly StoredWorkflow[]) => number,
): StoredWorkflow[] {
  const make = (n: number, literals: number, last = LITERAL, describe = 0): StoredWorkflow =>
    recordOf(n, parsedOf(bulkyRaw(n, literals, last, describe)));
  const first = make(from, BIG);
  const each = sizeOf([...others, first, make(from + 1, BIG)]) - sizeOf([...others, first]);
  // It begins a little below the number of large records that fit, and adds them one at a time while the smallest of the last still fits with them.
  const bigs = Array.from(
    { length: Math.max(1, Math.floor((target - sizeOf(others)) / each) - 3) },
    (_unused, at) => make(from + at, BIG),
  );
  for (;;) {
    const next = make(from + bigs.length, BIG);
    if (sizeOf([...others, ...bigs, next, make(from + bigs.length + 1, 1, 0)]) > target) break;
    bigs.push(next);
  }
  const n = from + bigs.length;
  const size = (literals: number): number => sizeOf([...others, ...bigs, make(n, literals, 0)]);
  const small = size(1);
  const slope = (size(11) - small) / 10;
  let literals = Math.min(MOST, Math.max(1, Math.floor((target - small) / slope) + 1));
  while (literals > 1 && size(literals) > target) literals -= 1;
  while (literals < MOST && size(literals + 1) <= target) literals += 1;
  const gap = target - size(literals);
  const last = Math.min(gap, LITERAL);
  return [...bigs, make(n, literals, last, gap - last)];
}
