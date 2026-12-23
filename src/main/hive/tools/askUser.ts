/**
 * The one tool the planner answers itself: a question to the user. A model that needs an address or a choice must
 * ask for it instead of guessing, and the answer is the user's own words, so it is not data from outside.
 */
import { z } from 'zod';
import type { ToolCall } from '../../ai/chat';
import type { StepOutcome } from './executor';
import type { UserQuestions } from './ports';
import { defineTool, describeArgsProblem } from './types';

export const ASK_USER = 'ask_user';

const MAX_ANSWER_CHARS = 500;

const args = z
  .object({
    question: z
      .string()
      .trim()
      .min(1)
      .max(300)
      .refine((text) => [...text].every((character) => character.charCodeAt(0) >= 0x20), {
        message: 'Use one line of plain text.',
      }),
  })
  .strict();

export const askUserTool = defineTool({
  name: ASK_USER,
  description:
    'Ask the user one short question and wait for their typed answer. Use it when you need something only they know, such as an e-mail address or a choice. Do not use it for what a tool can find out.',
  args,
  plan: () => ({ ok: false, message: 'The planner asks this itself.' }),
});

/** The planner's handler for `ask_user`: put the question to the user and hand the answer back as a step. */
export function createAskUser(
  questions: UserQuestions,
): (call: ToolCall, signal: AbortSignal) => Promise<StepOutcome> {
  return async (call, signal) => {
    let raw: unknown;
    try {
      raw = JSON.parse(call.arguments.trim() === '' ? '{}' : call.arguments);
    } catch {
      return refused('The arguments were not valid JSON.');
    }
    const parsed = args.safeParse(raw);
    if (!parsed.success) return refused(describeArgsProblem(parsed.error));

    const { question } = parsed.data;
    const answer = await questions.ask(question, signal);
    if (signal.aborted) {
      return {
        tool: ASK_USER,
        status: 'stopped',
        summary: 'Question: stopped',
        observation: 'The user stopped the task.',
        cards: [],
      };
    }
    if (answer === null || answer.trim() === '') {
      return {
        tool: ASK_USER,
        status: 'declined',
        summary: `Asked: ${question}`,
        observation: 'The user did not answer, so do not guess it. Say what you could not do.',
        cards: [],
      };
    }
    const text = answer.replace(/\s+/g, ' ').trim().slice(0, MAX_ANSWER_CHARS);
    return {
      tool: ASK_USER,
      status: 'done',
      summary: `Asked: ${question}`,
      observation: `The user answered: "${text}"`,
      cards: [],
      // What the user said is theirs: it does not expire with what a tool found.
      accounted: true,
    };
  };
}

function refused(message: string): StepOutcome {
  return {
    tool: ASK_USER,
    status: 'refused',
    summary: 'Question: bad arguments',
    observation: message,
    cards: [],
  };
}
