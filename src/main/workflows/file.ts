import { canonicalJson, parseWorkflow, workflowDigest, type Sha256 } from '@shared/hive/workflow';
import {
  isWorkflowId,
  WORKFLOW_STORE_FILE_VERSION,
  WORKFLOW_STORE_LIMITS,
} from '@shared/hive/workflowStore';
import {
  WorkflowWriteError,
  type StoredWorkflow,
  type WorkflowDamage,
  type WorkflowFileApi,
  type WorkflowFileName,
  type WorkflowFiles,
  type WorkflowLoad,
} from './ports';

export interface WorkflowFileDeps {
  files: WorkflowFiles;
  sha256: Sha256;
  /** Waits this many milliseconds with the process held: a look is synchronous, and the tries at the first one are spaced. The real one is `pauseSync` of `diskFiles.ts`. */
  pause: (ms: number) => void;
}

const NAME = 'workflows.json';
/** What says that a file that is there cannot be read now (a program has it open, or the user may not read it), as against one that cannot be read at all. */
const INACCESSIBLE = new Set(['EPERM', 'EBUSY', 'EACCES', 'EAGAIN', 'EMFILE', 'ENFILE']);
/** The tries at the first look, with waits of 50, 100, 150 and 200 ms between them: half a second, as a store of settings waits for a file at the start. */
const FIRST_LOOK_TRIES = 5;
const WAIT_MS = 50;
/** How many fields a record has: `id`, `createdAt`, `updatedAt` and `workflow`. One that has another number is not one; one that has the number and lacks a field fails the check of that field. */
const RECORD_FIELDS = 4;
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
 * The fingerprint of the bytes of a file: the hash that is given, of the bytes as text of one character for each byte (Latin-1). The hash takes text, and a decoding as UTF-8 would give two files that
 * differ at a byte that is not text the same text; as Latin-1 it is the SHA-256 of the file itself for a file of ASCII, and the text of two files that differ is not the same.
 */
export function fingerprintOf(bytes: Uint8Array, sha256: Sha256): string {
  return sha256(Buffer.from(bytes).toString('latin1'));
}

/**
 * Puts a damaged file aside when it is the file that was seen: it is read again, and it is the one only when its fingerprint is the one that was given. Another file is not put aside, and the one who
 * asked is told so (`refused`). A file that is not there is no failure. What goes wrong otherwise is a failure of its own, which holds no path. The look is not the last word: a file can come in the
 * place of the one that was seen right after it was looked at, so the file that is moved is asked about again, and it is given its name back when it is not the one that was seen.
 */
export function putAsideSeen(
  files: WorkflowFiles,
  name: WorkflowFileName,
  fingerprint: string,
  sha256: Sha256,
): void {
  const seen = (bytes: Uint8Array): boolean => fingerprintOf(bytes, sha256) === fingerprint;
  try {
    const bytes = files.read(name);
    if (bytes === null) return;
    if (!seen(bytes)) {
      throw new WorkflowWriteError('refused', `${name} is not the file that was damaged`);
    }
    files.moveAside(name, seen);
  } catch (error) {
    if (error instanceof WorkflowWriteError) throw error;
    throw new WorkflowWriteError('io', `${name} could not be put aside`);
  }
}

const damaged = (reason: WorkflowDamage, bytes: Uint8Array, sha256: Sha256): WorkflowLoad => ({
  state: 'damaged',
  reason,
  fingerprint: fingerprintOf(bytes, sha256),
});

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** The text of the file for these records: canonical JSON of the version and of the records, each with its id, its times and its workflow, and no digest (it is computed when the file is read). */
export function storedFileText(records: readonly StoredWorkflow[]): string {
  return canonicalJson({
    version: WORKFLOW_STORE_FILE_VERSION,
    records: records.map(({ id, createdAt, updatedAt, workflow }) => ({
      id,
      createdAt,
      updatedAt,
      workflow,
    })),
  });
}

/** How many bytes the file of these records is. */
export function storedFileSize(records: readonly StoredWorkflow[]): number {
  return encoder.encode(storedFileText(records)).length;
}

/** A record of the file as a stored workflow, or null: it has these four fields and no others, an id that the store could have made, times that are whole and not before 1970, and a workflow that is read again as every workflow is. */
function readRecord(raw: unknown, sha256: Sha256): StoredWorkflow | null {
  if (!isObject(raw)) return null;
  if (Object.keys(raw).length !== RECORD_FIELDS) return null;
  const { id, createdAt, updatedAt, workflow } = raw;
  if (!isWorkflowId(id) || !isTime(createdAt) || !isTime(updatedAt)) return null;
  const read = parseWorkflow(workflow);
  if (!read.ok) return null;
  return Object.freeze({
    id,
    workflow: read.workflow,
    digest: workflowDigest(read.workflow, sha256),
    createdAt,
    updatedAt,
  });
}

function decode(bytes: Uint8Array, sha256: Sha256): WorkflowLoad {
  if (bytes.length > WORKFLOW_STORE_LIMITS.fileBytes) return damaged('size', bytes, sha256);
  let data: unknown;
  try {
    data = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes));
  } catch {
    return damaged('parse', bytes, sha256);
  }
  if (!isObject(data)) return damaged('schema', bytes, sha256);
  if (data['version'] !== WORKFLOW_STORE_FILE_VERSION) return damaged('version', bytes, sha256);
  const items = data['records'];
  if (Object.keys(data).length !== 2 || !Array.isArray(items)) {
    return damaged('schema', bytes, sha256);
  }
  const records: StoredWorkflow[] = [];
  const ids = new Set<string>();
  for (const item of items as readonly unknown[]) {
    // What is past the last that is kept is not read: it is counted as left out all the same.
    if (records.length >= WORKFLOW_STORE_LIMITS.workflows) break;
    const record = readRecord(item, sha256);
    if (record === null || ids.has(record.id)) continue;
    ids.add(record.id);
    records.push(record);
  }
  return { state: 'ready', records, dropped: items.length - records.length };
}

/**
 * The file of the workflows, over the one file `workflows.json`: `{ "version": 1, "records": [ { "id", "createdAt", "updatedAt", "workflow" } ] }` as canonical JSON. A look reads it
 * again, and every record is read again as every workflow is (`parseWorkflow`): a record that is not a valid workflow, or has an id that the store could not have made, or one that
 * an earlier record has, is left out and counted. The digest of a record is computed from its workflow, and there is none in the file to believe.
 *
 * It never writes over what it has not read as a file of workflows: a file that is locked, damaged or not readable stays as it is, until the user starts fresh (a damaged one is put
 * aside then, and never by a read, and only while it is still the file that was seen: a load of it carries the fingerprint of its bytes). A file that has records that were left out is written
 * over only after a copy of it was kept (`backup`). A write goes to a temporary file and is put in place whole (see `WorkflowFiles`); the file asks the one who changes the list again right before.
 */
export class WorkflowFile implements WorkflowFileApi {
  /** Whether the last look found the file absent or ready: it may be written over. Null when that is not known (no look yet, a write left it in doubt, the file was put aside). */
  private writable: boolean | null = null;
  /** The first look has been made: the tries that wait for a program that has the file open are for it, and a look after it makes one try. */
  private looked = false;
  /** The folder was last looked through for what a write that was cut off left, and nothing was left or all of it was removed. */
  private cleaned = false;
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly deps: WorkflowFileDeps) {}

  /** Reads the file again, and keeps what it said. It does not throw: whatever goes wrong is what the file is said to be. */
  load(): WorkflowLoad {
    this.removeLeftovers();
    let load: WorkflowLoad;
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

  /** The records are checked when they are asked to be kept, and refused then, so that a write that waits is not one that can be refused. */
  async commit(records: readonly StoredWorkflow[], mayReplace?: () => boolean): Promise<void> {
    const bytes = this.encode(records);
    const turn = this.queue.then(() => this.put(bytes, mayReplace));
    this.queue = turn.then(noop, noop);
    await turn;
  }

  /** Puts the file aside when it is the file that was seen (see `putAsideSeen`). */
  startFresh(fingerprint: string): void {
    putAsideSeen(this.deps.files, NAME, fingerprint, this.deps.sha256);
    this.writable = null;
  }

  /** Keeps a copy of the file as it is before it is written over. It reads and writes nothing of the file itself. */
  async backup(): Promise<void> {
    try {
      await this.deps.files.copyAside(NAME);
    } catch {
      throw new WorkflowWriteError('io', `${NAME} could not be kept`);
    }
  }

  private read(): WorkflowLoad {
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

  /** The bytes to write for these records: they are what the file reads back, and not more than the file may hold. */
  private encode(records: readonly StoredWorkflow[]): Uint8Array {
    try {
      if (records.length > WORKFLOW_STORE_LIMITS.workflows) {
        throw new WorkflowWriteError('io', 'there are more workflows to keep than may be kept');
      }
      const ids = new Set<string>();
      for (const record of records) {
        if (
          !isWorkflowId(record.id) ||
          ids.has(record.id) ||
          !isTime(record.createdAt) ||
          !isTime(record.updatedAt) ||
          record.digest !== workflowDigest(record.workflow, this.deps.sha256)
        ) {
          throw new WorkflowWriteError('io', 'the workflows to keep are not valid');
        }
        ids.add(record.id);
      }
      const bytes = encoder.encode(storedFileText(records));
      if (bytes.length > WORKFLOW_STORE_LIMITS.fileBytes) {
        throw new WorkflowWriteError('io', 'the workflows to keep are too big');
      }
      return bytes;
    } catch (error) {
      if (error instanceof WorkflowWriteError) throw error;
      throw new WorkflowWriteError('io', 'the workflows to keep could not be checked or written');
    }
  }

  /**
   * A write that was cut off may have left a temporary file: it goes at the first look, before this file writes one of its own, and when it could not be removed (a program has it
   * open, and lets go soon after) it is tried again at the next look and the next write, until it is removed.
   */
  private removeLeftovers(): void {
    if (this.cleaned) return;
    try {
      this.deps.files.removeStale();
      this.cleaned = true;
    } catch {
      // A leftover does no harm to the workflows, which are read and written all the same.
    }
  }

  private async put(bytes: Uint8Array, mayReplace?: () => boolean): Promise<void> {
    this.removeLeftovers();
    if (this.writable === null) this.load();
    if (this.writable !== true) throw new WorkflowWriteError('io', `${NAME} is not open`);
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
