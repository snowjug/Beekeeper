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
 * old Allow button must not stay on screen; the other kinds are only cancelled by their own buttons.
 */
export function replacementForSettled(
  event: ConfirmationSettledEvent,
  status: StatusCardFactory,
): Card | null {
  const agent = event.action === 'agent-action';
  switch (event.status) {
    case 'executed':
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
    case 'cancelled':
      return agent ? status('neutral', 'stop', 'Cancelled') : null;
  }
}
