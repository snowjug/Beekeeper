/** What an emergency stop did, in the forms the audit log, the stop command and the windows need. */
import type { StopResult } from './stop';

/** Names of the operations the application registers with the stop. */
export const STOP_OPERATIONS = {
  confirmations: 'confirmations',
  streams: 'ai-streams',
  speech: 'speech',
  commands: 'commands',
  memory: 'memory',
  workflows: 'workflows',
  doctor: 'doctor',
  focus: 'focus',
  live: 'live',
  palette: 'palette',
} as const;

/** Things that were actually cancelled (a confirmation, an answer, a task), not merely asked to stop. */
export function cancelledTotal(result: StopResult): number {
  return Object.values(result.cancelled).reduce((sum, count) => sum + count, 0);
}

/** True when the stop reached something, which makes it worth a line in the audit log. */
export function stopMattered(result: StopResult): boolean {
  return cancelledTotal(result) > 0 || result.failed.length > 0;
}

/** What the "stop" command has always reported back. */
export function pendingCounts(result: StopResult): { confirmations: number; streams: number } {
  return {
    confirmations: result.cancelled[STOP_OPERATIONS.confirmations] ?? 0,
    streams: result.cancelled[STOP_OPERATIONS.streams] ?? 0,
  };
}

/** One line for the audit log: "cancelled confirmations 1, task:7f3a 1; could not cancel speech". */
export function describeStop(result: StopResult): string {
  const done = Object.entries(result.cancelled)
    .filter(([, count]) => count > 0)
    .map(([id, count]) => `${id} ${count}`);
  const sentences: string[] = [];
  if (done.length > 0) sentences.push(`cancelled ${done.join(', ')}`);
  if (result.failed.length > 0) {
    // One that cancelled some and could not cancel the rest is not told as one that cancelled nothing.
    const failed = result.failed.map((id) =>
      (result.cancelled[id] ?? 0) > 0 ? `all of ${id}` : id,
    );
    sentences.push(`could not cancel ${failed.join(', ')}`);
  }
  return sentences.length === 0 ? 'nothing was running' : sentences.join('; ');
}

/**
 * What the user is told when a stop could not wind down all of what it reached, or null when it could. A bar that Esc or "stop" has closed cannot show a card, so it is told in a notice of
 * Windows. A change of the memory that had begun is not stopped, and a file is never left half written: it is made whole, or not made (a write can still fail), and the notice is made when the
 * stop is, before that is known, so it says that the change was not stopped and where to see whether it was made, and not that it was. Anything else may be running still.
 */
export function incompleteStopNotice(result: StopResult): { title: string; body: string } | null {
  if (result.failed.length === 0) return null;
  const sentences: string[] = [];
  if (result.failed.includes(STOP_OPERATIONS.memory)) {
    sentences.push(
      'A change to your memory had already begun and could not be stopped. Settings > Memory shows whether it was made.',
    );
  }
  if (result.failed.some((id) => id !== STOP_OPERATIONS.memory)) {
    sentences.push(
      'Something may still be running. Stop it again, and if it stays, restart Beekeeper.',
    );
  }
  return { title: 'Not everything could be stopped', body: sentences.join(' ') };
}
