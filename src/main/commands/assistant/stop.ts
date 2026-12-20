import type { CommandResult } from '@shared/cards';
import { isStopText } from '@shared/assistant/stopWords';
import { defineCommand } from '../types';

type NoSlots = Record<string, never>;

export const stopCommand = defineCommand<NoSlots>({
  id: 'stop',
  number: 28,
  group: 'assistant',
  title: 'Stop',
  icon: 'stop',
  examples: ['Stop', 'Never mind', 'Cancel', 'Be quiet'],
  // A bare "close" must beat the close-app matcher.
  priority: 10,

  match(input) {
    return isStopText(input.text) ? { slots: {}, score: 0.98 } : null;
  },

  run(_slots, ctx): CommandResult {
    ctx.services.ui.stopSpeaking();
    ctx.services.ui.cancelPending();
    return { cards: [], closeNow: true };
  },
});
