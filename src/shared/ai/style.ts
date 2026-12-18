/**
 * How the answers of a language model sound: one of a few personalities, and the user's own standing
 * instructions. Plain data, shared by the settings page and the prompt builder in the main process. The
 * words that go to a model live in the main process; here are only the names and what each one means.
 */
import { z } from 'zod';

export const PERSONALITIES = ['balanced', 'brief', 'friendly', 'formal', 'teacher'] as const;
export type Personality = (typeof PERSONALITIES)[number];

export const DEFAULT_PERSONALITY: Personality = 'balanced';

export interface PersonalityInfo {
  label: string;
  /** What it does to an answer, in a sentence for the settings page. */
  description: string;
}

export const PERSONALITY_INFO: Readonly<Record<Personality, PersonalityInfo>> = {
  balanced: {
    label: 'Balanced',
    description:
      'Short, direct answers in plain words. This is how Beekeeper answers without a choice.',
  },
  brief: {
    label: 'Brief',
    description: 'One or two sentences, unless you ask for more.',
  },
  friendly: {
    label: 'Friendly',
    description: 'Warm and conversational, like a helpful friend, and still short.',
  },
  formal: {
    label: 'Formal',
    description: 'A polite, professional tone in complete sentences, without slang or emoji.',
  },
  teacher: {
    label: 'Teacher',
    description:
      'Explains step by step in plain language, with an example when it helps. Answers run a little longer.',
  },
};

/** The most characters of standing instructions: they travel with every question, so they stay short. */
export const MAX_INSTRUCTIONS = 1500;

/** The settings fields this adds to the AI section; each has a default, so older files still load. */
export const aiStyleShape = {
  personality: z.enum(PERSONALITIES).default(DEFAULT_PERSONALITY),
  /** What the user wants Beekeeper to always know or do. Sent with every question to the model that answers. */
  instructions: z.string().trim().max(MAX_INSTRUCTIONS).default(''),
};
