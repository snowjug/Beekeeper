/**
 * The runtime of the bees: it hands one part of a request to a bee, which is a task of its own for Guardian under the limits of its role, and gives the answer back to the
 * Queen. It is the one place where a bee is made, so everything that must hold for every bee holds here, in code:
 *
 * - **Only the Queen hands parts over, and she does it through `delegate`.** A bee has no `delegate` and no `ask_user` (what it needs from the user it says in its answer, and the
 *   Queen asks), so the depth is one, and nobody can make a crowd of bees from inside a bee. At most six parts are handed over in a task, one at a time.
 * - **A bee is the same request.** Its task shares the tree of the Queen's (taint, privacy, the memories that were given, what the user said no to, one question at a time), it
 *   starts with a copy of the permissions that the user gave so far, and it is held to the limits of its role by the gate for every step (`limitsOf`). Its toolbox is the tools of
 *   its role and its runner is its own, so a tool that is not its role's is not there to be called, and the gate would refuse it if it were.
 * - **Words are not trusted by being passed on.** A bee is told the user's request as the user said it, and the Queen's note after it, as a note that does not widen the request
 *   (and the note is looked at for orders, as everything that a model writes may be). What a bee answers comes back to the Queen inside an untrusted block, scanned, and a finding
 *   taints the whole request.
 * - **A bee ends cleanly.** Its signal is aborted before its task is ended, whatever way it ended; a stop of the Queen's task is a stop of the bee; a pause holds it as it holds the
 *   Queen, and the changes that the user makes to the request reach it. What a bee spends is spent from the Queen's budget: its tool calls come from the same pool, and its time
 *   cannot run past what is left of the Queen's.
 * - **A bee leaves no words in the audit log or on the card but fixed ones:** its task begins with words of ours (never the note), and what its steps show on the timeline is
 *   what a step always shows.
 */
import { failureForLog } from '@shared/failure';
import type { AnswerMode } from '@shared/ai/settings';
import { singleLine, stripHidden } from '@shared/guardian/text';
import { limitsOf, mayRunBeside, type AgentRole } from '@shared/hive/agents/roles';
import type { AgentMode } from '@shared/hive/settings';
import type { AgentState } from '@shared/hive/task';
import type { Logger } from '@shared/logger';
import type { z } from 'zod';
import type { ToolCall } from '../../ai/chat';
import type { RunOptions } from '../../ai/chatRunner';
import type { GuardTask, TaskInfo } from '../../guardian/gate';
import { StopError, type StopSource } from '../../guardian/stop';
import { childTaskId } from '../../guardian/tree';
import {
  runPlan,
  type PlanBudget,
  type PlanControl,
  type PlanEvent,
  type PlannerModel,
  type PlanInput,
  type PlanResult,
} from '../queen/planner';
import { anyForget, FORGOTTEN_SAID } from '../queen/forgetting';
import { watchForOrders } from '../queen/watch';
import type { StepOutcome, ToolRunner } from '../tools/executor';
import type { Toolbox } from '../tools/toolbox';
import { describeArgsProblem, type Forget } from '../tools/types';
import {
  DELEGATE,
  DELEGATE_MANY,
  delegateArgs,
  delegateManyArgs,
  MAX_NOTE_CHARS,
} from './delegate';
import type { DelegateArgs } from './delegate';
import { TaskContext, mayRead, type ContextResult } from './context';
import { agentPrompt, briefingOf } from './prompt';

/** The most parts of one task that are handed over, whatever the bees did with them. */
export const MAX_DELEGATIONS = 6;
/** The most of the request (with what the user said after it) that a bee is told, and that its steps are held against: the manager keeps far less than this, so nothing that the user said is left out. A request that has grown beyond it is not handed over: it is never cut. */
export const MAX_REQUEST_CHARS = 16_000;
/** The most of what a bee answers that the Queen is told. */
export const MAX_ANSWER_CHARS = 1500;
/** The answer of a bee whose role tells of what it found at length (`AgentRole.longAnswer`): what the Queen is told of it, and keeps to pass on. */
export const LONG_ANSWER_CHARS = 4000;

const BROKEN = 'The bee ran into a problem and could not finish its part.';
const NO_TIME = 'There is no time left in this task to hand a part to a bee.';
const OFF = 'Handing parts of a task to other bees is switched off, so do it yourself.';
const BUSY =
  'A bee is working on a part already: wait for its answer before you hand over another.';
const TOO_LONG =
  'The request, with what the user said since, has grown too long to hand a part of it to a bee, so do this part yourself.';
const CHANGED =
  'A bee that was asked for was changed or taken away while the parts were being prepared, so none of them began. Hand the parts over again.';

/** The tools of a bee and what runs them. */
export interface AgentKit {
  toolbox: Toolbox;
  runTool: ToolRunner;
}

export interface AgentRuntimeDeps {
  /** Makes the task that Guardian holds a bee to. */
  gate: { beginTask(info: TaskInfo): GuardTask };
  model: PlannerModel;
  /** The tools of a role and the runner that runs only them under the gate, or null when the role cannot be had now. */
  kit: (role: AgentRole) => AgentKit | null;
  /** The bees that may be asked for, in order. */
  roles: () => readonly AgentRole[];
  /** Whether the Queen may hand parts over at all: the switch of the settings, asked at every call. */
  enabled: () => boolean;
  /** How the user chose that tasks think (`ai.agentMode`), asked when a part is handed over. Without it the careful models are the user's choice, as it was. */
  thinking?: () => AgentMode;
  newId: () => string;
  now: () => Date;
  logger: Logger;
}

type Memory = NonNullable<PlanInput['memory']>;

/** What the runtime needs of one run of the Queen: handed over by whoever runs her. */
export interface DelegationRun {
  /** The task of the Queen. */
  task: GuardTask;
  /** What the user asked for, as they said it: every bee is told it first. Read when a bee begins, so that what the user changed before that is in it. */
  request: () => string;
  /** The pause and the clock of the Queen's task: a bee is held as she is, and its time is part of hers. */
  control: PlanControl;
  /** What the Queen may spend: a bee's tool calls and time are taken from it. */
  budget: PlanBudget;
  /** How many tool calls the Queen herself has made so far (the calls that handed parts over included): what a bee may spend is what is left of the budget after them and after the other bees. */
  spent: () => number;
  emit: (event: PlanEvent) => void;
  /** What the user changes in the request after a bee began, read by the bee: each call gives a reader that starts at the end of what was said before. */
  amendmentsFrom: () => () => string[];
  /** The memories of the user that match the request, as the block that a model is given, or nothing. Only the Memory Bee is given it. */
  memory?: Memory;
  /** What a tool of a bee read looked like orders, or could not be read at all. */
  onOrders: () => void;
  /** A bee waits for the user to answer a question of Guardian's, or no longer does. */
  onWaiting?: (waiting: boolean) => void;
  /** A part was handed over: told before the bee begins, so that what the task did is not taken for all of what was done (see the draft of a workflow). */
  onDelegated?: () => void;
}

/** What is counted for one run of the Queen: the parts that were handed over, the tool calls that the bees spent and have been given, and which bees work and wait. */
interface Counted {
  delegations: number;
  childCalls: number;
  /** How many bees are at work, how many of them wait for the user, and what the Queen's run was last told: the task waits only while every bee that works does. */
  running: number;
  waiting: number;
  reportedWaiting: boolean;
  busy: boolean;
  counts: Map<string, number>;
  /** What the bees of this run found, for the Queen to pass on by name. */
  context: TaskContext;
  /** How the user chose that tasks think, as it was when the task began: a task does not change its mind, and its bees think as the Queen does. */
  thinking: AgentMode;
}

type Handler = (call: ToolCall, signal: AbortSignal, carried?: Forget) => Promise<StepOutcome>;

/** What the Queen is given for one run of hers: one part by itself, or two or three at the same time. */
export interface DelegationHandlers {
  delegate: Handler;
  delegateMany: Handler;
}

/** What has been planned in one call and not yet handed over: the parts that come after are planned with these counted as spent. */
interface Pending {
  delegations: number;
  calls: number;
}
const NOTHING_PENDING: Pending = { delegations: 0, calls: 0 };

/** A part that was checked: the bee, what it needs and what it may spend, and not yet handed over. */
interface Draft {
  role: AgentRole;
  kit: AgentKit;
  /** As the Queen wrote it: cleaned and looked at for orders when the part is handed over. */
  note: string;
  inputs: readonly ContextResult[];
  calls: number;
  /** How the bee thinks about its part (AI-05). */
  mode: AnswerMode;
  /** The bee began with the quick models and may turn to the careful ones when its part goes badly: the user chose automatic. */
  escalates: boolean;
  memory?: Memory;
}

/** One part that is handed over: the bee, its tools, who it is in this task, the note, and what it may spend. */
interface Part {
  role: AgentRole;
  kit: AgentKit;
  /** "scout-1": the role and the number of the bee of that role in this task. */
  id: string;
  note: string;
  budget: PlanBudget;
  /** The answers of earlier bees that the planner named, as they were kept: given to this bee as data. */
  inputs: readonly ContextResult[];
  mode: AnswerMode;
  escalates: boolean;
  memory?: Memory;
}

function outcome(
  status: StepOutcome['status'],
  summary: string,
  observation: string,
  mayHaveActed = false,
): StepOutcome {
  return {
    tool: DELEGATE,
    status,
    summary,
    observation,
    cards: [],
    ...(mayHaveActed ? { mayHaveActed: true } : {}),
  };
}

const refused = (message: string): StepOutcome =>
  outcome('refused', 'Hand a part to a bee: not done', message);

const stopped = (who: string): StepOutcome =>
  outcome('stopped', `${who}: stopped`, 'The user stopped the task.');

const failed = (message: string): StepOutcome =>
  outcome('failed', 'A bee could not finish', message);

/**
 * How a bee thinks about its part (AI-05): as its role says, or as the Queen asked for the part, and always quick when the user chose the quick models for tasks. It may turn to the careful
 * models when its part goes badly if the user chose automatic and it began quick.
 */
function thinkingOf(
  role: AgentRole,
  asked: AnswerMode | undefined,
  user: AgentMode,
): { mode: AnswerMode; escalates: boolean } {
  const mode = user === 'fast' ? 'fast' : (asked ?? role.mode);
  return { mode, escalates: user === 'auto' && mode === 'fast' };
}

/**
 * The answers of bees that worked together, as one outcome for the step of the Queen: each part's own words, in the order of her parts, and how it went in words of ours. A stop of
 * the task is a stop of all of them; a part that could not finish makes the step one that did not all work, and the answers of the others arrive all the same.
 */
function together(outcomes: readonly StepOutcome[]): StepOutcome {
  const finished = outcomes.filter((one) => one.status === 'done').length;
  const stoppedAll = outcomes.some((one) => one.status === 'stopped');
  const allDone = finished === outcomes.length;
  const forget = anyForget(...outcomes.map((one) => one.forget));
  return {
    tool: DELEGATE_MANY,
    status: stoppedAll ? 'stopped' : allDone ? 'done' : 'failed',
    summary: stoppedAll
      ? 'The bees: stopped'
      : allDone
        ? `${outcomes.length} bees finished`
        : `${finished} of ${outcomes.length} bees finished`,
    observation: stoppedAll
      ? 'The user stopped the task.'
      : outcomes.map((one) => one.observation).join('\n\n'),
    cards: [],
    ...(outcomes.some((one) => one.mayHaveActed === true) ? { mayHaveActed: true } : {}),
    ...(forget === undefined ? {} : { forget }),
    ...(outcomes.every((one) => one.accounted === true) ? { accounted: true as const } : {}),
  };
}

function stopSourceOf(signal: AbortSignal): StopSource {
  const reason: unknown = signal.reason;
  return reason instanceof StopError ? reason.source : 'ui';
}

function stateOf(result: PlanResult): AgentState {
  return result.state === 'succeeded' ? 'done' : result.state === 'failed' ? 'failed' : 'stopped';
}

/** The most characters of what a bee of this role answered that are kept and told. */
const answerBound = (role: AgentRole): number =>
  role.longAnswer !== undefined ? LONG_ANSWER_CHARS : MAX_ANSWER_CHARS;

/** What a bee answered, as it is kept and told: plain words on one line, without what a person cannot see, cut to what the Queen is told. */
function cleanAnswer(answer: string, role: AgentRole): string {
  return singleLine(stripHidden(answer), answerBound(role));
}

/** The memories for the Memory Bee, or nothing; a memory that cannot be read is no memory. */
async function memoryOf(memory: Memory | undefined, logger: Logger): Promise<string | undefined> {
  if (memory === undefined) return undefined;
  try {
    const block = await memory();
    return block === undefined || block === '' ? undefined : block;
  } catch (error) {
    logger.warn(
      'The memories could not be asked for, so the Memory Bee has none',
      failureForLog(error),
    );
    return undefined;
  }
}

/**
 * Whether a bee is still what it was when its part was checked: the roles are made again from the settings at each call, so the one that is made now is not the object that was checked, and is
 * compared by what it holds (a role is plain data). A bee of the user that was changed holds other tools, words or limits; one that was taken away or switched off is not among the roles.
 */
function unchanged(role: AgentRole, live: readonly AgentRole[]): boolean {
  const now = live.find((candidate) => candidate.id === role.id);
  return now !== undefined && (now === role || JSON.stringify(now) === JSON.stringify(role));
}

export class AgentRuntime {
  constructor(private readonly deps: AgentRuntimeDeps) {}

  /** The bees that may be asked for now: none when the switch is off. */
  offered(): readonly AgentRole[] {
    return this.deps.enabled() ? this.deps.roles() : [];
  }

  /** The handler of `delegate` for one run of the Queen: one part, by itself (see `handlersFor`). */
  forRun(run: DelegationRun): Handler {
    return this.handlersFor(run).delegate;
  }

  /**
   * The handlers of `delegate` and `delegate_many` for one run of the Queen: they keep what is counted for that run (how many parts, how many tool calls, what the bees found) and
   * nothing outlives the run. One call at a time, whichever of the two: a bee is not handed a part while others work on theirs.
   */
  handlersFor(run: DelegationRun): DelegationHandlers {
    const counted: Counted = {
      delegations: 0,
      childCalls: 0,
      running: 0,
      waiting: 0,
      reportedWaiting: false,
      busy: false,
      counts: new Map(),
      context: new TaskContext(),
      thinking: this.deps.thinking?.() ?? 'deliberate',
    };
    const guarded =
      (who: string, handle: Handler): Handler =>
      async (call, signal, carried) => {
        if (!this.deps.enabled()) return refused(OFF);
        if (signal.aborted) return stopped(who);
        if (counted.busy) return refused(BUSY);
        counted.busy = true;
        try {
          return await handle(call, signal, carried);
        } finally {
          counted.busy = false;
        }
      };
    return {
      delegate: guarded('The bee', async (call, signal, carried) => {
        const parsed = this.parse(call, delegateArgs);
        if ('status' in parsed) return parsed;
        const planned = await this.plan(run, counted, parsed.data, signal, NOTHING_PENDING, 1);
        if ('status' in planned) return planned;
        // The memories were asked for after the part was checked, and that took time of the task: no bee begins when it is spent.
        if (this.timeLeft(run) <= 0) return refused(NO_TIME);
        return this.work(run, this.commit(run, counted, planned), counted, signal, carried);
      }),
      delegateMany: guarded('The bees', (call, signal, carried) =>
        this.many(run, counted, call, signal, carried),
      ),
    };
  }

  /** What a model sent, checked against what may be sent for the bees that can be asked for now: the data, or the refusal that says what is wrong with it. */
  private parse<Schema extends z.ZodType>(
    call: ToolCall,
    schemaOf: (roles: readonly AgentRole[]) => Schema,
  ): { data: z.infer<Schema> } | StepOutcome {
    const roles = this.deps.roles();
    if (roles.length === 0) return refused('There is no bee that can be asked for now.');
    let raw: unknown;
    try {
      raw = JSON.parse(call.arguments.trim() === '' ? '{}' : call.arguments);
    } catch {
      return refused('The arguments were not valid JSON.');
    }
    const parsed = schemaOf(roles).safeParse(raw);
    if (!parsed.success) return refused(describeArgsProblem(parsed.error));
    return { data: parsed.data };
  }

  /**
   * Two or three parts, handed over at the same time: every one is checked before any begins (a part that cannot be handed over refuses the whole call, and nothing begins), the
   * tool calls that are left are shared between them, and they work together, each as a task of its own. The Queen is given every answer, under its name, in the order of her parts.
   */
  private async many(
    run: DelegationRun,
    counted: Counted,
    call: ToolCall,
    signal: AbortSignal,
    carried?: Forget,
  ): Promise<StepOutcome> {
    const parsed = this.parse(call, delegateManyArgs);
    if ('status' in parsed) return parsed;
    const { jobs } = parsed.data;
    const pending: Pending = { delegations: 0, calls: 0 };
    const planned: Array<Draft | StepOutcome> = [];
    // The tool calls that are left are shared between the parts that can use them: a bee that has no tool (the Memory Bee) takes none, and is not among those that share, whatever its place in the call.
    const roles = this.deps.roles();
    const usesCalls = (job: DelegateArgs): boolean =>
      roles.some((role) => role.id === job.bee && role.budget.maxToolCalls > 0);
    for (const [at, job] of jobs.entries()) {
      const share = Math.max(1, jobs.slice(at).filter(usesCalls).length);
      const made = await this.plan(run, counted, job, signal, pending, share, true);
      // A part that cannot be handed over, or that was stopped, ends the call before anything has begun. One that needs no bee (the Memory Bee with nothing to say) is answered already.
      if ('status' in made && made.status !== 'done') return made;
      planned.push(made);
      if (!('status' in made)) {
        pending.delegations += 1;
        pending.calls += made.calls;
      }
    }
    // The memories of the parts were asked for after the first was checked, and that took time of the task: no bee begins when it is spent, and the call is refused whole.
    if (this.timeLeft(run) <= 0) return refused(NO_TIME);
    // That time is also the time in which the settings may change: a bee of the user that was removed, switched off or given other tools in the meantime is not begun with what it had (the roles are made again from the settings at each call).
    if (!this.deps.enabled()) return refused(OFF);
    const live = this.deps.roles();
    if (planned.some((made) => !('status' in made) && !unchanged(made.role, live))) {
      return refused(CHANGED);
    }
    const parts = planned.map((made) =>
      'status' in made ? made : this.commit(run, counted, made),
    );
    const answers = await Promise.all(
      parts.map((part) =>
        'status' in part
          ? Promise.resolve(part)
          : this.work(run, part, counted, signal, carried).catch((error: unknown) => {
              this.deps.logger.error('A bee ended with an error', failureForLog(error));
              return failed(BROKEN);
            }),
      ),
    );
    return together(answers);
  }

  /**
   * Checks what is asked and what is left to spend, and makes the draft of the part: or says, to the Queen, why not. Nothing that costs anything is done before it is all checked, and
   * what is planned for the parts that came before it in the same call (`pending`) counts as spent. `share` is the number of parts that the tool calls that are left are to be shared
   * between, this one included.
   */
  private async plan(
    run: DelegationRun,
    counted: Counted,
    args: DelegateArgs,
    signal: AbortSignal,
    pending: Pending,
    share: number,
    beside = false,
  ): Promise<Draft | StepOutcome> {
    const role = this.deps.roles().find((candidate) => candidate.id === args.bee);
    if (role === undefined) return refused('There is no such bee.');
    // One desktop and one mouse: what changes things on this PC, or works the screen, works alone.
    if (beside && !mayRunBeside(role)) {
      return refused(
        `The ${role.name} works alone, because it changes things on this PC or uses the screen: hand its part over by itself with delegate.`,
      );
    }

    if (counted.delegations + pending.delegations >= MAX_DELEGATIONS) {
      return refused(
        `${MAX_DELEGATIONS} parts have been handed to bees in this task, which is the most. Do the rest yourself.`,
      );
    }
    const kit = this.deps.kit(role);
    if (kit === null) return refused(`The ${role.name} cannot be asked for now.`);
    // A bee is told the request whole, and its steps are held against it whole (the end of it is where the user's changes to it are): one that has grown too long is not cut, and the part is not handed over.
    if (run.request().length > MAX_REQUEST_CHARS) return refused(TOO_LONG);
    if (this.timeLeft(run) <= 0) return refused(NO_TIME);
    // What is left of the tool calls of the task, less what the parts before this one in the call have been given. (Nobody plans while bees work: one call at a time.)
    const pool = run.budget.maxToolCalls - run.spent() - counted.childCalls - pending.calls;
    const calls = Math.min(role.budget.maxToolCalls, Math.floor(pool / share));
    if (role.budget.maxToolCalls > 0 && calls <= 0) {
      return refused('The tool calls of this task are spent, so no bee can be asked for more.');
    }

    // The answers that the planner passes on by name must be there, and the bee must be one that may be given them: found out before anything is spent, and said in words of ours.
    const inputs = this.inputsOf(counted.context, role, args.inputs ?? []);
    if ('status' in inputs) return inputs;

    // The Memory Bee is given the memories and nothing else: with none that match, there is nothing for it to say, and no model is asked.
    if (role.id === 'memory' && (await memoryOf(run.memory, this.deps.logger)) === undefined) {
      if (signal.aborted) return stopped(role.name);
      return {
        ...outcome(
          'done',
          `${role.name}: nothing to say`,
          'Nothing that Beekeeper remembers matches this request, so the Memory Bee had nothing to say.',
        ),
        // Fixed words: nothing of it expires, so it does not make what a sibling cleared expire again (c-cor 094732 F4).
        accounted: true as const,
      };
    }
    return {
      role,
      kit,
      note: args.note,
      inputs: inputs.results,
      calls,
      ...thinkingOf(role, args.mode, counted.thinking),
      ...(role.id === 'memory' && run.memory !== undefined ? { memory: run.memory } : {}),
    };
  }

  /** What is left of the time of the task now (the active time: what it waits for the user is not counted). */
  private timeLeft(run: DelegationRun): number {
    return run.budget.maxMillis - run.control.elapsedMs();
  }

  /** Hands the part over: it is counted, given its number, and its note is looked at for orders. */
  private commit(run: DelegationRun, counted: Counted, draft: Draft): Part {
    const { role } = draft;
    counted.delegations += 1;
    const number = (counted.counts.get(role.id) ?? 0) + 1;
    counted.counts.set(role.id, number);
    // What a model wrote is looked at for orders before it is handed on, as everything that a model writes may be: a finding taints the whole request. The words that are handed on are the
    // note with its passwords and card numbers hidden, when the user asked for that: they go to another model.
    const written = singleLine(stripHidden(draft.note), MAX_NOTE_CHARS);
    const looked = watchForOrders(run.task, () => run.onOrders()).observe(written, {
      source: 'tool',
      label: 'the planner\u2019s note',
      maxChars: 0,
    });
    const note =
      looked.hidden === undefined ? written : singleLine(looked.hidden.text, MAX_NOTE_CHARS);
    run.onDelegated?.();
    return {
      role,
      kit: draft.kit,
      id: `${role.id}-${number}`,
      note,
      inputs: draft.inputs,
      mode: draft.mode,
      escalates: draft.escalates,
      budget: {
        maxSteps: role.budget.maxSteps,
        maxToolCalls: draft.calls,
        // What is left of the task's time at this moment, and not when the part was checked: asking for the memories in between took some of it.
        maxMillis: Math.min(role.budget.maxMillis, this.timeLeft(run)),
      },
      ...(draft.memory === undefined ? {} : { memory: draft.memory }),
    };
  }

  /** The answers that the planner named, in the order that it named them and each once, or the refusal that says why not (words of ours: nothing of what was found is in it). */
  private inputsOf(
    context: TaskContext,
    role: AgentRole,
    names: readonly string[],
  ): { results: ContextResult[] } | StepOutcome {
    const results: ContextResult[] = [];
    for (const name of new Set(names)) {
      const found = context.get(name);
      if (found === undefined) {
        return refused(
          `There is no answer called ${name}. Answers are named after the bee that gave them, such as scout-1, and only those of this task can be passed on.`,
        );
      }
      if (found.forget?.() === true) {
        return refused(
          `What ${name} found is forgotten now and is not passed on. Do the part without it, or look again.`,
        );
      }
      if (!mayRead(role, found)) {
        return refused(
          `The ${role.name} works with the internet, so what another bee found on this PC cannot be passed to it by name. Hand that part to a bee that stays on this PC, or do it yourself.`,
        );
      }
      results.push(found);
    }
    return { results };
  }

  /** One bee at work: counted as running and its waits for the user counted with the others', whichever way it ends. */
  private async work(
    run: DelegationRun,
    part: Part,
    counted: Counted,
    signal: AbortSignal,
    carried?: Forget,
  ): Promise<StepOutcome> {
    counted.running += 1;
    let waiting = false;
    const waits = (now: boolean): void => {
      if (now === waiting) return;
      waiting = now;
      counted.waiting += now ? 1 : -1;
      this.sayWaiting(run, counted);
    };
    try {
      return await this.beeWork(run, part, counted, signal, waits, carried);
    } finally {
      if (waiting) counted.waiting -= 1;
      counted.running -= 1;
      this.sayWaiting(run, counted);
    }
  }

  /** The Queen's run is told that the task waits for the user only while every bee that works waits for them, and told again when that stops: the time of the user is not the task's. */
  private sayWaiting(run: DelegationRun, counted: Counted): void {
    const all = counted.running > 0 && counted.waiting >= counted.running;
    if (all === counted.reportedWaiting) return;
    counted.reportedWaiting = all;
    run.onWaiting?.(all);
  }

  private async beeWork(
    run: DelegationRun,
    part: Part,
    counted: Counted,
    signal: AbortSignal,
    waits: (waiting: boolean) => void,
    carried?: Forget,
  ): Promise<StepOutcome> {
    const { role, id } = part;
    const child = this.deps.gate.beginTask({
      taskId: childTaskId(run.task.taskId, id),
      actor: role.id,
      // The audit log is on the disk and knows a bee of the user by its id alone (the actor): the name is the user's own word and stays in the settings.
      instruction:
        role.custom === true
          ? 'A part of the task, handed to a bee that the user made'
          : `A part of the task, handed to the ${role.name}`,
      // The Guardian Bee holds a bee's steps against what the user asked, as the Queen's are, and never against the note that the Queen wrote. It is given all of it, the later words of the user included.
      request: () => run.request(),
      tree: run.task.tree,
      agent: limitsOf(role),
      grants: run.task.grants(),
      onWaiting: waits,
    });
    // A stop of the Queen's task is a stop of the bee. (A stop of everything reaches it by itself: its task is registered with the emergency stop.)
    const follow = (): void => child.cancel(stopSourceOf(signal));
    signal.addEventListener('abort', follow, { once: true });
    if (signal.aborted) follow();

    const startedAt = run.control.elapsedMs();
    const control: PlanControl = {
      proceed: () => run.control.proceed(),
      amendments: run.amendmentsFrom(),
      elapsedMs: () => run.control.elapsedMs() - startedAt,
    };
    let acted = false;
    let steps = 0;
    const emit = (event: PlanEvent): void => {
      switch (event.type) {
        case 'step-started':
          steps += 1;
          run.emit({ ...event, agent: id });
          break;
        case 'step-finished':
          if (event.outcome.mayHaveActed === true) acted = true;
          run.emit({ ...event, agent: id });
          break;
        case 'memories':
          run.emit(event);
          break;
        case 'usage':
          // What the requests of the bee came to is the task's to add up, under the name of the bee.
          run.emit({ ...event, agent: id });
          break;
        default:
          // What a bee thinks, which model it asked and what it said on the way are not the card's: the answer comes back to the Queen.
          break;
      }
    };
    const options: RunOptions =
      role.kits.length === 0 ? { mode: part.mode } : { needs: ['tools'], mode: part.mode };

    run.emit({ type: 'agent-started', id, role: role.id, name: role.name });
    let result: PlanResult;
    // Whether the bee's planner came to an end, and so says itself what of what it holds expires.
    let ran = false;
    // What an earlier bee said that is not kept for long is cleared from this bee's conversation when it is due, and from its own answer. So is the note, when the conversation that wrote
    // it held something that expires: it may repeat it.
    const handed = anyForget(carried, ...part.inputs.map((found) => found.forget));
    try {
      result = await runPlan(
        {
          model: this.deps.model,
          toolbox: part.kit.toolbox,
          runTool: (toolCall, task) =>
            part.kit.runTool(
              toolCall,
              watchForOrders(task, () => run.onOrders()),
            ),
          newId: this.deps.newId,
          logger: this.deps.logger,
        },
        child,
        {
          system: agentPrompt(role, this.deps.now()),
          instruction: run.request(),
          briefing: briefingOf(
            part.note,
            // What an earlier bee said, as this bee's own block of data: its words are scanned again here, as any text that a bee reads is.
            part.inputs.map(
              (found) =>
                `The ${found.name} ${found.ok ? 'finished its part' : 'could not finish its part'}; what it said:\n${
                  watchForOrders(child, () => run.onOrders()).observe(found.text, {
                    source: 'tool',
                    label: `the answer of the ${found.name}`,
                    maxChars: LONG_ANSWER_CHARS,
                  }).text
                }`,
            ),
          ),
          budget: part.budget,
          options,
          ...(handed === undefined
            ? {}
            : {
                handedOn: {
                  forget: handed,
                  instead: briefingOf(carried === undefined ? part.note : FORGOTTEN_SAID, []),
                },
              }),
          ...(part.escalates ? { escalates: true } : {}),
          ...(part.memory === undefined ? {} : { memory: part.memory }),
        },
        control,
        emit,
      );
      ran = true;
    } catch (error) {
      this.deps.logger.error('A bee ended with an error', failureForLog(error));
      result = { state: 'failed', answer: BROKEN, steps: 0, toolCalls: 0 };
    } finally {
      signal.removeEventListener('abort', follow);
      // The bee's signal is aborted before its task ends, whichever way it ended: nothing of it can go on after.
      child.cancel('ui');
    }
    counted.childCalls += result.toolCalls;
    // Its answer is not kept for longer than what it was made from, whether it was handed to it or found by it. The bee's planner holds what it was handed until it cleared it, and its
    // answer was made after that; one that ended with an error says nothing of it, so what was handed stands.
    const forget = ran ? result.forget : handed;
    // What it said is kept for the Queen to pass on by name: what a bee that was stopped had not finished saying is not.
    if (result.state !== 'cancelled') {
      counted.context.put({
        id,
        role: role.id,
        name: role.name,
        ok: result.state === 'succeeded',
        text: cleanAnswer(result.answer, role),
        network: role.network,
        ...(forget === undefined ? {} : { forget }),
      });
    }
    try {
      child.end(
        result.state === 'succeeded' ? 'ok' : result.state === 'failed' ? 'failed' : 'cancelled',
      );
    } catch (error) {
      this.deps.logger.error(
        'The end of the task of a bee could not be recorded',
        failureForLog(error),
      );
    }
    run.emit({ type: 'agent-finished', id, state: stateOf(result) });
    const answered = {
      ...this.answerOf(run, role, id, result, steps, acted),
      // What the bee holds of what expires is all in `forget`: the Queen does not add what her own conversation holds.
      accounted: true as const,
    };
    return forget === undefined ? answered : { ...answered, forget };
  }

  /** What the Queen is told of a bee's part: its answer as data, in an untrusted block that is scanned (a finding taints the request), and how it went in fixed words. */
  private answerOf(
    run: DelegationRun,
    role: AgentRole,
    id: string,
    result: PlanResult,
    steps: number,
    acted: boolean,
  ): StepOutcome {
    if (result.state === 'cancelled') {
      return outcome('stopped', `${role.name}: stopped`, 'The user stopped the task.', acted);
    }
    const block = watchForOrders(run.task, () => run.onOrders()).observe(
      cleanAnswer(result.answer, role),
      { source: 'tool', label: role.id, maxChars: answerBound(role) },
    ).text;
    const taken = `${steps} step${steps === 1 ? '' : 's'}`;
    if (result.state === 'failed') {
      return outcome(
        'failed',
        `${role.name} could not finish`,
        `The ${role.name} could not finish its part (${taken}). Its answer is called ${id}. It said:\n${block}`,
        acted,
      );
    }
    return outcome(
      'done',
      `${role.name} finished`,
      `The ${role.name} finished its part (${taken}). Its answer is called ${id}. It said:\n${block}`,
      acted,
    );
  }
}
