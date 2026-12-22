/**
 * The words of changing files: what the disk says of a file, what a plan is made of, and what is kept so that a change can be taken back. They are plain data (no
 * function, no handle), so that a plan can be shown, stored and compared.
 */
import type { RenameStep } from '@shared/hive/tools/fileRename';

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
  /** Sorting: the folder that the file would go to is hidden, or only in the cloud. */
  | 'hidden-place'
  | 'unreadable'
  /** Renaming: the name that the steps make is the name that the file has. */
  | 'unchanged'
  /** Renaming: the file was renamed by an earlier part of the same renaming. */
  | 'done'
  /** Renaming: the name that the steps make is the name of another thing of the folder, or of another file that is renamed. */
  | 'taken'
  /** Renaming: the steps would change the extension of the file. */
  | 'extension';

/** A thing that was in the folder and that the plan leaves where it is. */
export interface PlanSkip {
  name: string;
  why: SkipReason;
}

/** One file to be put in another folder of the same root, under a name that is free now; or, when files are renamed, to be given another name in the same folder. */
export interface PlanMove {
  /** As the user knows it: the root, then the name. */
  from: string;
  to: string;
  /** The folder that it goes to, by its name, for the words of the preview. Empty when files are renamed: they stay in the folder. */
  folder: string;
  was: Identity;
  /** For a numbering, where it goes on after this file. */
  after?: number;
}

export type PlanKind = 'organize' | 'rename';

/** What a renaming was asked to do, so that asking for the same again goes on after it. */
export interface Asked {
  /** A digest of which files and of the steps (none of their words). */
  request: string;
  /** The number that a numbering goes on from. */
  next: number;
}

/** What the user is shown, and what is done after they said yes: nothing else is ever done. */
export interface FilePlan {
  id: string;
  kind: PlanKind;
  /** The words for how the files were sorted ("by month"); empty when files are renamed (`steps` says how). */
  strategy: string;
  /** How the names are made, for a plan that renames files. */
  steps?: readonly RenameStep[];
  asked?: Asked;
  /** The folder of the user that everything is in, as it is named, and where it really is. */
  root: string;
  rootReal: string;
  moves: PlanMove[];
  /** Every folder that the moves go to, by name, and whether it is there already. None when files are renamed. */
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
  /** For a numbering, where it goes on after this file. */
  after?: number;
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
  /** The identity of each folder that was made, by its path: only the very folder that was made is taken away, and one that has none here is left. */
  folderIds?: Record<string, string>;
  /** For a renaming, what was asked, and whether some of it was not done: there were more files than one change takes, or it was cut off. */
  asked?: Asked & { more: boolean };
  moves: RecordedMove[];
  state: BatchState;
}

/**
 * What is left of a renaming record that the most that is kept pushed out: what asking for the same again needs to go on after it. Each file is its new name, its identity and, when its move
 * was only planned, where its numbering goes on after it (null when it was made).
 */
export interface CarriedPart {
  at: number;
  rootReal: string;
  request: string;
  next: number;
  files: [name: string, id: string, pending: number | null][];
}

/** What the document of the journal holds. */
export interface JournalFile {
  version: 1;
  batches: UndoBatch[];
  carried?: CarriedPart[];
}
