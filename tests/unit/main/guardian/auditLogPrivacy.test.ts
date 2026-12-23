import { describe, expect, it } from 'vitest';
import { AuditLog, AuditWriteError } from '@main/guardian/audit';
import { createFakeLogger, loggedText, type FakeLogger } from '../commands/helpers';
import { MemoryAuditStorage } from './support';

const FILE = 'audit-000001.jsonl';
const HALF = '{"v":1,"seq":9,"ts":"2026-12-18T09:3';

/** A disk whose failures say where it is, as the system writes it: a path with the name of a person in it. */
class SecretDisk extends MemoryAuditStorage {
  failing = new Set<string>();

  private check(what: string): void {
    if (!this.failing.has(what)) return;
    throw new Error(
      `EPERM: operation not permitted, ${what} 'C:\\Users\\Priya\\AppData\\Roaming\\Beekeeper\\audit\\divorce'`,
    );
  }

  override readAnchor(): string | null {
    this.check('readAnchor');
    return super.readAnchor();
  }

  override writeAnchor(text: string): void {
    this.check('writeAnchor');
    super.writeAnchor(text);
  }

  override readFailure(): string | null {
    this.check('readFailure');
    return super.readFailure();
  }

  override writeFailure(text: string): void {
    this.check('writeFailure');
    super.writeFailure(text);
  }

  override remove(name: string): void {
    this.check('remove');
    super.remove(name);
  }

  override truncate(name: string, bytes: number): void {
    this.check('truncate');
    super.truncate(name, bytes);
  }
}

function open(
  disk: SecretDisk,
  logger: FakeLogger,
  limits: { maxFileBytes?: number; maxFiles?: number } = {},
): AuditLog {
  return new AuditLog({ storage: disk, now: () => 1000, logger, ...limits });
}

/** [what fails, what the log says of it, how it comes about] */
const SCENARIOS: Array<[string, string, (disk: SecretDisk, logger: FakeLogger) => void]> = [
  [
    'the record of the ends cannot be read',
    'The record of the ends of the Guardian audit log could not be read',
    (disk, logger) => {
      disk.failing.add('readAnchor');
      open(disk, logger);
    },
  ],
  [
    'what was found failing cannot be read',
    'What the Guardian audit log found failing could not be read',
    (disk, logger) => {
      disk.failing.add('readFailure');
      open(disk, logger);
    },
  ],
  [
    'the record of the ends cannot be written for an entry',
    'so the entry that it was to name is taken back',
    (disk, logger) => {
      const log = open(disk, logger);
      disk.failing.add('writeAnchor');
      expect(() => log.append({ type: 'system', note: 'one' })).toThrow(AuditWriteError);
    },
  ],
  [
    'what was found failing cannot be written down',
    'could not be written down',
    (disk, logger) => {
      const log = open(disk, logger);
      for (const note of ['one', 'two']) log.append({ type: 'system', note });
      disk.files.set(FILE, disk.read(FILE).replace('"two"', '"changed"'));
      disk.failing.add('writeFailure');
      expect(log.verify().ok).toBe(false);
    },
  ],
  [
    'an old file cannot be removed',
    'Old Guardian audit files could not be removed',
    (disk, logger) => {
      const log = open(disk, logger, { maxFileBytes: 1, maxFiles: 1 });
      disk.failing.add('remove');
      for (const note of ['one', 'two']) log.append({ type: 'system', note });
    },
  ],
  [
    'the end of a file cannot be put right',
    'The end of a Guardian audit file could not be put right',
    (disk, logger) => {
      open(disk, logger).append({ type: 'system', note: 'one' });
      disk.files.set(FILE, `${disk.read(FILE)}${HALF}`);
      disk.failing.add('truncate');
      open(disk, logger);
    },
  ],
];

describe('what the audit log writes to the log', () => {
  // The words of a failure of the disk are a path: with a name, a folder that a person made. The log stays on the disk, so
  // only what kind of failure it was is written.
  it.each(SCENARIOS)('says so, and no word of the failure, when %s', (_what, said, arrange) => {
    const disk = new SecretDisk();
    const logger = createFakeLogger();
    arrange(disk, logger);
    const written = loggedText(logger);
    expect(written).toContain(said);
    for (const word of ['Priya', 'divorce', 'AppData', 'EPERM']) {
      expect(written).not.toContain(word);
    }
  });
});
