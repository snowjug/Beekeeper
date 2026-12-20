/**
 * The shape of one line of Guardian's audit log. The log is append-only and hash-chained: every entry
 * carries the hash of the one before it, so changing, removing or inserting an entry breaks the chain
 * and `verify()` says where. Text fields are redacted and shortened before they are written.
 */

export const AUDIT_EVENT_TYPES = [
  'task',
  'decision',
  'approval',
  'result',
  'stop',
  'settings',
  'private',
  'taint',
  'system',
] as const;
export type AuditEventType = (typeof AUDIT_EVENT_TYPES)[number];

/** What a caller records; the log adds the sequence number, the time and the hashes. */
export interface AuditRecord {
  type: AuditEventType;
  taskId?: string;
  /** Who asked ("queen") or what triggered ("esc", "voice", "settings"). */
  actor?: string;
  /** Action kind as requested (may be one the catalogue does not know). */
  kind?: string;
  verdict?: 'allow' | 'ask' | 'deny';
  code?: string;
  risk?: string;
  outcome?: 'approved' | 'declined' | 'expired' | 'ok' | 'failed' | 'cancelled';
  summary?: string;
  detail?: string;
  durationMs?: number;
  note?: string;
}

export interface AuditEntry extends AuditRecord {
  v: 1;
  seq: number;
  /** ISO 8601, UTC. */
  ts: string;
  /** Hash of the previous entry (64 zeros for the very first one). */
  prev: string;
  hash: string;
}

export type AuditProblem =
  | 'bad-line'
  | 'bad-entry'
  | 'broken-chain'
  | 'hash-mismatch'
  | 'sequence-gap'
  | 'truncated'
  | 'head-missing'
  | 'extra-entries'
  | 'unreadable-record';

export type AuditVerification =
  | { ok: true; entries: number; files: number; firstSeq: number | null; lastSeq: number | null }
  | { ok: false; problem: AuditProblem; file: string; line: number; message: string };

export interface AuditStatus {
  entries: number;
  files: number;
  bytes: number;
  lastSeq: number;
  /** ISO time of the newest entry, or null for an empty log. */
  lastAt: string | null;
  /** The chain checked out when Beekeeper started, and no check has found it failing since: a log that failed stays failed until it is cleared. */
  healthy: boolean;
  problem: string | null;
}

export const AUDIT_PROBLEM_MESSAGES: Readonly<Record<AuditProblem, string>> = {
  'bad-line': 'A line of the log is not readable.',
  'bad-entry': 'An entry of the log has the wrong shape.',
  'broken-chain': 'An entry does not follow the one before it: something was removed or inserted.',
  'hash-mismatch': 'An entry was changed after it was written.',
  'sequence-gap': 'Entries are missing: the numbering jumps.',
  truncated: 'The newest entries are missing from the end of the log.',
  'head-missing':
    'The log does not begin where it did: its oldest entries were removed or replaced.',
  'extra-entries': 'Entries were added to the end of the log that it did not write.',
  'unreadable-record':
    'A record that the log keeps beside its entries could not be read, so the log is held as failed.',
};
