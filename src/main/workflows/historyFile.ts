import { canonicalJson, type Sha256 } from '@shared/hive/workflow';
import {
  parseRunRecord,
  WORKFLOW_HISTORY_FILE_VERSION,
  WORKFLOW_HISTORY_LIMITS,
  type RunRecord,
} from '@shared/hive/workflowHistory';
import { fingerprintOf, putAsideSeen } from './file';
import {
  WorkflowWriteError,
  type WorkflowDamage,
  type WorkflowFileName,
  type WorkflowFiles,
} from './ports';

export interface HistoryFileDeps {
  /**
   * The files of the workflows, which the file of the workflows (`WorkflowFile`) is over as well: it must be the one object, for the adapter knows which temporary files belong to the writes
   * that are under way, and two of them over one folder would each remove the temporary file of the other's write.
   */
  files: WorkflowFiles;
  /** The hash of the fingerprint that a damaged file is known by, as for the file of the workflows. */
  sha256: Sha256;
  /** Waits this many milliseconds with the process held: a look is synchronous, and the tries at the first one are spaced. The real one is `pauseSync` of `diskFiles.ts`. */
  pause: (ms: number) => void;
}

const NAME: WorkflowFileName = 'workflow-history.json';
/** What says that a file that is there cannot be read now (a program has it open, or the user may not read it), as against one that cannot be read at all. */
const INACCESSIBLE = new Set(['EPERM', 'EBUSY', 'EACCES', 'EAGAIN', 'EMFILE', 'ENFILE']);
/** The tries at the first look, with waits of 50, 100, 150 and 200 ms between them: half a second, as the file of the workflows waits for a file at the start. */
const FIRST_LOOK_TRIES = 5;
const WAIT_MS = 50;
const encoder = new TextEncoder();

const noop = (): void => undefined;

function codeOf(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const { code } = error;
    if (typeof code === 'string') return code;
  }
  return '';
}

/**
 * What opening the file finds, as the file of the workflows does: `locked` and `unavailable` are not known to be bad, so neither is written over, and both are read again at the next look;
 * `damaged` is kept as it is until the user starts fresh, and carries the fingerprint of its bytes, so that only the file that was seen is put aside. `dropped` is how many records were left out: not a
 * valid run, a repeated id, or more than are kept.
 */
export type HistoryLoad =
  | { readonly state: 'absent' }
  | {
      readonly state: 'ready';
      readonly runs: readonly RunRecord[];
      readonly dropped: number;
    }
  | { readonly state: 'locked' }
  | { readonly state: 'damaged'; readonly reason: WorkflowDamage; readonly fingerprint: string }
  | { readonly state: 'unavailable' };

/**
 * The file of the history, as `WorkflowHistory` sees it. `load` never throws; `commit` and `startFresh` throw a `WorkflowWriteError`. One operation at a time is the history's to ensure; the
 * file also serialises its own writes.
 */
export interface HistoryFileApi {
  load(): HistoryLoad;
  /**
   * Puts these runs, the newest first, in place of the file, written as canonical JSON. Each is checked as it is read (`parseRunRecord`): one that is not what the file reads back (a
   * field of its own, a text where a word should be, a repeated id), or more runs than are kept, is a failure that writes nothing. A file that was not read (locked, damaged, unavailable)
   * is never written over. `mayReplace` is asked right before the file is put in place (see `WorkflowFiles.write`): a no puts nothing in place, and the write throws a `WorkflowWriteError`
   * of the kind `refused`.
   */
  commit(runs: readonly RunRecord[], mayReplace?: () => boolean): Promise<void>;
  /** Puts the file aside (never deletes it) when it is the damaged file that was seen (see `putAsideSeen`), and refuses otherwise; the next `load` finds nothing. */
  startFresh(fingerprint: string): void;
  /** Tries again to remove what a write that was cut off left behind, when that is still to do, and does nothing else: it reads no file. */
  retryCleanup?(): void;
}

const damaged = (reason: WorkflowDamage, bytes: Uint8Array, sha256: Sha256): HistoryLoad => ({
  state: 'damaged',
  reason,
  fingerprint: fingerprintOf(bytes, sha256),
});

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The text of the file for these runs: canonical JSON of the version and of the runs, the newest first. */
export function historyFileText(runs: readonly RunRecord[]): string {
  return canonicalJson({ version: WORKFLOW_HISTORY_FILE_VERSION, runs });
}

function decode(bytes: Uint8Array, sha256: Sha256): HistoryLoad {
  if (bytes.length > WORKFLOW_HISTORY_LIMITS.fileBytes) return damaged('size', bytes, sha256);
  let data: unknown;
  try {
    data = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes));
  } catch {
    return damaged('parse', bytes, sha256);
  }
  if (!isObject(data)) return damaged('schema', bytes, sha256);
  if (data['version'] !== WORKFLOW_HISTORY_FILE_VERSION) return damaged('version', bytes, sha256);
  const items = data['runs'];
  if (Object.keys(data).length !== 2 || !Array.isArray(items)) {
    return damaged('schema', bytes, sha256);
  }
  const runs: RunRecord[] = [];
  const ids = new Set<string>();
  for (const item of items as readonly unknown[]) {
    // What is past the last that is kept is not read: it is counted as left out all the same.
    if (runs.length >= WORKFLOW_HISTORY_LIMITS.runs) break;
    const read = parseRunRecord(item);
    if (!read.ok || ids.has(read.record.id)) continue;
    ids.add(read.record.id);
    runs.push(read.record);
  }
  return { state: 'ready', runs, dropped: items.length - runs.length };
}

/**
 * The file of the history, over the one file `workflow-history.json`: `{ "version": 1, "runs": [ ... ] }` as canonical JSON, the newest run first. A look reads it again, and every run is read
 * again as every record is (`parseRunRecord`): a run that is not valid, or has an id that an earlier run has, is left out and counted, and only the first 200 are kept, which are the newest.
 * What the file holds is made of the words of the closed lists, ids and whole numbers, and it is checked again when it is written, so that nothing else can be put in it.
 *
 * It never writes over what it has not read as a file of the history: a file that is locked, damaged or not readable stays as it is, until the user starts fresh (a damaged one is put aside
 * then, and never by a read). A write goes to a temporary file and is put in place whole (see `WorkflowFiles`); the file asks the one who changes the list again right before.
 */
export class HistoryFile implements HistoryFileApi {
  /** Whether the last look found the file absent or ready: it may be written over. Null when that is not known (no look yet, a write left it in doubt, the file was put aside). */
  private writable: boolean | null = null;
  /** The first look has been made: the tries that wait for a program that has the file open are for it, and a look after it makes one try. */
  private looked = false;
  /** The folder was last looked through for what a write that was cut off left, and nothing was left or all of it was removed. */
  private cleaned = false;
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly deps: HistoryFileDeps) {}

  /** Reads the file again, and keeps what it said. It does not throw: whatever goes wrong is what the file is said to be. */
  load(): HistoryLoad {
    this.removeLeftovers();
    let load: HistoryLoad;
    try {
      load = this.read();
    } catch {
      load = { state: 'unavailable' };
    }
    this.writable = load.state === 'absent' || load.state === 'ready';
    return load;
  }

  /** Tries the removal of a leftover again when it is still to do, and reads nothing. */
  retryCleanup(): void {
    this.removeLeftovers();
  }

  /** The runs are checked when they are asked to be kept, and refused then, so that a write that waits is not one that can be refused. */
  async commit(runs: readonly RunRecord[], mayReplace?: () => boolean): Promise<void> {
    const bytes = this.encode(runs);
    const turn = this.queue.then(() => this.put(bytes, mayReplace));
    this.queue = turn.then(noop, noop);
    await turn;
  }

  startFresh(fingerprint: string): void {
    putAsideSeen(this.deps.files, NAME, fingerprint, this.deps.sha256);
    this.writable = null;
  }

  private read(): HistoryLoad {
    const tries = this.looked ? 1 : FIRST_LOOK_TRIES;
    this.looked = true;
    for (let attempt = 1; ; attempt += 1) {
      let bytes: Uint8Array | null;
      try {
        bytes = this.deps.files.read(NAME);
      } catch (error) {
        if (!INACCESSIBLE.has(codeOf(error))) return { state: 'unavailable' };
        if (attempt >= tries) return { state: 'locked' };
        this.deps.pause(WAIT_MS * attempt);
        continue;
      }
      return bytes === null ? { state: 'absent' } : decode(bytes, this.deps.sha256);
    }
  }

  /**
   * The bytes to write for these runs: what each is, read again, and not what the one who gave it says of it when it is read twice. The file cannot pass what it may be: the longest of 200 runs
   * is half of it (see `WORKFLOW_HISTORY_LIMITS.fileBytes`).
   */
  private encode(runs: readonly RunRecord[]): Uint8Array {
    try {
      if (runs.length > WORKFLOW_HISTORY_LIMITS.runs) {
        throw new WorkflowWriteError('io', 'there are more runs to keep than may be kept');
      }
      const checked: RunRecord[] = [];
      const ids = new Set<string>();
      for (const run of runs) {
        const read = parseRunRecord(run);
        if (!read.ok || ids.has(read.record.id)) {
          throw new WorkflowWriteError('io', 'the runs to keep are not valid');
        }
        ids.add(read.record.id);
        checked.push(read.record);
      }
      return encoder.encode(historyFileText(checked));
    } catch (error) {
      if (error instanceof WorkflowWriteError) throw error;
      throw new WorkflowWriteError('io', 'the runs to keep could not be checked or written');
    }
  }

  /**
   * A write that was cut off may have left a temporary file: it goes at the first look, before this file writes one of its own, and when it could not be removed (a program has it open,
   * and lets go soon after) it is tried again at the next look and the next write, until it is removed.
   */
  private removeLeftovers(): void {
    if (this.cleaned) return;
    try {
      this.deps.files.removeStale();
      this.cleaned = true;
    } catch {
      // A leftover does no harm to the history, which is read and written all the same.
    }
  }

  private async put(bytes: Uint8Array, mayReplace?: () => boolean): Promise<void> {
    this.removeLeftovers();
    if (this.writable === null) this.load();
    if (!this.writable) throw new WorkflowWriteError('io', `${NAME} is not open`);
    try {
      await this.deps.files.write(NAME, bytes, mayReplace);
    } catch (error) {
      // A write that failed may have left a temporary file that it could not remove itself: the next look or write looks through the folder again.
      this.cleaned = false;
      if (error instanceof WorkflowWriteError) {
        if (error.kind === 'unknown-outcome') this.writable = null;
        throw error;
      }
      throw new WorkflowWriteError('io', `${NAME} could not be written`);
    }
  }
}
