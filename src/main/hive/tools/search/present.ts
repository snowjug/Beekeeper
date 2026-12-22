/**
 * What the user is shown of a search of everything (TO-19): what was found, place by place, and what was not looked at. Every name, note and request is text that someone else may have
 * written, so it is shown as it is (a code span, with no link to open); the card holds private things, so "copy that" and the history keep none of it.
 */
import type { Card, CardAction, StatusCard, TextCard } from '@shared/cards';
import { statusCard } from '../../../commands/lib/status';
import type { RunContext } from '../../../commands/types';
import { codeSpan, foundRows, shownText } from '../files/present';
import type { SearchResults, SearchSource, SkipWhy } from './service';

const PLACE: Readonly<Record<SearchSource, string>> = {
  files: 'files',
  notes: 'notes',
  reminders: 'reminders and timers',
  history: 'what you asked before',
  apps: 'apps',
  workspaces: 'workspaces',
  clipboard: 'clipboard history',
};

const WHY: Readonly<Record<SkipWhy, string>> = {
  'not-chosen': 'not chosen',
  off: 'switched off',
  private: 'private session',
  denied: 'file access is off',
  locked: 'cannot be read now',
  slow: 'took too long',
  failed: 'could not be searched',
};

const SUMMARY = 'Searched your things';

/** Buttons that the command decides on: each asks for something by words that another command takes. */
export interface ResultButtons {
  app: (name: string) => CardAction | null;
  workspace: (name: string) => CardAction | null;
  clipboard: CardAction | null;
}

const countOf = (results: SearchResults): number =>
  results.files.length +
  results.notes.length +
  results.reminders.length +
  results.history.length +
  results.apps.length +
  results.workspaces.length;

/** "Not searched: apps (not chosen); clipboard history (private session)." */
function notSearched(results: SearchResults): string {
  const byWhy = new Map<SkipWhy, string[]>();
  for (const { source, why } of results.skipped) {
    byWhy.set(why, [...(byWhy.get(why) ?? []), PLACE[source]]);
  }
  const parts = [...byWhy].map(([why, places]) => `${places.join(', ')} (${WHY[why]})`);
  return [
    ...(parts.length === 0 ? [] : [`Not searched: ${parts.join('; ')}.`]),
    ...(results.partial ? ['Only a part of your files was looked through.'] : []),
  ].join(' ');
}

const when = (epoch: number): string =>
  new Date(epoch).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });

const bullets = (lines: readonly string[]): string => lines.map((line) => `- ${line}`).join('\n');

const quoted = (text: string, max: number): string => codeSpan(shownText(text, max));

function markdownOf(results: SearchResults, offered: boolean): string {
  const sections: [string, string][] = [
    ['Files', results.files.length === 0 ? '' : foundRows(results.files)],
    ['Notes', bullets(results.notes.map((note) => quoted(note, 100)))],
    [
      'Reminders and timers',
      bullets(
        results.reminders.map((item) => `${quoted(item.label, 80)} \u00b7 ${when(item.endsAt)}`),
      ),
    ],
    ['Apps', bullets(results.apps.map((name) => quoted(name, 60)))],
    ['Workspaces', bullets(results.workspaces.map((name) => quoted(name, 60)))],
    ['You asked before', bullets(results.history.map((text) => quoted(text, 100)))],
    [
      'Clipboard history',
      results.clipboard
        ? `It is not read here: ${offered ? 'press “Search clipboard history”' : 'say “show my clipboard history”'}.`
        : '',
    ],
  ];
  return sections
    .filter(([, body]) => body !== '')
    .map(([title, body]) => `**${title}**\n\n${body}`)
    .join('\n\n');
}

export function resultCards(
  ctx: RunContext,
  query: string,
  results: SearchResults,
  buttons: ResultButtons,
  /** The request asked for more than a search, which was not done. */
  unfinished = false,
): Card[] {
  const count = countOf(results);
  const detail = [
    ...(unfinished ? ['I only search: I did not do the rest of what you asked.'] : []),
    notSearched(results),
  ]
    .filter((line) => line !== '')
    .join(' ');
  const header: StatusCard = {
    ...statusCard(ctx, {
      tone: 'neutral',
      icon: 'search',
      title:
        count === 0
          ? `Nothing found for “${shownText(query, 60)}”`
          : `${count === 1 ? 'One result' : `${String(count)} results`} for “${shownText(query, 60)}”`,
      ...(detail === '' ? {} : { detail }),
    }),
    sensitive: true,
    summary: SUMMARY,
  };
  const markdown = markdownOf(results, buttons.clipboard !== null);
  if (markdown === '') return [header];
  const actions = [
    ...results.apps.map(buttons.app),
    ...results.workspaces.map(buttons.workspace),
    results.clipboard ? buttons.clipboard : null,
  ].filter((action): action is CardAction => action !== null);
  const list: TextCard = {
    kind: 'text',
    id: ctx.newId(),
    createdAt: ctx.now.getTime(),
    title: 'Search everything',
    markdown,
    inertLinks: true,
    sensitive: true,
    summary: SUMMARY,
    announce: 'The results are on the screen.',
    ...(actions.length === 0 ? {} : { actions }),
  };
  return [header, list];
}

export const resultsSpeech = (results: SearchResults): string => {
  const count = countOf(results);
  if (count === 0) return 'I found nothing.';
  return `I found ${count === 1 ? 'one result' : `${String(count)} results`}. They are on the screen.`;
};
