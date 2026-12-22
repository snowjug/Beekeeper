/**
 * What the user is shown of files and folders that were found, and of a feature that cannot be used right now. A name is whatever a disk has,
 * so it is shown as text and never as markup: in a code span, which neither formats what is in it nor turns it into a link, with the characters
 * that cannot be seen taken out of it.
 */
import type { Card, CardAction, TextCard } from '@shared/cards';
import { singleLine } from '@shared/guardian/text';
import { sizeText, type FileQuery } from '@shared/hive/tools/fileQuery';
import { statusCard } from '../../../commands/lib/status';
import type { RunContext } from '../../../commands/types';
import type { FoundFile } from '../ports';

/**
 * Why the files tools cannot be used now: the switch of Settings > Tools is off, or the user turned off Guardian's permission to read files. `read-only` is why a file is not handed
 * to Windows (to open it or to show it) while read-only mode is on: a search is read only, and goes on.
 */
export type FilesRefusal = 'off' | 'denied' | 'read-only';

/** What a search came to. */
export interface SearchOutcome {
  query: FileQuery;
  /** The request in words, as it was understood. */
  description: string;
  /** Best match first. */
  found: FoundFile[];
  /** It stopped before it had looked at everything. */
  truncated: boolean;
  /** The folders that were looked in, by name. */
  searched: string[];
  /** Every folder that could have been looked in, by name. */
  places: string[];
}

/**
 * A text as an inline code span: the text is what is shown, whatever characters it holds. The span is opened and closed with more backticks than
 * any run in the text, and a text that begins or ends with a backtick is set off with a space on each side (a reader takes one space off each end).
 */
export function codeSpan(text: string): string {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((run) => run[0].length));
  const fence = '`'.repeat(longest + 1);
  // A reader takes one space off each end of a span that begins and ends with one (and is not only spaces): a text that has them is set off again.
  const needsRoom =
    text.startsWith('`') ||
    text.endsWith('`') ||
    (text.startsWith(' ') && text.endsWith(' ') && text.trim() !== '');
  const padded = needsRoom ? ` ${text} ` : text;
  return `${fence}${padded}${fence}`;
}

const MAX_NAME_CHARS = 100;
const MAX_PATH_CHARS = 300;

/** A name or a path as it is shown: on one line, with what cannot be seen taken out, and cut when it is long. */
export function shownText(text: string, max = MAX_NAME_CHARS): string {
  return singleLine(text, max);
}

const dateText = (epoch: number): string =>
  new Date(epoch).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

/** The rows of a list of what was found, numbered from 1 as a person says them ("open 2"). */
export function foundRows(found: readonly FoundFile[]): string {
  return found
    .map((file, index) => {
      const what = file.kind === 'folder' ? 'folder' : sizeText(file.sizeBytes);
      // Two spaces end the line without ending the item: the path is the second line of it.
      return (
        `${index + 1}. ${codeSpan(shownText(file.name))} \u00b7 ${shownText(file.folder, 80)} \u00b7 ${what} \u00b7 ${dateText(file.modifiedAt)}  \n` +
        `   ${codeSpan(shownText(file.path, MAX_PATH_CHARS))}`
      );
    })
    .join('\n');
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const TRUNCATED_NOTE =
  ' I looked at a part of your folders only: say more about what you want to be sure.';

/** Why no folder was looked in, when the request named one that is not looked in or when none could be: a sentence of its own. */
function notLookedIn(outcome: SearchOutcome): string {
  const { places } = outcome;
  if (places.length === 0) return 'There is no folder set up to look in.';
  const named = outcome.query.root;
  if (named === undefined) {
    return `None of the folders that I look in (${places.join(', ')}) could be looked in: Windows keeps them out of sight, or they are not there.`;
  }
  const place = places.find((candidate) => candidate.toLowerCase() === named);
  return place === undefined
    ? `That is not one of the folders that I look in (${places.join(', ')}).`
    : `I could not look in ${place}: Windows keeps it out of sight, or it is not there.`;
}

/** What is said when a search found nothing: where it looked, or why it looked nowhere. */
function nothingFound(outcome: SearchOutcome): string {
  const { description, searched, truncated, query } = outcome;
  if (searched.length === 0) return `I did not look for ${description}. ${notLookedIn(outcome)}`;
  // A request that named a folder says where it looked in its own words.
  const where = query.root === undefined ? ` in ${searched.join(', ')}` : '';
  return `I looked for ${description}${where} and found nothing.${truncated ? TRUNCATED_NOTE : ''}`;
}

/** The cards for a search: what was understood and how many matches, then the list. */
export function searchCards(ctx: RunContext, outcome: SearchOutcome): Card[] {
  const { found, description, truncated } = outcome;
  if (found.length === 0) {
    return [
      statusCard(ctx, {
        tone: 'neutral',
        icon: 'search',
        title: 'Nothing matches',
        detail: nothingFound(outcome),
      }),
    ];
  }
  const actions: CardAction[] = [];
  const [first] = found;
  if (first !== undefined && first.kind !== 'folder') {
    actions.push({ type: 'command', label: 'Open 1', text: 'open 1' });
  }
  actions.push({ type: 'command', label: 'Show 1 in Explorer', text: 'show 1 in explorer' });
  const list: TextCard = {
    kind: 'text',
    id: ctx.newId(),
    createdAt: ctx.now.getTime(),
    markdown: foundRows(found),
    copyText: found.map((file) => `${file.name}\t${file.path}`).join('\n'),
    actions,
  };
  return [
    statusCard(ctx, {
      tone: 'success',
      icon: 'search',
      title: found.length === 1 ? 'Found 1 match' : `Found ${found.length} matches`,
      detail: `${capitalize(description)}.${truncated ? TRUNCATED_NOTE : ''}`,
    }),
    list,
  ];
}

/** What is said when the files tools cannot be used now, and what to do about it. */
export function refusalCard(ctx: RunContext, reason: FilesRefusal): Card {
  switch (reason) {
    case 'off':
      return statusCard(ctx, {
        tone: 'neutral',
        icon: 'settings',
        title: 'Looking for files is off',
        detail:
          'Turn it on in Settings > Tools. It reads the names of the files and folders in your Documents, Desktop, Downloads and Pictures folders. Asked in the bar, that stays on this PC; in a task, what it finds is given to the model that plans the task.',
      });
    case 'denied':
      return statusCard(ctx, {
        tone: 'warning',
        icon: 'lock',
        title: 'Reading your files is off',
        detail: "You turned off Beekeeper's permission to read files in Settings > Guardian.",
      });
    case 'read-only':
      return statusCard(ctx, {
        tone: 'warning',
        icon: 'lock',
        title: 'Read-only mode is on',
        detail:
          'Nothing is opened or shown while it is on, so I did not hand the file to Windows. You can turn it off in Settings > Guardian.',
      });
  }
}
