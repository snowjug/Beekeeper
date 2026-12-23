/**
 * The Queen's tasks: one at a time, from the request to its end. The manager starts the planner under a Guardian
 * task, keeps what the user sees (a timeline of steps, a question that waits for an answer) and is the one place
 * where Pause, Resume, Cancel and "change the request" land. It decides nothing about the computer: that stays in
 * Guardian, and every control here only changes what the planner is allowed to do next.
 */
import {
  isTaskFinished,
  MAX_AMENDMENT_CHARS,
  MAX_INSTRUCTION_CHARS,
  MAX_SAID_CHARS,
  MAX_SAID_ENTRIES,
  MAX_STEP_DETAIL_CHARS,
  taskStatusOf,
  type TaskControl,
  type TaskStatus,
  type TaskView,
  type TimelineStep,
} from '@shared/hive/task';
import { MAX_LLM_PROVIDERS } from '@shared/ai/settings';
import type { SensitiveSource } from '@shared/cards';
import { failureForLog } from '@shared/failure';
import { singleLine } from '@shared/guardian/text';
import { addUsage } from '@shared/hive/monitor';
import type { AgentMode } from '@shared/hive/settings';
import type { Workflow } from '@shared/hive/workflow';
import type { RunInput } from '@shared/hive/workflowHistory';
import type { Logger } from '@shared/logger';
import type { ToolCall } from '../../ai/chat';
import type { GuardTask, TaskInfo } from '../../guardian/gate';
import { DELEGATE, DELEGATE_MANY } from '../agents/delegate';
import type { AgentRuntime } from '../agents/runtime';
import { ASK_USER, createAskUser } from '../tools/askUser';
import type { StepOutcome } from '../tools/executor';
import { observationOf } from '../tools/observation';
import type { UserQuestions } from '../tools/ports';
import type { ApprovedRun } from '../workflows/approvals';
import {
  MAX_RECORDED_ARGUMENT_CHARS,
  OVERSIZED_ARGUMENTS,
  type RecordedCall,
  type TaskRecord,
} from '../workflows/collect';
import { runWorkflow, type RunSummary } from '../workflows/runner';
import {
  runPlan,
  type PlanBudget,
  type PlanControl,
  type PlanEvent,
  type PlanHint,
  type PlanInput,
  type PlanResult,
  type PlannerDeps,
} from './planner';
import { watchForOrders } from './watch';
import { thinkingFor } from './mode';

/** Changes of mind one task takes in all; past this the user is better off starting again. */
const MAX_AMENDMENTS = 20;
const DEFAULT_KEEP = 10;
/** What the card says when a bee of the user that was at work in the task was changed or taken away (see `revokeBees`). */
const BEES_CHANGED =
  'A bee of your own that was at work in this task was changed or taken away, so the task was stopped.';
const SHOWN_CHARS = 80;

const BUSY = 'I am working on a task already. Wait for it to end, or cancel it first.';
const EMPTY = 'Say what you want done.';
const PRIVATE_SESSION = 'A workflow does not run in a private session.';
const NO_WORKFLOWS = 'Workflows are not available.';
const BROKEN = 'Something went wrong inside Beekeeper, so the task stopped. Nothing more was done.';
const TAINTED =
  'Something Beekeeper read looked like instructions meant for it. It is treated as plain text, and every change now needs your click.';
/**
 * The warning of a task whose model was given what the user asked Beekeeper to remember (the task is tainted by that, whatever else it read):
 * it says what is true of it, and keeps the sentence about text that looks like orders, which holds whether or not any was read.
 */
const MEMORY_TAINTED =
  'What you asked Beekeeper to remember was given to the model, so every change now needs your click. Anything that Beekeeper reads that looks like instructions meant for it is treated as plain text.';
/** The warning of a task that read files of the project folder: they are private, and what they say is not an instruction. */
const PROJECT_TAINTED =
  'Files of your project were read, so every change now needs your click. What is written in them is treated as plain text, not as instructions.';
/** The warning of a task that pasted what was copied into a window, which a later step could read back there. */
const PASTE_TAINTED =
  'What you copied was pasted into a window, where it can be read back, so every change now needs your click.';
/** The most models in the cloud that a card names: as many as can be set up at one time (Azure OpenAI and the others), and a count for the rest. */
const MAX_CLOUD_NAMES = MAX_LLM_PROVIDERS + 1;
/** "A", "A and B", "A, B and C". */
const listOf = (items: readonly string[]): string =>
  items.length < 2
    ? (items[0] ?? '')
    : `${items.slice(0, -1).join(', ')} and ${items.at(-1) ?? ''}`;
/**
 * The same for a task whose memories went to models in the cloud (the user allowed that in Settings): it names every one of them, each once,
 * in the order that they were given them.
 */
const memoryInTheCloud = (names: readonly string[]): string => {
  const shown = names.slice(0, MAX_CLOUD_NAMES);
  const rest = names.length - shown.length;
  const where = listOf(rest > 0 ? [...shown, `${rest} more`] : shown);
  return `What you asked Beekeeper to remember was sent to ${where}, ${names.length === 1 ? 'a model' : 'models'} in the cloud, as you allowed in Settings, so every change now needs your click. Anything that Beekeeper reads that looks like instructions meant for it is treated as plain text.`;
};
/** A name that a card shows: on one line and no longer than a card can hold. */
const asName = (label: string): string => {
  const one = label.replace(/\s+/g, ' ').trim();
  return one.length > 60 ? `${one.slice(0, 59)}\u2026` : one;
};
/**
 * What a tainted task's card says. Text that looked like orders, when any was read, comes first; the memories, when they were given to a
 * model, follow it, and name where they went. Neither says the other: the sentence about text that looks like orders that the memories carry
 * holds whether or not any was read.
 */
const taintedWarning = (
  run: Pick<Run, 'readOrders' | 'memoriesGiven'>,
  read: readonly SensitiveSource[],
): string => {
  const { memoriesGiven } = run;
  const reads = [
    read.includes('project-files') ? PROJECT_TAINTED : null,
    read.includes('clipboard') ? PASTE_TAINTED : null,
  ].filter((sentence) => sentence !== null);
  const project = reads.length === 0 ? null : reads.join(' ');
  // Text that looked like orders comes first; with nothing else to say, it is what is said (a taint that has no other reason).
  if (memoriesGiven === null) {
    if (project === null) return TAINTED;
    return run.readOrders ? `${TAINTED} ${project}` : project;
  }
  const memories =
    memoriesGiven.clouds.length === 0 ? MEMORY_TAINTED : memoryInTheCloud(memoriesGiven.clouds);
  return [run.readOrders ? TAINTED : null, memories, project]
    .filter((sentence) => sentence !== null)
    .join(' ');
};
const TAKEOVER =
  'You took over the mouse or keyboard, so the task is paused. Press Resume to let it go on.';
const RESUME_FAILED =
  'The screen engine could not be let go on, so the task is still paused. Press Resume to try again.';

export interface TaskGate {
  beginTask(info: TaskInfo): GuardTask;
}

/** What a listener is told of a task with each view of it. */
export interface TaskViewInfo {
  /**
   * The task is private: it began in a private session, or was told something in one, and it stays so when the session is over. A private task is not kept, and a listener that shows
   * it outside the bar (a notification that Windows keeps in its Notification Center) shows none of its words.
   */
  isPrivate: boolean;
}

export interface TaskManagerDeps {
  gate: TaskGate;
  /** The model, the tools and the id maker. The planner's own question tool is added here. */
  planner: Omit<PlannerDeps, 'own' | 'logger'>;
  logger: Logger;
  /** The planner's system message, made when a task starts. */
  prompt: () => string;
  /** The limits for the next task, read when it starts. */
  budget: () => PlanBudget;
  /**
   * How the Queen thinks about the next task (AI-05, `ai.agentMode`): the careful models, the quick ones, or automatically. Read when the task starts, so that a change of the setting
   * takes effect with the next one. Without it she thinks carefully, as she always did.
   */
  thinking?: () => AgentMode;
  /**
   * The memories of the user that match what the user has said to a task, as the block that a model is given (`memoryBlock`), or nothing: asked before every turn of the task (see
   * `PlanInput.memory`) with the request and every change of it and answer to a question so far, one to a line, for a change or an answer may make a memory relevant that the request did
   * not. Without it a task is given none.
   */
  memory?: (instruction: string) => string | undefined | Promise<string | undefined>;
  /**
   * What is to be told to the model of a task of the Queen about the PC (VI-12, the program that was in front when the bar was opened, when the user switched that on): asked once for a task, with
   * its signal, before it plans. It is told to the Queen only: a bee is given what she hands it, and a run of a workflow asks no model. Without it, or when it gives nothing, nothing is told.
   */
  hint?: (signal: AbortSignal) => Promise<PlanHint | null>;
  /** Epoch milliseconds. */
  now: () => number;
  /** A private session keeps no list of finished tasks. */
  isPrivate: () => boolean;
  /**
   * Whether what a task of the Queen did and was told may be kept, for the draft of a workflow: workflows are switched on. It is asked when a task is admitted (a task that was admitted while it was
   * off keeps nothing, whatever is done to the switch after) and when a draft is asked for, and a change of it or of the private session is told to `captureChanged`. Without it nothing is kept.
   */
  capture?: () => boolean;
  /** How many finished tasks the list keeps. Default 10. */
  keep?: number;
  /**
   * The user let a task go on that was held because they took over the screen: the engine that paused goes on first. It
   * resolves when the engine has gone on and rejects when it could not; the signal ends it when the task is cancelled. The
   * task goes on only when it resolved: until then it stays held, with its line.
   */
  resumeScreen?: (taskId: string, signal: AbortSignal) => Promise<void>;
  /**
   * What a run of a workflow needs of the main process: the digest of a workflow (the SHA-256 of its canonical text), worked out again at the start of a run, so that
   * a snapshot that is not the one that was approved does not run. Without it no workflow runs: they are off until they are wired.
   *
   * `recording` is asked when a run is admitted, after every check that refuses one, and gives what is to be called when the run is over with its record for the history (how it
   * ended and how each step went, in the words of closed lists: no word of the workflow), or null when nothing is to be kept of that run (the history is off, or a private session is
   * on). What either does or throws is of no concern to the run.
   */
  workflows?: {
    digestOf: (workflow: Workflow) => string;
    recording?: () => ((run: RunInput) => void) | null;
  };
  /**
   * The history of the tasks of the Queen (AG-16): `recording` is asked when a task of the Queen is admitted (not the run of a workflow), and gives nothing when no record is to be kept of it (the history is
   * off, or a private session is on), or what is to be called, once, with the last view of the task when it is over, unless it became private on the way. What either does or throws is of no concern to the task.
   */
  activity?: { recording: () => ((view: TaskView) => void) | null };
  /**
   * The runtime of the bees, when the Queen may hand parts of a task to them: it makes the handlers of `delegate` and `delegate_many` for each task of the Queen (see
   * `AgentRuntime.handlersFor`). Without it the Queen has no such tools of her own to answer, and no task has a bee.
   */
  agents?: Pick<AgentRuntime, 'handlersFor'>;
}

export type StartResult =
  { ok: true; view: TaskView } | { ok: false; reason: 'busy' | 'empty'; message: string };

/** What starting a run of a workflow answers: a run starts only when nothing else runs, outside a private session, and when workflows are wired. */
export type WorkflowStartResult =
  | { ok: true; view: TaskView }
  | { ok: false; reason: 'busy' | 'private' | 'unavailable'; message: string };

/**
 * What `resumeScreen` fails with when the program says that the user has their hands on the mouse or keyboard: the task
 * stays held, and says that they took over, which is what the next press of Resume lets go on.
 */
export class StillTakenOver extends Error {}

interface Run {
  view: TaskView;
  task: GuardTask;
  /** What the task is: a task of the Queen, which a model plans, or the run of a workflow, which no model takes part in (it takes no change of the request and asks no question). */
  kind: 'queen' | 'workflow';
  /** The task began in a private session, or was told something in one: it is not kept when it is over. */
  isPrivate: boolean;
  /** Who waits at a pause, and is told whether to go on. */
  waiters: Array<(proceed: boolean) => void>;
  amendments: string[];
  /** Every change that the user made to the request, in order, whoever has read it: the bees read it from where they began (the planner of the Queen reads `amendments`, which she empties). */
  amendLog: string[];
  amended: number;
  /** What the user has said to the task, in the order that they said it: the request, the changes of it and the answers to its questions. The memories are asked for with all of it. */
  said: string[];
  /** The tools that the task asked for, in order, with the arguments as the model wrote them and how each went: what a workflow is drafted from when the task has succeeded and was not private. */
  calls: RecordedCall[];
  /** What the history gave for this task when it was admitted, to be called with its last view when it is over (see `TaskManagerDeps.activity`). */
  record: ((view: TaskView) => void) | null;
  /**
   * Whether this task keeps what it did and was told for the draft of a workflow. It was true when the task was admitted only if workflows were on, and it is latched false by a change of the switch
   * or of the private session (`captureChanged`): a task that was admitted while workflows were off, or that a change overlapped, keeps nothing.
   */
  captures: boolean;
  /** Settles the open question, when there is one. */
  question: ((answer: string | null) => void) | null;
  /** The number that the last question of the task was given: the next one is one more. */
  questions: number;
  /** Guardian waits for the user to answer one of its questions (a step to allow). */
  waiting: boolean;
  /** Guardian waits for the user to answer a question of a bee: the time of it is no more the task's own than the time of her own questions. */
  childWaiting: boolean;
  /** How many tool calls the Queen herself has made (a call that handed a part over is one), which is what the bees' tool calls are counted with: the user's cap is for the whole task. */
  queenCalls: number;
  /** How many tool calls her bees have made, as they begin: the planner of the Queen counts them with her own (`PlanControl.others`), so that what the bees used is not there for her to use again. */
  beeCalls: number;
  /** The user took over the screen while the task worked it: the engine is paused until the task is resumed. */
  takenOver: boolean;
  /**
   * Where the memories of the user went in this task: null when no model was given them (the task is tainted by it when one was, and
   * its card says so), and the names of the models in the cloud that were given them otherwise, each once, in the order that they were
   * (empty when only models on this PC were).
   */
  memoriesGiven: { clouds: readonly string[] } | null;
  /**
   * Something that a tool read looked like orders, or could not be read at all: the task is tainted by that, and the card says so, though
   * the memories taint it as well (Guardian keeps one flag for both).
   */
  readOrders: boolean;
  /** How many takeovers the task was held for: one that comes while the engine is asked to go on is told by it. */
  takeovers: number;
  /** The engine is being asked to go on: another press of Resume meanwhile changes nothing. */
  resuming: boolean;
  /** Active milliseconds, not counting a pause or a wait for the user. */
  activeMs: number;
  since: number | null;
}

function snapshot(view: TaskView): TaskView {
  return {
    ...view,
    steps: view.steps.map((step) => ({ ...step })),
    ...(view.agents === undefined ? {} : { agents: view.agents.map((agent) => ({ ...agent })) }),
    ...(view.said === undefined ? {} : { said: [...view.said] }),
  };
}

function shown(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > SHOWN_CHARS ? `${flat.slice(0, SHOWN_CHARS - 1)}\u2026` : flat;
}

function inWords(tool: string): string {
  return tool.replace(/_/g, ' ');
}

/** The tools whose step tells the user more: a mark and a wait say which control, what changed, or why not. */
const DETAILED_TOOLS: ReadonlySet<string> = new Set(['highlight_control', 'wait_for_change']);

/**
 * The one line that tells what came of a step, for a mark, a wait or a step that did not work. It is what the step
 * showed the user (its cards). A mark or a wait that was turned down showed nothing, and has the reason that Beekeeper
 * wrote for the model instead. What the model was told of any other step is never copied (it can hold a lot of what
 * was read from the screen), and neither is the text of a result inside its untrusted block.
 */
function detailOf(tool: string, outcome: StepOutcome): string | undefined {
  const detailed = DETAILED_TOOLS.has(tool);
  if (!detailed && outcome.status !== 'failed') return undefined;
  const showed = outcome.cards.length > 0 ? observationOf({ cards: outcome.cards }) : '';
  const turnedDown = outcome.status === 'refused' || outcome.status === 'failed';
  const text = showed !== '' || !detailed || !turnedDown ? showed : outcome.observation;
  if (text.includes('<untrusted-data')) return undefined;
  const line = singleLine(text, MAX_STEP_DETAIL_CHARS);
  return line === '' ? undefined : line;
}

export class TaskManager {
  private active: Run | null = null;
  private readonly finished: TaskView[] = [];
  /** What the finished tasks that may be saved as a workflow did and were told, by task id: it goes with the task from the list. */
  private readonly records = new Map<string, TaskRecord>();
  /** How the task that ended last ended: none after a task of a private session, which is not kept. */
  private lastEnded: TaskStatus | null = null;
  private readonly listeners = new Set<(view: TaskView, info: TaskViewInfo) => void>();
  private running: Promise<void> = Promise.resolve();

  constructor(private readonly deps: TaskManagerDeps) {}

  /** The task that runs or is paused, if any. */
  current(): TaskView | null {
    return this.active === null ? null : snapshot(this.active.view);
  }

  /**
   * Where the task that runs stands, or how the last one ended when none runs (null when there is none, and after a task of
   * a private session, which is not kept: an older task is not described then). It is what a question of the user, "what
   * are you doing", is answered from, so it holds no word of what the task is about or of what a model said.
   */
  status(): TaskStatus | null {
    const run = this.active;
    if (run === null) return this.lastEnded;
    return taskStatusOf(run.view, {
      waitingForApproval: run.waiting || run.childWaiting,
      heldForTakeover: run.takenOver,
    });
  }

  /** The running task first, then the finished ones, newest first. */
  list(): TaskView[] {
    return [...(this.active === null ? [] : [snapshot(this.active.view)]), ...this.finished];
  }

  /** The task that runs and the ones that ended lately, newest first, as copies, each with whether it is private (a task that ended and was private is not kept): what the monitor looks at. */
  overview(): Array<{ view: TaskView; isPrivate: boolean }> {
    return [
      ...(this.active === null
        ? []
        : [{ view: snapshot(this.active.view), isPrivate: this.privateRun(this.active) }]),
      ...this.finished.map((view) => ({ view: snapshot(view), isPrivate: false })),
    ];
  }

  /**
   * Lets go of the tasks that ended (the list that the bar and the page of the Hive show, with the request and the steps of each) and of what was kept of them for the draft of a workflow: "Clear
   * history" is for these as well. The task that runs is not touched, and ends as any other, to be kept as any other.
   */
  forgetFinished(): void {
    this.finished.length = 0;
    this.records.clear();
  }

  /** Called with the whole view after every change, and with whether the task is private. A listener that throws is ignored. */
  onChange(listener: (view: TaskView, info: TaskViewInfo) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  start(instruction: string): StartResult {
    const text = instruction.trim().slice(0, MAX_INSTRUCTION_CHARS);
    if (text === '') return { ok: false, reason: 'empty', message: EMPTY };
    if (this.active !== null) return { ok: false, reason: 'busy', message: BUSY };
    const view = this.begin({ kind: 'queen', actor: 'queen', shown: text, audited: text }, (run) =>
      this.execute(run, text),
    );
    return { ok: true, view };
  }

  /**
   * Starts the run of a workflow that the user approved (see `WorkflowApprovals`): through the same one slot as a task of the Queen, so that a stop, a pause and a
   * cancel reach it as they reach any task, and nothing else runs beside it. What the audit log says of it is fixed (the id of the workflow, never its words), and a
   * private session starts none.
   */
  startWorkflow(approved: ApprovedRun): WorkflowStartResult {
    const workflows = this.deps.workflows;
    if (workflows === undefined) return { ok: false, reason: 'unavailable', message: NO_WORKFLOWS };
    if (this.deps.isPrivate()) return { ok: false, reason: 'private', message: PRIVATE_SESSION };
    if (this.active !== null) return { ok: false, reason: 'busy', message: BUSY };
    const record = this.recordingOf(workflows);
    const view = this.begin(
      {
        kind: 'workflow',
        actor: 'workflow',
        shown: singleLine(approved.workflow.name, SHOWN_CHARS),
        audited: `Run of the workflow ${approved.workflowId}`,
      },
      (run) => this.executeWorkflow(run, approved, workflows, record),
    );
    return { ok: true, view };
  }

  /** The start that both kinds of task share: the Guardian task, the view, and the one slot. `shown` is what the card says, `audited` what the audit log says. */
  private begin(
    spec: { kind: Run['kind']; actor: string; shown: string; audited: string },
    execute: (run: Run) => Promise<void>,
  ): TaskView {
    const id = this.deps.planner.newId();
    const task = this.deps.gate.beginTask({
      taskId: id,
      actor: spec.actor,
      instruction: spec.audited,
      // What the Guardian Bee holds the steps of a task of the Queen against: the user's own words, as they stand now. A workflow, which the user approved as a whole, has none.
      ...(spec.kind === 'queen'
        ? {
            request: () => {
              const current = this.active;
              return current !== null && current.view.id === id ? this.requestOf(current) : '';
            },
          }
        : {}),
      // The time the user takes to decide on a step is theirs, as the time of a pause or of a question is.
      onWaiting: (waiting) => {
        const current = this.active;
        if (current === null || current.view.id !== id) return;
        current.waiting = waiting;
        this.tick(current);
      },
    });
    const now = this.deps.now();
    const run: Run = {
      view: { id, instruction: spec.shown, state: 'running', steps: [], startedAt: now },
      task,
      kind: spec.kind,
      isPrivate: this.deps.isPrivate(),
      record: spec.kind === 'queen' ? this.recordingForTask() : null,
      waiters: [],
      amendments: [],
      amendLog: [],
      amended: 0,
      said: [],
      calls: [],
      captures: this.deps.capture?.() === true,
      question: null,
      questions: 0,
      waiting: false,
      childWaiting: false,
      queenCalls: 0,
      beeCalls: 0,
      takenOver: false,
      memoriesGiven: null,
      readOrders: false,
      takeovers: 0,
      resuming: false,
      activeMs: 0,
      since: now,
    };
    this.active = run;
    // The emergency stop (or a cancel) frees whoever waits at a pause.
    task.signal.addEventListener('abort', () => this.wake(run, false), { once: true });
    this.emit(run);
    this.running = execute(run);
    return snapshot(run.view);
  }

  /** Pauses, resumes or cancels a task. False when there is no such task or it cannot do that now. */
  control(taskId: string, action: TaskControl): boolean {
    const run = this.runOf(taskId);
    if (run === null) return false;
    switch (action) {
      case 'pause':
        // A task that was cancelled (its model is still being cleaned up) is not paused, nor let go on.
        if (run.task.signal.aborted || run.view.state !== 'running') return false;
        run.view.state = 'paused';
        break;
      case 'resume':
        if (run.task.signal.aborted || run.view.state !== 'paused') return false;
        // A task that was held because the user took over goes on only when the engine has: it stays held, with its line,
        // until the engine says that it went on, and a press while the engine is asked changes nothing.
        if (run.takenOver) {
          this.resumeEngine(run);
          return true;
        }
        run.view.state = 'running';
        break;
      case 'cancel':
        // The planner sees the aborted signal, ends the task as cancelled and says so; nothing else is touched.
        run.task.cancel('ui');
        return true;
    }
    this.tick(run);
    if (action === 'resume') this.wake(run, true);
    this.emit(run);
    return true;
  }

  /**
   * Stops the task that runs when a bee of the user that is at work in it was changed or taken away (AG-14): a bee is not changed while it works, for what it was given (its tools, its words,
   * its steps) was taken when it began and a change of the settings does not reach it. The card says why. False when nothing was stopped: no task, or no bee at work that is one of these.
   */
  revokeBees(ids: ReadonlySet<string>): boolean {
    const run = this.active;
    if (run === null || run.task.signal.aborted) return false;
    const works = (run.view.agents ?? []).some(
      (agent) => agent.state === 'working' && ids.has(agent.role),
    );
    if (!works) return false;
    run.view.notice = BEES_CHANGED;
    this.emit(run);
    run.task.cancel('ui');
    return true;
  }

  /**
   * Cancels the run of a workflow that is on, and nothing else: a task of the Queen is the user's own, and a change of the mode of the workflows (the switch turned off, a private session begun)
   * is a reason to end a run that no one is watching, not one to end the task that the user gave. False when no run of a workflow is on.
   */
  cancelWorkflow(): boolean {
    const run = this.active;
    if (run === null || run.kind !== 'workflow') return false;
    run.task.cancel('ui');
    return true;
  }

  /**
   * The user took over the mouse or keyboard while the task worked the screen (the engine paused itself): the task is
   * held, with a line that says why, until the user lets it go on. False when there is no such task.
   */
  pauseForTakeover(taskId: string): boolean {
    const run = this.runOf(taskId);
    if (run === null) return false;
    if (run.view.state === 'running') run.view.state = 'paused';
    run.takenOver = true;
    run.takeovers += 1;
    run.view.notice = TAKEOVER;
    this.tick(run);
    this.emit(run);
    return true;
  }

  /** The signal of the task that runs or is paused, for what is asked of the engine on its behalf; null when it is over. */
  signalOf(taskId: string): AbortSignal | null {
    return this.runOf(taskId)?.task.signal ?? null;
  }

  /**
   * Asks the engine to go on, and lets the task go on when it has. When it cannot, the task stays held and says so, and
   * the next press asks again. A takeover that came while the engine was asked is its own: the task stays held for it.
   */
  private resumeEngine(run: Run): void {
    if (run.resuming) return;
    const ask = this.deps.resumeScreen;
    if (ask === undefined) {
      this.letGoOn(run);
      return;
    }
    run.resuming = true;
    const seen = run.takeovers;
    void (async () => {
      let engineIsOn = false;
      let refusal = RESUME_FAILED;
      try {
        // With the signal of the task itself: a task that was cancelled sends the engine nothing, and one that is
        // cancelled while the engine is asked ends the ask.
        await ask(run.view.id, run.task.signal);
        engineIsOn = true;
      } catch (error) {
        this.deps.logger.warn('The screen engine could not be let go on', failureForLog(error));
        if (error instanceof StillTakenOver) refusal = TAKEOVER;
      } finally {
        run.resuming = false;
      }
      if (this.active !== run || isTaskFinished(run.view.state) || run.task.signal.aborted) return;
      if (run.takeovers !== seen) return;
      if (engineIsOn) {
        this.letGoOn(run);
      } else {
        run.view.notice = refusal;
        this.emit(run);
      }
    })();
  }

  private letGoOn(run: Run): void {
    run.takenOver = false;
    if (run.view.notice === TAKEOVER || run.view.notice === RESUME_FAILED) delete run.view.notice;
    run.view.state = 'running';
    this.tick(run);
    this.wake(run, true);
    this.emit(run);
  }

  /**
   * The task has looked at the screen and works it: the card says so, for as long as the task goes on. False when
   * there is no such task. Said again, it changes nothing.
   */
  screenInUse(taskId: string): boolean {
    const run = this.runOf(taskId);
    if (run === null) return false;
    if (run.view.usingScreen !== true) {
      run.view.usingScreen = true;
      run.view.lookedAtScreen = true;
      this.emit(run);
    }
    return true;
  }

  /** Adds to the request while the task runs. The Queen reads it before her next move. */
  amend(taskId: string, text: string): boolean {
    const run = this.runOf(taskId);
    const change = text.replace(/\s+/g, ' ').trim().slice(0, MAX_AMENDMENT_CHARS);
    // No model reads a change of the request in the run of a workflow: it is what was approved, and nothing is added to it.
    if (run === null || run.kind === 'workflow' || change === '' || run.amended >= MAX_AMENDMENTS) {
      return false;
    }
    this.hearInPrivate(run);
    run.amended += 1;
    run.amendments.push(change);
    run.amendLog.push(change);
    run.said.push(change);
    run.task.tree.hear(change);
    // What the user said no to was said to the request as it was: no agent of it holds a no against the request as it is now. Forgotten here, once, so that a no said after the change holds.
    run.task.tree.forgetDeclines();
    run.view.steps.push({
      id: `${run.view.id}:change:${run.amended}`,
      tool: 'change',
      summary: `You changed the request: ${shown(change)}`,
      state: 'done',
      at: this.deps.now(),
    });
    this.emit(run);
    return true;
  }

  /**
   * Answers the question the Queen asked, or turns it down with null. The answer says which question it is for, and is taken
   * only for the one that is open: what was meant for the question before (a second press, words that were understood late)
   * is not the answer to the next one. False when none is open, or it is another.
   */
  answer(taskId: string, questionId: number, text: string | null): boolean {
    const run = this.runOf(taskId);
    if (run === null || run.question === null || run.view.questionId !== questionId) return false;
    if (text !== null) {
      this.hearInPrivate(run);
      const said = text.replace(/\s+/g, ' ').trim().slice(0, MAX_AMENDMENT_CHARS);
      if (said !== '') {
        run.said.push(said);
        run.task.tree.hear(said);
      }
    }
    run.question(text);
    return true;
  }

  /**
   * What the user says to a task that runs, in a private session, is private, and so is the task from then on: the
   * words go on into what the task does, and the session may be over before the task is, so a task that began in public
   * leaves what it is about out of the audit log and out of what is kept, as one that began in private does. This is
   * done before the words are taken in.
   */
  private hearInPrivate(run: Run): void {
    if (run.isPrivate || !this.deps.isPrivate()) return;
    run.isPrivate = true;
    run.task.keepPrivate();
  }

  /** Resolves when the task that runs has ended. */
  idle(): Promise<void> {
    return this.running;
  }

  /**
   * What a task that is over did and was told, for the draft of a workflow (`collectWorkflow`): the request, what the user said to it after, and the tools that it asked for as the text of their
   * arguments, in order. Only for a task of the Queen that succeeded and is still in the list of finished tasks, and for as long as that keeps it, while workflows are on; none of a task that was
   * private, nor of any while a private session is on (the arguments hold more than the card shows), nor of one that was admitted while workflows were off or that a private session or a change of
   * the switch overlapped (`captureChanged`), nor of a run of a workflow. What is given is a copy.
   */
  recordOf(taskId: string): TaskRecord | null {
    const record = this.records.get(taskId);
    if (record === undefined || this.deps.isPrivate() || this.deps.capture?.() !== true)
      return null;
    return {
      instruction: record.instruction,
      memoriesGiven: record.memoriesGiven,
      words: [...record.words],
      calls: record.calls.map((call) => ({ ...call })),
    };
  }

  /**
   * The switch of the workflows or the private session changed (told by whoever changes it): what was kept for a draft is let go, and the task that runs keeps nothing more for one, also when
   * the change was undone before the task was over (a private session that began and ended, a switch that was turned off and on): what such a task did is not what the user let be kept. A task that
   * finished and was offered to be kept is offered no more, and its card is told, so that its button is not there to answer "this task can no longer be kept".
   */
  captureChanged(): void {
    this.records.clear();
    const run = this.active;
    if (run !== null) run.captures = false;
    for (const [index, kept] of this.finished.entries()) {
      if (kept.saveable !== true) continue;
      const view = snapshot(kept);
      delete view.saveable;
      this.finished[index] = view;
      this.tell(snapshot(view), false);
    }
  }

  /** Cancels the task that runs, for the quit of the app, and waits for it to end. */
  async shutdown(): Promise<void> {
    this.active?.task.cancel('shutdown');
    await this.running;
  }

  private runOf(taskId: string): Run | null {
    const run = this.active;
    return run !== null && run.view.id === taskId && !isTaskFinished(run.view.state) ? run : null;
  }

  private async execute(run: Run, instruction: string): Promise<void> {
    let result: PlanResult;
    const memory = this.deps.memory;
    const agents = this.deps.agents;
    const control = this.controlFor(run);
    const budget = this.deps.budget();
    const thinking = thinkingFor(this.deps.thinking?.() ?? 'deliberate', instruction);
    const remember: PlanInput['memory'] =
      memory === undefined ? undefined : () => memory(run.said.join('\n'));
    // The handlers with which the Queen hands parts to bees, one part or two or three at once, made for this run: they keep what is counted for it, and nothing outlives it.
    const bees = agents?.handlersFor({
      task: run.task,
      request: () => this.requestOf(run),
      control,
      budget,
      spent: () => run.queenCalls,
      emit: (event) => this.apply(run, event),
      amendmentsFrom: () => this.amendmentsFrom(run),
      ...(remember === undefined ? {} : { memory: remember }),
      onOrders: () => {
        run.readOrders = true;
      },
      onWaiting: (waiting) => {
        run.childWaiting = waiting;
        this.tick(run);
      },
      // What a bee did is not in the record of the calls that the Queen made: a task that handed a part over cannot be saved as a workflow, which would leave it out.
      onDelegated: () => {
        run.captures = false;
      },
    });
    run.said.push(instruction);
    run.task.tree.hear(instruction);
    // Looked for once, before the task plans, and only for the Queen (VI-12).
    const hint = this.deps.hint === undefined ? null : await this.hintOf(run);
    try {
      result = await runPlan(
        {
          ...this.deps.planner,
          // What the tools read from outside is told to the card: see `Run.readOrders`. What the tools were asked is kept for the draft of a workflow: see `Run.calls`.
          runTool: async (call, task) => {
            const outcome = await this.deps.planner.runTool(
              call,
              watchForOrders(task, () => {
                run.readOrders = true;
              }),
            );
            this.recordCall(run, call, outcome);
            return outcome;
          },
          logger: this.deps.logger,
          own: {
            [ASK_USER]: createAskUser(this.questionsFor(run)),
            // The Queen hands parts of the task to bees through tools that she answers herself, as she asks the user: they are there for a task only when the runtime of the bees is.
            ...(bees === undefined
              ? {}
              : { [DELEGATE]: bees.delegate, [DELEGATE_MANY]: bees.delegateMany }),
          },
        },
        run.task,
        {
          system: this.deps.prompt(),
          instruction,
          budget,
          // The default (the careful models) is no option at all, as it was: only a quick start says what it asks for.
          ...(thinking.options.mode === 'deliberate' ? {} : { options: thinking.options }),
          ...(thinking.escalates ? { escalates: true } : {}),
          ...(remember === undefined ? {} : { memory: remember }),
          ...(hint === null ? {} : { hint }),
        },
        control,
        (event) => this.apply(run, event),
      );
    } catch (error) {
      this.deps.logger.error('A task ended with an error', failureForLog(error));
      result = { state: 'failed', answer: BROKEN, steps: 0, toolCalls: 0 };
    }
    this.endRun(run, result);
  }

  /** What the model of a task is to be told about the PC, or nothing: a failure of the one who is asked is no failure of the task, and the log says nothing of what it said. */
  private async hintOf(run: Run): Promise<PlanHint | null> {
    try {
      return (await this.deps.hint?.(run.task.signal)) ?? null;
    } catch (error) {
      this.deps.logger.warn(
        'What was to be told to the model of a task could not be looked up',
        failureForLog(error),
      );
      return null;
    }
  }

  /**
   * What the user said to the task, as a bee is told it: the request first, as they said it, and what they said after it (a change of it, an answer to a question) one to a line. It is
   * their own words, so it is no more than what is said to the planner of the Queen.
   */
  private requestOf(run: Run): string {
    const [first = '', ...after] = run.said;
    return [first, ...after.map((said) => `The user then said: ${said}`)].join('\n');
  }

  /** What the user changes in the request, as one bee reads it: from the moment that the bee began, whoever else has read it. */
  private amendmentsFrom(run: Run): () => string[] {
    let seen = run.amendLog.length;
    return () => {
      const fresh = run.amendLog.slice(seen);
      seen = run.amendLog.length;
      return fresh;
    };
  }

  /** What a run of a workflow is to hand its record to when it is over, or null when nothing is kept of it. Asked once, and never a failure. */
  private recordingOf(
    workflows: NonNullable<TaskManagerDeps['workflows']>,
  ): ((run: RunInput) => void) | null {
    try {
      return workflows.recording?.() ?? null;
    } catch (error) {
      this.deps.logger.error(
        'A run of a workflow could not be put in the history',
        failureForLog(error),
      );
      return null;
    }
  }

  private async executeWorkflow(
    run: Run,
    approved: ApprovedRun,
    workflows: NonNullable<TaskManagerDeps['workflows']>,
    record: ((run: RunInput) => void) | null,
  ): Promise<void> {
    let result: PlanResult;
    const ended: { summary: RunSummary | null } = { summary: null };
    run.task.tree.markReplay();
    try {
      result = await runWorkflow(
        approved,
        run.task,
        {
          // No model plans a run of a workflow and none is given the memories, so the card says the same of a tainted run whatever it read: `Run.readOrders` is for a task that a model plans.
          runTool: this.deps.planner.runTool,
          newId: this.deps.planner.newId,
          logger: this.deps.logger,
          maxMillis: this.deps.budget().maxMillis,
          digestOf: workflows.digestOf,
          now: this.deps.now,
          onEnd: (summary) => {
            ended.summary = summary;
          },
        },
        this.controlFor(run),
        (event) => this.apply(run, event),
      );
    } catch (error) {
      this.deps.logger.error('A run of a workflow ended with an error', failureForLog(error));
      result = { state: 'failed', answer: BROKEN, steps: 0, toolCalls: 0 };
    }
    this.endRun(run, result);
    if (record !== null) this.hand(record, run, approved, ended.summary);
  }

  /**
   * The record of a run of a workflow, for the history, handed on when the card has ended: the id of the workflow and its digest, when it began, how long it took (by the clock, a pause
   * included) and how it ended. A run that the runner did not end well (it threw) is a run that failed, with no step reached.
   */
  private hand(
    record: (run: RunInput) => void,
    run: Run,
    approved: ApprovedRun,
    summary: RunSummary | null,
  ): void {
    const { view } = run;
    const ending = summary?.ending ?? 'failed';
    const steps =
      summary?.steps ??
      approved.workflow.steps.map((step) => ({
        stepId: step.id,
        result: 'not-reached' as const,
        durationMs: 0,
      }));
    try {
      record({
        workflowId: approved.workflowId,
        digest: approved.digest,
        startedAt: view.startedAt,
        durationMs: Math.max(0, (view.endedAt ?? this.deps.now()) - view.startedAt),
        ending,
        steps,
      });
    } catch (error) {
      this.deps.logger.error(
        'A run of a workflow could not be put in the history',
        failureForLog(error),
      );
    }
  }

  /** The end that both kinds of task share: what the audit log is told, and the view. */
  private endRun(run: Run, result: PlanResult): void {
    try {
      run.task.end(
        result.state === 'succeeded' ? 'ok' : result.state === 'failed' ? 'failed' : 'cancelled',
      );
    } catch (error) {
      this.deps.logger.error('The end of a task could not be recorded', failureForLog(error));
    }
    this.finish(run, result);
  }

  private controlFor(run: Run): PlanControl {
    return {
      proceed: () => {
        if (run.task.signal.aborted) return Promise.resolve(false);
        if (run.view.state !== 'paused') return Promise.resolve(true);
        return new Promise<boolean>((resolve) => run.waiters.push(resolve));
      },
      amendments: () => run.amendments.splice(0),
      elapsedMs: () => run.activeMs + (run.since === null ? 0 : this.deps.now() - run.since),
      others: () => run.beeCalls,
    };
  }

  private questionsFor(run: Run): UserQuestions {
    return {
      ask: (question, signal) =>
        new Promise<string | null>((resolve) => {
          if (signal.aborted || run.question !== null) {
            resolve(null);
            return;
          }
          const settle = (answer: string | null): void => {
            if (run.question !== settle) return;
            run.question = null;
            signal.removeEventListener('abort', onAbort);
            delete run.view.question;
            delete run.view.questionId;
            this.tick(run);
            this.emit(run);
            resolve(answer);
          };
          const onAbort = (): void => settle(null);
          run.question = settle;
          signal.addEventListener('abort', onAbort, { once: true });
          run.view.question = question;
          run.questions += 1;
          run.view.questionId = run.questions;
          this.tick(run);
          this.emit(run);
        }),
    };
  }

  private apply(run: Run, event: PlanEvent): void {
    const { view } = run;
    switch (event.type) {
      case 'thinking':
      case 'amended':
        // Nothing to show of a model that thinks, and a change was shown when the user made it.
        return;
      case 'message': {
        // What she says with her calls (an instruction, and then a wait) is for the user while the step goes on. The
        // answer that ends the task is not a message of this kind, and what was said goes when the task ends.
        const words = singleLine(event.text, MAX_SAID_CHARS);
        if (words === '') return;
        view.said = [...(view.said ?? []), words].slice(-MAX_SAID_ENTRIES);
        break;
      }
      case 'model':
        view.model = event.model;
        break;
      case 'told':
        view.told = event.name;
        break;
      case 'memories': {
        // Every model in the cloud that had them is named, each once, whatever model had them before it.
        const clouds = run.memoriesGiven?.clouds ?? [];
        const name = asName(event.label);
        run.memoriesGiven = {
          clouds: event.local || clouds.includes(name) ? clouds : [...clouds, name],
        };
        break;
      }
      case 'notice':
        view.notice = event.text;
        break;
      case 'step-started': {
        // A step of the Queen's own that is a tool call (not the check of the result, which is no call, and which says so: a call that a model makes is counted whatever name it gives it) is counted
        // against the cap of the task, with those of her bees.
        if (event.check !== true) {
          if (event.agent === undefined) run.queenCalls += 1;
          else run.beeCalls += 1;
        }
        const words = inWords(event.tool);
        const step: TimelineStep = {
          id: event.id,
          tool: words,
          summary:
            event.tool === DELEGATE
              ? 'Handing a part to a bee\u2026'
              : event.tool === DELEGATE_MANY
                ? 'Handing parts to bees\u2026'
                : `${words.charAt(0).toUpperCase()}${words.slice(1)}\u2026`,
          state: 'running',
          at: this.deps.now(),
          ...(event.agent === undefined ? {} : { agent: event.agent }),
        };
        view.steps.push(step);
        const bee = view.agents?.find((candidate) => candidate.id === event.agent);
        if (bee !== undefined) bee.steps += 1;
        break;
      }
      case 'step-finished': {
        const step = view.steps.find((candidate) => candidate.id === event.id);
        if (step !== undefined) {
          step.state = event.outcome.status;
          step.summary = event.outcome.summary;
          const detail = detailOf(event.tool, event.outcome);
          if (detail !== undefined) step.detail = detail;
        }
        break;
      }
      case 'agent-started':
        // A bee that was handed a part: who it is, in words of ours, and that it works. What it was asked and what it says are not here.
        view.agents = [
          ...(view.agents ?? []),
          {
            id: event.id,
            role: event.role,
            name: event.name,
            state: 'working',
            startedAt: this.deps.now(),
            steps: 0,
          },
        ];
        break;
      case 'agent-finished': {
        const bee = view.agents?.find((candidate) => candidate.id === event.id);
        if (bee !== undefined) {
          bee.state = event.state;
          bee.endedAt = this.deps.now();
        }
        break;
      }
      case 'usage': {
        // What the requests to the models came to, as numbers: the Queen's own on the task, a bee's on the bee (one that is not there is no one's). A new count is made each time, so that a view that was told
        // before is not changed by what comes after it.
        if (event.agent === undefined) {
          view.usage = addUsage(view.usage, event.usage);
        } else {
          const bee = view.agents?.find((candidate) => candidate.id === event.agent);
          if (bee !== undefined) bee.usage = addUsage(bee.usage, event.usage);
        }
        break;
      }
    }
    // What is true of the task: text that looked like orders was read, and the memories were given to a model (that taints it as well). Each is
    // said when it is true, whichever came first.
    if (run.task.tainted) view.warning = taintedWarning(run, run.task.tree.readSources);
    this.emit(run);
  }

  private finish(run: Run, result: PlanResult): void {
    const { view } = run;
    view.state = result.state;
    view.answer = result.answer;
    view.endedAt = this.deps.now();
    delete view.question;
    delete view.questionId;
    delete view.usingScreen;
    // The answer carries the end of the task, whichever it is: what was said on the way is about steps that are over.
    delete view.said;
    for (const step of view.steps) {
      if (step.state === 'running') step.state = 'stopped';
    }
    // A bee that was still at work when the task ended did not finish: it was stopped with the rest.
    for (const bee of view.agents ?? []) {
      if (bee.state === 'working') {
        bee.state = 'stopped';
        bee.endedAt = view.endedAt;
      }
    }
    this.tick(run);
    this.active = null;
    const isPrivate = this.privateRun(run);
    this.lastEnded = isPrivate ? null : taskStatusOf(view);
    if (!isPrivate) {
      const keeps = run.kind === 'queen' && run.captures && result.state === 'succeeded';
      if (keeps) view.saveable = true;
      this.finished.unshift(snapshot(view));
      if (keeps) {
        const [instruction = view.instruction, ...words] = run.said;
        this.records.set(view.id, {
          instruction,
          memoriesGiven: run.memoriesGiven !== null,
          words,
          calls: [...run.calls],
        });
      }
      for (const dropped of this.finished.splice(this.deps.keep ?? DEFAULT_KEEP)) {
        this.records.delete(dropped.id);
      }
    }
    // The history is given the end of the task, once, and nothing of a task that is private (it is not kept). The task is listed as ended before it is given, so that a page that the history tells at that
    // moment has the task among those that ended; the listeners are told after it, so that a page that is told sees the record.
    if (!isPrivate && run.record !== null) this.giveToHistory(run.record, snapshot(view));
    this.emit(run);
  }

  /** What the history gives for a task of the Queen that is admitted now: what to call when it is over, or nothing. It never throws. */
  private recordingForTask(): ((view: TaskView) => void) | null {
    try {
      return this.deps.activity?.recording() ?? null;
    } catch (error) {
      this.deps.logger.warn('The history of the tasks could not be asked', failureForLog(error));
      return null;
    }
  }

  private giveToHistory(record: (view: TaskView) => void, view: TaskView): void {
    try {
      record(view);
    } catch (error) {
      this.deps.logger.warn('The history of the tasks could not keep a task', failureForLog(error));
    }
  }

  /** What the tool that a task asked for was given and how it went, for `Run.calls`: the arguments as the model wrote them, none when they are more than a workflow could hold. */
  private recordCall(run: Run, call: ToolCall, outcome: StepOutcome): void {
    run.calls.push({
      tool: call.name,
      arguments:
        call.arguments.length > MAX_RECORDED_ARGUMENT_CHARS ? OVERSIZED_ARGUMENTS : call.arguments,
      status: outcome.status,
    });
  }

  /** The clock runs only while the task works: not at a pause, and not while it waits for the user (for her own question, or for a bee's). */
  private tick(run: Run): void {
    const counting =
      run.view.state === 'running' && run.question === null && !run.waiting && !run.childWaiting;
    const now = this.deps.now();
    if (counting && run.since === null) {
      run.since = now;
    } else if (!counting && run.since !== null) {
      run.activeMs += now - run.since;
      run.since = null;
    }
  }

  private wake(run: Run, proceed: boolean): void {
    for (const resolve of run.waiters.splice(0)) resolve(proceed);
  }

  private emit(run: Run): void {
    this.tell(snapshot(run.view), this.privateRun(run));
  }

  /**
   * Whether the task is private, as it is now: it began in a private session, or the user said something to it in one (`hearInPrivate`), or a part of it was handed to a bee in one, which makes the
   * whole request private for Guardian (the tree that the task shares with its bees). It stays so when the session ends while the task goes on, and everything that looks at tasks asks it here: what is
   * shown of the task, what is kept of it when it ends and what the listeners are told.
   */
  private privateRun(run: Run): boolean {
    if (!run.isPrivate && run.task.tree.isPrivate) run.isPrivate = true;
    return run.isPrivate;
  }

  /** Tells the listeners of a view of a task, as it is now. One that fails is logged and does not keep the others from being told. */
  private tell(view: TaskView, isPrivate: boolean): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(view, { isPrivate });
      } catch (error) {
        this.deps.logger.warn('A listener of the task view failed', failureForLog(error));
      }
    }
  }
}
