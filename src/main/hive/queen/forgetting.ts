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
/** The name that a call of a tool that does not exist is given when it is cleared. */
export const FORGOTTEN_CALL = 'removed_call';
/** The start of the id that a call is given when it is cleared. */
export const REMOVED_ID = 'removed_id_';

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

/** Each predicate that was made of others, with the ones that it is made of. */
const SOURCES = new WeakMap<Forget, ReadonlySet<Forget>>();

/**
 * What is due when any of these is, or nothing when there is nothing to forget. What is made of others asks each of the predicates under them once, however often they were put
 * together: a conversation puts them together at every step, and asking them as they were nested would take twice as long with each step.
 */
export function anyForget(...forgets: ReadonlyArray<Forget | undefined>): Forget | undefined {
  const sources = new Set<Forget>();
  for (const forget of forgets) {
    if (forget === undefined) continue;
    for (const source of SOURCES.get(forget) ?? [forget]) sources.add(source);
  }
  const [first] = sources;
  if (sources.size <= 1) return first;
  const due = (): boolean => [...sources].some((source) => source());
  SOURCES.set(due, sources);
  return due;
}

export class Forgettable {
  private readonly items: Array<{ at: number; due: Forget; instead: string; gone: boolean }> = [];

  /** The message at `at` (a tool's answer, or the words that hand a part to a bee) is to be replaced by `instead` when `due` says so. */
  add(at: number, due: Forget, instead: string = FORGOTTEN_RESULT): void {
    this.items.push({ at, due, instead, gone: false });
  }

  /** What a report or a note made from this conversation carries on: due when anything that the conversation still holds is (what was taken out is in nothing that is made after it). */
  carried(): Forget | undefined {
    return anyForget(...this.items.filter((item) => !item.gone).map((item) => item.due));
  }

  /**
   * Takes out of the conversation what is due, and what the model said after it until now. A call that the model made of a tool that does not exist (`isTool` says no) loses its name as
   * well, and every call after it loses its id, which is the model's to choose: either may be a word of what is forgotten.
   */
  apply(messages: ChatMessage[], isTool: (name: string) => boolean = () => true): void {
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
    // The calls that were given an id of ours, by the id that they had: their answers are given the same.
    const renamed = new Map<string, string>();
    for (let at = first + 1; at < messages.length; at += 1) {
      const message = messages[at];
      if (message?.role === 'tool') {
        const id = renamed.get(message.toolCallId);
        if (id !== undefined) messages[at] = { ...message, toolCallId: id };
        continue;
      }
      if (message?.role !== 'assistant') continue;
      messages[at] = {
        role: 'assistant',
        content: message.content === '' ? '' : FORGOTTEN_SAID,
        ...(message.toolCalls === undefined
          ? {}
          : {
              toolCalls: message.toolCalls.map((call, index) => {
                const id = `${REMOVED_ID}${at.toString()}_${index.toString()}`;
                renamed.set(call.id, id);
                return {
                  ...call,
                  id,
                  name: isTool(call.name) ? call.name : FORGOTTEN_CALL,
                  arguments: '{}',
                };
              }),
            }),
      };
    }
  }
}
