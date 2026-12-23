/**
 * What the user sees of a task the Queen is carrying out: its state, and a timeline of steps. Plain data, shared
 * by the main process (which makes it) and the bar (which shows it). A step is a line written by Beekeeper, and the
 * answer is the one the user gets. What a model said while it worked (`said`) is text from a model: it is made plain and
 * cut before it is put here, shown as text, and never read as markup or as an instruction.
 */
import { z } from 'zod';
import type { TaskCard } from '../cards';
import type { AgentId } from './agents/roles';

export const TASK_STATES = ['running', 'paused', 'succeeded', 'failed', 'cancelled'] as const;
export type TaskState = (typeof TASK_STATES)[number];

export function isTaskFinished(state: TaskState): boolean {
  return state === 'succeeded' || state === 'failed' || state === 'cancelled';
}

export const STEP_STATES = [
  'running',
  'done',
  'refused',
  'denied',
  'declined',
  'stopped',
  'failed',
] as const;
export type StepState = (typeof STEP_STATES)[number];

/** Where a bee stands in a task: it works, or it is over (it finished its part, could not, or was stopped). */
export const AGENT_STATES = ['working', 'done', 'failed', 'stopped'] as const;
export type AgentState = (typeof AGENT_STATES)[number];

/**
 * What the calls to a model came to, as numbers and nothing else: how many times a model was asked, how many tokens went in and came out (as the provider said, or as far as they can be told from
 * what was sent and what came back), and what that cost in US dollars at the prices that the user entered (a model on this PC costs nothing). The calls of a cloud model that has no price are counted
 * apart, since their cost is not known: it is not in `costUsd`.
 */
export interface AgentUsage {
  requests: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  unpricedRequests: number;
}

/**
 * One bee that took a part of a task, as the task card shows it: who it is, how it stands and how much it has done. Fixed words of ours, numbers and times: nothing of what
 * it was asked, what it said or what it read.
 */
export interface AgentView {
  /** The role and the number of the bee of that role in this task ("scout-1"). The steps of the timeline that it took carry it (`TimelineStep.agent`). */
  id: string;
  role: AgentId;
  /** What it is called ("Scout Bee"). */
  name: string;
  state: AgentState;
  /** Epoch milliseconds. */
  startedAt: number;
  endedAt?: number;
  /** How many steps (tool calls) it has taken, the one that is under way included. */
  steps: number;
  /** What its calls to a model came to so far, when any were counted. */
  usage?: AgentUsage;
}

/** One line of the timeline. */
export interface TimelineStep {
  id: string;
  /** What was called, in words: "set volume". */
  tool: string;
  /** What it did, or what stopped it: "Change the volume", "Lock the PC: you said no". */
  summary: string;
  state: StepState;
  /** Epoch milliseconds when it started. */
  at: number;
  /** The bee that took the step (`AgentView.id`), when it was not the Queen's own. */
  agent?: string;
  /**
   * One line of plain text about what came of the step, for a mark, a wait or a step that did not work: which control
   * was marked, what changed, or why not. At most `MAX_STEP_DETAIL_CHARS`.
   */
  detail?: string;
}

/** What the progress view of one task shows. */
export interface TaskView {
  id: string;
  /** What the user asked for. */
  instruction: string;
  state: TaskState;
  steps: TimelineStep[];
  /** The bees that took a part of the task, in the order that they were asked: none when the Queen did it all herself. */
  agents?: AgentView[];
  /** What the calls of the Queen's own planner to a model came to so far (the bees' are in `agents`), when any were counted. */
  usage?: AgentUsage;
  /** What the Queen says at the end (or why it could not). */
  answer?: string;
  /**
   * What the Queen said with her tool calls while the task went on, oldest first: the newest `MAX_SAID_ENTRIES`, each
   * of plain text and at most `MAX_SAID_CHARS`. It is there only while the task goes on: the answer carries its end.
   */
  said?: string[];
  /** The model that is planning, while it is known. */
  model?: string;
  /** A line about a change of model, when there was one. */
  notice?: string;
  /** Something the user should know about the task itself, such as text that tried to give it orders. */
  warning?: string;
  /** A question the Queen is waiting for the user to answer. */
  question?: string;
  /**
   * Which question that is: 1 for the first one the task asks, and one more for each after it. It is there with the question,
   * and an answer says which question it is for, so that what was meant for one is never taken for the answer to the next.
   */
  questionId?: number;
  /** The task has looked at the screen and is working it: the card says so for as long as the task goes on. */
  usingScreen?: boolean;
  /** The task looked at the screen at some time: the card of a task that ended says so, since a single look is over before it can be seen (GU-02). */
  lookedAtScreen?: true;
  /**
   * The name of the program that was in front when the bar was opened, as it was told to the model of this task (VI-12, off until the user switches it on): from a fixed list, never a title or a word
   * of a window. It is there from the moment that a provider was asked with it, so that the card says what was told.
   */
  told?: string;
  /**
   * The task can be kept as a workflow: workflows were on when it was admitted, it went well, and it is not private. The card then has a button for it, which asks the main process (the card
   * is named, and nothing else is sent): the draft is made there and the user is asked in a window of Windows. It says that a record of the task is kept, not that a draft can be made.
   */
  saveable?: true;
  startedAt: number;
  endedAt?: number;
}

/** What the user may do to a task that is running. */
export const TASK_CONTROLS = ['pause', 'resume', 'cancel'] as const;
export type TaskControl = (typeof TASK_CONTROLS)[number];

export const TaskIdSchema = z.string().min(1).max(80);

/** The most a request, a change of it and the answer to a question of the Queen may hold. */
export const MAX_INSTRUCTION_CHARS = 2000;
export const MAX_AMENDMENT_CHARS = 500;
export const MAX_ANSWER_CHARS = 500;

/** What a task may say while it works: how many things its view holds (the newest), and how long each may be. */
export const MAX_SAID_ENTRIES = 3;
export const MAX_SAID_CHARS = 600;
/** The most that the detail of a step may hold. */
export const MAX_STEP_DETAIL_CHARS = 300;

/** The card that shows a task in the bar. */
export function taskCardOf(task: TaskView): TaskCard {
  return { kind: 'task', id: `task-${task.id}`, createdAt: task.startedAt, task };
}

/** Where a task can stand, as far as one fixed sentence tells it (see `TaskStatus`). */
export const TASK_STATUS_STATES = [
  'working',
  'waiting-for-answer',
  'waiting-for-approval',
  'paused',
  'held-for-takeover',
  'succeeded',
  'failed',
  'cancelled',
] as const;
export type TaskStatusState = (typeof TASK_STATUS_STATES)[number];

/**
 * Where a task stands, for a sentence that is said aloud at once and shown: what it is doing or waiting for, and nothing
 * else. It holds no text, not what the user asked for and not what a model said: a sentence that is spoken unasked is
 * made of fixed words, and what is told here is only which of them.
 */
export interface TaskStatus {
  state: TaskStatusState;
  /** How many steps the task has taken, the one that is under way included. */
  steps: number;
  /** The task has looked at the screen and is working it, and it is not over. */
  usingScreen: boolean;
}

/** Whether the task that the status is of still goes on (it works, or waits for the user, or is held). */
export function isTaskStatusActive(status: TaskStatus): boolean {
  return status.state !== 'succeeded' && status.state !== 'failed' && status.state !== 'cancelled';
}

/** What a task waits for or is held for that its view does not say: only the one that runs it knows. */
export interface TaskHolds {
  /** Guardian asks the user to allow a step, and the task waits for the answer. */
  waitingForApproval?: boolean;
  /** The user took over the mouse or keyboard: the task is held until they let it go on. */
  heldForTakeover?: boolean;
}

/**
 * The status of a task, from its view and what it is held for. A task that is held (paused, or because the user took over)
 * waits for the user to let it go on whatever else it waits for; then the question that it asked, then a step that is to
 * be allowed. Nothing is copied from the view but how many steps there are and whether the screen is in use.
 */
export function taskStatusOf(view: TaskView, holds: TaskHolds = {}): TaskStatus {
  const steps = view.steps.length;
  if (view.state === 'succeeded' || view.state === 'failed' || view.state === 'cancelled') {
    return { state: view.state, steps, usingScreen: false };
  }
  const usingScreen = view.usingScreen === true;
  if (view.state === 'paused') {
    const state = holds.heldForTakeover === true ? 'held-for-takeover' : 'paused';
    return { state, steps, usingScreen };
  }
  if (view.question !== undefined) return { state: 'waiting-for-answer', steps, usingScreen };
  if (holds.waitingForApproval === true) {
    return { state: 'waiting-for-approval', steps, usingScreen };
  }
  return { state: 'working', steps, usingScreen };
}
