/**
 * Guardian's audit log: what agents asked for, what Guardian decided, what the user answered and
 * what happened. One JSON object per line, append-only, each entry chained to the one before it by
 * SHA-256, text redacted and shortened, files rotated by size. It is tamper-evident, not
 * tamper-proof: whoever can rewrite every file can forge a consistent chain, but nobody can change,
 * drop or insert one entry without `verify()` pointing at it.
 */
import { createHash } from 'node:crypto';
import { failureForLog } from '@shared/failure';
import {
  AUDIT_EVENT_TYPES,
  AUDIT_PROBLEM_MESSAGES,
  type AuditEntry,
  type AuditProblem,
  type AuditRecord,
  type AuditStatus,
  type AuditVerification,
} from '@shared/guardian/audit';
import { singleLine } from '@shared/guardian/text';
import { silentLogger, type Logger } from '@shared/logger';
import { forTheKind, forTheProgram, forTheRecord } from './record';

export const GENESIS_HASH = '0'.repeat(64);

/** Where the lines go. The real one is a folder; tests use memory. */
export interface AuditStorage {
  /** File names, oldest first. */
  list(): string[];
  read(name: string): string;
  append(name: string, text: string): void;
  /** Takes the end off a file, so that it is `bytes` long: never longer. A file that is not there is left as it is. */
  truncate(name: string, bytes: number): void;
  /** How long a file is: 0 when it is not there, and an error when it cannot be looked at. */
  size(name: string): number;
  remove(name: string): void;
  /**
   * What the log remembers of where it begins and ends, kept apart from the files that it is checked against, so that
   * entries taken off either end while Beekeeper was closed are found: null only when there is none. An error when there
   * is one that cannot be read: that is not the same, and the log is held as failed for it.
   */
  readAnchor(): string | null;
  /**
   * Replaces it as a whole: what is read afterwards is the old record or the new one, never a part of either, and the old
   * one when this throws (the log then takes the entry that the new one was to name back).
   */
  writeAnchor(text: string): void;
  /** When this throws the record is still there. */
  removeAnchor(): void;
  /**
   * What the log remembers of a check that it failed, kept apart from the files and from the record of the ends: what was
   * found stays found when the files are put back as they were, and when Beekeeper is started again. Null only when there
   * is none, and an error when there is one that cannot be read, as for the record of the ends.
   */
  readFailure(): string | null;
  /** Replaces it as a whole, as the record of the ends is replaced. */
  writeFailure(text: string): void;
  /** When this throws the record is still there, so that a clear that could not finish does not forget what was found. */
  removeFailure(): void;
}

export interface AuditLogOptions {
  storage: AuditStorage;
  now: () => number;
  /** A new file starts when appending would pass this size. Default 1 MiB. */
  maxFileBytes?: number;
  /** Older files are deleted beyond this many. Default 5. */
  maxFiles?: number;
  logger?: Logger;
}

/** What the gate depends on: it must be able to refuse to act when this throws. */
export interface AuditSink {
  append(record: AuditRecord): AuditEntry;
}

export class AuditWriteError extends Error {
  constructor(cause: unknown, message = 'The audit log could not be written.') {
    super(message, { cause });
    this.name = 'AuditWriteError';
  }
}

const DEFAULT_MAX_FILE_BYTES = 1024 * 1024;
const DEFAULT_MAX_FILES = 5;
const NO_RECORD_NOTE =
  'There was no usable record of where the audit log begins and ends (it was made by an older version of Beekeeper, or it was taken away), so entries cut off its ends before now cannot be told. The record was made now.';
const HEX_64 = /^[0-9a-f]{64}$/;
const FILE_NAME = /^audit-(\d{6})\.jsonl$/;
const VERDICTS: readonly unknown[] = ['allow', 'ask', 'deny'];
const OUTCOMES: readonly unknown[] = [
  'approved',
  'declined',
  'expired',
  'ok',
  'failed',
  'cancelled',
];
const TEXT_FIELDS = [
  'taskId',
  'actor',
  'kind',
  'code',
  'risk',
  'summary',
  'detail',
  'note',
] as const;

/** The order the fields are hashed in, so the hash never depends on how a line was written. */
const FIELD_ORDER = [
  'v',
  'seq',
  'ts',
  'type',
  'taskId',
  'actor',
  'kind',
  'verdict',
  'code',
  'risk',
  'outcome',
  'summary',
  'detail',
  'durationMs',
  'note',
  'prev',
] as const;

const TEXT_LIMITS = {
  taskId: 120,
  actor: 40,
  // A kind that Guardian does not know is a label, which is longer than any kind that it knows: 100 holds it whole, with its length and its digest.
  kind: 100,
  code: 40,
  risk: 20,
  summary: 200,
  detail: 500,
  note: 300,
} as const;

type Unhashed = Omit<AuditEntry, 'hash'>;

/** A place in the chain: the number of an entry, and its hash. */
interface Mark {
  seq: number;
  hash: string;
}

/**
 * What the log remembers of its two ends, and keeps in a file of its own: where the retained log begins (`head`), where it
 * will begin once the oldest file, which is being taken away, is gone (`pruning`: a stop between the removal and the note
 * of it is not taken for entries that were cut off), and the newest entry that it wrote (`tail`).
 */
interface Anchor {
  head: Mark;
  pruning?: Mark;
  tail: Mark;
}

const isMark = (value: unknown): value is Mark =>
  typeof value === 'object' &&
  value !== null &&
  Number.isInteger((value as Mark).seq) &&
  (value as Mark).seq >= 1 &&
  typeof (value as Mark).hash === 'string' &&
  HEX_64.test((value as Mark).hash);

/** The record as it was written; null when it is not one (a file that was changed by hand, or is of something else). */
function parseAnchor(text: string): Anchor | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof raw !== 'object' || raw === null) return null;
  const found = raw as Record<string, unknown>;
  const { head, tail, pruning } = found;
  if (found['v'] !== 1 || !isMark(head) || !isMark(tail) || head.seq > tail.seq) return null;
  if (pruning === undefined) return { head, tail };
  if (!isMark(pruning) || pruning.seq <= head.seq || pruning.seq > tail.seq) return null;
  return { head, pruning, tail };
}

const sameMark = (one: Mark, other: Mark): boolean =>
  one.seq === other.seq && one.hash === other.hash;

/** What a check found failing: the result of `verify()` that said so. */
type Failed = Extract<AuditVerification, { ok: false }>;

const PROBLEMS: ReadonlySet<string> = new Set(Object.keys(AUDIT_PROBLEM_MESSAGES));

/**
 * What a record that the log keeps beside its files stands for when it cannot be read (or, for what the log found failing,
 * cannot be understood): that the log may have failed a check, or lost an end, which is held against it, and nothing more
 * is known.
 */
const UNREADABLE_RECORD: Failed = {
  ok: false,
  problem: 'unreadable-record',
  file: '',
  line: 0,
  message: AUDIT_PROBLEM_MESSAGES['unreadable-record'],
};

/** The failure as it was written; null when it is not one (a file that was changed by hand, or is of something else). */
function parseFailure(text: string): Failed | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof raw !== 'object' || raw === null) return null;
  const found = raw as Record<string, unknown>;
  const { problem, file, line } = found;
  if (found['v'] !== 1 || typeof problem !== 'string' || !PROBLEMS.has(problem)) return null;
  if (typeof file !== 'string' || (file !== '' && !FILE_NAME.test(file))) return null;
  if (typeof line !== 'number' || !Number.isInteger(line) || line < 0) return null;
  const known = problem as AuditProblem;
  return { ok: false, problem: known, file, line, message: AUDIT_PROBLEM_MESSAGES[known] };
}

/** The hash that chains an entry: SHA-256 of its fields in a fixed order, `prev` included. */
export function entryHash(entry: Omit<AuditEntry, 'hash'>): string {
  const ordered: Record<string, unknown> = {};
  for (const key of FIELD_ORDER) {
    const value = (entry as unknown as Record<string, unknown>)[key];
    if (value !== undefined) ordered[key] = value;
  }
  return createHash('sha256').update(JSON.stringify(ordered)).digest('hex');
}

/**
 * The fields that hold the words of a person or of a model (what a task was asked, what a step was about): they are kept as they are when everything about them is plain, and as a label when it is not
 * (see `forTheRecord`), so that no syntax of a secret that nobody thought of can leave it in the log. The kind of a step is one of a closed list (`forTheKind`): the kinds that Guardian knows are kept, and
 * one that it does not know is a request that was refused and whose words are a model's or a page's, so a label stands for it (c-adv 171335 F2). The other fields are the program's own (an id, an actor,
 * a code, a risk, a note that it wrote), and are read for what looks like a secret (`forTheProgram`): a label when one does. A note is what the program wrote: the text of a failure, which is anyone's words
 * (a helper of Windows says what it likes), is never put in one (`Task.run` writes a fixed note), and a name in a note has been through `forTheName` where it came in.
 */
const WORDS_FIELDS: ReadonlySet<string> = new Set(['summary', 'detail']);
const KIND_FIELDS: ReadonlySet<string> = new Set(['kind']);

/** How the record keeps the text of a field. */
function keptText(field: string, value: string): string {
  if (WORDS_FIELDS.has(field)) return forTheRecord(value);
  return KIND_FIELDS.has(field) ? forTheKind(value) : forTheProgram(value);
}

function cleanRecord(record: AuditRecord): AuditRecord {
  const clean: AuditRecord = { type: record.type };
  const text = (field: keyof typeof TEXT_LIMITS): void => {
    const value = record[field];
    if (typeof value === 'string' && value !== '') {
      clean[field] = singleLine(keptText(field, value), TEXT_LIMITS[field]);
    }
  };
  for (const field of Object.keys(TEXT_LIMITS) as Array<keyof typeof TEXT_LIMITS>) text(field);
  if (record.verdict !== undefined) clean.verdict = record.verdict;
  if (record.outcome !== undefined) clean.outcome = record.outcome;
  if (typeof record.durationMs === 'number' && Number.isFinite(record.durationMs)) {
    clean.durationMs = Math.max(0, Math.round(record.durationMs));
  }
  return clean;
}

/**
 * Whether the fields that an entry may have are what they are written as: text where text is, one of the known words
 * where there are words, a number where there is one, and no field that no entry has. A line that was damaged (or written
 * by hand) must not be handed to what shows it, and a field that is not in the hash cannot be left to say what it likes.
 */
function fieldsAreRight(entry: Record<string, unknown>): boolean {
  const known: ReadonlySet<string> = new Set([...FIELD_ORDER, 'hash']);
  if (Object.keys(entry).some((key) => !known.has(key))) return false;
  for (const field of TEXT_FIELDS) {
    if (entry[field] !== undefined && typeof entry[field] !== 'string') return false;
  }
  if (entry['verdict'] !== undefined && !VERDICTS.includes(entry['verdict'])) return false;
  if (entry['outcome'] !== undefined && !OUTCOMES.includes(entry['outcome'])) return false;
  const took = entry['durationMs'];
  return took === undefined || (typeof took === 'number' && Number.isFinite(took));
}

function parseEntry(line: string): AuditEntry | AuditProblem {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return 'bad-line';
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return 'bad-entry';
  const entry = raw as Record<string, unknown>;
  const valid =
    entry['v'] === 1 &&
    Number.isInteger(entry['seq']) &&
    (entry['seq'] as number) >= 1 &&
    typeof entry['ts'] === 'string' &&
    typeof entry['type'] === 'string' &&
    (AUDIT_EVENT_TYPES as readonly string[]).includes(entry['type']) &&
    typeof entry['prev'] === 'string' &&
    HEX_64.test(entry['prev']) &&
    typeof entry['hash'] === 'string' &&
    HEX_64.test(entry['hash']) &&
    fieldsAreRight(entry);
  return valid ? (entry as unknown as AuditEntry) : 'bad-entry';
}

export class AuditLog implements AuditSink {
  private readonly storage: AuditStorage;
  private readonly now: () => number;
  private readonly maxFileBytes: number;
  private readonly maxFiles: number;
  private readonly logger: Logger;
  private seq = 0;
  private lastHash = GENESIS_HASH;
  /**
   * Where the retained log begins and where it ends, as this log learned it and as it is kept in the file of its own: the
   * start moves when the oldest files are let go by the limit on their number, the end with each entry, and both begin
   * again when the log is cleared. It is what `verify()` holds the files to, so that entries cut off either end of the
   * log, while Beekeeper runs and while it is closed, are found. Once the log has failed its check the record is not moved
   * any more, so that what was found stays found until the log is cleared.
   */
  private anchor: Anchor | null = null;
  /**
   * The entry that each file that is kept was known to begin with: the entry that made it, or the one it began with when
   * the log was opened and checked out. What `head` becomes when the files before it go, so that it is never read from
   * a file that may have been changed since.
   */
  private readonly starts = new Map<string, Mark>();
  /** Whether the log has failed its check, when it was opened or when it was checked since: it stays failed until it is cleared. */
  private healthy = true;
  private problem: string | null = null;
  /**
   * Whether the log is held as failed only because the end of a file was waiting to be put right when it was opened, which
   * nobody changed: it is looked at again, and let go, as soon as that has been done.
   */
  private held = false;
  /**
   * What the log found failing first, which is written down and read again when the log is opened, so that it is failed
   * until it is cleared and not until the files look right again: null while it has found nothing.
   */
  private failure: Failed | null = null;
  /** Whether `failure` is written down. */
  private failureWritten = true;
  /**
   * The newest entry that was in the files when the log failed its check. Its record is not moved after that, so what it
   * writes from then on lies beyond the record, and is its own: null while the log has not failed.
   */
  private failedAt: number | null = null;
  /**
   * What puts the end of the newest file right, when the last write to it did not end: a write that failed halfway
   * leaves the half of an entry behind, and the next entry would run on after it, as one line that nothing can read. Until
   * it has been done, nothing is written (a step that is not on record does not run).
   */
  private mend: (() => void) | null = null;

  constructor(options: AuditLogOptions) {
    this.storage = options.storage;
    this.now = options.now;
    this.maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
    this.maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
    this.logger = options.logger ?? silentLogger;
    this.open();
  }

  /**
   * Adds one entry. Throws AuditWriteError when it could not be stored, or when the record of the ends could not be
   * written to name it (and nothing is chained): a step that waited for the entry does not run.
   */
  append(record: AuditRecord): AuditEntry {
    this.letGo();
    // What could not be written down when it was found is tried again with each entry, as it is with each check.
    this.writeFailure();
    const body: Unhashed = {
      v: 1,
      seq: this.seq + 1,
      ts: new Date(this.now()).toISOString(),
      ...cleanRecord(record),
      prev: this.lastHash,
    };
    const entry: AuditEntry = { ...body, hash: entryHash(body) };
    const mark: Mark = { seq: entry.seq, hash: entry.hash };
    const line = `${JSON.stringify(entry)}\n`;
    let file = '';
    let before = 0;
    try {
      this.mendTheEnd();
      file = this.fileFor(Buffer.byteLength(line));
      before = this.storage.size(file);
      try {
        this.storage.append(file, line);
        // The entry is on record once the record of the ends names it: until then a cut of the end would not be found.
        this.remember(mark);
      } catch (error) {
        // Whatever of the entry reached the file goes again: it is the half of a line, or a whole one that no record
        // names, and the next one must not follow it.
        const kept = before;
        this.mend = () => this.storage.truncate(file, kept);
        this.tryToMend();
        throw error;
      }
    } catch (error) {
      throw new AuditWriteError(error);
    }
    this.seq = entry.seq;
    this.lastHash = entry.hash;
    // An entry that is the first in its file is what the file begins with, if nothing is known of what it begins with yet: a
    // file that was emptied (by something else) keeps the start that it was made with, and the entries it lost stay missing.
    if (before === 0 && !this.starts.has(file)) this.starts.set(file, mark);
    try {
      this.prune();
    } catch (error) {
      // The entry is on record: files that could not be taken away are tried again with the next one.
      this.logger.warn('Old Guardian audit files could not be removed', failureForLog(error));
    }
    return entry;
  }

  /**
   * The newest entry is the end of the log; the first of it is also where it begins. The record is what `verify()` holds
   * the log to only once it is written. When it cannot be, this throws and the entry is not on record: an entry that a step
   * ran on, and that the record does not name, could be cut off the end of the log without anything finding it.
   */
  private remember(mark: Mark): void {
    if (!this.healthy) return;
    const next: Anchor = { head: this.anchor?.head ?? mark, tail: mark };
    try {
      this.store(next);
    } catch (error) {
      this.logger.warn(
        'The record of the ends of the Guardian audit log could not be written, so the entry that it was to name is taken back',
        failureForLog(error),
      );
      throw error;
    }
    this.anchor = next;
  }

  private store(anchor: Anchor): void {
    this.storage.writeAnchor(JSON.stringify({ v: 1, ...anchor }));
  }

  /**
   * Writes the record as it is held, for what is not an entry that a step waits for (what a stop left undone, and where the
   * log begins once a file has been taken away: where it is to begin is written before the file goes, with `store`, and
   * has to be). A record that cannot be written is the log's to tell, and fails nothing: the next entry writes it
   * again, and where the log stopped in between is what the record is made to take for what it is.
   */
  private keep(): void {
    if (this.anchor === null) return;
    try {
      this.store(this.anchor);
    } catch (error) {
      this.logger.warn(
        'The record of the ends of the Guardian audit log could not be written',
        failureForLog(error),
      );
    }
  }

  /** The newest entries first. Lines that cannot be read are skipped (verify() reports them). */
  recent(limit = 100): AuditEntry[] {
    const found: AuditEntry[] = [];
    const names = this.storage.list();
    for (let index = names.length - 1; index >= 0 && found.length < limit; index -= 1) {
      const lines = this.storage.read(names[index] ?? '').split('\n');
      for (let at = lines.length - 1; at >= 0 && found.length < limit; at -= 1) {
        const line = lines[at] ?? '';
        if (line === '') continue;
        const entry = parseEntry(line);
        if (typeof entry !== 'string') found.push(entry);
      }
    }
    return found;
  }

  /**
   * Re-reads every file and checks each hash, link and sequence number. A log that fails is failed from then on, until it
   * is cleared: the record of its ends is not moved any more, so that the files that rotation takes away do not take what
   * was found with them, and what was found is written down, so that it is not forgotten when the files are put back as
   * they were, nor when Beekeeper is started again. A log that has failed says so, with what it found first, even when its
   * files check out again.
   */
  verify(): AuditVerification {
    // What could not be written down when it was found is tried again now.
    this.writeFailure();
    const result = this.check();
    // A last line that is waiting to be put right was not changed by anybody: it is not held against the log.
    if (!result.ok && this.mend === null) this.fail(result);
    if (result.ok && this.failure !== null) return { ...this.failure };
    return result;
  }

  /**
   * The log failed its check: it says so once, and what was found first is what stays found. Unless it is held for no more
   * than a last line that waits to be put right (`lasting` is false), that is written down too.
   */
  private fail(result: Failed, lasting = true): void {
    if (!this.healthy) return;
    this.healthy = false;
    this.failedAt = this.seq;
    this.problem = `${result.message} (${result.file}, line ${result.line})`;
    this.logger.warn('The Guardian audit log failed its check', result.problem, result.file);
    if (!lasting) return;
    this.failure = result;
    this.failureWritten = false;
    this.writeFailure();
  }

  /** Writes down what the log found failing, if that is not done: when it cannot be, it is held while Beekeeper runs. */
  private writeFailure(): void {
    if (this.failure === null || this.failureWritten) return;
    const { problem, file, line } = this.failure;
    try {
      this.storage.writeFailure(JSON.stringify({ v: 1, problem, file, line }));
      this.failureWritten = true;
    } catch (error) {
      this.logger.warn(
        'What the Guardian audit log found failing could not be written down, so it is only held until Beekeeper stops',
        failureForLog(error),
      );
    }
  }

  /**
   * A log that was found failing before is failed from the start: until it is cleared, whatever its files look like now. So
   * is one whose record cannot be read: a failure that was found may be in it, and files that were put back look right. That
   * record is not written over (`failureWritten` stays as it is): what it holds is not known.
   */
  private loadFailure(): void {
    let text: string | null;
    try {
      text = this.storage.readFailure();
    } catch (error) {
      this.logger.warn(
        'What the Guardian audit log found failing could not be read, so the log is held as failed until it is cleared',
        failureForLog(error),
      );
      this.holdAsFailed(UNREADABLE_RECORD);
      return;
    }
    if (text === null) return;
    const failure = parseFailure(text);
    if (failure === null) {
      // What is in the file is not known to be a failure, and the log does not say that one was found.
      this.logger.warn(
        'What the Guardian audit log found failing is not a record that it can read, so the log is held as failed until it is cleared',
      );
      this.holdAsFailed(UNREADABLE_RECORD);
      return;
    }
    const { problem } = failure;
    this.holdAsFailed(failure);
    this.logger.warn(
      'The Guardian audit log failed a check before, and has not been cleared since',
      problem,
    );
  }

  /**
   * The log is failed from now on with this, which is not written down again: it is what the disk holds, or what could not
   * be read from it.
   */
  private holdAsFailed(failure: Failed): void {
    this.healthy = false;
    this.failure = failure;
    this.problem =
      failure === UNREADABLE_RECORD
        ? failure.message
        : `${failure.message} (${failure.file}, line ${failure.line})`;
  }

  /**
   * `unrecorded` is how many entries after the newest one that the log knew it had written are taken for what a stop
   * leaves: an entry that was written and whose record was not (the stop came between the two). While Beekeeper runs that
   * is none, since each entry is on record before the next is written; when the log is opened it is one, and more than
   * that were not written by this log. What a log that has failed wrote after it failed lies beyond its record as well, and
   * is its own.
   */
  private check(unrecorded = 0): AuditVerification {
    const names = this.storage.list();
    const anchor = this.anchor;
    // The ends that are expected: the ones that were written down. A log that has none (it is empty, or it failed its check
    // when it was opened and nothing was written for it) is held to what is in it.
    const tail: Mark | null = anchor?.tail ?? null;
    let previous: AuditEntry | null = null;
    let entries = 0;
    let firstSeq: number | null = null;
    for (const name of names) {
      const lines = this.storage.read(name).split('\n');
      for (const [index, line] of lines.entries()) {
        if (line === '') continue;
        const fail = (problem: AuditProblem): AuditVerification => ({
          ok: false,
          problem,
          file: name,
          line: index + 1,
          message: AUDIT_PROBLEM_MESSAGES[problem],
        });
        const parsed = parseEntry(line);
        if (typeof parsed === 'string') return fail(parsed);
        if (previous === null) {
          if (parsed.seq === 1 && parsed.prev !== GENESIS_HASH) return fail('broken-chain');
          // The log began with another entry than the one it knew: the start was cut off, or an entry was replaced. While the
          // oldest file is being taken away it may also begin where the log is to begin once that is done.
          if (
            anchor !== null &&
            !sameMark(anchor.head, parsed) &&
            !(anchor.pruning !== undefined && sameMark(anchor.pruning, parsed))
          ) {
            return fail('head-missing');
          }
        } else {
          if (parsed.seq !== previous.seq + 1) return fail('sequence-gap');
          if (parsed.prev !== previous.hash) return fail('broken-chain');
        }
        const { hash, ...body } = parsed;
        if (entryHash(body) !== hash) return fail('hash-mismatch');
        // The newest entry that the log knew it had written is there as it was, or it was changed (and its hash made again).
        if (tail !== null && parsed.seq === tail.seq && parsed.hash !== tail.hash) {
          return fail('hash-mismatch');
        }
        // Entries that follow it were not written by this log, but for the one that a stop can leave, and what it wrote itself
        // after it failed.
        if (
          tail !== null &&
          parsed.seq > tail.seq + unrecorded &&
          (this.failedAt === null || parsed.seq <= this.failedAt)
        ) {
          return fail('extra-entries');
        }
        previous = parsed;
        firstSeq ??= parsed.seq;
        entries += 1;
      }
    }
    // The log ends before the newest entry that it knew it had written: the end was cut off. A log that is longer is not
    // that: an entry was written, and the record of it was not (the log stopped between the two), or entries were added.
    if (tail !== null && (previous?.seq ?? 0) < tail.seq) {
      return {
        ok: false,
        problem: 'truncated',
        file: names.at(-1) ?? '',
        line: 0,
        message: AUDIT_PROBLEM_MESSAGES.truncated,
      };
    }
    return { ok: true, entries, files: names.length, firstSeq, lastSeq: previous?.seq ?? null };
  }

  status(): AuditStatus {
    const names = this.storage.list();
    let bytes = 0;
    for (const name of names) {
      try {
        bytes += this.storage.size(name);
      } catch {
        // A file that cannot be looked at is counted as nothing: the size is for the screen, and not a check.
      }
    }
    const newest = this.recent(1)[0];
    return {
      entries: this.countEntries(names),
      files: names.length,
      bytes,
      lastSeq: this.seq,
      lastAt: newest?.ts ?? null,
      healthy: this.healthy,
      problem: this.problem,
    };
  }

  /**
   * Deletes every file and starts a new chain. The first entry of the new log says so. The files go first, then the record
   * of the ends, and what the log found failing last: that is forgotten only once nothing is left that it was found in,
   * so that a clear that stops on the way (a file that cannot be removed, the power) leaves a log that had failed still
   * failed, with what was found first, and clearing again ends it. Throws AuditWriteError when it stops.
   */
  clear(): number {
    const removed = this.takeEverythingAway();
    this.seq = 0;
    this.lastHash = GENESIS_HASH;
    // The files that a half-written end was waiting to be put right in are gone.
    this.mend = null;
    this.held = false;
    this.starts.clear();
    // A new chain begins: its first entry is where it begins and where it ends.
    this.anchor = null;
    this.healthy = true;
    this.failedAt = null;
    this.problem = null;
    this.failure = null;
    this.failureWritten = true;
    this.append({
      type: 'system',
      actor: 'user',
      note: 'The audit log was cleared by the user.',
    });
    return removed;
  }

  /**
   * The files, then the record of the ends, then the record of what was found. The record of the ends outlives the files,
   * so that what is left of them is held to it; what was found outlives both, so that a clear that did not finish does
   * not forget it. When a step fails the ones after it are not done, and the log is checked, so that it says what of it
   * is gone now and does not wait for the next check. No step that can fail follows the removal of the record of what was
   * found, and a removal that fails has not taken its record: when this throws, what was found is still on record.
   */
  private takeEverythingAway(): number {
    try {
      const names = this.storage.list();
      for (const name of names) this.storage.remove(name);
      this.storage.removeAnchor();
      this.storage.removeFailure();
      return names.length;
    } catch (error) {
      try {
        this.verify();
      } catch {
        // The files cannot be read either: the next check says what it finds.
      }
      throw new AuditWriteError(error, 'The audit log could not be cleared.');
    }
  }

  private open(): void {
    const tornOff = this.repairTheEnd();
    const stored = this.loadAnchor();
    this.anchor = stored;
    this.loadFailure();
    const result = this.check(1);
    // A last line that was waiting to be put right was not changed by anybody: the log is held for it, and no more.
    const waiting = !result.ok && this.mend !== null && result.problem === 'bad-line';
    if (!result.ok) this.fail(result, !waiting);
    this.held = waiting && this.failure === null;
    const last = this.lastGoodEntry();
    if (last !== null) {
      this.seq = last.seq;
      this.lastHash = last.hash;
    }
    // Whatever is in the files when a log opens failed was not written by it.
    if (!this.healthy) this.failedAt = this.seq;
    const first = this.firstEntry();
    if (result.ok && this.healthy) this.settle(stored, first, last);
    if (tornOff) {
      this.note(
        'The last entry of the audit log was only half written when Beekeeper stopped, and was taken off.',
      );
    }
    if (result.ok && this.healthy && stored === null && last !== null) this.note(NO_RECORD_NOTE);
  }

  /**
   * A log that was held only because the end of a file was waiting to be put right is let go once that is done: it is
   * checked again as when it is opened, and the record is brought up to what is there, before the entry that is being
   * written, so that no entry follows a record that was left behind.
   */
  private letGo(): void {
    if (!this.held) return;
    try {
      this.mendTheEnd();
    } catch {
      // It cannot be done yet: the entry is refused for it, as it was.
      return;
    }
    this.held = false;
    this.healthy = true;
    this.failedAt = null;
    this.problem = null;
    const stored = this.anchor;
    const result = this.check(1);
    if (!result.ok) {
      this.fail(result);
      return;
    }
    const last = this.lastGoodEntry();
    this.settle(stored, this.firstEntry(), last);
    if (stored === null && last !== null) this.note(NO_RECORD_NOTE);
  }

  /**
   * The log checked out against what was written down: what each file begins with is taken as known, and the record is
   * brought up to what is there. That can only be what a stop left undone (the one entry that was written and not yet noted,
   * files that were being taken away), or the first record of a log that had none. A log that failed its check is left as it is:
   * the record is not moved, so that what was found stays found.
   */
  private settle(stored: Anchor | null, first: Mark | null, last: AuditEntry | null): void {
    for (const name of this.storage.list()) {
      const start = this.firstEntryOf(name);
      if (start !== null) this.starts.set(name, start);
    }
    if (first === null || last === null) return;
    const current: Anchor = { head: first, tail: { seq: last.seq, hash: last.hash } };
    this.anchor = current;
    if (stored === null || stored.pruning !== undefined || !sameMark(stored.tail, current.tail)) {
      this.keep();
    }
  }

  /**
   * What was written down of the ends of the log; null when nothing was, or what was is not a record (it is made again). A
   * record that could not be read is not one that is not there: it may name an end that the files no longer have, and a
   * record made over it would forget that. The log is held as failed, as it is for what was found failing that cannot be
   * read, and the record is left as it is.
   */
  private loadAnchor(): Anchor | null {
    let text: string | null;
    try {
      text = this.storage.readAnchor();
    } catch (error) {
      this.logger.warn(
        'The record of the ends of the Guardian audit log could not be read, so the log is held as failed until it is cleared',
        failureForLog(error),
      );
      this.holdAsFailed(UNREADABLE_RECORD);
      return null;
    }
    if (text === null) return null;
    const anchor = parseAnchor(text);
    if (anchor === null) {
      this.logger.warn('The record of the ends of the Guardian audit log is not a record');
    }
    return anchor;
  }

  /** A note in the chain, for what the log itself did. It is on record as best it can be, and never stops the opening. */
  private note(text: string): void {
    try {
      this.append({ type: 'system', actor: 'guardian', note: text });
    } catch (error) {
      this.logger.warn(
        'A note could not be written to the Guardian audit log',
        failureForLog(error),
      );
    }
  }

  /**
   * A last line that has no end: the write of an entry was cut off (the power went, Beekeeper was ended). If what is there
   * is a whole entry, only its line break is missing and is put back; if it is the half of one, it is taken off, so that the
   * next entry does not run on after it and the chain goes on from the entry before. Returns whether half of an entry was
   * taken off. A line that has its end is left to the check, however damaged it is.
   */
  private repairTheEnd(): boolean {
    const newest = this.storage.list().at(-1);
    if (newest === undefined) return false;
    const text = this.storage.read(newest);
    if (text === '' || text.endsWith('\n')) return false;
    const kept = text.slice(0, text.lastIndexOf('\n') + 1);
    const whole = typeof parseEntry(text.slice(kept.length)) !== 'string';
    this.mend = whole
      ? () => this.storage.append(newest, '\n')
      : () => this.storage.truncate(newest, Buffer.byteLength(kept));
    return this.tryToMend() && !whole;
  }

  /** Does what the end of the file is waiting for. Returns whether it is done: when it is not, nothing is written. */
  private tryToMend(): boolean {
    try {
      this.mendTheEnd();
      return true;
    } catch (error) {
      this.logger.warn(
        'The end of a Guardian audit file could not be put right',
        failureForLog(error),
      );
      return false;
    }
  }

  private mendTheEnd(): void {
    if (this.mend === null) return;
    this.mend();
    this.mend = null;
  }

  /** The entry that the oldest file begins with; null when there is none or it cannot be read. */
  private firstEntry(): Mark | null {
    const oldest = this.storage.list()[0];
    return oldest === undefined ? null : this.firstEntryOf(oldest);
  }

  /** The entry that a file begins with, as it is now; null when it has none or it cannot be read. */
  private firstEntryOf(name: string): Mark | null {
    const line = this.storage
      .read(name)
      .split('\n')
      .find((candidate) => candidate !== '');
    if (line === undefined) return null;
    const entry = parseEntry(line);
    return typeof entry === 'string' ? null : { seq: entry.seq, hash: entry.hash };
  }

  private lastGoodEntry(): AuditEntry | null {
    const names = this.storage.list();
    for (let index = names.length - 1; index >= 0; index -= 1) {
      const lines = this.storage.read(names[index] ?? '').split('\n');
      for (let at = lines.length - 1; at >= 0; at -= 1) {
        const line = lines[at] ?? '';
        if (line === '') continue;
        const entry = parseEntry(line);
        if (typeof entry !== 'string') return entry;
      }
    }
    return null;
  }

  private countEntries(names: readonly string[]): number {
    let count = 0;
    for (const name of names) {
      for (const line of this.storage.read(name).split('\n')) if (line !== '') count += 1;
    }
    return count;
  }

  private fileFor(incomingBytes: number): string {
    const names = this.storage.list();
    const current = names.at(-1);
    if (current === undefined) return nameOf(1);
    if (
      this.storage.size(current) > 0 &&
      this.storage.size(current) + incomingBytes > this.maxFileBytes
    ) {
      return nameOf(indexOf(current) + 1);
    }
    return current;
  }

  private prune(): void {
    const names = this.storage.list();
    const gone = names.slice(0, Math.max(0, names.length - this.maxFiles));
    for (const [index, name] of gone.entries()) {
      // The log begins with the entry that the next file was known to begin with once this file is gone. It is not read
      // from the next file now: an entry that was taken off its start would then be what the log is taken to have begun with,
      // and the check would pass again as the file before it went. The record says where the log is to begin before the
      // file goes, and that it does after: a stop between the two is not taken for entries that were cut off. A file that is
      // not known (the log did not check out when it was opened) leaves the start as it was, and the check says so.
      const next = this.starts.get(names[index + 1] ?? '');
      const anchor = this.anchor;
      const moves = this.healthy && anchor !== null && next !== undefined;
      if (moves) {
        // The file does not go until the record says so: when it cannot be written the file stays (it is one more than the
        // limit for a while, and the next entry tries again), since a log that has lost the file and whose record still
        // begins in it would be found failed the next time it is opened.
        const marked: Anchor = { ...anchor, pruning: next };
        this.store(marked);
        this.anchor = marked;
      }
      this.storage.remove(name);
      this.starts.delete(name);
      if (moves) {
        this.anchor = { head: next, tail: anchor.tail };
        this.keep();
      }
    }
  }
}

function indexOf(name: string): number {
  const match = FILE_NAME.exec(name);
  return match?.[1] === undefined ? 0 : Number.parseInt(match[1], 10);
}

function nameOf(index: number): string {
  return `audit-${String(index).padStart(6, '0')}.jsonl`;
}

export function isAuditFileName(name: string): boolean {
  return FILE_NAME.test(name);
}
