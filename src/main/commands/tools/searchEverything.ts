/**
 * "search everything for budget", "find the lease everywhere", "search my pc for taxes": one search of every place that the user chose in Settings > Tools (TO-19). Only words that say all
 * places are taken: "search for budget" is for the web and "find budget files" for the file search.
 */
import type { CardAction } from '@shared/cards';
import { hasDevanagari } from '@shared/speech/text';
import { saysWorkspace } from '@shared/hive/tools/workspaces/names';
import { resultCards, resultsSpeech } from '../../hive/tools/search/present';
import { searchWords } from '../../hive/tools/search/service';
import { createCommandEngine } from '../engine';
import { statusCard } from '../lib/status';
import {
  asksThisPc,
  clausesOf,
  maskQuotes,
  partsOf,
  POLITE,
  spelled,
  THIS_PC,
} from '../lib/thisPc';
import { defineCommand, type ParsedIntent, type RunContext } from '../types';
import { SECOND_STEP } from './summarizeDocument';

const ALL_PLACES = String.raw`(?:everything|everywhere|(?:all\s+(?:of\s+)?)?my\s+(?:stuff|things))`;
const WHAT = String.raw`(?:\s+(?:for|about)\s+(.+))?`;
const LOOK = String.raw`^(?:search|look)\s+(?:through\s+|in\s+|on\s+|of\s+)?`;
/** Each with the score of what it takes: "... on my pc" gives way to the file search, which takes it at more. */
const PATTERNS: ReadonlyArray<readonly [RegExp, number]> = [
  [new RegExp(String.raw`${LOOK}${ALL_PLACES}${WHAT}$`), 0.98],
  [new RegExp(String.raw`${LOOK}${THIS_PC}${WHAT}$`), 0.98],
  // "search my pc payroll"
  [
    new RegExp(
      String.raw`${LOOK}${THIS_PC}\s+(?:to\s+find\s+|(?!(?:for|about|and|then|to)\b))(.+)$`,
    ),
    0.98,
  ],
  [/^universal\s+search(?:\s+for)?(?:\s+(.+))?$/, 0.98],
  [
    new RegExp(
      String.raw`^(?:search(?:\s+for)?|find|look\s+(?:for|up)|lookup)\s+(.+?)\s+everywhere(?:\s+(?:on|in)\s+${THIS_PC})?${POLITE}$`,
    ),
    0.98,
  ],
  [
    new RegExp(
      String.raw`^(?:search(?:\s+for)?|find|look\s+(?:for|up)|lookup)\s+(.+?)\s+(?:on|in|from)\s+${THIS_PC}${POLITE}$`,
    ),
    0.9,
  ],
];

/** The thing that is looked for, without the quotes around it and the word before it that names no thing. */
const cleaned = (query: string): string =>
  query
    .replace(/^(["'])(.*)\1$/, '$2')
    .replace(/^(?:my|the|a|an|some|any)\s+/, '')
    .trim();

/** What a part of a request looks for, or null when it is not a search of this PC. */
function taken(text: string): { query: string; score: number } | null {
  for (const [pattern, score] of PATTERNS) {
    const found = pattern.exec(text);
    if (found !== null) return { query: cleaned(found[1] ?? ''), score };
  }
  return null;
}

/** A part from its first word of looking on: "maybe search my pc for x" says what to look for from "search". */
const fromVerb = (part: string): string => {
  const at = maskQuotes(part).search(/\b(?:search|look|lookup|find|locate)\b/);
  return at > 0 ? part.slice(at) : part;
};

/** A search of this PC whose words say what none of the patterns do: it is answered here, and never falls through to what sends words out. */
const UNCLEAR = { slots: { query: '', unclear: true as const }, score: 0.55 };

/** "do a search on my pc for x": the same as "search on my pc for x", with nothing of it left undone. */
const DO_A_SEARCH = /^(?:do|run|perform)\s+(?:me\s+)?(?:a\s+|another\s+)?(?=search\b)/;

/** What is looked for, and whether more was asked than is done. */
function lookedFor(said: string): {
  slots: { query: string; rest?: true; unclear?: true };
  score: number;
} {
  const text = said.replace(DO_A_SEARCH, '');
  if (/^find\s+and\s+replace\b/.test(text)) return UNCLEAR;
  // What is in quotes is what is looked for, whatever it says.
  const second = SECOND_STEP.exec(maskQuotes(text));
  const whole = taken(second === null ? text : text.slice(0, second.index).trim());
  // A request of several steps is searched, and said not to be done beyond that (it is not handed to a task, which could look for the words on the web).
  if (whole !== null) {
    return second === null
      ? { slots: { query: whole.query }, score: whole.score }
      : { slots: { query: whole.query, rest: true }, score: 0.89 };
  }
  // More after the search that no verb of a second step says ("... and show it to me"), or a search that comes later ("open notepad then search my pc for ..."): the first part that says what to look for.
  for (const part of [...clausesOf(text).slice(0, -1), ...partsOf(text)]) {
    const found = taken(part) ?? taken(fromVerb(part));
    if (found !== null && found.query !== '') {
      return { slots: { query: found.query, rest: true }, score: 0.89 };
    }
  }
  return UNCLEAR;
}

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
  const slots = intent?.slots as { action?: string; name?: string } | undefined;
  // A name that the words would be read as another one's ("workspace writing" as "writing workspace") gets no button.
  const meant =
    intent?.command.id === 'workspace' &&
    slots?.action === 'start' &&
    slots.name !== undefined &&
    saysWorkspace(slots.name, name);
  return meant ? button(`Start ${name}`, text) : null;
}

/** A search of the clipboard history for the very words that were looked for: in quotes, as words like "thanks" would else be dropped as politeness. */
function clipboardButton(ctx: RunContext, query: string): CardAction | null {
  const text = `search my clipboard history for ${query.includes('"') ? query : `"${query}"`}`;
  const intent = routed(ctx, text);
  const meant =
    intent?.command.id === 'clipboard-history' &&
    (intent.slots as { query?: string }).query === query;
  return meant ? button('Search clipboard history', text) : null;
}

export const searchEverythingCommand = defineCommand<{
  query: string;
  rest?: true;
  unclear?: true;
}>({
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
    // Words that name this PC (`thisPc.ts`) are this command's, and no command that sends words out takes them; one that none of the patterns understands is answered all the same.
    return asksThisPc(input.text) ? lookedFor(spelled(input.text)) : null;
  },

  async run({ query, rest, unclear }, ctx) {
    if (unclear === true) {
      return {
        cards: [
          statusCard(ctx, {
            tone: 'neutral',
            icon: 'search',
            title: 'That is about your own PC',
            detail:
              'I did not send it anywhere. To look for something on this PC, say “search everything for …”.',
          }),
        ],
        failed: true,
      };
    }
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
          clipboard: clipboardButton(ctx, query),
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
