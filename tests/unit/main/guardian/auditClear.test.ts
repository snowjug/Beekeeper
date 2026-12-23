import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuditLog, AuditWriteError } from '@main/guardian/audit';
import { createFolderAuditStorage } from '@main/guardian/auditFiles';
import { MemoryAuditStorage } from './support';

const FIRST = 'audit-000001.jsonl';
const SECOND = 'audit-000002.jsonl';
const THIRD = 'audit-000003.jsonl';
const FILES = [FIRST, SECOND, THIRD];
const CLEARED = 'The audit log was cleared by the user.';
const loggerOf = () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() });

/** What a disk holds: the files, the record of the ends and the record of what was found failing. */
interface Disk {
  files: Map<string, string>;
  anchor: string | null;
  failure: string | null;
}

/**
 * A disk that cannot do one thing (a file that something holds, a folder that cannot be read) for as long as it is set,
 * and that keeps what it held when that was first asked: what a power cut at that moment leaves for the next start.
 */
class CannotDo extends MemoryAuditStorage {
  /** 'list', 'removeAnchor', 'removeFailure' or `remove <file>`. */
  cannot: string | null = null;
  left: Disk | null = null;

  private stop(what: string): void {
    if (this.cannot !== what) return;
    this.left ??= { files: new Map(this.files), anchor: this.anchor, failure: this.failure };
    throw new Error(`EPERM: operation not permitted, ${what}`);
  }

  override list(): string[] {
    this.stop('list');
    return super.list();
  }

  override remove(name: string): void {
    this.stop(`remove ${name}`);
    super.remove(name);
  }

  override removeAnchor(): void {
    this.stop('removeAnchor');
    super.removeAnchor();
  }

  override removeFailure(): void {
    this.stop('removeFailure');
    super.removeFailure();
  }
}

/** [what fails, what cannot be done, whether the log has lost something of its files by then] */
const CANNOT: Array<[string, string, boolean]> = [
  ['listing the files', 'list', false],
  ['removing the first file', `remove ${FIRST}`, false],
  ['removing the second file', `remove ${SECOND}`, true],
  ['removing the last file', `remove ${THIRD}`, true],
  ['removing the record of the ends', 'removeAnchor', true],
  ['removing the record of what was found', 'removeFailure', true],
];

/** Three entries, each in a file of its own. */
function setup() {
  const storage = new CannotDo();
  const open = (from: MemoryAuditStorage = storage) =>
    new AuditLog({ storage: from, now: () => 1000, maxFileBytes: 1, logger: loggerOf() });
  const log = open();
  for (const note of ['one', 'two', 'three']) log.append({ type: 'system', note });
  expect(storage.list()).toEqual(FILES);
  return { storage, open, log };
}

/** The second entry is changed and the log is checked: it has failed. Then the changed bytes are put back. */
function failed() {
  const made = setup();
  const original = made.storage.read(SECOND);
  made.storage.files.set(SECOND, original.replace('"two"', '"changed"'));
  expect(made.log.verify()).toMatchObject({
    ok: false,
    problem: 'hash-mismatch',
    file: SECOND,
    line: 1,
  });
  made.storage.files.set(SECOND, original);
  return made;
}

/** The next start of a machine whose disk is as it was left. */
function restarted(left: Disk | null): MemoryAuditStorage {
  expect(left).not.toBeNull();
  const disk = new MemoryAuditStorage();
  for (const [name, text] of left?.files ?? []) disk.files.set(name, text);
  disk.anchor = left?.anchor ?? null;
  disk.failure = left?.failure ?? null;
  return disk;
}

function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error('It did not throw');
}

describe('clearing a log that a check found failing, whose changed bytes were put back', () => {
  it.each(CANNOT)('leaves it failed, now and after a restart, when %s fails', (_what, cannot) => {
    const { storage, open, log } = failed();
    storage.cannot = cannot;
    expect(() => log.clear()).toThrow();
    storage.cannot = null;

    // No entry says that the log was cleared: it was not.
    for (const name of storage.list()) expect(storage.read(name)).not.toContain(CLEARED);
    // It is told so by the log as it runs, and by the next start: after what had been done when it stopped and nothing
    // more (a power cut), and after what the log did when it stopped.
    expect(log.status().healthy).toBe(false);
    expect(log.verify().ok).toBe(false);
    for (const reopened of [open(restarted(storage.left)), open()]) {
      expect(reopened.status().healthy).toBe(false);
      expect(reopened.status().problem).toContain('An entry was changed after it was written');
      expect(reopened.verify().ok).toBe(false);
    }
  });

  it('says that it could not be cleared, and keeps why', () => {
    const { storage, log } = failed();
    storage.cannot = `remove ${FIRST}`;
    const error = thrownBy(() => log.clear());
    expect(error).toBeInstanceOf(AuditWriteError);
    expect(error).toHaveProperty('message', 'The audit log could not be cleared.');
    expect(error).toHaveProperty(
      'cause.message',
      'EPERM: operation not permitted, remove audit-000001.jsonl',
    );
  });

  it('is cleared by clearing again after the files went and the record of what was found did not: a log with nothing in it is not failed for ever', () => {
    const { storage, open, log } = failed();
    storage.cannot = 'removeFailure';
    expect(() => log.clear()).toThrow();
    storage.cannot = null;
    // Nothing is left but the record of what was found.
    expect(storage.list()).toEqual([]);
    expect(storage.anchor).toBeNull();
    expect(storage.failure).not.toBeNull();

    const reopened = open();
    expect(reopened.status().healthy).toBe(false);
    expect(reopened.status().problem).toContain('An entry was changed after it was written');
    expect(reopened.clear()).toBe(0);
    expect(storage.failure).toBeNull();
    expect(reopened.status()).toMatchObject({ healthy: true, problem: null, entries: 1 });
    expect(open().status().healthy).toBe(true);
  });

  it('leaves no record when it is cleared: the next start finds a new log that is healthy', () => {
    const { storage, open, log } = failed();
    expect(log.clear()).toBe(3);
    expect(storage.failure).toBeNull();
    expect(storage.list()).toEqual([FIRST]);
    expect(log.status()).toMatchObject({ healthy: true, problem: null, entries: 1 });

    const reopened = open();
    expect(reopened.status()).toMatchObject({ healthy: true, problem: null, entries: 1 });
    expect(reopened.verify()).toMatchObject({ ok: true, entries: 1, firstSeq: 1, lastSeq: 1 });
    expect(reopened.recent(1)[0]?.note).toBe(CLEARED);
  });

  it('has cleared when only its first entry cannot be written: nothing of the old log is left, and it is not failed', () => {
    const { storage, open, log } = failed();
    storage.failNextAppend = true;
    expect(thrownBy(() => log.clear())).toHaveProperty(
      'message',
      'The audit log could not be written.',
    );
    expect(storage.list()).toEqual([]);
    expect(storage.anchor).toBeNull();
    expect(storage.failure).toBeNull();
    expect(open().status()).toMatchObject({ healthy: true, problem: null, entries: 0 });
  });
});

describe('clearing a log that had not failed', () => {
  it.each(CANNOT)('says what is missing, or nothing, when %s fails', (_what, cannot, took) => {
    const { storage, open, log } = setup();
    storage.cannot = cannot;
    expect(() => log.clear()).toThrow();
    storage.cannot = null;

    // Whatever it took of the log is found, now and at the next start. When it took nothing there is nothing to find.
    expect(log.status().healthy).toBe(!took);
    expect(open().status().healthy).toBe(!took);
    expect(storage.failure === null).toBe(!took);
    // A power cut at that moment is found by the next start too, unless the clear had taken the last of the log away.
    const nothingLeft = cannot === 'removeFailure';
    expect(open(restarted(storage.left)).status().healthy).toBe(!took || nothingLeft);
    for (const name of storage.list()) expect(storage.read(name)).not.toContain(CLEARED);
  });

  it('is told, with what the clear took of it, and is cleared by clearing again', () => {
    const { storage, open, log } = setup();
    storage.cannot = `remove ${SECOND}`;
    expect(() => log.clear()).toThrow();
    storage.cannot = null;

    expect(log.status().problem).toContain('The log does not begin where it did');
    expect(JSON.parse(storage.failure ?? 'null')).toMatchObject({ problem: 'head-missing' });
    const reopened = open();
    expect(reopened.status().problem).toContain('The log does not begin where it did');
    expect(reopened.clear()).toBe(2);
    expect(storage.failure).toBeNull();
    expect(open().status()).toMatchObject({ healthy: true, entries: 1 });
  });
});

describe('clearing, in the folder on disk', () => {
  const folders: string[] = [];
  afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  });

  it('leaves the log failed when something with the name of an audit file cannot be removed, and clearing again ends it', () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'beekeeper-audit-clear-')), 'audit');
    folders.push(join(dir, '..'));
    const storage = createFolderAuditStorage(dir);
    const log = new AuditLog({ storage, now: () => 1000, maxFileBytes: 1 });
    for (const note of ['one', 'two', 'three']) log.append({ type: 'system', note });
    const second = join(dir, SECOND);
    const original = readFileSync(second, 'utf8');
    writeFileSync(second, original.replace('"two"', '"changed"'));
    expect(log.verify().ok).toBe(false);
    writeFileSync(second, original);

    // A folder cannot be removed as a file is: it stops clearing after the three files, as a file that is held would.
    const block = join(dir, 'audit-000004.jsonl');
    mkdirSync(block);
    expect(() => log.clear()).toThrow();
    expect(readdirSync(dir).sort()).toEqual([
      'audit-000004.jsonl',
      'audit-anchor.json',
      'audit-failed.json',
    ]);
    rmSync(block, { recursive: true });

    const reopened = new AuditLog({ storage, now: () => 1001 });
    expect(reopened.status().healthy).toBe(false);
    expect(reopened.status().problem).toContain('An entry was changed after it was written');
    expect(reopened.clear()).toBe(0);
    expect(readdirSync(dir).sort()).toEqual([FIRST, 'audit-anchor.json']);
    expect(new AuditLog({ storage, now: () => 1002 }).status().healthy).toBe(true);
  });
});
