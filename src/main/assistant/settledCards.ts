/** What takes the place of a confirmation card in the bar once the question is settled. */
import type { Card, StatusCard } from '@shared/cards';
import type { ConfirmationSettledEvent } from '../services/confirmation';

export type StatusCardFactory = (
  tone: StatusCard['tone'],
  icon: StatusCard['icon'],
  title: string,
  detail?: string,
) => StatusCard;

/**
 * The card for a settled confirmation, or null when the bar needs none. A step an agent asked about
 * is only allowed at this point, not done, so it never says "Done". A cancelled question of an agent
 * gets a card too, because it can be cancelled from outside the bar (the stop, another window) and the
 * old Allow button must not stay on screen; the other kinds are cancelled by their own buttons, or by read-only mode
 * beginning, which says so (a message).
 */
export function replacementForSettled(
  event: ConfirmationSettledEvent,
  status: StatusCardFactory,
): Card | null {
  const agent = event.action === 'agent-action';
  switch (event.status) {
    case 'executed':
      // An action that says what it did (the files that were moved) is what the card becomes; any other is only "Done".
      if (event.card !== undefined) return event.card;
      return agent ? status('neutral', 'check', 'Allowed') : status('success', 'check', 'Done');
    case 'expired':
      return status(
        'warning',
        'info',
        'That request expired',
        agent ? 'Nothing was done.' : 'Ask me again if you still want it.',
      );
    case 'failed':
      return status('error', 'error', 'That did not work', event.message);
    case 'stopped':
      // The stop (Esc, the Stop buttons) ended it while it ran: it did not fail, and read-only mode is not why.
      return status('neutral', 'stop', 'Stopped', event.message);
    case 'cancelled':
      if (agent) return status('neutral', 'stop', 'Cancelled');
      // A change that was cancelled for a reason (read-only mode began) says why: its Confirm button must not stay.
      return event.message === undefined
        ? null
        : status('warning', 'lock', 'Cancelled', event.message);
  }
}
