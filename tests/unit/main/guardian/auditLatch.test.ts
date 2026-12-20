import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuditLog, AuditWriteError, entryHash, type AuditStorage } from '@main/guardian/audit';
import { createFolderAuditStorage } from '@main/guardian/auditFiles';
import type { AuditEntry } from '@shared/guardian/audit';
import { MemoryAuditStorage } from './support';

const FILE = 'audit-000001.jsonl';
const HALF = '{"v":1,"seq":9,"ts":"2026-12-18T09:3';
const loggerOf = () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() });

function setup() {
  const storage = new MemoryAuditStorage();
  const logger = loggerOf();
  const open = () => new AuditLog({ storage, now: () => 1000, logger });
  const log = open();
  for (const note of ['one', 'two', 'three']) log.append({ type: 'system', note });
  return { storage, logger, open, log };
}

/** The second entry is changed and the log is checked: it has failed, and what was changed is what the file held before. */
function failed() {
  const made = setup();
  const original = made.storage.read(FILE);
  made.storage.files.set(FILE, original.replace('"two"', '"changed"'));
  expect(made.log.verify()).toMatchObject({ ok: false, problem: 'hash-mismatch', line: 2 });
  return { ...made, original };
}

/** An entry after the newest one of a file, as someone else would add it: the log did not write it. */
function addedAfterTheNewest(storage: MemoryAuditStorage): void {
  const last = JSON.parse(storage.lines(FILE).at(-1) ?? '') as AuditEntry;
  const { hash: _hash, ...body } = {
    ...last,
    seq: last.seq + 1,
    prev: last.hash,
    note: 'added',
  };
  storage.files.set(
    FILE,
    `${storage.read(FILE)}${JSON.stringify({ ...body, hash: entryHash(body) })}\n`,
  );
}

describe('a log that a check has found failing', () => {
  it('stays failed when the changed bytes are put back and the log is opened again', () => {
    const { storage, open, original } = failed();
    storage.files.set(FILE, original);
    const reopened = open();
    expect(reopened.status().healthy).toBe(false);
    expect(reopened.status().problem).toContain('changed after it was written');
  });

  it('is told so by the check when the bytes are put back while it runs', () => {
    const { storage, log, original } = failed();
    storage.files.set(FILE, original);
    expect(log.verify()).toMatchObject({
      ok: false,
      problem: 'hash-mismatch',
      file: FILE,
      line: 2,
    });
    expect(log.status().healthy).toBe(false);
  });

  it('and by the check after it is opened again, with what was found and where', () => {
    const { storage, open, original } = failed();
    storage.files.set(FILE, original);
    expect(open().verify()).toMatchObject({
      ok: false,
      problem: 'hash-mismatch',
      file: FILE,
      line: 2,
      message: 'An entry was changed after it was written.',
    });
  });

  it('is written down when it is found, as what was found first', () => {
    const { storage, log } = failed();
    const kept = storage.failure;
    expect(JSON.parse(kept ?? 'null')).toEqual({
      v: 1,
      problem: 'hash-mismatch',
      file: FILE,
      line: 2,
    });
    storage.setLines(FILE, storage.lines(FILE).slice(0, 1));
    expect(log.verify()).toMatchObject({ ok: false, problem: 'truncated' });
    expect(storage.failure).toBe(kept);
  });

  it('is written down when it is found as the log is opened, and stays when the bytes are put back after that', () => {
    const { storage, open } = setup();
    const original = storage.read(FILE);
    storage.files.set(FILE, original.replace('"two"', '"changed"'));
    expect(open().status().healthy).toBe(false);
    expect(storage.failure).not.toBeNull();
    storage.files.set(FILE, original);
    expect(open().status().healthy).toBe(false);
  });

  it('is taken up from what was written down when the log is opened', () => {
    const { storage, logger, open } = setup();
    storage.failure = JSON.stringify({ v: 1, problem: 'sequence-gap', file: FILE, line: 3 });
    const reopened = open();
    expect(reopened.status()).toMatchObject({ healthy: false });
    expect(reopened.status().problem).toContain('numbering jumps');
    expect(reopened.status().problem).toContain(`${FILE}, line 3`);
    expect(logger.warn).toHaveBeenCalledWith(
      'The Guardian audit log failed a check before, and has not been cleared since',
      'sequence-gap',
    );
  });

  it.each([
    ['is not a record', 'this is not json'],
    [
      'is of another shape',
      JSON.stringify({ v: 1, problem: 'nothing-like-it', file: FILE, line: 1 }),
    ],
    [
      'has a file that is none of the log',
      JSON.stringify({ v: 1, problem: 'bad-line', file: '..\\x', line: 1 }),
    ],
  ])(
    'is held against the log too when what was written down %s, and is not said to be a check that failed',
    (_what, text) => {
      const { storage, logger, open } = setup();
      storage.failure = text;
      logger.warn.mockClear();

      const reopened = open();

      expect(reopened.status().healthy).toBe(false);
      expect(reopened.status().problem).toContain('could not be read');
      expect(reopened.status().problem).not.toContain('failed a check');
      expect(reopened.verify()).toMatchObject({ ok: false, problem: 'unreadable-record' });
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(
        'What the Guardian audit log found failing is not a record that it can read, so the log is held as failed until it is cleared',
      );
    },
  );

  it('is held against the log when it cannot be read, though the files that were put back check out: what was found may be in it', () => {
    const { storage, logger, open, original } = failed();
    storage.files.set(FILE, original);
    storage.failFailureReads = true;
    logger.warn.mockClear();

    const reopened = open();

    expect(reopened.status().healthy).toBe(false);
    expect(reopened.status().problem).toContain('could not be read');
    expect(reopened.status().problem).not.toContain('failed a check');
    expect(reopened.verify()).toMatchObject({ ok: false, problem: 'unreadable-record' });
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('could not be read, so the log is held as failed'),
      expect.any(String),
    );
  });

  it('is held against a log that has none to read as well: that it could not be looked at is not that it was not there', () => {
    const { storage, open } = setup();
    storage.failFailureReads = true;
    expect(open().status().healthy).toBe(false);
  });

  it('is not written over when it cannot be read: what it holds is not known, and it may be what was found', () => {
    const { storage, open, original } = failed();
    const kept = storage.failure;
    storage.files.set(FILE, original);
    storage.failFailureReads = true;

    const reopened = open();
    reopened.append({ type: 'system', note: 'after' });
    expect(reopened.verify().ok).toBe(false);

    storage.failFailureReads = false;
    expect(storage.failure).toBe(kept);
    expect(open().status().healthy).toBe(false);
  });

  it('ends only when the log is cleared, whatever could not be read, and is then gone for the next start', () => {
    const { storage, open, original } = failed();
    storage.files.set(FILE, original);
    storage.failFailureReads = true;
    const reopened = open();
    expect(reopened.verify().ok).toBe(false);

    reopened.clear();

    storage.failFailureReads = false;
    expect(storage.failure).toBeNull();
    expect(reopened.status().healthy).toBe(true);
    expect(open().status().healthy).toBe(true);
  });

  it('does not make the record of the ends again, when it is missing, for a log that has failed', () => {
    const { storage, open, original } = failed();
    storage.files.set(FILE, original);
    storage.anchor = null;
    open();
    expect(storage.anchor).toBeNull();
  });

  it('writes no note about a record that it did not make', () => {
    const { storage, open, original } = failed();
    storage.files.set(FILE, original);
    storage.anchor = null;
    expect(open().recent(10)).toHaveLength(3);
  });

  it('does not move the record of the ends for the entry that a stop left behind', () => {
    const { storage, open, original } = failed();
    const last = JSON.parse(original.trim().split('\n').at(-1) ?? '') as AuditEntry;
    const { hash: _hash, ...body } = { ...last, seq: 4, prev: last.hash, note: 'four' };
    storage.files.set(FILE, `${original}${JSON.stringify({ ...body, hash: entryHash(body) })}\n`);
    const before = storage.anchor;
    expect(open().status().healthy).toBe(false);
    expect(storage.anchor).toBe(before);
  });

  it('is written down again by the next check when the first write failed', () => {
    const { storage, log } = setup();
    storage.failFailureWrites = true;
    storage.files.set(FILE, storage.read(FILE).replace('"two"', '"changed"'));
    expect(log.verify().ok).toBe(false);
    expect(storage.failure).toBeNull();

    storage.failFailureWrites = false;
    expect(log.verify().ok).toBe(false);
    expect(JSON.parse(storage.failure ?? 'null')).toMatchObject({ problem: 'hash-mismatch' });
  });

  it('is written down by the next entry when the disk has room again, so that a start before the next check finds it failed', () => {
    const { storage, open, log } = setup();
    const original = storage.read(FILE);
    storage.failFailureWrites = true;
    storage.files.set(FILE, original.replace('"two"', '"changed"'));
    expect(log.verify().ok).toBe(false);
    expect(storage.failure).toBeNull();

    storage.failFailureWrites = false;
    storage.files.set(FILE, original);
    log.append({ type: 'system', note: 'four' });
    expect(JSON.parse(storage.failure ?? 'null')).toMatchObject({ problem: 'hash-mismatch' });
    expect(open().status().healthy).toBe(false);
  });

  it('says what was found first when it is checked after it went on writing: its own later entries are not entries that someone else added', () => {
    const { storage, log, original } = failed();
    storage.files.set(FILE, original);
    log.append({ type: 'system', note: 'four' });
    log.append({ type: 'system', note: 'five' });
    expect(log.verify()).toMatchObject({
      ok: false,
      problem: 'hash-mismatch',
      file: FILE,
      line: 2,
    });
    expect(log.status().problem).toContain('changed after it was written');
  });

  it('is held again, once it is cleared, to the entries that it wrote: what someone else adds after that is found', () => {
    const { log, storage } = failed();
    log.clear();
    for (const note of ['b', 'c', 'd', 'e']) log.append({ type: 'system', note });
    expect(log.verify().ok).toBe(true);
    addedAfterTheNewest(storage);
    expect(log.verify()).toMatchObject({ ok: false, problem: 'extra-entries' });
  });

  it('is held again, once a half of an entry that held it comes off, to the entries that it wrote: what someone else adds after that is found', () => {
    const { storage, open } = setup();
    storage.files.set(FILE, `${storage.read(FILE)}${HALF}`);
    storage.truncateFails = true;
    const held = open();
    expect(held.status().healthy).toBe(false);
    storage.truncateFails = false;
    for (const note of ['four', 'five']) held.append({ type: 'system', note });
    expect(held.verify().ok).toBe(true);
    addedAfterTheNewest(storage);
    expect(held.verify()).toMatchObject({ ok: false, problem: 'extra-entries' });
  });

  it('says so when it could not be written down, and is held while Beekeeper runs', () => {
    const { storage, logger, log } = setup();
    storage.failFailureWrites = true;
    storage.files.set(FILE, storage.read(FILE).replace('"two"', '"changed"'));
    expect(log.verify().ok).toBe(false);
    expect(logger.warn).toHaveBeenCalledTimes(2);
    expect(log.status().healthy).toBe(false);
  });

  it('is not written down for a half of an entry that could not be taken off yet: that is no finding, and the next start can put it right', () => {
    const { storage, open } = setup();
    storage.files.set(FILE, `${storage.read(FILE)}${HALF}`);
    storage.truncateFails = true;
    expect(open().status().healthy).toBe(false);
    expect(storage.failure).toBeNull();

    storage.truncateFails = false;
    expect(open().status().healthy).toBe(true);
  });

  it('is written down when more was found than a half of an entry that could not be taken off yet', () => {
    const { storage, open } = setup();
    storage.files.set(FILE, `${storage.read(FILE).replace('"two"', '"changed"')}${HALF}`);
    storage.truncateFails = true;
    expect(open().status().healthy).toBe(false);
    expect(JSON.parse(storage.failure ?? 'null')).toMatchObject({ problem: 'hash-mismatch' });
  });

  it('is not let go by a half of an entry that is taken off while the log runs, when what was written down says that it failed', () => {
    const { storage, open } = setup();
    storage.failure = JSON.stringify({ v: 1, problem: 'hash-mismatch', file: FILE, line: 2 });
    storage.files.set(FILE, `${storage.read(FILE)}${HALF}`);
    storage.truncateFails = true;
    const held = open();
    storage.truncateFails = false;
    held.append({ type: 'system', note: 'four' });
    expect(held.status().healthy).toBe(false);
    expect(open().status().healthy).toBe(false);
  });

  it('is forgotten when the log is cleared, and only then', () => {
    const { storage, open, log, original } = failed();
    storage.files.set(FILE, original);
    expect(open().status().healthy).toBe(false);
    log.clear();
    expect(storage.failure).toBeNull();
    expect(log.status().healthy).toBe(true);
    const reopened = open();
    expect(reopened.status().healthy).toBe(true);
    expect(reopened.verify()).toMatchObject({ ok: true, entries: 1 });
  });

  it('is not forgotten when it cannot be taken away: clearing says so, the log stays failed, and clearing again ends it', () => {
    const { storage, open, log } = failed();
    storage.failFailureRemoval = true;
    expect(() => log.clear()).toThrow(AuditWriteError);
    expect(storage.failure).not.toBeNull();
    expect(log.status().healthy).toBe(false);
    expect(open().status().healthy).toBe(false);

    storage.failFailureRemoval = false;
    // The files went the first time: what is left to clear is the record.
    expect(log.clear()).toBe(0);
    expect(log.status().healthy).toBe(true);
    expect(storage.failure).toBeNull();
  });
});

/** The two records that the log keeps beside its files, each with how it is written, read and taken away. */
const RECORDS = [
  {
    which: 'of the ends',
    name: 'audit-anchor.json',
    write: (storage: AuditStorage, text = 'kept') => storage.writeAnchor(text),
    read: (storage: AuditStorage) => storage.readAnchor(),
    remove: (storage: AuditStorage) => storage.removeAnchor(),
  },
  {
    which: 'of what was found',
    name: 'audit-failed.json',
    write: (storage: AuditStorage, text = 'kept') => storage.writeFailure(text),
    read: (storage: AuditStorage) => storage.readFailure(),
    remove: (storage: AuditStorage) => storage.removeFailure(),
  },
];

describe('a log that a check has found failing, in the folder on disk', () => {
  const folders: string[] = [];
  afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  });
  const folder = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'beekeeper-audit-latch-'));
    folders.push(dir);
    return join(dir, 'audit');
  };

  it('keeps what was found in a file beside the record of the ends, and forgets it only when the log is cleared', () => {
    const dir = folder();
    const storage = createFolderAuditStorage(dir);
    expect(storage.readFailure()).toBeNull();
    const log = new AuditLog({ storage, now: () => 1000 });
    for (const note of ['one', 'two', 'three']) log.append({ type: 'system', note });
    const file = join(dir, FILE);
    const original = readFileSync(file, 'utf8');
    writeFileSync(file, original.replace('"two"', '"changed"'));
    expect(log.verify().ok).toBe(false);
    expect(readdirSync(dir).sort()).toEqual([FILE, 'audit-anchor.json', 'audit-failed.json']);
    // It is not one of the files that the log is checked in.
    expect(storage.list()).toEqual([FILE]);

    writeFileSync(file, original);
    const reopened = new AuditLog({ storage, now: () => 1001 });
    expect(reopened.status().healthy).toBe(false);

    reopened.clear();
    expect(readdirSync(dir).sort()).toEqual([FILE, 'audit-anchor.json']);
    expect(new AuditLog({ storage, now: () => 1002 }).status().healthy).toBe(true);
  });

  it('puts the record in its place whole and leaves no other file, and takes it away without a trace', () => {
    const dir = folder();
    const storage = createFolderAuditStorage(dir);
    storage.writeFailure('one');
    storage.writeFailure('two');
    expect(storage.readFailure()).toBe('two');
    expect(readdirSync(dir)).toEqual(['audit-failed.json']);
    storage.removeFailure();
    expect(readdirSync(dir)).toEqual([]);
    expect(storage.readFailure()).toBeNull();
    expect(() => storage.removeFailure()).not.toThrow();
  });

  it('stays failed, now and when it is opened again, when clearing cannot take away what stands beside its record: the record is the last thing that goes', () => {
    const dir = folder();
    const storage = createFolderAuditStorage(dir);
    const open = () => new AuditLog({ storage, now: () => 1000 });
    const log = open();
    log.append({ type: 'system', note: 'one' });
    const file = join(dir, FILE);
    const original = readFileSync(file, 'utf8');
    writeFileSync(file, original.replace('"one"', '"two"'));
    expect(log.verify().ok).toBe(false);
    writeFileSync(file, original);

    // The record is written beside its place first: a folder there is not taken away as a file is.
    const beside = join(dir, 'audit-failed.json.tmp');
    mkdirSync(beside);
    expect(() => log.clear()).toThrow(AuditWriteError);

    expect(log.status().healthy).toBe(false);
    const reopened = open();
    expect(reopened.status().healthy).toBe(false);
    expect(reopened.status().problem).toContain('An entry was changed after it was written');
    expect(readdirSync(dir).sort()).toEqual(['audit-failed.json', 'audit-failed.json.tmp']);

    rmSync(beside, { recursive: true });
    expect(reopened.clear()).toBe(0);
    expect(readdirSync(dir).sort()).toEqual([FILE, 'audit-anchor.json']);
    expect(open().status()).toMatchObject({ healthy: true, problem: null, entries: 1 });
  });

  it.each(RECORDS)(
    'takes away the record $which with what a cut-off write left beside it',
    ({ name, write, read, remove }) => {
      const dir = folder();
      const storage = createFolderAuditStorage(dir);
      write(storage);
      writeFileSync(join(dir, `${name}.tmp`), 'half of a record');
      remove(storage);
      expect(readdirSync(dir)).toEqual([]);
      expect(read(storage)).toBeNull();
    },
  );

  it.each(RECORDS)(
    'keeps the record $which when what stands beside it cannot be taken away, so that a removal that failed took nothing',
    ({ name, write, read, remove }) => {
      const dir = folder();
      const storage = createFolderAuditStorage(dir);
      write(storage);
      const beside = join(dir, `${name}.tmp`);
      mkdirSync(beside);

      expect(() => remove(storage)).toThrow();
      expect(read(storage)).toBe('kept');

      rmSync(beside, { recursive: true });
      remove(storage);
      expect(read(storage)).toBeNull();
      expect(readdirSync(dir)).toEqual([]);
    },
  );

  it.each(RECORDS)(
    'throws for the record $which when it is there and cannot be read, and gives null only when it is not there',
    ({ name, read }) => {
      const dir = folder();
      const storage = createFolderAuditStorage(dir);
      expect(read(storage)).toBeNull();

      // A folder where the file of the record would be: it is there, and a folder is not read as a file is.
      mkdirSync(join(dir, name), { recursive: true });
      expect(() => read(storage)).toThrow();
    },
  );

  it.each(RECORDS)(
    'gives the reason that the record $which could not be written, and not that of the clean-up after it, which is best effort',
    ({ name, write, read }) => {
      const dir = folder();
      const storage = createFolderAuditStorage(dir);
      write(storage);

      // A folder where the record is written beside its place: it cannot be written to, and neither taken away as a file is.
      mkdirSync(join(dir, `${name}.tmp`));
      let thrown: unknown;
      try {
        write(storage, 'new');
      } catch (error) {
        thrown = error;
      }

      expect(thrown).toHaveProperty('code', 'EISDIR');
      expect(thrown).toHaveProperty('syscall', 'open');
      expect(read(storage)).toBe('kept');
    },
  );

  it.each(RECORDS)(
    'leaves nothing beside the record $which when what was written cannot be put in its place',
    ({ name, write }) => {
      const dir = folder();
      const storage = createFolderAuditStorage(dir);
      // A folder in the place of the record: what was written beside it cannot be put there.
      mkdirSync(join(dir, name), { recursive: true });

      expect(() => write(storage)).toThrow();
      expect(readdirSync(dir)).toEqual([name]);
    },
  );
});
