/** IPC schemas and payload types of the workflows. */
import { z } from 'zod';
import { TaskIdSchema } from '../../hive/task';
import { WORKFLOW_LIMITS } from '../../hive/workflow';
import type {
  WorkflowRunAnswer,
  WorkflowSaveTaskAnswer,
  WorkflowsView,
} from '../../hive/workflowPage';
import { isWorkflowId } from '../../hive/workflowStore';

const out = <T>() => z.custom<T>();

/** The name of a parameter, as the workflows have them (`PARAM_NAME` of `workflow.ts`): lower-case letters, digits and `_`. */
const ParamNameSchema = z.string().regex(/^[a-z][a-z0-9_]{0,29}$/);

/**
 * The values of the parameters of a run: no more than a workflow has parameters, each a text of at most the longest text, a number or a boolean. Which names the workflow has, and whether each value
 * is the parameter's (its type, its limits, its choices), is for the review to tell: it answers `values`, and says no name that was sent.
 */
const ValuesSchema = z
  .record(
    ParamNameSchema,
    z.union([z.string().max(WORKFLOW_LIMITS.textChars), z.number().finite(), z.boolean()]),
  )
  .refine((values) => Object.keys(values).length <= WORKFLOW_LIMITS.params);

export const workflowsInvokeSchemas = {
  'workflows:view': { input: z.void(), output: out<WorkflowsView>() },
  'workflows:run': {
    input: z
      .object({
        id: z.string().refine(isWorkflowId),
        values: ValuesSchema,
      })
      .strict(),
    output: out<WorkflowRunAnswer>(),
  },
  'workflows:saveTask': {
    input: z.object({ taskId: TaskIdSchema }).strict(),
    output: out<WorkflowSaveTaskAnswer>(),
  },
};

export const workflowsEventSchemas = {
  'workflows:changed': out<WorkflowsView>(),
};
