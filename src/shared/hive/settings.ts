/** The settings of the Queen, which sit in the AI section: each has a default, so older files still load. */
import { z } from 'zod';

/** The fewest and most steps (tool calls) one task may take, and what it takes when the user does not say. */
export const AGENT_STEPS = { min: 4, max: 40, fallback: 24 } as const;
/** The fewest and most minutes of work one task may take; a pause and waiting for an answer do not count. */
export const AGENT_MINUTES = { min: 1, max: 30, fallback: 10 } as const;

export const aiAgentShape = {
  /** The Queen plans requests that no command matches and carries them out step by step. Off until the user says so. */
  agentEnabled: z.boolean().default(false),
  /**
   * A task may look at the screen and work it (click, type, scroll), with the screen engine that has to be
   * downloaded first. Off until the user says so; every look and every step still goes through Guardian.
   */
  driveEnabled: z.boolean().default(false),
  agentMaxSteps: z
    .number()
    .int()
    .min(AGENT_STEPS.min)
    .max(AGENT_STEPS.max)
    .default(AGENT_STEPS.fallback),
  agentMaxMinutes: z
    .number()
    .int()
    .min(AGENT_MINUTES.min)
    .max(AGENT_MINUTES.max)
    .default(AGENT_MINUTES.fallback),
};
