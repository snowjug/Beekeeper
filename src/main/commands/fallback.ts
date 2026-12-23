import type { CommandResult, SearchCard, StatusCard } from '@shared/cards';
import { failureForLog } from '@shared/failure';
import { keepsWords } from './lib/thisPc';
import { normalizeInput } from './text';
import type { RunContext } from './types';

const SEARCH_URL = 'https://www.bing.com/search?q=';
/** Keeps the encoded URL well below the 2048 character limit, even for non-Latin text. */
const MAX_QUERY_LENGTH = 200;
const MAX_SPOKEN_LENGTH = 80;

function statusResult(
  ctx: RunContext,
  tone: StatusCard['tone'],
  title: string,
  detail: string,
): CommandResult {
  const card: StatusCard = {
    kind: 'status',
    id: ctx.newId(),
    createdAt: ctx.now.getTime(),
    tone,
    icon: 'search',
    title,
    detail,
  };
  return { cards: [card], speech: `${title}. ${detail}` };
}

const searchUrl = (query: string): string => `${SEARCH_URL}${encodeURIComponent(query)}`;

/**
 * A spoken request that no command understood, when no model can answer it: the words that were heard, with a button that
 * searches for them (`search`: whether a search is let). Nothing opens by itself: a television or a talk that woke Beekeeper
 * must not open a browser.
 */
export function heardFallback(query: string, ctx: RunContext, search = true): CommandResult {
  const text = query.trim().replace(/\s+/g, ' ').slice(0, MAX_QUERY_LENGTH);
  if (text.length === 0 || keepsWords(normalizeInput(query).text)) {
    return webSearchRefusal(text, ctx);
  }
  const card: StatusCard = {
    kind: 'status',
    id: ctx.newId(),
    createdAt: ctx.now.getTime(),
    tone: 'neutral',
    icon: 'search',
    title: `“${text}”`,
    ...(search ? { actions: [{ type: 'url', label: 'Search', url: searchUrl(text) }] } : {}),
  };
  return { cards: [card] };
}

/** Why nothing of these words is searched: there are none, or they are about the user's own things. */
function webSearchRefusal(text: string, ctx: RunContext): CommandResult {
  if (text.length === 0) {
    return statusResult(ctx, 'warning', "I didn't catch that", 'Try saying or typing it again.');
  }
  return statusResult(
    ctx,
    'warning',
    'That asks about your own PC',
    'I did not send it to the web or to a model. Say “search everything for …” to look on this PC.',
  );
}

/**
 * The non-AI branch of the fallback (spec 4.4 item 29): anything typed that no command understood is
 * searched on the web in the default browser.
 */
export async function webSearchFallback(query: string, ctx: RunContext): Promise<CommandResult> {
  const text = query.trim().replace(/\s+/g, ' ').slice(0, MAX_QUERY_LENGTH);
  // A search of the user's own things is never the web's, whatever no command took of it.
  if (text.length === 0 || keepsWords(normalizeInput(query).text)) {
    return webSearchRefusal(text, ctx);
  }

  const url = searchUrl(text);
  let opened = false;
  try {
    opened = await ctx.services.ui.openExternal(url);
  } catch (error) {
    ctx.logger.warn('Could not open a web search:', failureForLog(error));
  }
  if (!opened) {
    return statusResult(
      ctx,
      'error',
      "I couldn't open your browser",
      'Check your default browser and try again.',
    );
  }

  const spoken = text.length > MAX_SPOKEN_LENGTH ? `${text.slice(0, MAX_SPOKEN_LENGTH)}…` : text;
  const card: SearchCard = {
    kind: 'search',
    id: ctx.newId(),
    createdAt: ctx.now.getTime(),
    engine: 'web',
    query: text,
    url,
    openUrl: url,
  };
  return { cards: [card], speech: `Searching the web for ${spoken}`, autoCloseMs: 3000 };
}
