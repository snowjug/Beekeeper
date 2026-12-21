import type { Param, ParamValue, WorkflowSource } from '@shared/hive/workflow';
import type { WorkflowRunRefusal } from '@shared/hive/workflowPage';
import type { WorkflowStoreState } from '@shared/hive/workflowStore';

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
    'The file of your workflows is not what Beekeeper expects, so it is kept as it is and not written over.',
  unavailable:
    'The file of your workflows could not be read. It is read again when you open this page.',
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
