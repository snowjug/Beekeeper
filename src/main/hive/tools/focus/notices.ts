/**
 * What focus mode (TO-16) says to the person with a notice of the PC, in words of ours. Nothing of a task, a window or a notice that was held is in them but how many were held.
 */
import { leftWords } from '@shared/hive/tools/focus/model';

export type EndReason = 'user' | 'timer' | 'stop' | 'off' | 'read-only' | 'quit';

export interface NoticeWords {
  title: string;
  body: string;
}

/** Said once, a minute before the end, for a focus that is longer than a few minutes. */
export function oneMinuteLeftWords(): NoticeWords {
  return {
    title: 'Focus has 1 minute left',
    body: 'Say "extend focus by 10 minutes" to keep going.',
  };
}

const heldWords = (held: number): string =>
  held === 0 ? '' : ` ${held === 1 ? '1 notice was' : `${String(held)} notices were`} held back.`;

const WHY_IT_ENDED: Readonly<Record<'stop' | 'off' | 'read-only', string>> = {
  stop: 'It was stopped.',
  off: 'Focus mode was turned off in Settings.',
  'read-only': 'Read-only mode was turned on.',
};

/**
 * What is told when focus ends of its own accord, or by a stop, the switch or the mode: nobody is there to be told by a card. When the person ended it themselves (a card, the tray, the chip, the settings page
 * say so in their own way) or the app is quitting, nothing is told.
 */
export function endedWords(info: {
  reason: EndReason;
  ranMs: number;
  held: number;
}): NoticeWords | null {
  switch (info.reason) {
    case 'user':
    case 'quit':
      return null;
    case 'timer':
      return {
        title: 'Focus is over',
        body: `You focused for ${leftWords(info.ranMs)}.${heldWords(info.held)}`,
      };
    default:
      return {
        title: 'Focus ended',
        body: `${WHY_IT_ENDED[info.reason]}${heldWords(info.held)}`,
      };
  }
}
