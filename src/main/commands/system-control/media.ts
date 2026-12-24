import type { MediaAction, MediaOutcome } from '../../system/types';
import { failureResult, statusCard } from '../apps-web/cards';
import { defineCommand } from '../types';

type Slots = { action: MediaAction };

const WHAT = String.raw`(?:\s+(?:the\s+|my\s+|this\s+)?(?:music|song|video|media|track|playback))`;

/** Bare forms only: "play lofi beats on youtube" is a request of its own. */
const PHRASES: ReadonlyArray<readonly [RegExp, MediaAction]> = [
  [new RegExp(String.raw`^(?:play|resume)(?:${WHAT}|\s+it)?$`), 'play'],
  [new RegExp(String.raw`^pause(?:${WHAT}|\s+it)?$`), 'pause'],
  [new RegExp(String.raw`^stop${WHAT}$`), 'stop'],
  [new RegExp(String.raw`^(?:next|skip)${WHAT}?$`), 'next'],
  [new RegExp(String.raw`^previous${WHAT}$`), 'previous'],
];

const TITLES: Readonly<Record<MediaAction, string>> = {
  play: 'Playing',
  pause: 'Paused',
  stop: 'Stopped',
  next: 'Next',
  previous: 'Previous',
};

export const mediaCommand = defineCommand<Slots>({
  id: 'media',
  number: 70,
  group: 'system',
  title: 'Play, pause and skip',
  icon: 'youtube',
  examples: ['Pause', 'Play', 'Next song', 'Previous song', 'Stop the music'],

  match(input) {
    const found = PHRASES.find(([pattern]) => pattern.test(input.text));
    return found === undefined ? null : { slots: { action: found[1] }, score: 0.9 };
  },

  async run({ action }, ctx) {
    let outcome: MediaOutcome;
    try {
      outcome = await ctx.services.system.controlMedia(action, ctx.signal);
    } catch (error) {
      return failureResult(ctx, 'do that', error);
    }
    // Nothing is said: it would talk over what plays.
    if (outcome === 'done') {
      const card = statusCard(ctx, { tone: 'success', icon: 'check', title: TITLES[action] });
      return { cards: [card], autoCloseMs: 1000 };
    }
    const nothing = outcome === 'nothing';
    const card = statusCard(ctx, {
      tone: nothing ? 'neutral' : 'warning',
      icon: 'youtube',
      title: nothing ? 'Nothing is playing' : 'The player did not take it',
    });
    return { cards: [card], autoCloseMs: 2500, ...(nothing ? {} : { failed: true }) };
  },
});
