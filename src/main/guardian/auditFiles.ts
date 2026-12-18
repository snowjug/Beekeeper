import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { join } from 'node:path';
import { isAuditFileName, type AuditStorage } from './audit';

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
    size: (name) => {
      try {
        return statSync(pathOf(name)).size;
      } catch {
        return 0;
      }
    },
    remove: (name) => rmSync(pathOf(name), { force: true }),
  };
}
