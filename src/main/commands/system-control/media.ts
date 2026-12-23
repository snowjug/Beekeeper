import type { MediaKey } from '../../system/types';
import { failureResult, statusCard } from '../apps-web/cards';
import { defineCommand } from '../types';

type Slots = { key: MediaKey };

const WHAT = String.raw`(?:\s+(?:the\s+|my\s+|this\s+)?(?:music|song|video|media|track|playback))`;

/** Bare forms only: "play lofi beats on youtube" is a request of its own. */
const PHRASES: ReadonlyArray<readonly [RegExp, MediaKey]> = [
  [new RegExp(String.raw`^(?:play|pause|resume)(?:${WHAT}|\s+it)?$`), 'play-pause'],
  [new RegExp(String.raw`^stop${WHAT}$`), 'stop'],
  [new RegExp(String.raw`^(?:next|skip)${WHAT}?$`), 'next'],
  [new RegExp(String.raw`^previous${WHAT}$`), 'previous'],
];

const TITLES: Readonly<Record<MediaKey, string>> = {
  'play-pause': 'Play / pause',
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
    return found === undefined ? null : { slots: { key: found[1] }, score: 0.9 };
  },

  async run({ key }, ctx) {
    try {
      await ctx.services.system.pressMediaKey(key, ctx.signal);
    } catch (error) {
      return failureResult(ctx, 'do that', error);
    }
    const card = statusCard(ctx, { tone: 'success', icon: 'check', title: TITLES[key] });
    // Nothing is said: it would talk over what plays.
    return { cards: [card], autoCloseMs: 1000 };
  },
});
