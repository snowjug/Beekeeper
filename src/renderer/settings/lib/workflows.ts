import type { Param, ParamValue, WorkflowSource } from '@shared/hive/workflow';
import type { HistoryState, RunEnding } from '@shared/hive/workflowHistory';
import type {
  HistoryTrouble,
  WorkflowAdaptRefusal,
  WorkflowChangeRefusal,
  WorkflowDraftRefusal,
  WorkflowItem,
  WorkflowPhraseRefusal,
  WorkflowRunRefusal,
  WorkflowScheduleRefusal,
  WorkflowTriggerRefusal,
  WorkflowUndoRefusal,
} from '@shared/hive/workflowPage';
import type { WorkflowEditRefusal } from '@shared/hive/workflowEdit';
import type {
  WorkflowRecordRefusal,
  WorkflowRecordStartRefusal,
} from '@shared/hive/workflowRecording';
import type { WorkflowStoreState } from '@shared/hive/workflowStore';
import type { WorkflowExportRefusal, WorkflowImportRefusal } from '@shared/hive/workflowTransfer';
import { pluralize } from './format';

/** The changes that cannot be taken back, as the page names them: four of the list of workflows, and two of the history of the runs. */
export type WorkflowChange =
  'delete' | 'clear' | 'repair' | 'startFresh' | 'clearHistory' | 'startFreshHistory';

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

/** What the page says of a workflow that was not taken out to a file. Nothing is said when the user closed the window in which they name the file: they know. No word of a path or of a failure is repeated. */
export const EXPORT_REFUSAL_WORDS: Readonly<Record<WorkflowExportRefusal, string | null>> = {
  off: 'Workflows are off, so nothing was exported.',
  busy: 'Beekeeper is busy with a window that asks you something, so nothing was exported. Try again when it is done.',
  missing: 'That workflow is not there any more, so nothing was exported.',
  declined: null,
  changed:
    'The switch of the workflows was turned off while the window was open, so nothing was exported.',
  failed:
    'The file could not be written there, or it is not known that it was kept. Check the file that you chose, or choose another place and try again.',
  unavailable: 'Something went wrong, so nothing was exported.',
};

/** What the page says of a file that was not brought in as a workflow. Nothing is said when the user closed a window: they know. No word of the file, a path or a failure is repeated. */
export const IMPORT_REFUSAL_WORDS: Readonly<Record<WorkflowImportRefusal, string | null>> = {
  off: 'Workflows are off, so nothing was imported. Turn them on above to import one.',
  private: 'A private session is on, so nothing was imported. End it to import a workflow.',
  busy: 'Beekeeper is busy with a window that asks you something, so nothing was imported. Try again when it is done.',
  declined: null,
  'too-large': 'That file is larger than the file of a workflow can be, so nothing was imported.',
  unreadable: 'That file could not be read, so nothing was imported.',
  'not-a-workflow':
    'That file is not a workflow that Beekeeper can read (it may be damaged, changed by hand, or from something else), so nothing was imported.',
  'not-runnable':
    'That workflow has a step that is not allowed in a workflow, or that cannot be described, so nothing was imported.',
  'too-long':
    'That workflow is too long to confirm in the windows of Windows, so nothing was imported.',
  changed:
    'Something changed while the window was open (your workflows, a private session or the switch), so nothing was imported.',
  full: 'You keep as many workflows as Beekeeper can hold. Delete one, then import this again.',
  'needs-repair':
    'The file of your workflows has to be repaired before anything is kept in it, so nothing was imported.',
  failed: 'The workflow could not be kept, so nothing was imported.',
  unknown:
    'It is not known whether the workflow was kept. Look at the list below, and import it again if it is not there.',
  unavailable: 'Something went wrong, so nothing was imported.',
};

/** What the page says when a file was brought in and kept. */
export const IMPORT_KEPT_WORDS: Readonly<Record<'saved' | 'unchanged', string>> = {
  saved:
    'The workflow is kept, and it is in the list below. It runs only after you confirm every step in a window of Windows.',
  unchanged: 'You have this workflow already, so nothing was changed.',
};

/** What the page says of a workflow that was not kept from what the user wrote (LE-05). Nothing is said of a draft that the user did not confirm: they pressed Cancel, and know it. No word of the draft is repeated. */
export const DRAFT_REFUSAL_WORDS: Readonly<Record<WorkflowDraftRefusal, string | null>> = {
  off: 'Workflows are off, so nothing was drafted. Turn them on above.',
  private: 'A private session is on, so nothing was drafted. End it to draft a workflow.',
  busy: 'Beekeeper is busy with a draft or with a window that asks you something, so nothing was kept. Try again when it is done.',
  'no-model':
    'No language model that can call tools is ready, so nothing was drafted. Check Settings > AI.',
  model: 'The model did not answer, so nothing was kept.',
  stopped: 'Stopped: nothing was kept.',
  nothing:
    'The model found no step that a workflow can hold in what you wrote, so nothing was kept. Say what to open or change, step by step.',
  'not-runnable':
    'A step of the draft cannot run in a workflow, or cannot be described, so nothing was kept.',
  'too-long': 'The draft is too long to confirm in the windows of Windows, so nothing was kept.',
  declined: null,
  changed:
    'Something changed while it was drafted or while the window was open (your workflows, a private session or the switch), so nothing was kept.',
  full: 'You keep as many workflows as Beekeeper can hold. Delete one, then draft this again.',
  'needs-repair':
    'The file of your workflows has to be repaired before anything is kept in it, so nothing was kept.',
  unreadable: 'The file of your workflows cannot be read right now, so nothing was kept.',
  failed: 'The workflow could not be written to your disk, so nothing was kept.',
  unknown: 'It is not known whether the workflow was kept. Look at the list below.',
  unavailable: 'Something went wrong, so nothing was kept.',
};

/** What the page says of a time that was not saved (LE-07). */
export const SCHEDULE_REFUSAL_WORDS: Readonly<Record<WorkflowScheduleRefusal, string>> = {
  private: 'A private session is on, so nothing was saved. End it to change a time.',
  missing: 'That workflow is not there any more, so nothing was saved.',
  'not-schedulable':
    'This workflow cannot be offered at a time: it takes a value that has no default, it holds a value that was not in your words, or it came from a file. Nothing was saved.',
  'too-many':
    'As many workflows have a time as Beekeeper offers. Take the time of one away first. Nothing was saved.',
  unsaved:
    'The change is in use now, but it could not be written to this PC yet, because another program has the file: Beekeeper keeps trying.',
  unavailable: 'Something went wrong, so nothing was saved.',
};

/** What the page says of a trigger that was not saved (LE-08). Nothing is said when no folder was chosen: the user closed the window, and knows it. */
export const TRIGGER_REFUSAL_WORDS: Readonly<Record<WorkflowTriggerRefusal, string | null>> = {
  private: 'A private session is on, so nothing was saved. End it to change a trigger.',
  missing: 'That workflow is not there any more, so nothing was saved.',
  'not-schedulable':
    'This workflow cannot be offered on its own: it takes a value that has no default, it holds a value that was not in your words, or it came from a file. Nothing was saved.',
  'too-many':
    'As many workflows have a trigger as Beekeeper watches for. Take the trigger of one away first. Nothing was saved.',
  unsaved:
    'The change is in use now, but it could not be written to this PC yet, because another program has the file: Beekeeper keeps trying.',
  unavailable: 'Something went wrong, so nothing was saved.',
  declined: null,
};

/** What the page says when the steps of a workflow could not be read to be edited (LE-11). */
export const EDITABLE_WORDS: Readonly<
  Record<'off' | 'private' | 'missing' | 'unavailable', string>
> = {
  off: 'Workflows are off. Turn them on above to edit one.',
  private: 'A private session is on. End it to edit a workflow.',
  missing: 'That workflow is not there any more.',
  unavailable: 'Something went wrong, so the steps cannot be read.',
};

/** What the page says of an edit of a workflow that was not kept (LE-11). Nothing is said of one that the user did not confirm: they pressed Cancel, and know it. */
export const EDIT_REFUSAL_WORDS: Readonly<Record<WorkflowEditRefusal, string | null>> = {
  off: 'Workflows are off, so nothing was changed.',
  private: 'A private session is on, so nothing was changed. End it to edit a workflow.',
  busy: 'Beekeeper is busy with a draft or with a window that asks you something, so nothing was changed. Try again when it is done.',
  'no-model':
    'No language model that can call tools is ready, so no steps were added and nothing was changed. Take the words out to save the rest, or check Settings > AI.',
  model: 'The model did not answer, so nothing was changed.',
  stopped: 'Stopped: nothing was changed.',
  nothing:
    'The model found no step that a workflow can hold in what you wrote, so nothing was changed. Say what to open or change, step by step.',
  'not-runnable':
    'A step cannot run as you have set it, or cannot be described, so nothing was changed. Check the values.',
  'too-long':
    'The workflow is too long to confirm in the windows of Windows, so nothing was changed.',
  declined: null,
  changed:
    'The workflow changed while it was edited (or a private session or the switch came while the window was open), so nothing was changed. Open it again to edit it.',
  full: 'The workflows are as big as Beekeeper can hold, so nothing was changed. Delete one first.',
  'needs-repair':
    'The file of your workflows has to be repaired before anything is changed in it, so nothing was changed.',
  unreadable: 'The file of your workflows cannot be read right now, so nothing was changed.',
  failed: 'The change could not be written to your disk, so nothing was changed.',
  unknown: 'It is not known whether the change was kept. Look at the list below.',
  unavailable: 'Something went wrong, so nothing was changed.',
  missing: 'That workflow is not there any more, so nothing was changed.',
  invalid:
    'What you entered does not make a workflow that can be kept (a name or a value may not be allowed), so nothing was changed.',
};

/** The names of the values of steps that need more than a capital to be read. */
const FIELD_LABELS: Readonly<Record<string, string>> = {
  at: 'Date and time',
  url: 'Address',
  query: 'Search for',
  percent: 'Level (%)',
  amount: 'By (%)',
};

/** The name of a value of a step, from the name of the argument of its tool. */
export function fieldLabel(key: string): string {
  return FIELD_LABELS[key] ?? `${key.charAt(0).toUpperCase()}${key.slice(1)}`;
}

/** What the page says of a workflow that was not handed to Beekeeper to work out (LE-04, LE-09). Nothing is said of one that the user did not confirm: they pressed Cancel, and know it. */
export const ADAPT_REFUSAL_WORDS: Readonly<Record<WorkflowAdaptRefusal, string | null>> = {
  off: 'Workflows are off, so nothing was started. Turn them on above.',
  private: 'A private session is on, so nothing was started. End it first.',
  busy: 'Beekeeper is busy with a task or with a window that asks you something, so nothing was started. Try again when it is done.',
  missing: 'That workflow is not there any more, so nothing was started.',
  'not-eligible':
    'This workflow cannot be worked out: a value in it was not in your words or has no default, a step cannot be described, or it came from a file. Nothing was started.',
  'too-long': 'This workflow is too long to hand to Beekeeper as one task, so nothing was started.',
  'no-model':
    'No model that can plan is ready, so nothing was started. Check Settings > AI, and that the agent is on.',
  declined: null,
  changed: 'Something changed while the window was open, so nothing was started.',
  unavailable: 'Something went wrong, so nothing was started.',
};

/** What the page says of a recording that did not begin (LE-02). Nothing is said of one that the user did not allow: they pressed Cancel, and know it. */
export const RECORD_START_WORDS: Readonly<Record<WorkflowRecordStartRefusal, string | null>> = {
  off: 'Workflows are off, so nothing was recorded. Turn them on above.',
  private: 'A private session is on, so nothing is recorded. End it to record.',
  busy: 'Beekeeper is busy with a window that asks you something, or records already. Try again when it is done.',
  declined: null,
  unavailable: 'Beekeeper could not see your windows, so nothing was recorded.',
};

/** What the page says of a recording that was not kept (LE-01). Nothing is said of one that the user did not confirm: it waits, and can be reviewed again or thrown away. */
export const RECORD_REFUSAL_WORDS: Readonly<Record<WorkflowRecordRefusal, string | null>> = {
  off: 'Workflows are off, so nothing was kept.',
  private: 'A private session is on, so nothing was kept.',
  busy: 'Beekeeper is busy with a window that asks you something, so nothing was kept. Try again when it is done.',
  'not-recording': 'There is no recording to review.',
  nothing:
    'Nothing that a workflow can do was noticed: open a program, or change the volume, the brightness or dark mode, while you record.',
  unresolved:
    'No installed app was found for the programs that you opened, so nothing was kept: only installed apps can be in a workflow. If one of them is installed, review the recording again in a moment; if not, discard it.',
  'not-runnable': 'A recorded step cannot run in a workflow, so nothing was kept.',
  'too-long':
    'What was recorded is too long to confirm in the windows of Windows, so nothing was kept.',
  declined: null,
  changed:
    'Something changed while the window was open (your workflows, a private session or the switch), so nothing was kept.',
  full: 'You keep as many workflows as Beekeeper can hold. Delete one, then review the recording again.',
  'needs-repair':
    'The file of your workflows has to be repaired before anything is kept in it, so nothing was kept.',
  unreadable: 'The file of your workflows cannot be read right now, so nothing was kept.',
  failed: 'The workflow could not be written to your disk, so nothing was kept.',
  unknown: 'It is not known whether the workflow was kept. Look at the list below.',
  unavailable: 'Something went wrong, so nothing was kept.',
};

/** What the page says of a voice command that was not saved. */
export const PHRASE_REFUSAL_WORDS: Readonly<Record<WorkflowPhraseRefusal, string>> = {
  private: 'A private session is on, so nothing was saved. End it to change a voice command.',
  missing: 'That workflow is not there any more, so nothing was saved.',
  short: 'Use two words or more, so that it is not said in passing. Nothing was saved.',
  long: 'That is too long: use 80 characters or fewer. Nothing was saved.',
  reserved:
    'Beekeeper already reads those words as something of its own, so nothing was saved. Choose other words.',
  taken: 'Another workflow has those words, so nothing was saved. Choose other words.',
  unsaved:
    'The change is in use now, but it could not be written to this PC yet, because another program has the file: Beekeeper keeps trying.',
  unavailable: 'Something went wrong, so nothing was saved.',
};

/**
 * What the page says of what the last run of a workflow changed when none of it was put back, for each answer of the closed list. Nothing is said when the user did not confirm: they pressed Cancel, and
 * know it. None of it repeats a word that a workflow or a failure wrote.
 */
export const UNDO_REFUSAL_WORDS: Readonly<Record<WorkflowUndoRefusal, string | null>> = {
  private:
    'A private session is on, so nothing was put back. End it to put back what a run changed.',
  busy: 'Beekeeper is busy with a task or with a window that asks you something, so nothing was put back. Try again when it is done.',
  missing:
    'That workflow is not there any more, or it has not been run since Beekeeper started, so nothing was put back.',
  'not-needed':
    'There is nothing of the last run left to put back: it changed nothing that can be, all of it was put back, or the changes are too old.',
  declined: null,
  changed:
    'What you were asked about is not what is there any more (the workflow was changed or deleted, or a private session or the switch came while the window was open), so nothing was put back.',
  'read-only':
    'Read-only mode is on (Settings > Guardian), so nothing was put back. Turn it off there and try again.',
  unavailable: 'Something went wrong, so nothing was put back.',
};

/**
 * What the page says when the changes of a run were asked to be put back: how many were, and how many were left as they are (changed again since, too old, or not possible), or, when it was stopped (a stop, or a
 * private session that began), how many were put back before it was and that the rest was left as it is.
 */
export function undoneWords(undone: number, left: number, stopped = false): string {
  const was = left === 1 ? 'was' : 'were';
  const asIs = left === 1 ? 'it is' : 'they are';
  if (stopped) {
    return undone === 0
      ? 'Nothing was put back: it was stopped first.'
      : `Put back ${undone} of ${undone + left} changes, and then it was stopped. ${left} ${was} left as ${asIs}.`;
  }
  const rest = `${was} left as ${asIs} (changed again since, too old, or not possible).`;
  if (left === 0) return `Put back ${pluralize(undone, 'change')}.`;
  if (undone === 0) return `Nothing was put back: ${left} ${rest}`;
  return `Put back ${undone} of ${undone + left} changes. ${left} ${rest}`;
}

export const SOURCE_WORDS: Readonly<Record<WorkflowSource, string>> = {
  'saved-task': 'kept from a task',
  written: 'written by hand',
  drafted: 'drafted from your words',
  recorded: 'recorded from what you did',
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
 * What the page says of a change that was not made, for each reason of the closed list and for each of the six changes (what was not done is said in the words of the change). Nothing is
 * said of a change that the user did not confirm: they pressed Cancel, and know it. None of it repeats a word that a workflow or a failure wrote.
 */
export function changeRefusalWords(
  change: WorkflowChange,
  reason: WorkflowChangeRefusal,
): string | null {
  const notDone = CHANGE_NOT_DONE[change];
  const { what, file, list } = CHANGE_OF[change];
  switch (reason) {
    case 'declined':
      return null;
    case 'private':
      return `A private session is on, so ${notDone}. End it to change ${what}.`;
    case 'busy':
      return `Beekeeper is busy with a task or with a window that asks you something, so ${notDone}. Try again when it is done.`;
    case 'missing':
      return 'That workflow is not there any more, so nothing was deleted.';
    case 'not-needed':
      return CHANGE_NOT_NEEDED[change];
    case 'changed':
      return `What you were asked about is not what is there any more (the ${list} changed, or a stop, a private session or the switch came while the window was open), so ${notDone}. The ${list} below is as it is now.`;
    case 'needs-repair':
      return 'Some records in the file of your workflows could not be read, and deleting would lose them, so nothing was deleted. Repair the list first.';
    case 'unreadable':
      return `${file} cannot be read right now, so ${notDone}.`;
    case 'failed':
      return `The change could not be written to your disk, so ${notDone}.`;
    case 'unknown':
      return `It is not known whether the change was made: the write failed after the file was put in place. The ${list} below is what the file holds now.`;
    case 'unavailable':
      return `Something went wrong, so ${notDone}.`;
    case 'phrase-kept':
      return `${change === 'clear' ? 'The workflows were deleted' : 'The workflow was deleted'}, but the file of the voice commands cannot be written right now, so a voice command may still be on this PC. Beekeeper takes it away once the file can be written, at the latest when it next starts.`;
    case 'trigger-kept':
      return `${change === 'clear' ? 'The workflows were deleted' : 'The workflow was deleted'}, but the file of the triggers cannot be written right now, so what a workflow was offered at (a folder, say) may still be on this PC. Beekeeper takes it away once the file can be written, at the latest when it next starts.`;
  }
}

/** What each change is of, for the words about it: the workflows, or the history of the runs (what it is, its file with the capital that begins a sentence, and what its list is called). */
const CHANGE_OF: Readonly<Record<WorkflowChange, { what: string; file: string; list: string }>> = {
  delete: { what: 'your workflows', file: 'The file of your workflows', list: 'list' },
  clear: { what: 'your workflows', file: 'The file of your workflows', list: 'list' },
  repair: { what: 'your workflows', file: 'The file of your workflows', list: 'list' },
  startFresh: { what: 'your workflows', file: 'The file of your workflows', list: 'list' },
  clearHistory: { what: 'the history', file: 'The file of the history', list: 'history' },
  startFreshHistory: { what: 'the history', file: 'The file of the history', list: 'history' },
};

/** What was not done, for the six changes: the end of "so nothing was ...". */
const CHANGE_NOT_DONE: Readonly<Record<WorkflowChange, string>> = {
  delete: 'nothing was deleted',
  clear: 'nothing was deleted',
  repair: 'the list was not repaired',
  startFresh: 'the file was not put aside',
  clearHistory: 'nothing was deleted',
  startFreshHistory: 'the file was not put aside',
};

/** What is said when there is nothing to do, for each of the changes that can have nothing to do. */
const CHANGE_NOT_NEEDED: Readonly<Record<WorkflowChange, string>> = {
  delete: 'That workflow is not there any more, so nothing was deleted.',
  clear: 'There is no workflow to delete.',
  repair: 'Every record in the file could be read, so there is nothing to repair.',
  startFresh: 'The file is not damaged, so it was not put aside.',
  clearHistory: 'There is no run to delete.',
  startFreshHistory: 'The file of the history is not damaged, so it was not put aside.',
};

/** Where the file of the history stands, when it cannot be listed: the words for each state that is not `ready`. */
export const HISTORY_STATE_WORDS: Readonly<Record<Exclude<HistoryState, 'ready'>, string>> = {
  locked:
    'Another program has the file of the history open, or you may not read it. It is left as it is and read again when you open this page.',
  damaged:
    'The file of the history is not what Beekeeper expects, so it is kept as it is and not written over. Starting again puts it aside, and never deletes it, and begins an empty history.',
  unavailable:
    'The file of the history could not be read. It is read again when you open this page.',
};

/** What the page says when the file of the history has records that could not be read: they are left out, and the next run that is kept writes the file again without them. */
export function historyDroppedWords(dropped: number): string {
  const one = dropped === 1;
  return `${one ? '1 record' : `${dropped} records`} in the file of the history could not be read and ${one ? 'is' : 'are'} left out. The next run that is kept writes the file again without ${one ? 'it' : 'them'}.`;
}

/** How a run ended, in words: one for each way that a run ends. */
export const ENDING_WORDS: Readonly<Record<RunEnding, string>> = {
  done: 'Done',
  stopped: 'Stopped by you',
  declined: 'You said no to a step',
  refused: 'A step was refused',
  failed: 'A step did not work',
  'not-allowed': 'Not run: a step is not allowed in a workflow',
  'not-approved': 'Not run: it was not what you approved',
  'missing-value': 'Not run: a value that it needs was missing',
  'too-long': 'Stopped: it took too long',
};

/** How long a run took: whole seconds below a minute, then minutes and seconds, then hours and minutes. */
export function durationWords(ms: number): string {
  if (ms < 1000) return 'under a second';
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return pluralize(seconds, 'second');
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (minutes < 60) return rest === 0 ? `${minutes} min` : `${minutes} min ${rest} s`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** How many of the steps of a run went well. */
export function stepsWords(done: number, count: number): string {
  return `${done} of ${pluralize(count, 'step')} done`;
}

/** A step that keeps not working as the workflow stands now (LE-16), in words. */
export function failingWords({
  step,
  notWorking,
  runs,
}: NonNullable<WorkflowItem['failing']>): string {
  return notWorking === runs
    ? `Step ${step} did not work in its last ${runs} runs.`
    : `Step ${step} did not work in ${notWorking} of its last ${runs} runs.`;
}

/** The step of a workflow that did not work most often, in words: its place and how many of the runs it did not work in. */
export function troubleWords({ step, notWorking, runs }: HistoryTrouble): string {
  if (runs === 1) return `Step ${step} did not work in its only run.`;
  const share = notWorking === runs ? `all ${runs}` : `${notWorking} of its ${runs}`;
  return `Step ${step} did not work in ${share} runs.`;
}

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
