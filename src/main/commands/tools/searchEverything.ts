/**
 * "search everything for budget", "find the lease everywhere", "search my pc for taxes": one search of every place that the user chose in Settings > Tools (TO-19). Only words that say all
 * places are taken: "search for budget" is for the web and "find budget files" for the file search.
 */
import type { CardAction } from '@shared/cards';
import { hasDevanagari } from '@shared/speech/text';
import { resultCards, resultsSpeech } from '../../hive/tools/search/present';
import { searchWords } from '../../hive/tools/search/service';
import { createCommandEngine } from '../engine';
import { statusCard } from '../lib/status';
import { asksThisPc } from '../lib/thisPc';
import { defineCommand, type ParsedIntent, type RunContext } from '../types';
import { SECOND_STEP } from './summarizeDocument';

const ALL_PLACES = String.raw`(?:everything|everywhere|all\s+(?:of\s+)?my\s+(?:stuff|things))`;
const WHAT = String.raw`(?:\s+for\s+(.+))?`;
const PATTERNS: readonly RegExp[] = [
  new RegExp(String.raw`^(?:search|look)\s+(?:through\s+|in\s+)?${ALL_PLACES}${WHAT}$`),
  new RegExp(
    String.raw`^(?:search|look)\s+(?:through\s+|in\s+)?(?:my|this)\s+(?:pc|computer|laptop)${WHAT}$`,
  ),
  /^universal\s+search(?:\s+for)?(?:\s+(.+))?$/,
  /^(?:search(?:\s+for)?|find|look\s+for)\s+(.+?)\s+everywhere$/,
];
/** What is in quotes is what is looked for, whatever it says. */
const QUOTED = /"[^"]*"|(?<=^|\s)'[^']*'(?=\s|$)/g;

/** The thing that is looked for, without the quotes around it and the word before it that names no thing. */
const cleaned = (query: string): string =>
  query
    .replace(/^(["'])(.*)\1$/, '$2')
    .replace(/^(?:my|the|a|an|some|any)\s+/, '')
    .trim();

/** A button that says words, made only when the whole engine takes them as meant: a name can be another command's ("open dashboard"). */
function button(label: string, text: string): CardAction {
  return { type: 'command', label, text };
}

/** What the words of a button would do, by every command. */
function routed(ctx: RunContext, text: string): ParsedIntent | null {
  return createCommandEngine({ modules: ctx.services.listCommands() }).parse(text, {
    now: ctx.now,
    turns: [],
  });
}

function appButton(ctx: RunContext, name: string): CardAction | null {
  const text = `open ${name.toLowerCase()}`;
  const intent = routed(ctx, text);
  const meant =
    intent?.command.id === 'open-app' &&
    (intent.slots as { query?: string }).query === name.toLowerCase();
  return meant ? button(`Open ${name}`, text) : null;
}

function workspaceButton(ctx: RunContext, name: string): CardAction | null {
  const text = `start my ${name.toLowerCase()} workspace`;
  const intent = routed(ctx, text);
  const meant =
    intent?.command.id === 'workspace' && (intent.slots as { action?: string }).action === 'start';
  return meant ? button(`Start ${name}`, text) : null;
}

export const searchEverythingCommand = defineCommand<{ query: string; rest?: true }>({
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
    // Words that name this PC (`thisPc.ts`) are this command's, and no other sends them anywhere: a second step does not give them away either.
    if (!asksThisPc(input.text) || /^find\s+and\s+replace\b/.test(input.text)) return null;
    const second = SECOND_STEP.exec(
      input.text.replace(QUOTED, (quoted) => 'x'.repeat(quoted.length)),
    );
    const asked = second === null ? input.text : input.text.slice(0, second.index).trim();
    for (const pattern of PATTERNS) {
      const found = pattern.exec(asked);
      if (found === null) continue;
      const query = cleaned(found[1] ?? '');
      // A request of several steps is a task's when the Queen is on; this command still only searches.
      return second === null
        ? { slots: { query }, score: 0.98 }
        : { slots: { query, rest: true }, score: 0.89 };
    }
    return null;
  },

  async run({ query, rest }, ctx) {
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
      cards: resultCards(
        ctx,
        query,
        results,
        {
          app: (name) => appButton(ctx, name),
          workspace: (name) => workspaceButton(ctx, name),
          clipboard: button('Search clipboard history', `search my clipboard history for ${query}`),
        },
        rest === true,
      ),
      speech: resultsSpeech(results),
      // The files are the first of the numbered rows: "open 2" opens the second of them.
      context: {
        found: results.files.map((file) => ({ path: file.path, kind: file.kind ?? 'file' })),
      },
      pin: true,
    };
  },
});
