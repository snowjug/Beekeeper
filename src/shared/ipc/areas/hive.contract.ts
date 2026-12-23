/** IPC schemas and payload types of the Queen's tasks. */
import { z } from 'zod';
import type { ActivitySnapshot } from '../../hive/activity';
import {
  MAX_AMENDMENT_CHARS,
  MAX_ANSWER_CHARS,
  TASK_CONTROLS,
  TaskIdSchema,
  type TaskView,
} from '../../hive/task';

const out = <T>() => z.custom<T>();

/** Whether the task took the request: false when it is not there any more, or cannot do that now. */
export interface HiveAck {
  ok: boolean;
}

/** How many records of how the tasks went are kept, and how many tasks that ended are still listed (what "Clear history" forgets of the Hive): two numbers and nothing of the tasks. */
export interface HiveKept {
  kept: number;
  held: number;
}

export const hiveInvokeSchemas = {
  'hive:control': {
    input: z.object({ taskId: TaskIdSchema, action: z.enum(TASK_CONTROLS) }).strict(),
    output: out<HiveAck>(),
  },
  'hive:amend': {
    input: z
      .object({ taskId: TaskIdSchema, text: z.string().trim().min(1).max(MAX_AMENDMENT_CHARS) })
      .strict(),
    output: out<HiveAck>(),
  },
  'hive:answer': {
    input: z
      .object({
        taskId: TaskIdSchema,
        // Which question the answer is for: one that says none, or one that is not a number of a question, is not passed on.
        questionId: z.number().int().positive(),
        text: z.string().max(MAX_ANSWER_CHARS).nullable(),
      })
      .strict(),
    output: out<HiveAck>(),
  },
  'hive:tasks': { input: z.void(), output: out<TaskView[]>() },
  'hive:activity': { input: z.void(), output: out<ActivitySnapshot>() },
  'hive:clearActivity': { input: z.void(), output: out<ActivitySnapshot>() },
  'hive:kept': { input: z.void(), output: out<HiveKept>() },
};

export const hiveEventSchemas = {
  'hive:task': out<TaskView>(),
  'hive:activityChanged': out<ActivitySnapshot>(),
};
