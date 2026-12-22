/**
 * Editing a kept workflow (LE-11): its name and what it is for, which of its steps there are and in what order, the values that a step is given, and new steps written in words. The page is given each step
 * as the review says it, with its values as fields, and sends back the order, the values and the words. The main process rebuilds the workflow from the one that it keeps — never from anything else that the
 * page sent — and keeps it only on a yes in a window of Windows that shows every step.
 */
import { z } from 'zod';
import { WORKFLOW_LIMITS } from './workflow';
import type { WorkflowDraftRefusal } from './workflowPage';
import { isWorkflowId } from './workflowStore';

/** How many characters of words ask for new steps, as for a draft. */
export const EDIT_ADD_CHARS = 500;

interface FieldBase {
  /** The name of the argument of the tool, which is what an edit names it by. */
  readonly key: string;
}

export type EditField =
  | (FieldBase & {
      readonly type: 'text';
      readonly value: string;
      /** The argument takes a few lines, which a one-line control would run together. */
      readonly multiline?: true;
    })
  | (FieldBase & {
      readonly type: 'number';
      readonly value: number;
      readonly min?: number;
      readonly max?: number;
    })
  | (FieldBase & { readonly type: 'boolean'; readonly value: boolean })
  | (FieldBase & {
      readonly type: 'choice';
      readonly value: string;
      readonly options: readonly string[];
    });

export interface EditStep {
  /** What the tool says that the step does, or empty when it cannot say. */
  readonly words: string;
  readonly fields: readonly EditField[];
  /** The questions of the parameters that the step takes its values from. */
  readonly asks: readonly string[];
}

export interface EditableWorkflow {
  /** The digest of the workflow that the steps were read from: an edit of an older one is not kept. */
  readonly digest: string;
  readonly name: string;
  readonly description: string;
  readonly steps: readonly EditStep[];
  /** A model that can add steps from words is ready. */
  readonly canAdd: boolean;
}

export type WorkflowEditableAnswer =
  | { readonly ok: true; readonly workflow: EditableWorkflow }
  | { readonly ok: false; readonly reason: 'off' | 'private' | 'missing' | 'unavailable' };

const argKey = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/);

export const workflowEditSchema = z
  .object({
    id: z.string().refine(isWorkflowId),
    digest: z.string().regex(/^[0-9a-f]{64}$/),
    name: z.string().min(1).max(WORKFLOW_LIMITS.nameChars),
    description: z.string().max(WORKFLOW_LIMITS.descriptionChars),
    /** The steps to keep, in their new order, each named by where it stands now (from 0), with the values that were changed. */
    steps: z
      .array(
        z
          .object({
            from: z
              .number()
              .int()
              .min(0)
              .max(WORKFLOW_LIMITS.steps - 1),
            values: z.record(
              argKey,
              z.union([z.string().max(WORKFLOW_LIMITS.textChars), z.number(), z.boolean()]),
            ),
          })
          .strict(),
      )
      .max(WORKFLOW_LIMITS.steps),
    /** What new steps, after the others, should do, in words. */
    add: z.string().max(EDIT_ADD_CHARS).optional(),
  })
  .strict();

export type WorkflowEdit = z.infer<typeof workflowEditSchema>;

/**
 * Why an edit was not kept: as for a draft (the workflows are off, a private session, a window that is open, the model, the window not confirmed, the file), the workflow is not there (`missing`), or what was
 * sent does not make a workflow that can be kept (`invalid`).
 */
export type WorkflowEditRefusal = WorkflowDraftRefusal | 'missing' | 'invalid';

export type WorkflowEditAnswer =
  | { readonly ok: true; readonly kept: 'saved' | 'unchanged' }
  | { readonly ok: false; readonly reason: WorkflowEditRefusal; readonly message?: string };
