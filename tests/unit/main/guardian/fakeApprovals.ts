import type {
  ApprovalAnswer,
  ApprovalHandle,
  ApprovalPort,
  ApprovalPrompt,
} from '@main/guardian/gate';

export interface AskedPrompt {
  prompt: ApprovalPrompt;
  /** Answers the question as the user would. */
  answer(answer: ApprovalAnswer): void;
  cancelled: boolean;
}

/** A user that can be told what to answer, or left waiting. */
export class FakeApprovals implements ApprovalPort {
  readonly asked: AskedPrompt[] = [];
  /** Answer given as soon as a question is asked. */
  autoAnswer: ApprovalAnswer | null = null;
  /** Called as soon as a question is asked, before the answer is read. */
  onAsk: ((asked: AskedPrompt) => void) | null = null;

  ask(prompt: ApprovalPrompt): ApprovalHandle {
    let resolve: (answer: ApprovalAnswer) => void = () => undefined;
    const answer = new Promise<ApprovalAnswer>((done) => {
      resolve = done;
    });
    const asked: AskedPrompt = { prompt, answer: (value) => resolve(value), cancelled: false };
    this.asked.push(asked);
    if (this.autoAnswer !== null) asked.answer(this.autoAnswer);
    this.onAsk?.(asked);
    return {
      answer,
      cancel: () => {
        asked.cancelled = true;
      },
    };
  }
}
