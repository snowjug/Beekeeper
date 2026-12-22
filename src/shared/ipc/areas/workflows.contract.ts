/** IPC schemas and payload types of the workflows. */
import { z } from 'zod';
import { TaskIdSchema } from '../../hive/task';
import { WORKFLOW_LIMITS } from '../../hive/workflow';
import {
  workflowEditSchema,
  type WorkflowEditableAnswer,
  type WorkflowEditAnswer,
} from '../../hive/workflowEdit';
import {
  DRAFT_MAX_CHARS,
  type WorkflowAdaptAnswer,
  type WorkflowChangeAnswer,
  type WorkflowDraftAnswer,
  type WorkflowPhraseAnswer,
  type WorkflowRunAnswer,
  type WorkflowSaveTaskAnswer,
  type WorkflowScheduleAnswer,
  type WorkflowTriggerAnswer,
  type WorkflowUndoAnswer,
  type WorkflowsView,
} from '../../hive/workflowPage';
import { scheduleRuleSchema } from '../../hive/workflowSchedule';
import { isProgramName } from '../../hive/workflowTrigger';
import type { WorkflowExportAnswer, WorkflowImportAnswer } from '../../hive/workflowTransfer';
import { isWorkflowId } from '../../hive/workflowStore';
import type { WorkflowRecordAnswer, WorkflowRecordStartAnswer } from '../../hive/workflowRecording';

const out = <T>() => z.custom<T>();

/** The revision of the list that the page was looking at (`WorkflowStoreView.revision`): a whole number that goes up from 0. Whether it is the store's is for the store to say; it answers `changed`. */
const RevisionSchema = z.number().int().nonnegative();

/**
 * What the page saw of the history (`HistoryPage.stamp`): the state, how many records were left out, how many runs, and the id of the newest one, as the service writes them. The history has no
 * revision, so what a request to clear it names is this; whether it is the history's is for the service to say, and it answers `changed`.
 */
const StampSchema = z
  .string()
  .regex(/^(ready|locked|damaged|unavailable)\|\d{1,9}\|\d{1,3}\|[A-Za-z0-9_-]{0,40}$/);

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
  'workflows:draft': {
    input: z.object({ description: z.string().trim().min(1).max(DRAFT_MAX_CHARS) }).strict(),
    output: out<WorkflowDraftAnswer>(),
  },
  'workflows:record': { input: z.void(), output: out<WorkflowRecordStartAnswer>() },
  'workflows:reviewRecording': { input: z.void(), output: out<WorkflowRecordAnswer>() },
  'workflows:discardRecording': { input: z.void(), output: out<void>() },
  'workflows:adapt': {
    input: z.object({ id: z.string().refine(isWorkflowId) }).strict(),
    output: out<WorkflowAdaptAnswer>(),
  },
  'workflows:editable': {
    input: z.object({ id: z.string().refine(isWorkflowId) }).strict(),
    output: out<WorkflowEditableAnswer>(),
  },
  'workflows:edit': { input: workflowEditSchema, output: out<WorkflowEditAnswer>() },
  'workflows:export': {
    input: z.object({ id: z.string().refine(isWorkflowId) }).strict(),
    output: out<WorkflowExportAnswer>(),
  },
  'workflows:import': { input: z.void(), output: out<WorkflowImportAnswer>() },
  'workflows:setSchedule': {
    input: z
      .object({ id: z.string().refine(isWorkflowId), rule: scheduleRuleSchema.nullable() })
      .strict(),
    output: out<WorkflowScheduleAnswer>(),
  },
  'workflows:setTrigger': {
    // The page names a program (of those listed to it) or takes the trigger away; a folder is chosen in a window of Windows (`workflows:chooseFolder`), never named by the page.
    input: z
      .object({
        id: z.string().refine(isWorkflowId),
        program: z.string().refine(isProgramName).nullable(),
      })
      .strict(),
    output: out<WorkflowTriggerAnswer>(),
  },
  'workflows:chooseFolder': {
    input: z.object({ id: z.string().refine(isWorkflowId) }).strict(),
    output: out<WorkflowTriggerAnswer>(),
  },
  'workflows:programs': { input: z.void(), output: out<readonly string[]>() },
  'workflows:setPhrase': {
    // What the service takes is shorter (`PHRASE_LIMITS`): a longer text is refused there, and the page is told that it is too long.
    input: z
      .object({ id: z.string().refine(isWorkflowId), phrase: z.string().max(200).nullable() })
      .strict(),
    output: out<WorkflowPhraseAnswer>(),
  },
  'workflows:undoRun': {
    input: z.object({ id: z.string().refine(isWorkflowId) }).strict(),
    output: out<WorkflowUndoAnswer>(),
  },
  'workflows:delete': {
    input: z
      .object({
        id: z.string().refine(isWorkflowId),
        revision: RevisionSchema,
      })
      .strict(),
    output: out<WorkflowChangeAnswer>(),
  },
  'workflows:clear': {
    input: z.object({ revision: RevisionSchema }).strict(),
    output: out<WorkflowChangeAnswer>(),
  },
  'workflows:repair': {
    input: z.object({ revision: RevisionSchema }).strict(),
    output: out<WorkflowChangeAnswer>(),
  },
  'workflows:startFresh': {
    input: z.object({ revision: RevisionSchema }).strict(),
    output: out<WorkflowChangeAnswer>(),
  },
  'workflows:clearHistory': {
    input: z.object({ stamp: StampSchema }).strict(),
    output: out<WorkflowChangeAnswer>(),
  },
  'workflows:startFreshHistory': {
    input: z.object({ stamp: StampSchema }).strict(),
    output: out<WorkflowChangeAnswer>(),
  },
};

export const workflowsEventSchemas = {
  'workflows:changed': out<WorkflowsView>(),
};
