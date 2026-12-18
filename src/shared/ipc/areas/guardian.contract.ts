/** IPC schemas and payload types of Guardian. */
import { z } from 'zod';
import { ACTION_KINDS } from '../../guardian/actions';
import { ActionTargetSchema, type Decision } from '../../guardian/policy';

const out = <T>() => z.custom<T>();

/** What an emergency stop did, as the windows see it. */
export interface GuardianStopResult {
  /** Things that were cancelled (confirmations, streamed answers, agent tasks). */
  cancelled: number;
  /** Milliseconds from the trigger until every cancel had been issued. */
  durationMs: number;
}

export const guardianInvokeSchemas = {
  'guardian:stop': { input: z.void(), output: out<GuardianStopResult>() },
  'guardian:preview': {
    input: z.object({ kind: z.enum(ACTION_KINDS), target: ActionTargetSchema.optional() }).strict(),
    output: out<Decision>(),
  },
};
