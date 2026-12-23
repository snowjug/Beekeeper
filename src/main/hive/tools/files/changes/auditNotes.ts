/**
 * What the engine that changes files writes to the audit log of Guardian: the kind of change, how many files and the name of the folder, in fixed words. The name of a file is never
 * in it, and in a private session there are no words at all (the log still says that a change was made, by whom, and how it ended). A note that cannot be written is told to the
 * engine, which then changes nothing.
 */
import { failureForLog } from '@shared/failure';
import type { AuditRecord } from '@shared/guardian/audit';
import type { Logger } from '@shared/logger';
import { forTheName } from '../../../../guardian/record';
import type { AuditNote } from './engine';

export interface FileChangesAuditDeps {
  /** Writes a record to the log. It throws when it cannot. */
  append: (record: AuditRecord) => unknown;
  /** A private session is on: the words of the change are left out. */
  isPrivate: () => boolean;
  logger: Logger;
}

const plural = (count: number): string => `${String(count)} ${count === 1 ? 'file' : 'files'}`;

const BEGINNING: Readonly<Record<AuditNote['what'], string>> = {
  organize: 'Sorting',
  rename: 'Renaming',
  undo: 'Putting back',
  remove: 'Recycling',
};
const ENDING: Readonly<Record<AuditNote['what'], string>> = {
  organize: 'Moved',
  rename: 'Renamed',
  undo: 'Put back',
  remove: 'Recycled',
};

/**
 * The words of a note, from its numbers and the name of the folder. The name is the name of a folder of the user's PC, which is whatever they called it: it has been through `forTheName`, so
 * that one that is the shape of a word that names a secret and its value (`pin: 4937`) is a label and not a word of the log.
 */
export function wordsOf(note: AuditNote): string {
  const folder = forTheName(note.folder);
  return note.phase === 'begin'
    ? `${BEGINNING[note.what]} up to ${plural(note.files)} in ${folder}`
    : `${ENDING[note.what]} ${plural(note.files)} in ${folder}`;
}

/** The function that the engine is given as its `audit`. */
export function fileChangesAudit(deps: FileChangesAuditDeps): (note: AuditNote) => boolean {
  return (note) => {
    const base = {
      type: note.phase === 'begin' ? ('system' as const) : ('result' as const),
      actor: note.by === 'user' ? 'user' : 'queen',
      kind: note.what === 'remove' ? 'file.delete' : 'file.move',
      ...(note.phase === 'end' ? { outcome: 'ok' as const } : {}),
    };
    try {
      deps.append(
        deps.isPrivate() || note.private === true ? base : { ...base, note: wordsOf(note) },
      );
      return true;
    } catch (error) {
      deps.logger.error('The audit log could not be written', failureForLog(error));
      return false;
    }
  };
}
