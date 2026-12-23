/**
 * Puts Guardian's question in front of the user. The assistant bar is shown if it is hidden (it does not
 * start listening) and pinned, so a click elsewhere does not close it, and then the card is sent to it.
 */
import type { ConfirmCard } from '@shared/cards';
import type { AssistantShowEvent } from '@shared/ipc/types';

export interface ApprovalPresenterDeps {
  assistant: {
    isVisible(): boolean;
    show(event: AssistantShowEvent): void;
    setPinned(pinned: boolean): void;
  };
  /** Delivers the card to the bar. */
  send: (card: ConfirmCard) => void;
}

export function createApprovalPresenter(deps: ApprovalPresenterDeps): (card: ConfirmCard) => void {
  return (card) => {
    // Showing the bar starts it afresh, so it comes before the card; it also unpins, so pinning is last.
    if (!deps.assistant.isVisible()) deps.assistant.show({ listen: false, source: 'api' });
    deps.assistant.setPinned(true);
    deps.send(card);
  };
}

/**
 * A question nobody can see is a refusal. The bar starts afresh when it comes back, so a card that was
 * on it would be gone, but the question would still be open: when the bar goes away, what an agent
 * still asked is declined, at once, and the gate records it.
 */
export function declineWhenBarHides(deps: {
  assistant: { onVisibility(listener: (visible: boolean) => void): () => void };
  confirmations: { cancelAction(action: 'agent-action'): number };
}): () => void {
  return deps.assistant.onVisibility((visible) => {
    if (!visible) deps.confirmations.cancelAction('agent-action');
  });
}
