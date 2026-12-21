import type { Param, ParamValue, WorkflowSource } from '@shared/hive/workflow';
import type { WorkflowChangeRefusal, WorkflowRunRefusal } from '@shared/hive/workflowPage';
import type { WorkflowStoreState } from '@shared/hive/workflowStore';

/** The four changes of the list that cannot be taken back, as the page names them. */
export type WorkflowChange = 'delete' | 'clear' | 'repair' | 'startFresh';

/**
 * What the page says of a run that did not start, for each answer of the closed list. Nothing is said of a run that the user did not confirm: they pressed Cancel, and know it. None of it
 * repeats a word that a workflow or a failure wrote.
 */
export const RUN_REFUSAL_WORDS: Readonly<Record<WorkflowRunRefusal, string | null>> = {
  off: 'Workflows are off, so nothing was run. Turn them on above to run one.',
  private: 'A private session is on, so nothing was run. End it to run a workflow.',
  busy: 'Beekeeper is busy with a task or with a window that asks you something, so nothing was run. Try again when it is done.',
  missing: 'That workflow is not there any more, so nothing was run.',
  values:
    'One of the values is not what the workflow asks for, so nothing was run. Check them and try again.',
  'not-runnable':
    'This workflow cannot run as it stands: one of its steps is not allowed in a workflow, or cannot be described. Nothing was run.',
  'too-long': 'This workflow is too long to confirm in the windows of Windows, so nothing was run.',
  declined: null,
  changed:
    'What you were asked about is not what is there any more (it changed, or a stop, a private session or the switch came while the window was open), so nothing was run.',
  unavailable: 'Something went wrong, so nothing was run.',
};

export const SOURCE_WORDS: Readonly<Record<WorkflowSource, string>> = {
  'saved-task': 'kept from a task',
  written: 'written by hand',
  imported: 'imported from a file',
};

/** Where the file of the workflows stands, when it cannot be listed: the words for each state that is not `ready`. */
export const STORE_STATE_WORDS: Readonly<Record<Exclude<WorkflowStoreState, 'ready'>, string>> = {
  locked:
    'Another program has the file of your workflows open, or you may not read it. It is left as it is and read again when you open this page.',
  damaged:
    'The file of your workflows is not what Beekeeper expects, so it is kept as it is and not written over. Starting again puts it aside, and never deletes it, and begins an empty list.',
  unavailable:
    'The file of your workflows could not be read. It is read again when you open this page.',
};

/** What the page says when the file has records that could not be read (a number of them), as the notice that holds the button that repairs the list. */
export function droppedWords(dropped: number): string {
  const records = dropped === 1 ? '1 record' : `${dropped} records`;
  return `${records} in the file of your workflows could not be read, so no workflow can be kept or deleted until the list is repaired. Repairing keeps a copy of the file as it is, and then writes the workflows that could be read.`;
}

/**
 * What the page says of a change that was not made, for each reason of the closed list and for each of the four changes (what was not done is said in the words of the change). Nothing is
 * said of a change that the user did not confirm: they pressed Cancel, and know it. None of it repeats a word that a workflow or a failure wrote.
 */
export function changeRefusalWords(
  change: WorkflowChange,
  reason: WorkflowChangeRefusal,
): string | null {
  const notDone = CHANGE_NOT_DONE[change];
  switch (reason) {
    case 'declined':
      return null;
    case 'private':
      return `A private session is on, so ${notDone}. End it to change your workflows.`;
    case 'busy':
      return `Beekeeper is busy with a task or with a window that asks you something, so ${notDone}. Try again when it is done.`;
    case 'missing':
      return 'That workflow is not there any more, so nothing was deleted.';
    case 'not-needed':
      return CHANGE_NOT_NEEDED[change];
    case 'changed':
      return `What you were asked about is not what is there any more (the list changed, or a stop, a private session or the switch came while the window was open), so ${notDone}. The list below is as it is now.`;
    case 'needs-repair':
      return 'Some records in the file of your workflows could not be read, and deleting would lose them, so nothing was deleted. Repair the list first.';
    case 'unreadable':
      return `The file of your workflows cannot be read right now, so ${notDone}.`;
    case 'failed':
      return `The change could not be written to your disk, so ${notDone}.`;
    case 'unknown':
      return 'It is not known whether the change was made: the write failed after the file was put in place. The list below is what the file holds now.';
    case 'unavailable':
      return `Something went wrong, so ${notDone}.`;
  }
}

/** What was not done, for the four changes: the end of "so nothing was ...". */
const CHANGE_NOT_DONE: Readonly<Record<WorkflowChange, string>> = {
  delete: 'nothing was deleted',
  clear: 'nothing was deleted',
  repair: 'the list was not repaired',
  startFresh: 'the file was not put aside',
};

/** What is said when there is nothing to do, for each of the changes that can have nothing to do. */
const CHANGE_NOT_NEEDED: Readonly<Record<WorkflowChange, string>> = {
  delete: 'That workflow is not there any more, so nothing was deleted.',
  clear: 'There is no workflow to delete.',
  repair: 'Every record in the file could be read, so there is nothing to repair.',
  startFresh: 'The file is not damaged, so it was not put aside.',
};

/** One field of the form of a run: what the user typed or chose, as the field gives it (a text, whether it is checked). */
export type FieldState = string | boolean;

/** The first value of a field: the default of the parameter, or nothing typed yet (a checkbox is not checked, a choice is the first). */
export function initialField(param: Param): FieldState {
  switch (param.type) {
    case 'boolean':
      return param.default ?? false;
    case 'number':
      return param.default === undefined ? '' : String(param.default);
    case 'choice':
      return param.default ?? param.options[0] ?? '';
    default:
      return param.default ?? '';
  }
}

/**
 * The values that the form says, for the parameters that have one: a text as typed, a number as a number, a checkbox as a yes or a no, a choice as chosen. A field that is empty is left out
 * (the workflow takes its default, or says that a value is missing), and so is a number that is not one. Which values are the parameters' is for the main process to say.
 */
export function valuesOf(
  params: readonly Param[],
  fields: Readonly<Record<string, FieldState>>,
): Record<string, ParamValue> {
  const values: Record<string, ParamValue> = {};
  for (const param of params) {
    const field = fields[param.name];
    if (field === undefined) continue;
    if (param.type === 'boolean') {
      values[param.name] = field === true;
    } else if (typeof field === 'string' && field !== '') {
      if (param.type === 'number') {
        const number = Number(field);
        if (Number.isFinite(number)) values[param.name] = number;
      } else {
        values[param.name] = field;
      }
    }
  }
  return values;
}
