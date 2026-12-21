/**
 * The words of changing files: what the disk says of a file, what a plan is made of, and what is kept so that a change can be taken back. They are plain data (no
 * function, no handle), so that a plan can be shown, stored and compared.
 */

/** What the disk says of a path itself, in the words that the engine needs. A link is not followed: it is `other`. */
export interface FileFacts {
  kind: 'file' | 'folder' | 'other';
  /** The file itself, whatever its name: the same string for the same file before and after a rename (the volume and the index that the file system gives it). */
  id: string;
  sizeBytes: number;
  /** Epoch milliseconds. */
  modifiedAt: number;
  /** The names that the same bytes have: more than one is a hard link, and moving one name moves none of the others. */
  links: number;
  /** Windows keeps it out of sight (the hidden or the system attribute). */
  hidden: boolean;
  /** Its bytes are not all on this PC (a placeholder of OneDrive, an offline file): reading it would download it. */
  placeholder: boolean;
}

/** What a file was when the plan was made: what is looked at again right before it is moved. */
export interface Identity {
  id: string;
  sizeBytes: number;
  modifiedAt: number;
}

export type SkipReason =
  | 'folder'
  | 'link'
  | 'hidden'
  | 'placeholder'
  | 'downloading'
  | 'recent'
  | 'linked'
  | 'name'
  | 'place'
  | 'unreadable';

/** A thing that was in the folder and that the plan leaves where it is. */
export interface PlanSkip {
  name: string;
  why: SkipReason;
}

/** One file to be put in another folder of the same root, under a name that is free now. */
export interface PlanMove {
  /** As the user knows it: the root, then the name. */
  from: string;
  to: string;
  /** The folder that it goes to, by its name, for the words of the preview. */
  folder: string;
  was: Identity;
}

export type PlanKind = 'organize';

/** What the user is shown, and what is done after they said yes: nothing else is ever done. */
export interface FilePlan {
  id: string;
  kind: PlanKind;
  /** The words for how the files were sorted ("by kind", "by month"). */
  strategy: string;
  /** The folder of the user that everything is in, as it is named, and where it really is. */
  root: string;
  rootReal: string;
  moves: PlanMove[];
  /** Every folder that the moves go to, by name, and whether it is there already. */
  folders: { name: string; exists: boolean; count: number }[];
  /** Up to MAX_SKIPS of what was left, and how many were left for each reason. */
  skipped: PlanSkip[];
  skippedCount: Partial<Record<SkipReason, number>>;
  /** How many entries of the folder were looked at. */
  looked: number;
  /** There were more files to move than a plan holds: the rest is for the next one. */
  capped: boolean;
  createdAt: number;
}

/** What one move came to. */
export type MoveState = 'planned' | 'moved' | 'skipped' | 'failed' | 'undone';

/** A move in the record that undo reads. */
export interface RecordedMove {
  from: string;
  to: string;
  was: Identity;
  state: MoveState;
}

export type BatchState = 'applying' | 'done' | 'undone' | 'partly-undone';

/** What was done to a folder in one go, kept so that it can be taken back. */
export interface UndoBatch {
  id: string;
  at: number;
  kind: PlanKind;
  root: string;
  rootReal: string;
  /** The folders that the batch made, so that undo removes those that it leaves empty. */
  madeFolders: string[];
  moves: RecordedMove[];
  state: BatchState;
}

/** What the document of the journal holds. */
export interface JournalFile {
  version: 1;
  batches: UndoBatch[];
}
