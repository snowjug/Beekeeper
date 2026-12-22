/**
 * What a request for files and folders comes to, in plain words: "pdfs about taxes from last month in downloads", "large videos", "folders called
 * projects". It is read by rules and no model, so it works with no network, costs nothing and reads the same thing the same way. The result is a
 * `FileQuery`: the words that a name must hold, the kinds of file, when it changed, how big it is and where to look. What a request asks for is told
 * back in words (`describeFileQuery`), so that the person can see what was understood before they trust what was found.
 *
 * Time is read in the time zone of the PC. A week begins on Monday. A month or a year without a year, or a month, in the future is the one that last
 * was. A name is whatever is left once the words of a place, a time, a size and a kind have been taken out; the words after "named" or "called" are
 * the name as they stand (a kind that is part of a name stays part of it). No time, size or place is read in the name itself, which is what is in
 * quotes after "named", or runs to a word that ends as a file does ("large report.pdf"), or else is the first word after it.
 */
import {
  extensionOfFileName,
  extensionsOfKind,
  FILE_KIND_NAMES,
  type FileKindName,
} from './fileKinds';
import { stripHidden } from '../../guardian/text';

export interface FileQuery {
  /** The words that the name must hold, all of them (lower case, at most `MAX_WORDS`). */
  words: string[];
  /** The kinds of file that were named. */
  kinds: FileKindName[];
  /** What the extension of a file must be one of (lower case, with the dot): the extensions of the kinds and those that were typed. None: any. */
  extensions: string[];
  /** What may be found. A request that asks about a kind, a size or a place in time is about files. */
  include: 'files' | 'folders' | 'both';
  /** Epoch milliseconds: a file changed at this moment or later. */
  modifiedAfter?: number;
  /** Epoch milliseconds: a file changed before this moment. */
  modifiedBefore?: number;
  /** A file is at least so many bytes, and at most so many. */
  minBytes?: number;
  maxBytes?: number;
  /** The name of the folder to look in (`downloads`): the places that are searched are the folders of the user, and this narrows them. */
  root?: string;
}

/** What a request may be given besides its words: each is optional, and each replaces (or adds to) what the words came to. */
export interface FileFilters {
  kind?: FileKindName;
  /** The name of a folder to look in: `downloads`. */
  folder?: string;
  /** A day, as `2026-11-02`: a file changed on that day or later. */
  changedAfter?: string;
  /** A day, as `2026-11-02`: a file changed before that day began. */
  changedBefore?: string;
  largerThanMB?: number;
  smallerThanMB?: number;
  only?: 'files' | 'folders';
}

/** The start of a day written `2026-11-02`, in the time zone of the PC, or undefined for what is no day of the calendar. */
function startOfWrittenDay(text: string | undefined): number | undefined {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text ?? '');
  if (parts === null) return undefined;
  const [year, month, date] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
  const day = new Date(year, month - 1, date);
  // A day that the calendar does not have (the 31st of February) rolls over into another: it is no day.
  return day.getFullYear() === year && day.getMonth() === month - 1 && day.getDate() === date
    ? day.getTime()
    : undefined;
}

/** A request with filters applied to it, as a request of its own: the one that it was given is left as it was. */
export function refineFileQuery(query: FileQuery, filters: FileFilters): FileQuery {
  const refined: FileQuery = {
    ...query,
    words: [...query.words],
    kinds: [...query.kinds],
    extensions: [...query.extensions],
  };
  if (filters.kind !== undefined) {
    if (!refined.kinds.includes(filters.kind)) refined.kinds.push(filters.kind);
    for (const extension of extensionsOfKind(filters.kind)) {
      if (!refined.extensions.includes(extension)) refined.extensions.push(extension);
    }
  }
  if (filters.folder !== undefined) refined.root = filters.folder;
  const after = startOfWrittenDay(filters.changedAfter);
  const before = startOfWrittenDay(filters.changedBefore);
  // As a whole: a filter replaces a bound of the words that would leave nothing between them.
  takeSpan(refined, {
    ...(after === undefined ? {} : { after }),
    ...(before === undefined ? {} : { before }),
  });
  if (filters.largerThanMB !== undefined) refined.minBytes = Math.round(filters.largerThanMB * MB);
  if (filters.smallerThanMB !== undefined) {
    refined.maxBytes = Math.round(filters.smallerThanMB * MB);
  }
  if (filters.only !== undefined) refined.include = filters.only;
  // A kind, an extension or a size is a thing that only a file has.
  if (
    refined.extensions.length > 0 ||
    refined.minBytes !== undefined ||
    refined.maxBytes !== undefined
  ) {
    refined.include = 'files';
  }
  return refined;
}

/** What a request may come to at most: no more words than this, none longer than this. */
export const MAX_WORDS = 8;
export const MAX_WORD_CHARS = 40;
const MAX_INPUT_CHARS = 400;

export function emptyFileQuery(): FileQuery {
  return { words: [], kinds: [], extensions: [], include: 'both' };
}

// ---------------------------------------------------------------------------------------------------------------------
// Time, in the time zone of the PC
// ---------------------------------------------------------------------------------------------------------------------

const startOfDay = (date: Date): Date =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate());
const addDays = (date: Date, days: number): Date =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
/** A month later or earlier, on the same day of the month, or on the last day of a month that is shorter. */
function addMonths(date: Date, months: number): Date {
  const first = new Date(date.getFullYear(), date.getMonth() + months, 1);
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  return new Date(first.getFullYear(), first.getMonth(), Math.min(date.getDate(), last));
}
const startOfWeek = (date: Date): Date => addDays(startOfDay(date), -((date.getDay() + 6) % 7));
const startOfMonth = (year: number, month: number): Date => new Date(year, month, 1);

const MONTHS: Readonly<Record<string, number>> = {
  january: 0,
  jan: 0,
  february: 1,
  feb: 1,
  march: 2,
  mar: 2,
  april: 3,
  apr: 3,
  may: 4,
  june: 5,
  jun: 5,
  july: 6,
  jul: 6,
  august: 7,
  aug: 7,
  september: 8,
  sept: 8,
  sep: 8,
  october: 9,
  oct: 9,
  november: 10,
  nov: 10,
  december: 11,
  dec: 11,
};
const MONTH =
  'january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec';
const FIRST_YEAR = 1990;
const LAST_YEAR = 2100;

type Unit = 'hour' | 'day' | 'week' | 'month' | 'year';

/** The moment that is `count` of a unit before now: the start of that day for days and longer, the very time for hours. */
function ago(now: Date, count: number, unit: Unit): number {
  const today = startOfDay(now);
  switch (unit) {
    case 'hour':
      return now.getTime() - count * 3_600_000;
    case 'day':
      return addDays(today, -count).getTime();
    case 'week':
      return addDays(today, -7 * count).getTime();
    case 'month':
      return addMonths(today, -count).getTime();
    case 'year':
      return addMonths(today, -12 * count).getTime();
  }
}

function unitOf(word: string): Unit {
  return word.replace(/s$/, '') as Unit;
}

/** The month and year that the words name, as the first moment of the month: a month with no year is the last one that began, before or at now. */
function monthStart(name: string, year: string | undefined, now: Date): Date | null {
  const month = MONTHS[name];
  if (month === undefined) return null;
  if (year !== undefined) {
    const number = Number(year);
    return number >= FIRST_YEAR && number <= LAST_YEAR ? startOfMonth(number, month) : null;
  }
  const thisYear = startOfMonth(now.getFullYear(), month);
  return thisYear.getTime() <= now.getTime()
    ? thisYear
    : startOfMonth(now.getFullYear() - 1, month);
}

interface Span {
  after?: number;
  before?: number;
}

/** What a period that is named covers: from the first moment of it up to, not including, the first moment of the next. */
function span(start: Date, next: Date): Span {
  return { after: start.getTime(), before: next.getTime() };
}

/** What a word of a time that is relative to today ("today", "yesterday") covers. */
function dayOf(word: string, now: Date): Span {
  const today = startOfDay(now);
  return word === 'today' ? span(today, addDays(today, 1)) : span(addDays(today, -1), today);
}

function periodOf(which: string, unit: string, now: Date): Span {
  const offset = which === 'this' ? 0 : -1;
  switch (unit) {
    case 'week': {
      const start = addDays(startOfWeek(now), 7 * offset);
      return span(start, addDays(start, 7));
    }
    case 'month':
      return span(
        startOfMonth(now.getFullYear(), now.getMonth() + offset),
        startOfMonth(now.getFullYear(), now.getMonth() + offset + 1),
      );
    default:
      return span(
        startOfMonth(now.getFullYear() + offset, 0),
        startOfMonth(now.getFullYear() + offset + 1, 0),
      );
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Sizes
// ---------------------------------------------------------------------------------------------------------------------

const KB = 1024;
const MB = KB * 1024;
const GB = MB * 1024;
const NUMBER = String.raw`(\d{1,7}(?:\.\d{1,3})?)`;
const SIZE_UNIT = 'kilobytes?|megabytes?|gigabytes?|kib|mib|gib|kb|mb|gb|bytes?';
const LARGE = 100 * MB;
const HUGE = GB;

function bytesOf(amount: string, unit: string): number {
  const number = Number(amount);
  const first = unit[0];
  const scale = first === 'k' ? KB : first === 'm' ? MB : first === 'g' ? GB : 1;
  return Math.round(number * scale);
}

// ---------------------------------------------------------------------------------------------------------------------
// What the words of a name may be, and what they are not
// ---------------------------------------------------------------------------------------------------------------------

/** What a kind is called, in the singular and the plural. */
const KIND_WORDS: Readonly<Record<string, FileKindName>> = {
  document: 'document',
  documents: 'document',
  doc: 'document',
  docs: 'document',
  spreadsheet: 'spreadsheet',
  spreadsheets: 'spreadsheet',
  excel: 'spreadsheet',
  workbook: 'spreadsheet',
  workbooks: 'spreadsheet',
  presentation: 'presentation',
  presentations: 'presentation',
  slide: 'presentation',
  slides: 'presentation',
  slideshow: 'presentation',
  slideshows: 'presentation',
  powerpoint: 'presentation',
  deck: 'presentation',
  decks: 'presentation',
  image: 'image',
  images: 'image',
  photo: 'image',
  photos: 'image',
  picture: 'image',
  pictures: 'image',
  pic: 'image',
  pics: 'image',
  screenshot: 'image',
  screenshots: 'image',
  video: 'video',
  videos: 'video',
  movie: 'video',
  movies: 'video',
  film: 'video',
  films: 'video',
  song: 'audio',
  songs: 'audio',
  music: 'audio',
  audio: 'audio',
  zip: 'archive',
  zips: 'archive',
  archive: 'archive',
  archives: 'archive',
  installer: 'installer',
  installers: 'installer',
};

/** The extensions that are named by themselves ("pdfs", "docx files"): a PDF is a kind of document, and is also what people ask for by its own name. */
const EXTENSION_WORDS: ReadonlySet<string> = new Set([
  'pdf',
  'docx',
  'xlsx',
  'pptx',
  'xls',
  'ppt',
  'csv',
  'txt',
  'rtf',
  'png',
  'jpg',
  'jpeg',
  'gif',
  'mp3',
  'mp4',
  'wav',
  'mov',
  'mkv',
  'exe',
  'msi',
]);

const TYPED_EXTENSION = /^\*?(\.[a-z0-9]{1,8})$/;

/** Words that say what is asked and not what the name is. */
const STOP_WORDS: ReadonlySet<string> = new Set([
  'a',
  'an',
  'the',
  'my',
  'our',
  'your',
  'any',
  'all',
  'some',
  'every',
  'each',
  'file',
  'files',
  'folder',
  'folders',
  'directory',
  'directories',
  'named',
  'called',
  'name',
  'names',
  'with',
  'in',
  'on',
  'at',
  'from',
  'of',
  'for',
  'about',
  'that',
  'which',
  'this',
  'these',
  'those',
  'i',
  'me',
  'show',
  'find',
  'search',
  'look',
  'locate',
  'list',
  'where',
  'is',
  'are',
  'was',
  'were',
  'did',
  'do',
  'does',
  'have',
  'has',
  'had',
  'what',
  'whats',
  "what's",
  'please',
  'last',
  'ending',
  'ends',
  'and',
  'or',
  'to',
  'it',
  'there',
  'changed',
  'modified',
  'edited',
  'created',
  'saved',
  'updated',
  'anything',
  'something',
  'everything',
  'stuff',
  'up',
]);
const ARTICLES: ReadonlySet<string> = new Set(['a', 'an', 'the', 'my', 'our', 'your']);

const edge = /^[^\p{L}\p{N}.*_-]+|[^\p{L}\p{N}_-]+$/gu;

function tidyWord(word: string): string {
  return word.replace(edge, '').slice(0, MAX_WORD_CHARS);
}

function cut(text: string, match: RegExpExecArray): string {
  return `${text.slice(0, match.index)} ${text.slice(match.index + match[0].length)}`;
}

// ---------------------------------------------------------------------------------------------------------------------
// The reading
// ---------------------------------------------------------------------------------------------------------------------

type Take = (text: string) => string;

function sizes(query: FileQuery): Take {
  return (text) => {
    let rest = text;
    const between = new RegExp(
      String.raw`\bbetween\s+${NUMBER}\s*(${SIZE_UNIT})?\s+and\s+${NUMBER}\s*(${SIZE_UNIT})\b`,
    ).exec(rest);
    if (between !== null) {
      const unit = between[4] ?? 'mb';
      query.minBytes = bytesOf(between[1] ?? '0', between[2] ?? unit);
      query.maxBytes = bytesOf(between[3] ?? '0', unit);
      rest = cut(rest, between);
    }
    const least = new RegExp(
      String.raw`\b(?:(?:bigger|larger|greater|more|heavier)(?:\s+than)?|over|above|at\s+least)\s+${NUMBER}\s*(${SIZE_UNIT})\b`,
    ).exec(rest);
    if (least !== null) {
      query.minBytes = bytesOf(least[1] ?? '0', least[2] ?? '');
      rest = cut(rest, least);
    }
    const most = new RegExp(
      String.raw`\b(?:(?:smaller|less|lighter)(?:\s+than)?|under|below|at\s+most)\s+${NUMBER}\s*(${SIZE_UNIT})\b`,
    ).exec(rest);
    if (most !== null) {
      query.maxBytes = bytesOf(most[1] ?? '0', most[2] ?? '');
      rest = cut(rest, most);
    }
    const huge = /\bhuge\b/.exec(rest);
    if (huge !== null) {
      query.minBytes ??= HUGE;
      rest = cut(rest, huge);
    }
    const large = /\b(?:large|big)\b/.exec(rest);
    if (large !== null) {
      query.minBytes ??= LARGE;
      rest = cut(rest, large);
    }
    return rest;
  };
}

/**
 * Takes what a phrase of time covers. When it would leave no moment between the two ends (it contradicts a phrase that was read before it), it replaces
 * what was known. The phrases that count from today are read before those that name a month or a year, so a date that is named wins over "last week".
 */
function takeSpan(query: FileQuery, found: Span): void {
  const after = found.after ?? query.modifiedAfter;
  const before = found.before ?? query.modifiedBefore;
  if (after !== undefined && before !== undefined && after >= before) {
    delete query.modifiedAfter;
    delete query.modifiedBefore;
  }
  if (found.after !== undefined) query.modifiedAfter = found.after;
  if (found.before !== undefined) query.modifiedBefore = found.before;
}

function times(query: FileQuery, now: Date): Take {
  const set = (found: Span): void => takeSpan(query, found);
  return (text) => {
    let rest = text;
    const counted = new RegExp(
      String.raw`\b(?:(?:in|from|during|within|over)\s+)?(?:the\s+)?(?:last|past)\s+(\d{1,3})\s+(hours?|days?|weeks?|months?|years?)\b`,
    ).exec(rest);
    if (counted !== null) {
      set({ after: ago(now, Number(counted[1]), unitOf(counted[2] ?? 'day')) });
      rest = cut(rest, counted);
    }
    const older = /\b(?:older|earlier)\s+than\s+(\d{1,3})\s+(days?|weeks?|months?|years?)\b/.exec(
      rest,
    );
    if (older !== null) {
      set({ before: ago(now, Number(older[1]), unitOf(older[2] ?? 'day')) });
      rest = cut(rest, older);
    }
    const named = /\b(?:(from|in|during|of|since)\s+)?(today|yesterday)\b/.exec(rest);
    if (named !== null) {
      const covered = dayOf(named[2] ?? 'today', now);
      set(named[1] === 'since' ? { after: covered.after } : covered);
      rest = cut(rest, named);
    }
    const period =
      /\b(?:(from|in|during|of|since)\s+)?(this|last|previous)\s+(week|month|year)\b/.exec(rest);
    if (period !== null) {
      const covered = periodOf(period[2] === 'this' ? 'this' : 'last', period[3] ?? 'week', now);
      set(period[1] === 'since' ? { after: covered.after } : covered);
      rest = cut(rest, period);
    }
    // "from march", "in march 2025", "since 2023", "before june", "after june 2025": a month that has the preposition of a time or a year after it is a month.
    const placed = new RegExp(
      String.raw`\b(from|in|during|of|since|before|after|until)\s+(?:the\s+)?(?:(${MONTH})(?:\s+(\d{4}))?|(\d{4}))\b`,
    ).exec(rest);
    if (placed !== null) {
      const covered = placedSpan(placed[1] ?? 'in', placed[2], placed[3], placed[4], now);
      if (covered !== null) {
        set(covered);
        rest = cut(rest, placed);
      }
    }
    const dated = new RegExp(String.raw`\b(${MONTH})\s+(\d{4})\b`).exec(rest);
    if (dated !== null) {
      const start = monthStart(dated[1] ?? '', dated[2], now);
      if (start !== null) {
        set(span(start, startOfMonth(start.getFullYear(), start.getMonth() + 1)));
        rest = cut(rest, dated);
      }
    }
    const recent = /\b(?:recent|recently)\b/.exec(rest);
    if (recent !== null) {
      const after = ago(now, 7, 'day');
      // The vaguest of them all: it gives way to a date that it contradicts, though it is read last.
      if (query.modifiedBefore === undefined || after < query.modifiedBefore) set({ after });
      rest = cut(rest, recent);
    }
    return rest;
  };
}

/** What "in march", "since 2023", "before june 2025" cover, or null for a year that is no year. */
function placedSpan(
  preposition: string,
  month: string | undefined,
  monthYear: string | undefined,
  year: string | undefined,
  now: Date,
): Span | null {
  let start: Date | null;
  let next: Date;
  if (month !== undefined) {
    start = monthStart(month, monthYear, now);
    if (start === null) return null;
    next = startOfMonth(start.getFullYear(), start.getMonth() + 1);
  } else {
    const number = Number(year);
    if (number < FIRST_YEAR || number > LAST_YEAR) return null;
    start = startOfMonth(number, 0);
    next = startOfMonth(number + 1, 0);
  }
  switch (preposition) {
    case 'since':
      return { after: start.getTime() };
    case 'after':
      return { after: next.getTime() };
    case 'before':
      return { before: start.getTime() };
    case 'until':
      return { before: next.getTime() };
    default:
      return span(start, next);
  }
}

const ROOT =
  /\b(?:in|inside|under|on|from|within)\s+(?:(?:my|the|your)\s+)?(documents|downloads|desktop|pictures|videos|music)(?:\s+folder)?\b/;

/** What introduces a name: "named budget", "called report.pdf". Not "called.pdf", which is a name itself. */
const INTRODUCES_NAME = /\b(?:named|called)(?=\s|["'“‘]|$)/;
/** A name that the request put in quotes. */
const QUOTED_NAME = /^\s*(?:["“]([^"”]*)["”]|['‘]([^'’]*)['’](?=\s|$))/;
/** A word that ends as the name of a file does, with a letter in what follows the dot: "month.pdf", and not "1.5" or "*.xlsx". */
const FILE_NAME_END = /[^\s.*]\.(?=[a-z0-9]*[a-z])[a-z0-9]{1,8}[^\p{L}\p{N}]*$/u;
/** "1.5mb" ends like that too, and is a size. */
const SIZE_WORD = new RegExp(String.raw`^${NUMBER}(?:${SIZE_UNIT})\b`);

/** The name that follows "named" or "called", taken out of the text so that nothing in it is read as a time, a size or a place. */
function takeName(text: string): { rest: string; name: string } {
  const introducer = INTRODUCES_NAME.exec(text);
  if (introducer === null) return { rest: text, name: '' };
  const start = introducer.index + introducer[0].length;
  const tail = text.slice(start);
  const quoted = QUOTED_NAME.exec(tail);
  let taken: number;
  let name: string;
  if (quoted !== null) {
    taken = quoted[0].length;
    name = quoted[1] ?? quoted[2] ?? '';
  } else {
    const tokens = [...tail.matchAll(/\S+/g)].filter(([token]) => !ARTICLES.has(token));
    const last =
      tokens.find(([token]) => FILE_NAME_END.test(token) && !SIZE_WORD.test(token)) ?? tokens[0];
    taken = last === undefined ? 0 : last.index + last[0].length;
    name = tail.slice(0, taken);
  }
  return { rest: `${text.slice(0, start)} ${tail.slice(taken)}`, name };
}

/** What the words of a request come to. Never throws, whatever it is given. */
export function parseFileQuery(raw: string, now: Date): FileQuery {
  const query = emptyFileQuery();
  const asked = takeName(
    ` ${stripHidden(raw).normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, MAX_INPUT_CHARS)} `,
  );
  let text = asked.rest;

  text = sizes(query)(text);
  text = times(query, now)(text);
  const root = ROOT.exec(text);
  if (root !== null) {
    query.root = root[1];
    text = cut(text, root);
  }

  // What follows "named" or "called" is the name as it stands: a kind in it stays part of the name.
  const [before = '', ...afterParts] = text.split(INTRODUCES_NAME);
  const after = [asked.name, ...afterParts].join(' ');
  const words: string[] = [];
  const extensions = new Set<string>();
  const kinds = new Set<FileKindName>();
  let sawFiles = false;
  let sawFolders = false;

  for (const token of before.split(' ')) {
    if (token === '') continue;
    const typed = TYPED_EXTENSION.exec(token);
    if (typed !== null) {
      extensions.add(typed[1] ?? '');
      continue;
    }
    const word = tidyWord(token);
    if (word === '') continue;
    if (word === 'file' || word === 'files') sawFiles = true;
    if (word === 'folder' || word === 'folders') sawFolders = true;
    const extension = EXTENSION_WORDS.has(word)
      ? word
      : EXTENSION_WORDS.has(word.replace(/s$/, ''))
        ? word.replace(/s$/, '')
        : null;
    if (extension !== null) {
      extensions.add(`.${extension}`);
      continue;
    }
    const kind = Object.hasOwn(KIND_WORDS, word) ? KIND_WORDS[word] : undefined;
    if (kind !== undefined) {
      kinds.add(kind);
      if (word === 'screenshot' || word === 'screenshots') words.push('screenshot');
      continue;
    }
    if (!STOP_WORDS.has(word)) words.push(word);
  }
  for (const token of after.split(' ')) {
    const word = tidyWord(token);
    if (word !== '' && !ARTICLES.has(word)) words.push(word);
  }

  for (const kind of FILE_KIND_NAMES) {
    if (!kinds.has(kind)) continue;
    query.kinds.push(kind);
    for (const extension of extensionsOfKind(kind)) extensions.add(extension);
  }
  query.extensions = [...extensions];
  query.words = [...new Set(words)].slice(0, MAX_WORDS);

  const bySize = query.minBytes !== undefined || query.maxBytes !== undefined;
  if (query.extensions.length > 0 || bySize) query.include = 'files';
  else if (sawFiles && sawFolders) query.include = 'both';
  else if (sawFolders) query.include = 'folders';
  else if (sawFiles) query.include = 'files';
  return query;
}

// ---------------------------------------------------------------------------------------------------------------------
// Whether a file is what was asked for
// ---------------------------------------------------------------------------------------------------------------------

export interface FileEntry {
  name: string;
  kind: 'file' | 'folder';
  /** Only a file has a size. */
  sizeBytes: number;
  /** Epoch milliseconds. */
  modifiedAt: number;
}

/** Names that have nothing to fold: printable ASCII is only put in lower case. */
const PRINTABLE_ASCII = /^[ -~]*$/;

/**
 * A text as names and requests are compared: in lower case, composed in one way, and without the accents of Latin letters, so that "cafe" finds
 * "Café" and a name that a disk keeps in pieces (an e, and the accent after it) is found by the letter that is typed. Letters of other scripts keep
 * their marks: "й" is not "и", and another vowel sign of Hindi is another word.
 */
export function foldName(text: string): string {
  const lower = text.toLowerCase();
  if (PRINTABLE_ASCII.test(lower)) return lower;
  return lower
    .normalize('NFD')
    .replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
    .normalize('NFKC');
}

/** Whether a name has every word of the request and, when the request names extensions, one of them. */
export function matchesName(query: FileQuery, name: string): boolean {
  const folded = foldName(name);
  if (!query.words.every((word) => folded.includes(foldName(word)))) return false;
  if (query.extensions.length === 0) return true;
  const extension = extensionOfFileName(name);
  return extension !== null && query.extensions.includes(extension);
}

/** Whether a request asks for nothing that a file could be told from another by: it would be every file there is. */
export function isEmptyFileQuery(query: FileQuery): boolean {
  return (
    query.words.length === 0 &&
    query.extensions.length === 0 &&
    query.modifiedAfter === undefined &&
    query.modifiedBefore === undefined &&
    query.minBytes === undefined &&
    query.maxBytes === undefined &&
    query.include !== 'folders'
  );
}

/** Whether a file or a folder is what the request asks for. */
export function matchesFileQuery(query: FileQuery, entry: FileEntry): boolean {
  if (entry.kind === 'folder') {
    // A folder answers a request that is about names, and one that asks for folders; never one about kinds, sizes or files.
    if (query.include === 'files') return false;
    if (query.include === 'both' && query.words.length === 0) return false;
  } else if (query.include === 'folders') {
    return false;
  }
  if (!matchesName(query, entry.name)) return false;
  if (query.modifiedAfter !== undefined && entry.modifiedAt < query.modifiedAfter) return false;
  if (query.modifiedBefore !== undefined && entry.modifiedAt >= query.modifiedBefore) return false;
  if (entry.kind === 'file') {
    if (query.minBytes !== undefined && entry.sizeBytes < query.minBytes) return false;
    if (query.maxBytes !== undefined && entry.sizeBytes > query.maxBytes) return false;
  }
  return true;
}

/** How well a name answers the words of a request: the whole name, then its beginning, then each word that stands as a word of its own. */
export function rankName(query: Pick<FileQuery, 'words'>, name: string): number {
  if (query.words.length === 0) return 0;
  const lower = foldName(name);
  const words = query.words.map(foldName);
  const stem =
    lower.includes('.') && extensionOfFileName(name) !== null
      ? lower.slice(0, lower.lastIndexOf('.'))
      : lower;
  let score = 0;
  if (stem.replace(/[\s._-]+/g, ' ').trim() === words.join(' ')) score += 4;
  if (lower.startsWith(words[0] ?? '')) score += 2;
  for (const word of words) {
    const at = lower.indexOf(word);
    if (at === 0 || (at > 0 && !/[\p{L}\p{N}]/u.test(lower[at - 1] ?? ''))) score += 1;
  }
  return score;
}

// ---------------------------------------------------------------------------------------------------------------------
// What was understood, in words
// ---------------------------------------------------------------------------------------------------------------------

const dayText = (moment: number): string =>
  new Date(moment).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

export function sizeText(bytes: number): string {
  if (bytes < KB) return `${bytes} B`;
  if (bytes < MB) return `${Math.round(bytes / KB)} KB`;
  if (bytes < GB) return `${trim(bytes / MB)} MB`;
  return `${trim(bytes / GB)} GB`;
}
const trim = (value: number): string => String(Math.round(value * 10) / 10);

/** What a time that was asked for is, in words: a whole month, a whole year, a day, or the moments at its ends. */
function whenText(after: number | undefined, before: number | undefined): string | null {
  if (after === undefined && before === undefined) return null;
  if (after !== undefined && before !== undefined) {
    const start = new Date(after);
    const end = new Date(before);
    const first = start.getDate() === 1 && start.getHours() === 0;
    if (
      first &&
      start.getMonth() === 0 &&
      end.getFullYear() === start.getFullYear() + 1 &&
      end.getMonth() === 0 &&
      end.getDate() === 1
    ) {
      return `changed in ${start.getFullYear()}`;
    }
    if (
      first &&
      end.getTime() === startOfMonth(start.getFullYear(), start.getMonth() + 1).getTime()
    ) {
      return `changed in ${start.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}`;
    }
    if (end.getTime() === addDays(start, 1).getTime()) return `changed on ${dayText(after)}`;
    if (end.getTime() === addDays(start, 7).getTime() && start.getDay() === 1) {
      return `changed in the week of ${dayText(after)}`;
    }
    return `changed between ${dayText(after)} and ${dayText(before)}`;
  }
  return after === undefined
    ? `last changed before ${dayText(before ?? 0)}`
    : `changed since ${dayText(after)}`;
}

/** The request, as it was understood: what is asked for, by name, size, time and place. */
export function describeFileQuery(query: FileQuery): string {
  const covered = new Set(query.kinds.flatMap((kind) => extensionsOfKind(kind)));
  const typed = query.extensions.filter((extension) => !covered.has(extension));
  const labels = [...query.kinds, ...typed.map((extension) => extension.slice(1).toUpperCase())];
  const noun =
    labels.length > 0
      ? `${labels.join(' or ')} files`
      : query.include === 'folders'
        ? 'folders'
        : query.include === 'files'
          ? 'files'
          : 'files and folders';
  const clauses: string[] = [];
  if (query.words.length > 0) clauses.push(`named "${query.words.join(' ')}"`);
  const { minBytes, maxBytes } = query;
  if (minBytes !== undefined && maxBytes !== undefined) {
    clauses.push(`between ${sizeText(minBytes)} and ${sizeText(maxBytes)}`);
  } else if (minBytes !== undefined) clauses.push(`of at least ${sizeText(minBytes)}`);
  else if (maxBytes !== undefined) clauses.push(`of at most ${sizeText(maxBytes)}`);
  const when = whenText(query.modifiedAfter, query.modifiedBefore);
  if (when !== null) clauses.push(when);
  if (query.root !== undefined) {
    clauses.push(`in ${query.root[0]?.toUpperCase() ?? ''}${query.root.slice(1)}`);
  }
  return clauses.length === 0 ? noun : `${noun} ${clauses.join(', ')}`;
}
