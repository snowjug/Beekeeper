/**
 * Guardian's questions to the human, asked through the confirmation service the app already has:
 * the same card, the same Allow and Cancel buttons, the same IPC for the answer. What the card says
 * comes from Guardian's fixed sentences and the tool's own summary, never from raw model text.
 *
 * A step that writes lines of a file, or runs the command of a project, is asked about in a window of Windows instead (`native`): what it writes or runs can run with the user's rights, and the answer to
 * a card comes from a page.
 */
import type { ConfirmCard } from '@shared/cards';
import type { ConfirmRequest } from '../commands/types';
import type { ApprovalAnswer, ApprovalHandle, ApprovalPort, ApprovalPrompt } from './gate';

export interface ConfirmationLike {
  request(request: ConfirmRequest): ConfirmCard;
  cancel(confirmId: string): boolean;
}

export interface ConfirmationApprovalsDeps {
  confirmations: ConfirmationLike;
  /** Puts the card in front of the user (shows the assistant bar if it is hidden). */
  present: (card: ConfirmCard) => void;
  /** Asks in a window of Windows, for a step that has lines to show. */
  native: (prompt: ApprovalPrompt) => ApprovalHandle;
}

export function createConfirmationApprovals(deps: ConfirmationApprovalsDeps): ApprovalPort {
  return {
    ask(prompt) {
      if (prompt.preview !== undefined) return deps.native(prompt);
      let settle: (answer: ApprovalAnswer) => void = () => undefined;
      const answer = new Promise<ApprovalAnswer>((resolve) => {
        settle = resolve;
      });
      const card = deps.confirmations.request({
        action: 'agent-action',
        title: prompt.title,
        ...(prompt.detail === undefined ? {} : { detail: prompt.detail }),
        confirmLabel: prompt.confirmLabel,
        danger: prompt.danger,
        ...(prompt.countdownSeconds === undefined
          ? {}
          : { countdownSeconds: prompt.countdownSeconds }),
        run: () => {
          settle('approved');
          return Promise.resolve();
        },
        onCancel: (reason) => settle(reason === 'expired' ? 'expired' : 'declined'),
      });
      deps.present(card);
      return {
        answer,
        cancel: () => {
          deps.confirmations.cancel(card.confirmId);
        },
      };
    },
  };
}
