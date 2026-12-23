import { isEmptyFileQuery, parseFileQuery } from '@shared/hive/tools/fileQuery';
import { refusalCard, searchCards, shownText } from '../../hive/tools/files/present';
import type { Attempt } from '../../hive/tools/files/service';
import { statusCard } from '../lib/status';
import { defineCommand, type ParseContext } from '../types';

/** How many matches the bar lists: a person reads a short list and says which one. */
export const MAX_LISTED = 10;
/** A list that a search showed is answered by "open 2" for this long. */
const FRESH_MS = 10 * 60 * 1000;

export interface Listed {
  path: string;
  kind: 'file' | 'folder';
}

// ---------------------------------------------------------------------------------------------------------------------
// "find pdfs about taxes from last month in downloads"
// ---------------------------------------------------------------------------------------------------------------------

/** The verbs that the web search does not take on its own, and those that it does: the second kind needs more than a kind of file in what follows. */
const PLAIN_VERB = /^(?:find|locate|look\s+for|where\s+(?:is|are)|where['\u2019]?s)\s+(.+)$/;
const SHARED_VERB =
  /^(?:search(?:\s+for)?|look\s?up|show(?:\s+me)?|list|get\s+me|pull\s+up)\s+(.+)$/;

/** What says that a request is about the files of this PC whatever the verb is: a place that is one of the folders, "my" with a kind of file or with files, a typed extension. */
const PLACE_SIGNALS: readonly RegExp[] = [
  // "on the desktop" is as often a place on the screen as the folder: it is the folder only when it is called one, or when files are named as well.
  /\b(?:in|on|from|inside|within)\s+(?:my\s+|the\s+)?(?:documents|downloads|pictures|videos|music)(?:\s+folder)?\b/,
  /\b(?:in|on|from|inside|within)\s+(?:my\s+|the\s+)?desktop\s+folder\b/,
  /\bmy\s+(?:[\w-]+\s+){0,2}(?:files?|folders?|documents?|docs?|photos?|pictures?|spreadsheets?|presentations?|videos?|songs?|music|pdfs?|screenshots?|downloads)\b/,
  /\.(?:pdf|docx?|xlsx?|pptx?|txt|csv|png|jpe?g|gif|mp3|mp4|zip)\b/,
];
/** What names a thing on the screen and not a file ("the File menu", "the file dialog", "File Explorer"): it is the words of a task. */
const ON_SCREEN = String.raw`(?:menu|tab|button|dialog|window|option|options|explorer|manager|picker|chooser|extension|type|format|name\b)`;
/** The word for a file or a folder says enough for the verbs that nothing else takes... */
const FILE_WORD_PLAIN = new RegExp(
  String.raw`\b(?:files?|folders?|directories)\b(?!\s+${ON_SCREEN})`,
);
/** ...and for the verbs that the web search takes as well only when it asks for files ("files named", "files from"), or is all there is ("search for files"): "search for file sharing apps" is for the web. */
const FILE_WORD_SHARED =
  /\b(?:files?|folders?)(?=$|\s+(?:named|called|from|in|on|about|with|that|which|bigger|larger|smaller|over|under|modified|changed|older|newer|between|containing)\b)/;
/** A kind of file, which says enough for the verbs that nothing else takes. */
const KIND_WORD =
  /\b(?:documents?|docs?|pdfs?|spreadsheets?|presentations?|slides?|photos?|pictures?|images?|videos?|movies?|songs?|music|audio|zips?|archives?|installers?|screenshots?)\b/;
/** "pictures of cats", "videos about rust": what is asked for is on the web, unless the words say that it is a file of the user's. */
const ABOUT_SOMETHING =
  /\b(?:photos?|pictures?|images?|videos?|movies?|songs?|music)\s+(?:of|about)\b/;
/** A place on the internet, named: whatever else is said, it is a request for the web. */
export const NAMES_THE_WEB =
  /^(?:the\s+)?(?:web|internet|online|google|bing|youtube)\b|\b(?:on|in|using|with|via|through)\s+(?:the\s+)?(?:web|internet|google|bing|youtube)\b|\bonline\b/;

function searchRequest(text: string): { request: string; score: number } | null {
  const plain = PLAIN_VERB.exec(text)?.[1];
  const shared = plain === undefined ? SHARED_VERB.exec(text)?.[1] : undefined;
  const request = plain ?? shared;
  if (request === undefined || NAMES_THE_WEB.test(request)) return null;
  const strong =
    PLACE_SIGNALS.some((signal) => signal.test(request)) ||
    (plain === undefined ? FILE_WORD_SHARED : FILE_WORD_PLAIN).test(request);
  if (ABOUT_SOMETHING.test(request) && !strong) return null;
  if (strong) return { request, score: 0.96 };
  return plain !== undefined && KIND_WORD.test(request) ? { request, score: 0.9 } : null;
}

export const searchFilesCommand = defineCommand<{ request: string }>({
  id: 'search-files',
  number: 50,
  group: 'productivity',
  title: 'Find files and folders',
  icon: 'search',
  examples: [
    'Find PDFs about taxes from last month',
    'Find large videos in my downloads',
    'Find files named budget',
  ],

  match(input) {
    const found = searchRequest(input.text);
    return found === null ? null : { slots: { request: found.request }, score: found.score };
  },

  async run({ request }, ctx) {
    const files = ctx.services.tools?.files;
    if (files === undefined) return { cards: [refusalCard(ctx, 'off')] };
    const query = parseFileQuery(request, ctx.now);
    if (isEmptyFileQuery(query)) {
      return {
        cards: [
          statusCard(ctx, {
            tone: 'neutral',
            icon: 'search',
            title: 'What should I look for?',
            detail:
              'Say part of the name, a kind of file, when it changed or how big it is, for example "find PDFs about taxes from last month".',
          }),
        ],
        speech: 'What should I look for?',
      };
    }
    const attempt = await files.search(query, MAX_LISTED, ctx.signal);
    if (!attempt.ok) return { cards: [refusalCard(ctx, attempt.reason)] };
    const { found } = attempt.value;
    const listed: Listed[] = found.map((file) => ({ path: file.path, kind: file.kind ?? 'file' }));
    return {
      cards: searchCards(ctx, attempt.value),
      // What is shown is what the numbers of the next words mean ("open 2"): the lists of earlier answers are left behind.
      ...(listed.length === 0 ? {} : { context: { found: listed } }),
      speech:
        found.length === 0
          ? 'I found nothing.'
          : `I found ${found.length === 1 ? 'one match' : `${found.length} matches`}. They are on the screen.`,
    };
  },
});

// ---------------------------------------------------------------------------------------------------------------------
// "open 2", "show 3 in explorer": what the last search showed
// ---------------------------------------------------------------------------------------------------------------------

const ORDINALS: Readonly<Record<string, number>> = {
  first: 1,
  second: 2,
  third: 3,
  fourth: 4,
  fifth: 5,
  sixth: 6,
  seventh: 7,
  eighth: 8,
  ninth: 9,
  tenth: 10,
  '1st': 1,
  '2nd': 2,
  '3rd': 3,
  '4th': 4,
  '5th': 5,
  '6th': 6,
  '7th': 7,
  '8th': 8,
  '9th': 9,
  '10th': 10,
};
export const WHICH = String.raw`(\d{1,2}|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|1st|2nd|3rd|[4-9]th|10th)`;
const NOUN = String.raw`(?:(?:file|folder|result|match|number|no\.?|item)\s+)?(?:#\s*)?`;
const TRAILER = String.raw`(?:\s+(?:one|file|folder|result|match))?`;
const OPEN_WHICH = new RegExp(
  String.raw`^(?:open|launch|start)\s+(?:(?:the|that)\s+)?${NOUN}${WHICH}${TRAILER}$`,
);
const SHOW_WHICH = new RegExp(
  String.raw`^(?:show|reveal|locate|find|display)\s+(?:(?:the|that)\s+)?${NOUN}${WHICH}${TRAILER}\s+(?:in|on|with)\s+(?:file\s+)?explorer$`,
);
const OPEN_IT = /^(?:open|launch|start)\s+(?:it|that|that one|that file|the file|the result)$/;
const SHOW_IT =
  /^(?:show|reveal|locate|find|display)\s+(?:it|that|that one|that file|the file|the result)\s+(?:in|on|with)\s+(?:file\s+)?explorer$/;

export function whichOf(word: string | undefined): number | null {
  if (word === undefined) return null;
  const number = ORDINALS[word] ?? Number(word);
  return Number.isInteger(number) && number > 0 ? number : null;
}

/** The commands whose answer shows a list of files that the next words may name by number. */
const LISTING: ReadonlySet<string> = new Set([
  'search-files',
  'found-file',
  'summarize-document',
  'search-everything',
]);

/** The list that the last answer showed, while it is fresh: only the answer right before this one, so that "open 2" never means a list from long ago. */
export function lastListed(ctx: ParseContext): Listed[] | null {
  const last = ctx.turns.at(-1);
  if (last === undefined || last.commandId === null || !LISTING.has(last.commandId)) return null;
  if (ctx.now.getTime() - last.at > FRESH_MS) return null;
  const found = last.context?.['found'];
  if (!Array.isArray(found)) return null;
  const listed: Listed[] = [];
  for (const entry of found as unknown[]) {
    if (typeof entry !== 'object' || entry === null) return null;
    const { path, kind } = entry as { path?: unknown; kind?: unknown };
    if (typeof path !== 'string' || (kind !== 'file' && kind !== 'folder')) return null;
    listed.push({ path, kind });
  }
  return listed.length === 0 ? null : listed;
}

interface FoundSlots {
  action: 'open' | 'reveal';
  /** Which one of the list, counted from 1 as it was said. */
  number: number;
  /** What it is, taken from the list when the words were read, so that nothing else can be meant by the number. */
  entry: Listed | null;
  /** The whole list, to go on with: "open 3" after "open 2". */
  listed: Listed[];
}

export const foundFileCommand = defineCommand<FoundSlots>({
  id: 'found-file',
  number: 51,
  group: 'productivity',
  title: 'Open a file that was found',
  icon: 'search',
  // It answers what a search showed, so there is nothing to say to it that stands alone.
  examples: [],

  match(input, ctx) {
    const listed = lastListed(ctx);
    if (listed === null) return null;
    let action: FoundSlots['action'] | null = null;
    let number: number | null = null;
    const open = OPEN_WHICH.exec(input.text);
    const show = SHOW_WHICH.exec(input.text);
    if (open !== null) {
      action = 'open';
      number = whichOf(open[1]);
    } else if (show !== null) {
      action = 'reveal';
      number = whichOf(show[1]);
    } else if (listed.length === 1 && OPEN_IT.test(input.text)) {
      action = 'open';
      number = 1;
    } else if (listed.length === 1 && SHOW_IT.test(input.text)) {
      action = 'reveal';
      number = 1;
    }
    if (action === null || number === null) return null;
    return { slots: { action, number, entry: listed[number - 1] ?? null, listed }, score: 0.97 };
  },

  async run({ action, number, entry, listed }, ctx) {
    const files = ctx.services.tools?.files;
    if (files === undefined) return { cards: [refusalCard(ctx, 'off')] };
    if (entry === null) {
      return {
        cards: [
          statusCard(ctx, {
            tone: 'warning',
            icon: 'search',
            title: `There is no number ${number} in that list`,
            detail: `It has ${listed.length === 1 ? 'one entry' : `${listed.length} entries`}.`,
          }),
        ],
        context: { found: listed },
      };
    }
    // A folder is shown, and never opened: Windows would open it as any program, and there is nothing in it that the user chose.
    const reveal = action === 'reveal' || entry.kind === 'folder';
    const attempt: Attempt<boolean> = reveal
      ? await files.reveal(entry.path, ctx.signal)
      : await files.open(entry.path, ctx.signal);
    if (!attempt.ok) return { cards: [refusalCard(ctx, attempt.reason)] };
    const name = shownText(entry.path.split(/[\\/]/).at(-1) ?? entry.path, 60);
    const done = attempt.value;
    return {
      cards: [
        done
          ? statusCard(ctx, {
              tone: 'success',
              icon: 'search',
              title: reveal ? `Showing ${name} in File Explorer` : `Opened ${name}`,
            })
          : statusCard(ctx, {
              tone: 'error',
              icon: 'error',
              title: `I couldn't ${reveal ? 'show' : 'open'} ${name}`,
              detail: reveal
                ? 'It may have moved, or it is not in one of the folders that I look in.'
                : 'It may have moved, or it is not a kind of file that I open (a document, a picture, sound or video).',
            }),
      ],
      context: { found: listed },
      ...(done ? { autoCloseMs: 1500 } : {}),
    };
  },
});
