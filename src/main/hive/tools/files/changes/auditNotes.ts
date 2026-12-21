/**
 * What the engine that changes files writes to the audit log of Guardian: the kind of change, how many files and the name of the folder, in fixed words. The name of a file is never
 * in it, and in a private session there are no words at all (the log still says that a change was made, by whom, and how it ended). A note that cannot be written is told to the
 * engine, which then changes nothing.
 */
import { failureForLog } from '@shared/failure';
import type { AuditRecord } from '@shared/guardian/audit';
import type { Logger } from '@shared/logger';
import type { AuditNote } from './engine';

export interface FileChangesAuditDeps {
  /** Writes a record to the log. It throws when it cannot. */
  append: (record: AuditRecord) => unknown;
  /** A private session is on: the words of the change are left out. */
  isPrivate: () => boolean;
  logger: Logger;
}

const plural = (count: number): string => `${String(count)} ${count === 1 ? 'file' : 'files'}`;

/** The words of a note, from its numbers and the name of the folder. */
export function wordsOf(note: AuditNote): string {
  if (note.phase === 'begin') {
    return `${note.what === 'undo' ? 'Putting back' : 'Sorting'} up to ${plural(note.files)} in ${note.folder}`;
  }
  return `${note.what === 'undo' ? 'Put back' : 'Moved'} ${plural(note.files)} in ${note.folder}`;
}

/** The function that the engine is given as its `audit`. */
export function fileChangesAudit(deps: FileChangesAuditDeps): (note: AuditNote) => boolean {
  return (note) => {
    const base = {
      type: note.phase === 'begin' ? ('system' as const) : ('result' as const),
      actor: note.by === 'user' ? 'user' : 'queen',
      kind: 'file.move',
      ...(note.phase === 'end' ? { outcome: 'ok' as const } : {}),
    };
    try {
      deps.append(deps.isPrivate() ? base : { ...base, note: wordsOf(note) });
      return true;
    } catch (error) {
      deps.logger.error('The audit log could not be written', failureForLog(error));
      return false;
    }
  };
}
