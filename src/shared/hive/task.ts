/**
 * What the user sees of a task the Queen is carrying out: its state, and a timeline of steps. Plain data, shared
 * by the main process (which makes it) and the bar (which shows it). Nothing here is what a model said: a step is
 * a line written by Beekeeper, and the answer is the one the user gets.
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
  /** The model that is planning, while it is known. */
  model?: string;
  /** A line about a change of model, when there was one. */
  notice?: string;
  /** Something the user should know about the task itself, such as text that tried to give it orders. */
  warning?: string;
  /** A question the Queen is waiting for the user to answer. */
  question?: string;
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

/** The card that shows a task in the bar. */
export function taskCardOf(task: TaskView): TaskCard {
  return { kind: 'task', id: `task-${task.id}`, createdAt: task.startedAt, task };
}
