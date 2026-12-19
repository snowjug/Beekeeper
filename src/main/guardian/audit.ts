/**
 * Guardian's audit log: what agents asked for, what Guardian decided, what the user answered and
 * what happened. One JSON object per line, append-only, each entry chained to the one before it by
 * SHA-256, text redacted and shortened, files rotated by size. It is tamper-evident, not
 * tamper-proof: whoever can rewrite every file can forge a consistent chain, but nobody can change,
 * drop or insert one entry without `verify()` pointing at it.
 */
import { createHash } from 'node:crypto';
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
import { redactString } from '@shared/redact';

export const GENESIS_HASH = '0'.repeat(64);

/** Where the lines go. The real one is a folder; tests use memory. */
export interface AuditStorage {
  /** File names, oldest first. */
  list(): string[];
  read(name: string): string;
  append(name: string, text: string): void;
  size(name: string): number;
  remove(name: string): void;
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
  constructor(cause: unknown) {
    super('The audit log could not be written.', { cause });
    this.name = 'AuditWriteError';
  }
}

const DEFAULT_MAX_FILE_BYTES = 1024 * 1024;
const DEFAULT_MAX_FILES = 5;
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
  kind: 60,
  code: 40,
  risk: 20,
  summary: 200,
  detail: 500,
  note: 300,
} as const;

type Unhashed = Omit<AuditEntry, 'hash'>;

/** The hash that chains an entry: SHA-256 of its fields in a fixed order, `prev` included. */
export function entryHash(entry: Omit<AuditEntry, 'hash'>): string {
  const ordered: Record<string, unknown> = {};
  for (const key of FIELD_ORDER) {
    const value = (entry as unknown as Record<string, unknown>)[key];
    if (value !== undefined) ordered[key] = value;
  }
  return createHash('sha256').update(JSON.stringify(ordered)).digest('hex');
}

function cleanRecord(record: AuditRecord): AuditRecord {
  const clean: AuditRecord = { type: record.type };
  const text = (field: keyof typeof TEXT_LIMITS): void => {
    const value = record[field];
    if (typeof value === 'string' && value !== '') {
      clean[field] = singleLine(redactString(value), TEXT_LIMITS[field]);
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
   * Where the retained log begins, as this log learned it: when it was opened, when the oldest files were let go by
   * the limit on their number, when it was cleared. Together with the end it is what `verify()` holds the files to,
   * so that entries cut off the start of a log that runs are found as those cut off its end are.
   */
  private head: { seq: number; hash: string } | null = null;
  private healthy = true;
  private problem: string | null = null;

  constructor(options: AuditLogOptions) {
    this.storage = options.storage;
    this.now = options.now;
    this.maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
    this.maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
    this.logger = options.logger ?? silentLogger;
    this.open();
  }

  /** Adds one entry. Throws AuditWriteError when it could not be stored (and nothing is chained). */
  append(record: AuditRecord): AuditEntry {
    const body: Unhashed = {
      v: 1,
      seq: this.seq + 1,
      ts: new Date(this.now()).toISOString(),
      ...cleanRecord(record),
      prev: this.lastHash,
    };
    const entry: AuditEntry = { ...body, hash: entryHash(body) };
    const line = `${JSON.stringify(entry)}\n`;
    try {
      this.storage.append(this.fileFor(Buffer.byteLength(line)), line);
    } catch (error) {
      throw new AuditWriteError(error);
    }
    this.seq = entry.seq;
    this.lastHash = entry.hash;
    this.head ??= { seq: entry.seq, hash: entry.hash };
    this.prune();
    return entry;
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

  /** Re-reads every file and checks each hash, link and sequence number. */
  verify(): AuditVerification {
    const names = this.storage.list();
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
          // The log began with another entry than the one it knew: the start was cut off, or an entry was replaced.
          if (
            this.head !== null &&
            (parsed.seq !== this.head.seq || parsed.hash !== this.head.hash)
          ) {
            return fail('head-missing');
          }
        } else {
          if (parsed.seq !== previous.seq + 1) return fail('sequence-gap');
          if (parsed.prev !== previous.hash) return fail('broken-chain');
        }
        const { hash, ...body } = parsed;
        if (entryHash(body) !== hash) return fail('hash-mismatch');
        previous = parsed;
        firstSeq ??= parsed.seq;
        entries += 1;
      }
    }
    if (this.seq > 0 && (previous?.seq !== this.seq || previous.hash !== this.lastHash)) {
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
    for (const name of names) bytes += this.storage.size(name);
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

  /** Deletes every file and starts a new chain. The first entry of the new log says so. */
  clear(): number {
    const names = this.storage.list();
    for (const name of names) this.storage.remove(name);
    this.seq = 0;
    this.lastHash = GENESIS_HASH;
    // A new chain begins: its first entry is where it begins.
    this.head = null;
    this.healthy = true;
    this.problem = null;
    this.append({
      type: 'system',
      actor: 'user',
      note: 'The audit log was cleared by the user.',
    });
    return names.length;
  }

  private open(): void {
    const result = this.verify();
    if (!result.ok) {
      this.healthy = false;
      this.problem = `${result.message} (${result.file}, line ${result.line})`;
      this.logger.warn('The Guardian audit log failed its check', result.problem, result.file);
    }
    const last = this.lastGoodEntry();
    if (last !== null) {
      this.seq = last.seq;
      this.lastHash = last.hash;
    }
    // What is there when the log is opened is where it begins: what was cut off while Beekeeper was closed is not known.
    this.head = this.firstEntry();
  }

  /** The entry that the oldest file begins with; null when there is none or it cannot be read. */
  private firstEntry(): { seq: number; hash: string } | null {
    const oldest = this.storage.list()[0];
    if (oldest === undefined) return null;
    const line = this.storage
      .read(oldest)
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
    for (const name of gone) this.storage.remove(name);
    // The limit on the number of files let the oldest go: the log begins with what is oldest now.
    if (gone.length > 0) this.head = this.firstEntry();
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
