/**
 * Which kind of model the Queen asks first for a task (AI-05): the careful ones, the quick ones, or, automatically, the quick ones for a short request with one thing to do, with the careful
 * ones taken up again when the task goes badly (the planner does that: `PlanInput.escalates`). It decides nothing about what a step may do: Guardian is the same in every mode, and the
 * choice is only among the models that the user set up, under the same settings as every request.
 */
import { inSeveralSteps } from '@shared/hive/intent';
import type { AgentMode } from '@shared/hive/settings';
import type { RunOptions } from '../../ai/chatRunner';
import { PLAN_OPTIONS } from './planner';

/** The longest request that counts as short. */
export const SHORT_REQUEST_CHARS = 160;

/** A second sentence after a full stop, a question mark or an exclamation mark. */
const SECOND_SENTENCE = /[.!?]\s+\S/;

/** A request for one thing, said briefly: one line, one sentence, no "then" and no second thing to do. A task that is not this one is planned with the careful models from its first step. */
export function isSimpleRequest(text: string): boolean {
  const request = text.trim();
  return (
    request !== '' &&
    request.length <= SHORT_REQUEST_CHARS &&
    !request.includes('\n') &&
    !SECOND_SENTENCE.test(request) &&
    !inSeveralSteps(request)
  );
}

/** What a task is planned with, and whether the planner may turn to the careful models once the task goes badly. */
export interface Thinking {
  options: RunOptions;
  escalates: boolean;
}

export function thinkingFor(mode: AgentMode, request: string): Thinking {
  const quick: RunOptions = { ...PLAN_OPTIONS, mode: 'fast' };
  switch (mode) {
    case 'fast':
      return { options: quick, escalates: false };
    case 'auto':
      return isSimpleRequest(request)
        ? { options: quick, escalates: true }
        : { options: PLAN_OPTIONS, escalates: false };
    case 'deliberate':
      return { options: PLAN_OPTIONS, escalates: false };
  }
}
