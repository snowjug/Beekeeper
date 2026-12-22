/**
 * What TO-18 writes to the audit log of Guardian: that what was copied was pasted into a program, how much of it and into which, in fixed words. The text is never in it, and in a private session there are no words
 * at all. A note that cannot be written is told to the engine, which then pastes nothing.
 */
import { failureForLog } from '@shared/failure';
import type { AuditRecord } from '@shared/guardian/audit';
import type { Logger } from '@shared/logger';
import { forTheName } from '../../../guardian/record';
import type { TransferNote } from './transfer';

export interface TransferAuditDeps {
  /** Writes a record to the log. It throws when it cannot. */
  append: (record: AuditRecord) => unknown;
  /** A private session is on: the words of the note are left out. */
  isPrivate: () => boolean;
  logger: Logger;
}

export function wordsOf(note: TransferNote): string {
  const app = forTheName(note.app);
  if (note.copy === true) {
    if (note.phase === 'begin') return `Copying what is selected in ${app}`;
    return note.ok === true
      ? `Copied ${String(note.chars)} characters selected in ${app}`
      : `Nothing was copied from ${app}`;
  }
  const amount = `${String(note.chars)} characters of what was copied`;
  if (note.phase === 'begin') return `Pasting ${amount} into ${app}`;
  return note.ok === true ? `Sent ${amount} to ${app}` : `Nothing was pasted into ${app}`;
}

/** The function that the engine is given as its `audit`. */
export function transferAudit(deps: TransferAuditDeps): (note: TransferNote) => boolean {
  return (note) => {
    const base = {
      type: note.phase === 'begin' ? ('system' as const) : ('result' as const),
      actor: 'user',
      kind: note.copy === true ? 'clipboard.read' : 'clipboard.paste',
      ...(note.phase === 'end'
        ? { outcome: note.ok === true ? ('ok' as const) : ('failed' as const) }
        : {}),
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
