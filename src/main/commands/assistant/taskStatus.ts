import type { CardIcon, CardTone, CommandResult } from '@shared/cards';
import type { TaskStatus } from '@shared/hive/task';
import { statusCard } from '../lib/status';
import { defineCommand } from '../types';

type NoSlots = Record<string, never>;

/**
 * What the user may say to ask how a task is going. Only these, whole, with a "now" after them (a "please" and a "right now"
 * are taken off before a command sees what was said): a command that answers at once takes a question away from a model,
 * so a phrase that only contains one of them ("status of my order", "what are you doing tomorrow") is not for this command.
 */
const ASKS = [
  'what are you doing',
  'what are you up to',
  'how is it going',
  "how's it going",
  'status',
  'what is the status',
  "what's the status",
  'are you done',
  'are you finished',
  'is it done',
  'how far along are you',
  'progress',
] as const;

const ASK = new RegExp(`^(?:${ASKS.join('|')})(?: now)?$`);

interface Words {
  /** Said and shown, in fixed words: it is made from where the task stands and from nothing that a model wrote. */
  sentence: string;
  tone: CardTone;
  icon: CardIcon;
}

const USING_THE_SCREEN = ' I am using your screen.';

/** The fixed words for where a task stands (null: there is none, and none has ended). */
export function wordsOf(status: TaskStatus | null): Words {
  if (status === null) return { sentence: 'Nothing is running.', tone: 'neutral', icon: 'info' };
  const screen = status.usingScreen ? USING_THE_SCREEN : '';
  switch (status.state) {
    case 'working':
      return {
        sentence: `${status.steps === 0 ? 'I am working on it.' : `I am working on it, step ${status.steps}.`}${screen}`,
        tone: 'neutral',
        icon: 'sparkle',
      };
    case 'waiting-for-answer':
      return {
        sentence: `I am waiting for your answer. The question is on the screen.${screen}`,
        tone: 'warning',
        icon: 'help',
      };
    case 'waiting-for-approval':
      return {
        sentence: `I am waiting for your permission. The question is on the screen.${screen}`,
        tone: 'warning',
        icon: 'lock',
      };
    case 'paused':
      return {
        sentence: 'I am paused. Press Resume on the card to let me go on.',
        tone: 'warning',
        icon: 'info',
      };
    case 'held-for-takeover':
      return {
        sentence: 'I am paused because you took over. Press Resume on the card.',
        tone: 'warning',
        icon: 'warning',
      };
    case 'succeeded':
      return { sentence: 'The last task finished.', tone: 'success', icon: 'check' };
    case 'failed':
      return { sentence: 'The last task failed.', tone: 'error', icon: 'error' };
    case 'cancelled':
      return { sentence: 'The last task was stopped.', tone: 'neutral', icon: 'stop' };
  }
}

/**
 * "What are you doing?": says where the task that Beekeeper is carrying out stands, at once, whatever else is going on.
 * It only tells. It changes nothing (a task is paused, resumed, changed or cancelled in the bar, and a question is
 * answered there), asks no model, asks nothing of Guardian and keeps nothing, and what it says holds no word of what the
 * task is about or of what a model said.
 */
export const taskStatusCommand = defineCommand<NoSlots>({
  id: 'task-status',
  number: 42,
  group: 'assistant',
  title: 'Task status',
  icon: 'info',
  examples: ['What are you doing?', 'How is it going?', 'Are you done?'],

  match(input) {
    return ASK.test(input.text) ? { slots: {}, score: 0.95 } : null;
  },

  run(_slots, ctx): CommandResult {
    const words = wordsOf(ctx.services.tasks.current());
    return {
      cards: [statusCard(ctx, { tone: words.tone, icon: words.icon, title: words.sentence })],
      speech: words.sentence,
    };
  },
});
