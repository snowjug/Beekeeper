import type { SearchCard } from '@shared/cards';
import { failureForLog } from '@shared/failure';
import { defineCommand } from '../types';
import { browserFailure, MORE_STEPS, spoken, tidyQuery } from './cards';

export interface YouTubeSlots {
  query: string;
}

const SEARCH_URL = 'https://www.youtube.com/results?search_query=';
const SITE = '(?:on|in|from|via|using|at)\\s+youtube';

/** Every phrase that names YouTube explicitly; the capture group is the search text. */
const PATTERNS: readonly RegExp[] = [
  // "play despacito on youtube", "play some jazz on youtube", "watch cat videos on youtube"
  new RegExp(`^(?:play|watch|put on|stream|show me|show)\\s+(.+?)\\s+${SITE}$`),
  // "search for cats on youtube", "look up lofi on youtube", "find speedruns on youtube"
  new RegExp(`^(?:search|find|look\\s?up)\\s+(?:for\\s+)?(.+?)\\s+${SITE}$`),
  // "search youtube for cats", "search on youtube for cats", "find on youtube cats"
  /^(?:search|find|look\s?up)\s+(?:on\s+|in\s+)?youtube(?:\s+for)?\s+(.+)$/,
  // "youtube lofi beats", "youtube search cats", "youtube for cats"
  /^youtube\s+(?:search\s+)?(?:for\s+)?(.+)$/,
];
/** "open youtube and search for cats", "go to youtube and play despacito". */
const OPEN_THEN =
  /^(?:open|go\s+to|launch|take\s+me\s+to)\s+you\s?tube\s+(?:and\s+(?:then\s+)?|then\s+)?(?:search|look\s?up|find|play|watch|put\s+on)\s+(?:(?:for|up)\s+)?(.+)$/;
/** "open chrome and search cats on youtube": the browser is only where YouTube is searched. */
const BROWSER_PREFIX =
  /^(?:open|go\s+to|launch|start)\s+(?:google(?:\s+chrome)?|chrome|microsoft\s+edge|edge|firefox|(?:(?:the|my)\s+)?browser)\s+(?:and\s+(?:then\s+)?|then\s+)/;
const FILLER = /^(?:some|a|an|the|any)\s+/;

export const youtubeCommand = defineCommand<YouTubeSlots>({
  id: 'youtube',
  number: 4,
  group: 'apps-web',
  title: 'Play on YouTube',
  icon: 'youtube',
  sendsWords: true,
  examples: [
    'Play despacito on YouTube',
    'YouTube lofi beats',
    'Play some jazz on YouTube',
    'Search YouTube for cats',
    'Watch speedruns on YouTube',
  ],

  match(input) {
    const text = input.text.replace(BROWSER_PREFIX, '');
    const opened = OPEN_THEN.exec(text)?.[1];
    // Another step after what was opened or searched in a browser is not only a search.
    if (MORE_STEPS.test(opened ?? (text === input.text ? '' : text))) return null;
    for (const pattern of [OPEN_THEN, ...PATTERNS]) {
      const found = pattern.exec(text)?.[1];
      if (found === undefined) continue;
      const query = tidyQuery(found.replace(FILLER, ''));
      if (query !== '') return { slots: { query }, score: 0.95 };
    }
    return null;
  },

  async run({ query }, ctx) {
    const url = `${SEARCH_URL}${encodeURIComponent(query)}`;
    let opened = false;
    try {
      opened = await ctx.services.ui.openExternal(url);
    } catch (error) {
      ctx.logger.warn('Could not open a web search:', failureForLog(error));
    }

    const card: SearchCard = {
      kind: 'search',
      id: ctx.newId(),
      createdAt: ctx.now.getTime(),
      engine: 'youtube',
      query,
      url,
      openUrl: url,
      copyText: query,
    };
    if (!opened) {
      const failure = browserFailure(ctx);
      return { cards: [card, ...failure.cards], speech: failure.speech, failed: true };
    }
    return {
      cards: [card],
      speech: `Searching YouTube for ${spoken(query)}.`,
      autoCloseMs: 3000,
    };
  },
});
