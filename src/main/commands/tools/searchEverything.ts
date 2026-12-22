/**
 * "search everything for budget", "find the lease everywhere", "search my pc for taxes": one search of every place that the user chose in Settings > Tools (TO-19). Only words that say all
 * places are taken: "search for budget" is for the web and "find budget files" for the file search.
 */
import { normalizeInput } from '@shared/assistant/normalize';
import type { CardAction } from '@shared/cards';
import { hasDevanagari } from '@shared/speech/text';
import { resultCards, resultsSpeech } from '../../hive/tools/search/present';
import { searchWords } from '../../hive/tools/search/service';
import { openAppCommand } from '../apps-web/open-app';
import { statusCard } from '../lib/status';
import { defineCommand, type RunContext } from '../types';
import { NAMES_THE_WEB } from './searchFiles';
import { SECOND_STEP } from './summarizeDocument';
import { workspaceCommand } from './workspace';

const ALL_PLACES = String.raw`(?:everything|everywhere|all\s+(?:of\s+)?my\s+(?:stuff|things))`;
const WHAT = String.raw`(?:\s+for\s+(.+))?`;
const PATTERNS: readonly RegExp[] = [
  new RegExp(String.raw`^(?:search|look)\s+(?:through\s+|in\s+)?${ALL_PLACES}${WHAT}$`),
  new RegExp(String.raw`^search\s+my\s+(?:pc|computer|laptop)${WHAT}$`),
  /^universal\s+search(?:\s+for)?(?:\s+(.+))?$/,
  /^(?:search(?:\s+for)?|find|look\s+for)\s+(.+?)\s+everywhere$/,
];

/** The thing that is looked for, without the quotes around it and the word before it that names no thing. */
const cleaned = (query: string): string =>
  query
    .replace(/^(["'])(.*)\1$/, '$2')
    .replace(/^(?:my|the|a|an|some|any)\s+/, '')
    .trim();

/** A button that says words, made only when the command of those words takes them back as meant. */
function button(label: string, text: string): CardAction {
  return { type: 'command', label, text };
}

function appButton(ctx: RunContext, name: string): CardAction | null {
  const text = `open ${name.toLowerCase()}`;
  const match = openAppCommand.match(normalizeInput(text), { now: ctx.now, turns: [] });
  return match?.slots.query === name.toLowerCase() ? button(`Open ${name}`, text) : null;
}

function workspaceButton(ctx: RunContext, name: string): CardAction | null {
  const text = `start my ${name.toLowerCase()} workspace`;
  const match = workspaceCommand.match(normalizeInput(text), { now: ctx.now, turns: [] });
  return match?.slots.action === 'start' ? button(`Start ${name}`, text) : null;
}

export const searchEverythingCommand = defineCommand<{ query: string }>({
  id: 'search-everything',
  number: 67,
  group: 'productivity',
  title: 'Search everything',
  icon: 'search',
  examples: [
    'Search everything for budget',
    'Find the quarterly report everywhere',
    'Search my PC for taxes',
  ],
  readsQuotedText: true,
  readsAsSaid: (slots) => hasDevanagari(slots.query),

  match(input) {
    if (NAMES_THE_WEB.test(input.text) || SECOND_STEP.test(input.text)) return null;
    for (const pattern of PATTERNS) {
      const found = pattern.exec(input.text);
      if (found === null) continue;
      const query = cleaned(found[1] ?? '');
      // "find and replace everywhere" is about editing, not about looking.
      if (/^(?:and|or)\b/.test(query)) return null;
      return { slots: { query }, score: 0.98 };
    }
    return null;
  },

  async run({ query }, ctx) {
    const search = ctx.services.tools?.search;
    if (search === undefined || search.chosen().length === 0) {
      return {
        cards: [
          statusCard(ctx, {
            tone: 'warning',
            icon: 'search',
            title: 'Choose where I may search',
            detail: 'Switch on the places under “Search everything” in Settings > Tools.',
          }),
        ],
        failed: true,
      };
    }
    if (searchWords(query).length === 0) {
      return {
        cards: [
          statusCard(ctx, {
            tone: 'neutral',
            icon: 'search',
            title: 'What should I look for?',
            detail: 'Say “search everything for …” with a word of what you are after.',
          }),
        ],
      };
    }
    const { notes, timers, history, system } = ctx.services;
    const results = await search.search(
      query,
      { notes, timers, history, apps: system },
      ctx.signal,
    );
    return {
      cards: resultCards(ctx, query, results, {
        app: (name) => appButton(ctx, name),
        workspace: (name) => workspaceButton(ctx, name),
        clipboard: button('Search clipboard history', `search my clipboard history for ${query}`),
      }),
      speech: resultsSpeech(results),
      // The files are the first of the numbered rows: "open 2" opens the second of them.
      context: {
        found: results.files.map((file) => ({ path: file.path, kind: file.kind ?? 'file' })),
      },
      pin: true,
    };
  },
});
