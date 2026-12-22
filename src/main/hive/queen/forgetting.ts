/**
 * What a model was told and must forget: what a step found that is not kept for long (`StepOutcome.forget`, what the PC doctor found). Before every request the conversation is cleared of what
 * is due: what the step told, and what the model said or asked after it, which may repeat it. The words of the user, the calls and that the steps were done stay, so that nothing is done twice.
 */
import type { ChatMessage } from '../../ai/chat';
import type { StepStatus } from '../tools/executor';
import type { Forget } from '../tools/types';

export const FORGOTTEN_RESULT =
  '(What this step found is forgotten now and is not given again. If it is still needed, do the step again.)';
export const FORGOTTEN_SAID = '(removed: it may repeat what has been forgotten)';

/** What stands in the conversation in the place of a step that is forgotten: how the step ended stays, so that a "no" is still a "no", and nothing that it said does. */
export function forgottenWords(status: StepStatus): string {
  switch (status) {
    case 'done':
      return FORGOTTEN_RESULT;
    case 'declined':
      return 'The user said no to this step. Do not try it again. (What it was about is forgotten now.)';
    case 'denied':
      return 'This step was not allowed. (What it was about is forgotten now.)';
    case 'refused':
    case 'stopped':
    case 'failed':
      return 'This step did not work or was not done. (What it was about is forgotten now.)';
  }
}

/** What is due when any of these is, or nothing when there is nothing to forget. */
export function anyForget(...forgets: ReadonlyArray<Forget | undefined>): Forget | undefined {
  const some = forgets.filter((forget): forget is Forget => forget !== undefined);
  return some.length === 0 ? undefined : () => some.some((due) => due());
}

export class Forgettable {
  private readonly items: Array<{ at: number; due: Forget; instead: string; gone: boolean }> = [];

  /** The message at `at` (a tool's answer, or the words that hand a part to a bee) is to be replaced by `instead` when `due` says so. */
  add(at: number, due: Forget, instead: string = FORGOTTEN_RESULT): void {
    this.items.push({ at, due, instead, gone: false });
  }

  /** What a report made from this conversation carries on: due when anything that the conversation held is. */
  carried(): Forget | undefined {
    return anyForget(...this.items.map((item) => item.due));
  }

  /** Takes out of the conversation what is due, and what the model said after it until now. */
  apply(messages: ChatMessage[]): void {
    let first = Number.POSITIVE_INFINITY;
    for (const item of this.items) {
      const message = messages[item.at];
      if (item.gone || message === undefined || !item.due()) continue;
      item.gone = true;
      if (message.role === 'tool' || message.role === 'user') {
        messages[item.at] = { ...message, content: item.instead };
      }
      first = Math.min(first, item.at);
    }
    for (let at = first + 1; at < messages.length; at += 1) {
      const message = messages[at];
      if (message?.role !== 'assistant') continue;
      messages[at] = {
        role: 'assistant',
        content: message.content === '' ? '' : FORGOTTEN_SAID,
        ...(message.toolCalls === undefined
          ? {}
          : { toolCalls: message.toolCalls.map((call) => ({ ...call, arguments: '{}' })) }),
      };
    }
  }
}
