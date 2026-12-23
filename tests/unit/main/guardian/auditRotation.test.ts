import { describe, expect, it, vi } from 'vitest';
import { AuditLog } from '@main/guardian/audit';
import type { AuditEntry } from '@shared/guardian/audit';
import { MemoryAuditStorage } from './support';

const FIRST = 'audit-000001.jsonl';

/** The record of the ends cannot say that the start moves, however it is put: a disk that is full as rotation needs it. */
class CannotMoveTheStart extends MemoryAuditStorage {
  failing = true;

  override writeAnchor(text: string): void {
    const record = JSON.parse(text) as { pruning?: unknown; head: { seq: number } };
    if (this.failing && (record.pruning !== undefined || record.head.seq > 1)) {
      throw new Error('ENOSPC: no space left on device');
    }
    super.writeAnchor(text);
  }
}

/** One entry to a file and one file kept: every entry after the first makes the file before it ready to go. */
function setup() {
  const storage = new CannotMoveTheStart();
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const open = () =>
    new AuditLog({ storage, now: () => 1000, maxFileBytes: 1, maxFiles: 1, logger });
  const add = (log: AuditLog): AuditEntry => log.append({ type: 'system', note: 'x' });
  return { storage, logger, open, add, log: open() };
}

describe('when the oldest audit file goes and the record of where the log begins cannot be written', () => {
  it('keeps the file, so that the log is still right when it is opened again', () => {
    const { storage, logger, open, add, log } = setup();
    add(log);
    add(log);

    // The entry is on record, the file stays, and nothing is reported as wrong with the log.
    expect(storage.list()).toEqual([FIRST, 'audit-000002.jsonl']);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(log.verify()).toMatchObject({ ok: true, entries: 2, firstSeq: 1, lastSeq: 2 });
    expect(log.status().healthy).toBe(true);

    storage.failing = false;
    const reopened = open();
    expect(reopened.status().healthy).toBe(true);
    expect(reopened.verify()).toMatchObject({ ok: true, entries: 2, firstSeq: 1, lastSeq: 2 });
  });

  it('takes the file away with a later entry once the record can be written, and the log is right after that too', () => {
    const { storage, open, add, log } = setup();
    add(log);
    add(log);
    expect(storage.list()).toHaveLength(2);
    storage.failing = false;
    add(log);

    expect(storage.list()).toEqual(['audit-000003.jsonl']);
    expect(log.verify()).toMatchObject({ ok: true, entries: 1, firstSeq: 3, lastSeq: 3 });
    const reopened = open();
    expect(reopened.status().healthy).toBe(true);
    expect(reopened.verify()).toMatchObject({ ok: true, entries: 1, firstSeq: 3, lastSeq: 3 });
  });

  it('does not take the start that was not written down for where the log begins: a file removed by hand is still found', () => {
    const { storage, add, log } = setup();
    add(log);
    add(log);
    storage.files.delete(FIRST);
    expect(log.verify()).toMatchObject({ ok: false, problem: 'head-missing' });
    expect(log.status().healthy).toBe(false);
  });
});
