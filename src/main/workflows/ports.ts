/**
 * The ports of the store of workflows: what it asks of the machine, so that everything of it is tested against fakes that can fail at every step. The real one is
 * `diskFiles.ts`, over a folder of the user-data folder; `app.ts` makes it. Unlike the memory there is no key and no sealing: the file holds the user's own workflows as
 * plain JSON, and what is kept of it is the discipline of the memory (a file that is replaced whole, a failure that is told to the one who asked, nothing written over a
 * file that was not read).
 */
import type { Workflow } from '@shared/hive/workflow';

export type WorkflowFileName = 'workflows.json' | 'workflow-history.json';

/** The file system as the store of workflows needs it. Every call may throw (a sharing violation, a refusal, a full disk). */
export interface WorkflowFiles {
  /** The bytes of the file, or null when there is none. */
  read(name: WorkflowFileName): Uint8Array | null;
  /**
   * Replaces the file with these bytes, so that a reader sees either the old file or the new one and never a part: a temporary file is written and flushed, and then put
   * in place; the old file is never deleted first. It is bounded in time. `mayReplace` is asked right before each try to put the file in place (the first, and every one that
   * follows a wait for a program that has the old file open, which can take more than a second): when it says no, nothing is put in place, the temporary file is removed and
   * the write ends with a `WorkflowWriteError` of the kind `refused`. (The store says no when a private session began, the mode changed, or a clear was asked after the change was.)
   */
  write(name: WorkflowFileName, data: Uint8Array, mayReplace?: () => boolean): Promise<void>;
  /**
   * Puts the file aside under a name that holds the time and a number: `<name>.<time to the millisecond>-<n>.old`, where `n` is the first number from 1 for which no file has the name. The name is
   * taken with the exclusive flag (an empty file, so that a file that has the name is never written over), and the file is moved over it in one step: nothing is removed by the name that the file had,
   * which would remove a file that was put in place between a look at the file and the removal. `isThis`, when it is given, is asked about the bytes of the file that was moved and of no other: when it says no
   * the file is given its name back (it stays where it was put aside when a file has the name by then) and the call fails with a `WorkflowWriteError` of the kind `refused`. It throws when it fails, and when no name
   * is free after 1000 tries; when it fails before the file was moved, nothing is put aside and the file is as it was. A file that is not there is no failure. It does not wait, for the stores ask it without waiting.
   */
  moveAside(name: WorkflowFileName, isThis?: (bytes: Uint8Array) => boolean): void;
  /**
   * Keeps a copy of the file, byte for byte, and leaves the file as it is: the copy has the name `<name>.<time to the second>-<n>.bak`, where `n` is the first number from 1 for which no file has the
   * name, and it is made so that a name that is taken, also one that was taken meanwhile, is never written over. The copy is flushed, and so is its name. A file that is not there is no failure, and
   * no copy is made. It returns nothing, and throws when it fails, and when no name is free after 1000 tries. A copy is never read, and never removed by `removeStale`.
   */
  copyAside(name: WorkflowFileName): Promise<void>;
  /**
   * Removes the temporary files that a write that was cut off left behind: those that no write of this process is using. It tries all of them, and then throws the first
   * failure. The temporary file of a write that is under way is never one of them: this is asked at a look, and a look can come while a write waits.
   */
  removeStale(): void;
}

/** A workflow as the store holds it: frozen, with the digest that was computed from it (the file holds no digest). */
export interface StoredWorkflow {
  readonly id: string;
  readonly workflow: Workflow;
  readonly digest: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/** Why the file cannot be taken for a file of workflows: it is larger than it may be, is not JSON, is of another version, or is not of the shape of one. */
export type WorkflowDamage = 'size' | 'parse' | 'version' | 'schema';

/**
 * What opening the file finds. `locked` is a file that is there and cannot be read now (a program has it open, or the user may not read it); `unavailable` is one that cannot be
 * read for another reason. Neither is known to be bad, so neither is written over; both are read again at the next look. `damaged` is kept as it is until the user starts fresh, and
 * carries the fingerprint of the bytes that were read: the file is put aside only while it is still that file. `dropped` is how many records were left out: not a valid workflow, a bad
 * or a repeated id, or more than the store keeps.
 */
export type WorkflowLoad =
  | { readonly state: 'absent' }
  | {
      readonly state: 'ready';
      readonly records: readonly StoredWorkflow[];
      readonly dropped: number;
    }
  | { readonly state: 'locked' }
  | {
      readonly state: 'damaged';
      readonly reason: WorkflowDamage;
      /**
       * The SHA-256 of the bytes that were read, as lowercase hex, made with the hash that the file is given: that hash takes text, so the bytes are given to it as text of one character for each
       * byte (Latin-1), which is the same hash for a file of ASCII and is not the same text for two files that differ, as a decoding as UTF-8 would make it.
       */
      readonly fingerprint: string;
    }
  | { readonly state: 'unavailable' };

/**
 * A write that failed (`io`), or whose outcome is not known (`unknown-outcome`: it failed after the file was put in place), or that the one who changes the list refused right
 * before the file was put in place (`refused`: a private session began meanwhile, or the mode changed, or the list was cleared; nothing was put in place), or a start fresh of a file that is
 * not the damaged file that was seen (`refused`: nothing was put aside).
 */
export class WorkflowWriteError extends Error {
  constructor(
    readonly kind: 'io' | 'unknown-outcome' | 'refused',
    message: string,
  ) {
    super(message);
    this.name = 'WorkflowWriteError';
  }
}

/**
 * The file of workflows, as the store sees it. `load` never throws; `commit`, `startFresh` and `backup` throw a `WorkflowWriteError`. One operation at a time is the store's to ensure;
 * the file also serialises its own writes.
 */
export interface WorkflowFileApi {
  load(): WorkflowLoad;
  /**
   * Puts these records in place of the file, written as canonical JSON. The file holds no digest: each record's is checked against its workflow, and a record that is not
   * what the file reads back (a bad id or time, a repeated id, a digest that is not the workflow's), more than the store keeps, or a file larger than it may be, is a
   * failure that writes nothing. A file that was not read (locked, damaged, unavailable) is never written over. `mayReplace` is asked right before the file is put in place (see
   * `WorkflowFiles.write`): a no puts nothing in place, and the write throws a `WorkflowWriteError` of the kind `refused`.
   */
  commit(records: readonly StoredWorkflow[], mayReplace?: () => boolean): Promise<void>;
  /**
   * Puts the file aside (never deletes it) when it is the file that has this fingerprint, the one that a load of a damaged file gave: the file is read again, and when it is another one nothing is
   * put aside and this throws a `WorkflowWriteError` of the kind `refused`. A file that is not there any more is no failure. The next `load` finds nothing.
   */
  startFresh(fingerprint: string): void;
  /**
   * Keeps a copy of the file as it is, byte for byte, that no later write replaces (see `WorkflowFiles.copyAside`), before the file is written over. It reads and changes nothing of the file, and a file that
   * is not there is no failure and has no copy. It is over when the copy is made, and a copy that could not be made is a `WorkflowWriteError`.
   */
  backup(): Promise<void>;
  /**
   * Tries again to remove what a write that was cut off left behind, when that is still to do, and does nothing else: it reads no file. The store asks it at every look at a list
   * that it already holds (a look that reads the file is the file's to clean at).
   */
  retryCleanup?(): void;
}
