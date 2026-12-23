/**
 * What a summary writes to the audit log of Guardian: that the words of a document went to a model, how many, to which model and whether on this PC, in fixed words. The name of the file and
 * what it says are never in it, and in a private session there are no words at all. A note that cannot be written is told to the engine, which then sends nothing.
 */
import { failureForLog } from '@shared/failure';
import type { AuditRecord } from '@shared/guardian/audit';
import type { Logger } from '@shared/logger';
import { forTheName } from '../../../../guardian/record';
import type { SummaryNote } from './engine';

export interface SummaryAuditDeps {
  /** Writes a record to the log. It throws when it cannot. */
  append: (record: AuditRecord) => unknown;
  /** A private session is on: the words of the note are left out. */
  isPrivate: () => boolean;
  logger: Logger;
}

export function wordsOf(note: SummaryNote): string {
  const model = `${forTheName(note.model)} ${note.local ? 'on this PC' : 'in the cloud'}`;
  const amount = `${String(note.chars)} characters of a document`;
  if (note.phase === 'begin') return `Giving ${amount} to ${model} for a summary`;
  return note.ok === true ? `Summarized ${amount} with ${model}` : `No summary came from ${model}`;
}

/** The function that the engine is given as its `audit`. */
export function summaryAudit(deps: SummaryAuditDeps): (note: SummaryNote) => boolean {
  return (note) => {
    const base = {
      type: note.phase === 'begin' ? ('system' as const) : ('result' as const),
      actor: 'user',
      kind: 'file.read',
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
