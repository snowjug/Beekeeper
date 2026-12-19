/**
 * What the user sees of a task the Queen is carrying out: its state, and a timeline of steps. Plain data, shared
 * by the main process (which makes it) and the bar (which shows it). A step is a line written by Beekeeper, and the
 * answer is the one the user gets. What a model said while it worked (`said`) is text from a model: it is made plain and
 * cut before it is put here, shown as text, and never read as markup or as an instruction.
 */
import { z } from 'zod';
import type { TaskCard } from '../cards';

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
