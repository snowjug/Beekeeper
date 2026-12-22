/**
 * What the workflows share of the page's text of a transfer: closed lists, as `workflowPage.ts` has for a run. A workflow is taken out to a file that the user names in a window of Windows, and a
 * file that the user names in a window of Windows is brought in; the page never sees a path, a file or what is in it, and is told only the answers below.
 */
/**
 * Why a workflow was not exported: workflows are off (`off`), a window of the workflows is open (`busy`), there is no such workflow (`missing`), the user closed the window in which they choose
 * the file (`declined`: the page says nothing), the mode changed while it was open (`changed`), the file could not be written (`failed`), or something went wrong (`unavailable`).
 */
export const WORKFLOW_EXPORT_REFUSALS = [
  'off',
  'busy',
  'missing',
  'declined',
  'changed',
  'failed',
  'unavailable',
] as const;
export type WorkflowExportRefusal = (typeof WORKFLOW_EXPORT_REFUSALS)[number];

export type WorkflowExportAnswer =
  { readonly ok: true } | { readonly ok: false; readonly reason: WorkflowExportRefusal };

/**
 * Why a file was not brought in as a workflow: the answers of an export that fit it, and `private` (a private session), `too-large` (the file is larger than a workflow file may be), `unreadable` (the FILE
 * could not be read), `not-a-workflow` (it is no workflow that is read: not JSON, a field that is not allowed or not valid, a digest that is not the digest of what it holds; the page says no word of the
 * file), `not-runnable` (a step is not one that a workflow may have, or cannot be said), `too-long` (it is too long to confirm), and what the store says of a change that is not made (`full`, `needs-repair`,
 * `unknown`, and `failed` for a store that could not be read or written).
 */
export const WORKFLOW_IMPORT_REFUSALS = [
  'off',
  'private',
  'busy',
  'declined',
  'too-large',
  'unreadable',
  'not-a-workflow',
  'not-runnable',
  'too-long',
  'changed',
  'full',
  'needs-repair',
  'failed',
  'unknown',
  'unavailable',
] as const;
export type WorkflowImportRefusal = (typeof WORKFLOW_IMPORT_REFUSALS)[number];

export type WorkflowImportAnswer =
  | { readonly ok: true; readonly id: string; readonly kept: 'saved' | 'unchanged' }
  | { readonly ok: false; readonly reason: WorkflowImportRefusal };
