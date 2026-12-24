import type { ControlRefusal } from '../../hive/tools/windows/service';
import { statusCard } from '../apps-web/cards';
import { defineCommand } from '../types';

type Slots = { action: 'close' } | { action: 'switch'; name: string };

const CLOSE = /^close\s+(?:(?:this|that|the|the\s+current|the\s+active|current|active)\s+)?window$/;
const SWITCH = /^(?:switch(?:\s+over)?\s+to|go\s+to|jump\s+to)\s+(?:my\s+|the\s+)?(.+)$/;
/** Words of what is no window of a program: pages, settings and the like have commands of their own, or none. A name with a dot is an address. */
const NOT_A_PROGRAM =
  /(?:^|\s)(?:mode|theme|settings?|page|tab|windows?|workspaces?|desktop|screen|sleep|bed|work)(?:\s|$)|\./;
const MAX_NAME_WORDS = 4;

/** Why nothing was done, in a few words. */
const REFUSED: Readonly<Record<ControlRefusal, string>> = {
  'read-only': 'Read-only mode is on.',
  stopped: 'Stopped.',
  'cannot-look': 'I cannot see your windows.',
  'unknown-window': 'I do not know which window.',
  'gone-window': 'That window is gone.',
  'own-window': 'That window is mine.',
  'no-window': 'No window to do that to.',
  refused: 'Windows did not allow it.',
};

export const windowControlCommand = defineCommand<Slots>({
  id: 'window-control',
  number: 69,
  group: 'productivity',
  title: 'Close or switch windows',
  icon: 'app',
  examples: ['Close this window', 'Switch to Chrome', 'Go to Notepad'],

  match(input) {
    if (CLOSE.test(input.text)) return { slots: { action: 'close' }, score: 0.97 };
    const name = SWITCH.exec(input.text)?.[1]?.trim();
    if (name === undefined || NOT_A_PROGRAM.test(name)) return null;
    if (name.split(' ').length > MAX_NAME_WORDS) return null;
    // A low score: any command that knows the words better keeps them ("switch to dark mode", "go to youtube.com").
    return { slots: { action: 'switch', name }, score: 0.6 };
  },

  async run(slots, ctx) {
    const windows = ctx.services.tools?.windows;
    if (windows === undefined) {
      const card = statusCard(ctx, {
        tone: 'warning',
        icon: 'app',
        title: 'I cannot do that here.',
      });
      return { cards: [card] };
    }
    const outcome =
      slots.action === 'close'
        ? await windows.close(ctx.signal)
        : await windows.switchTo(slots.name, ctx.signal);
    if (outcome.ok && slots.action === 'switch') {
      // The user is going to that window: the bar goes away at once and takes nothing back.
      const card = statusCard(ctx, { tone: 'success', icon: 'app', title: outcome.app });
      return { cards: [card], closeNow: true };
    }
    if (outcome.ok) {
      const title = `Closing ${outcome.app}`;
      const card = statusCard(ctx, { tone: 'success', icon: 'app', title });
      return { cards: [card], speech: title, autoCloseMs: 1500 };
    }
    if (slots.action === 'switch' && outcome.reason === 'no-window') {
      const card = statusCard(ctx, {
        tone: 'neutral',
        icon: 'app',
        title: `${slots.name} is not open`,
        actions: [{ type: 'command', label: 'Open', text: `open ${slots.name}` }],
      });
      return { cards: [card] };
    }
    const card = statusCard(ctx, { tone: 'warning', icon: 'app', title: REFUSED[outcome.reason] });
    return { cards: [card], speech: REFUSED[outcome.reason], failed: true };
  },
});
