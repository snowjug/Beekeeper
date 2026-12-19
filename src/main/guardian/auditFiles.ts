import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { isAuditFileName, type AuditStorage } from './audit';

/** What the log remembers of its ends: a file of its own in the folder, which is not one of the files that it checks. */
const ANCHOR = 'audit-anchor.json';

const isMissing = (error: unknown): boolean =>
  error instanceof Error && (error as NodeJS.ErrnoException).code === 'ENOENT';

/** The audit log on disk: one folder of audit-000001.jsonl files. Only names of that shape are touched. */
export function createFolderAuditStorage(dir: string): AuditStorage {
  const pathOf = (name: string): string => {
    if (!isAuditFileName(name)) throw new Error('Not an audit file name');
    return join(dir, name);
  };
  return {
    list: () => (existsSync(dir) ? readdirSync(dir).filter(isAuditFileName).sort() : []),
    read: (name) => readFileSync(pathOf(name), 'utf8'),
    append: (name, text) => {
      mkdirSync(dir, { recursive: true });
      appendFileSync(pathOf(name), text, 'utf8');
    },
    truncate: (name, bytes) => {
      const path = pathOf(name);
      try {
        // Only ever shorter: a file that is not longer than that is as it should be, and is not made longer with zeros.
        if (statSync(path).size > bytes) truncateSync(path, bytes);
      } catch (error) {
        if (!isMissing(error)) throw error;
      }
    },
    size: (name) => {
      const path = pathOf(name);
      try {
        return statSync(path).size;
      } catch (error) {
        // A file that cannot be looked at is not "empty": what is done with the size (a file is put back to what it
        // was) must not be done with a guess.
        if (isMissing(error)) return 0;
        throw error;
      }
    },
    remove: (name) => rmSync(pathOf(name), { force: true }),
    readAnchor: () => {
      try {
        return readFileSync(join(dir, ANCHOR), 'utf8');
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
    },
    writeAnchor: (text) => {
      mkdirSync(dir, { recursive: true });
      // Written beside it and put in its place, so that what is read afterwards is the old record or the new, whole.
      const beside = join(dir, `${ANCHOR}.tmp`);
      try {
        writeFileSync(beside, text, 'utf8');
        renameSync(beside, join(dir, ANCHOR));
      } catch (error) {
        rmSync(beside, { force: true });
        throw error;
      }
    },
    removeAnchor: () => {
      rmSync(join(dir, ANCHOR), { force: true });
      rmSync(join(dir, `${ANCHOR}.tmp`), { force: true });
    },
  };
}
