import type { CommandResult } from '@shared/cards';
import { isDismissalText, isStopText } from '@shared/assistant/stopWords';
import { defineCommand } from '../types';

/** `dismissal`: the words only close the bar or quiet it ("close", "never mind", "be quiet"), and are not said to what works in the background for the person's own purpose (focus mode keeping windows out of the way). */
type Slots = { dismissal?: true };

export const stopCommand = defineCommand<Slots>({
  id: 'stop',
  number: 28,
  group: 'assistant',
  title: 'Stop',
  icon: 'stop',
  examples: ['Stop', 'Never mind', 'Cancel', 'Be quiet'],
  // A bare "close" must beat the close-app matcher.
  priority: 10,

  match(input) {
    if (!isStopText(input.text)) return null;
    return { slots: isDismissalText(input.text) ? { dismissal: true } : {}, score: 0.98 };
  },

  run(slots, ctx): CommandResult {
    ctx.services.ui.stopSpeaking();
    // Everything that is under way is stopped either way; the words only say what they were said to.
    if (slots.dismissal === true) ctx.services.ui.cancelPending({ dismissal: true });
    else ctx.services.ui.cancelPending();
    return { cards: [], closeNow: true };
  },
});
