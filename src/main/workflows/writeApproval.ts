/**
 * A question of Guardian about lines that a step writes (AG-07b), asked in the one native window of the app. No page can press it, and a stop closes it. A window that cannot be opened because
 * another is open is an answer that did not come, not a no.
 */
import type { ApprovalAnswer, ApprovalHandle, ApprovalPrompt } from '../guardian/gate';
import { writeConfirmation, type ConfirmPage } from './confirmation';
import type { Confirmed } from './confirmer';

export interface WriteApprovalDeps {
  /** The native window over the assistant bar. */
  confirm: (pages: readonly ConfirmPage[]) => Promise<Confirmed>;
  /** Closes the window that is open. */
  abort: () => void;
  /** Shows the bar, so that the window has one to lie over. */
  present: () => void;
}

export function createWriteApproval(
  deps: WriteApprovalDeps,
): (prompt: ApprovalPrompt) => ApprovalHandle {
  return (prompt) => {
    let open = false;
    const asked = async (): Promise<ApprovalAnswer> => {
      const pages = writeConfirmation(
        prompt.title,
        prompt.detail ?? '',
        prompt.preview ?? [],
        prompt.confirmLabel,
        prompt.file,
      );
      if (!pages.ok) return 'expired';
      deps.present();
      open = true;
      try {
        const answer = await deps.confirm(pages.pages);
        return answer === 'yes' ? 'approved' : answer === 'no' ? 'declined' : 'expired';
      } finally {
        open = false;
      }
    };
    const answer = asked();
    return {
      answer,
      cancel: () => {
        if (open) deps.abort();
      },
    };
  };
}
