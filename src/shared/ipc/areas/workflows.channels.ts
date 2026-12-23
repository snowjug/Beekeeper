/** IPC channel allow-lists of the workflows (zod-free: preload scripts import this file). */
import type { WindowRole } from '../../windows';

type Roles = readonly WindowRole[];

export const WORKFLOWS_INVOKE = {
  /** What the workflows hold and where they stand: the summaries and what each parameter asks for (its default and its choices included), never a step. Only the settings window lists them. */
  'workflows:view': ['settings'],
  /** Runs a workflow, for the values given, when the user confirms it in a native window of the operating system: the page does not confirm anything itself. */
  'workflows:run': ['settings'],
  /** Keeps the task of a card as a workflow, when the user confirms the draft in a native window. The assistant has the button; the draft is never sent to a page. */
  'workflows:saveTask': ['assistant'],
  /** Asks a model, once, for the steps that do what the user wrote (LE-05), and keeps them as a workflow when the user confirms every step in a native window. Nothing is run, and the draft is never sent to a page. Only the settings window. */
  'workflows:draft': ['settings'],
  /** Begins to watch which programs the user opens and how they change the volume, the brightness and dark mode (LE-01, LE-02), after they say yes in a native window. Only the settings window. */
  'workflows:record': ['settings'],
  /** Ends the watching, and keeps what was noticed as a workflow when the user confirms every step in a native window. Only the settings window. */
  'workflows:reviewRecording': ['settings'],
  /** Throws away what is watched or waits to be reviewed. Only the settings window. */
  'workflows:discardRecording': ['settings'],
  /** Hands one workflow to Beekeeper to work out as a task (LE-04, LE-09), when the user confirms its words in a native window. Only the settings window. */
  'workflows:adapt': ['settings'],
  /** The steps of one workflow as they are edited (LE-11): what each does, in the words of its tool, and its values. Only the settings window. */
  'workflows:editable': ['settings'],
  /** Keeps an edit of a workflow (LE-11): the order of the steps that are kept, the values that were changed, the name, the purpose and words for new steps, when the user confirms every step in a native window. Only the settings window. */
  'workflows:edit': ['settings'],
  /** Takes a workflow out to a file that the user names in a native save window of Windows: the page is told only whether it was written, never a path or what is in the file. */
  'workflows:export': ['settings'],
  /** Brings in a file that the user names in a native open window of Windows, and keeps it as a workflow when the user confirms every step in a native window: the page sends and learns nothing of the file. */
  'workflows:import': ['settings'],
  /** Puts back what the last run of a workflow changed in this session (the volume, the brightness, a note, a timer), the last change first, when the user confirms it in a native window. Only what Guardian recorded is put back, and only once; the page sends the id of a workflow and nothing else. Only the settings window. */
  'workflows:undoRun': ['settings'],
  /** Gives a workflow the time at which it is offered (LE-07), or takes its time away (`null`). It runs nothing: an offer is a notice whose click opens the window that shows the steps. Only the settings window. */
  'workflows:setSchedule': ['settings'],
  /** Gives a workflow the trigger of a program that opens a window (LE-08), or takes its trigger away (`null`). It runs nothing, as a time runs nothing. Only the settings window. */
  'workflows:setTrigger': ['settings'],
  /** Lets the user choose a folder in a window of Windows, for the trigger of a new file in it (LE-08). The page sends the id of the workflow and never a path. Only the settings window. */
  'workflows:chooseFolder': ['settings'],
  /** The names of the programs that have a window now, for a trigger to be chosen from (LE-08). Only the settings window. */
  'workflows:programs': ['settings'],
  /** Gives a workflow a phrase, a custom voice command (LE-06), or takes its phrase away (`null`). It runs nothing: saying the phrase only opens the window that shows the steps of the workflow. Only the settings window. */
  'workflows:setPhrase': ['settings'],
  /** Deletes one workflow, from the list that the page saw (its id and the revision of its view), when the user confirms it in a native window. A page that asks changes nothing by itself. Only the settings window. */
  'workflows:delete': ['settings'],
  /** Deletes all the workflows, from the list that the page saw, when the user confirms it in a native window. Only the settings window. */
  'workflows:clear': ['settings'],
  /** Keeps the file as it is and writes the workflows that could be read, when the file has records that could not, and the user confirms it in a native window. Only the settings window. */
  'workflows:repair': ['settings'],
  /** Puts a damaged file aside (it is never deleted) and begins the list again, when the user confirms it in a native window. Only the settings window. */
  'workflows:startFresh': ['settings'],
  /** Deletes the history of the runs, as the page saw it (its stamp), when the user confirms it in a native window. The workflows are not touched. Only the settings window. */
  'workflows:clearHistory': ['settings'],
  /** Puts the file of the history aside (it is never deleted) and begins the history again, when it is damaged and the user confirms it in a native window. Only the settings window. */
  'workflows:startFreshHistory': ['settings'],
} as const satisfies Record<string, Roles>;

export const WORKFLOWS_EVENTS = {
  /** The workflows changed (one was kept or deleted, the mode changed, a window opened or closed): what the page shows is new. */
  'workflows:changed': ['settings'],
} as const satisfies Record<string, Roles>;
