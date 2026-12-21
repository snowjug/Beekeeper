/**
 * The words that ask for many files to be given other names, read into a folder, which files, and the steps (`@shared/hive/tools/fileRename`). Pure. The words that the user wants put in a
 * name are in double quotes and are read from what was typed, letter for letter (the bar's own reading of a request makes it lower case and puts its spaces in order, which would change a
 * name); everything else is read from the lower-case words of the request. What is not understood is not guessed at: it is said what was not, and nothing is planned.
 */
import { normalizeInput } from '@shared/assistant/normalize';
import { extensionsOfKind, FILE_KIND_NAMES, type FileKindName } from '@shared/hive/tools/fileKinds';
import {
  EVERY_FILE,
  MAX_RENAME_STEPS,
  MAX_SELECTION_WORDS,
  RenameStepSchema,
  type CaseWay,
  type RenameSelection,
  type RenameStep,
  type SpaceWay,
} from '@shared/hive/tools/fileRename';

/** Where a quoted text was in the request: the number of the text, between two of these. */
const MARK = '\u00a7';
const QUOTES = /["\u201c\u201d]/;
const QUOTED = /["\u201c\u201d]([^"\u201c\u201d]*)["\u201c\u201d]/g;
const Q = `${MARK}(\\d+)${MARK}`;

/** The folders of the user that the words stand for, and what they are called on this PC. */
const FOLDER_WORDS: Readonly<Record<string, string>> = {
  downloads: 'downloads',
  download: 'downloads',
  documents: 'documents',
  docs: 'documents',
  pictures: 'pictures',
  desktop: 'desktop',
};

/** The kind of file that a word for a group of files stands for. */
const KIND_WORDS: Readonly<Record<string, FileKindName>> = {
  photo: 'image',
  photos: 'image',
  picture: 'image',
  pictures: 'image',
  image: 'image',
  images: 'image',
  pic: 'image',
  pics: 'image',
  document: 'document',
  documents: 'document',
  doc: 'document',
  docs: 'document',
  spreadsheet: 'spreadsheet',
  spreadsheets: 'spreadsheet',
  sheet: 'spreadsheet',
  sheets: 'spreadsheet',
  presentation: 'presentation',
  presentations: 'presentation',
  slide: 'presentation',
  slides: 'presentation',
  video: 'video',
  videos: 'video',
  movie: 'video',
  movies: 'video',
  clip: 'video',
  clips: 'video',
  music: 'audio',
  song: 'audio',
  songs: 'audio',
  audio: 'audio',
  track: 'audio',
  tracks: 'audio',
  archive: 'archive',
  archives: 'archive',
  zip: 'archive',
  zips: 'archive',
  installer: 'installer',
  installers: 'installer',
  setup: 'installer',
  setups: 'installer',
};

/** The extensions that a request may name, without the dot: those of the kinds of file that are known, so that an ordinary word is never taken for one. */
const KNOWN_EXTENSIONS: ReadonlySet<string> = new Set(
  FILE_KIND_NAMES.flatMap((kind) => extensionsOfKind(kind).map((extension) => extension.slice(1))),
);

/** What the user is told when a request cannot be read: what was not understood. */
export type RenameProblem = 'quotes' | 'folder' | 'selection' | 'steps';

export type RenameWords =
  | { ok: true; folder: string; selection: RenameSelection; steps: RenameStep[] }
  | { ok: false; problem: RenameProblem; folder: string | undefined };

/** The request with every text in double quotes taken out and put in a list, and the request as it reads with a mark where each was. Null when a quote is not closed. */
function takeQuotes(raw: string): { shape: string; texts: string[] } | null {
  if (raw.includes(MARK)) return null;
  const texts: string[] = [];
  const shape = raw.replace(QUOTED, (_all, inner: string) => {
    texts.push(inner);
    return ` ${MARK}${String(texts.length - 1)}${MARK} `;
  });
  return QUOTES.test(shape) ? null : { shape, texts };
}

const textAt = (texts: readonly string[], at: string | undefined): string | null =>
  at === undefined ? null : (texts[Number(at)] ?? null);

// ---------------------------------------------------------------------------------------------------------------------
// Which folder, and which files
// ---------------------------------------------------------------------------------------------------------------------

const WHERE = String.raw`(?:in|from|inside|within|of|on|under)\s+(?:my\s+|the\s+)?(downloads?|documents|docs|pictures|desktop)(?:\s+folder)?`;
const WORDS = String.raw`(?:\s+(?:containing|that\s+contain|which\s+contain|that\s+have|having|with|named|called)\s+${Q}(?:\s+in\s+(?:the\s+|their\s+)?(?:file\s*)?names?)?)?`;
const WHAT = String.raw`(?:all\s+)?(?:(?:of\s+)?(?:the|my|these|those|all\s+the|all\s+my)\s+)?([a-z0-9.]+(?:\s+files?)?)`;
/** The files, the folder and what follows: the steps, after a colon, a comma or a space. */
const TARGET = new RegExp(
  String.raw`^${WHAT}${WORDS}\s+${WHERE}${WORDS}(?:\s*[:;,\u2013-]\s*|\s+)?(.*)$`,
);

/** Which files a word or two says: a kind, or an extension, or every file. Null when it says none. */
function selectionOf(what: string): Pick<RenameSelection, 'kinds' | 'extensions'> | null {
  if (what === 'file' || what === 'files' || what === 'everything') {
    return { kinds: [], extensions: [] };
  }
  const noun = what.replace(/\s+files?$/, '');
  const kind = KIND_WORDS[noun];
  if (kind !== undefined) return { kinds: [kind], extensions: [] };
  const bare = noun.replace(/^\./, '');
  const extension = KNOWN_EXTENSIONS.has(bare) ? bare : bare.replace(/s$/, '');
  return KNOWN_EXTENSIONS.has(extension) ? { kinds: [], extensions: [extension] } : null;
}

// ---------------------------------------------------------------------------------------------------------------------
// The steps
// ---------------------------------------------------------------------------------------------------------------------

const CASE_WORDS: Readonly<Record<string, CaseWay>> = {
  lowercase: 'lower',
  'small letters': 'lower',
  uppercase: 'upper',
  'capital letters': 'upper',
  'all caps': 'upper',
  titlecase: 'title',
  capitalize: 'title',
  capitalise: 'title',
  capitalized: 'title',
  capitalised: 'title',
};
const CASE = String.raw`(lower\s*case|upper\s*case|title\s*case|small\s+letters|capital\s+letters|all\s+caps|capitali[sz]ed?)`;

/** The way of writing letters that some words say. */
function caseOf(words: string | undefined): CaseWay | undefined {
  const said = (words ?? '').replace(/\s+/g, ' ');
  return CASE_WORDS[said] ?? CASE_WORDS[said.replace(/ case$/, 'case')];
}

const SPACE_WORDS: Readonly<Record<string, SpaceWay>> = {
  underscore: 'underscore',
  underscores: 'underscore',
  hyphen: 'hyphen',
  hyphens: 'hyphen',
  dash: 'hyphen',
  dashes: 'hyphen',
};

const NAMES = String.raw`(?:\s+(?:of|in|from)\s+(?:the\s+|each\s+|every\s+|all\s+the\s+)?(?:file\s*)?names?)?`;
const START = String.raw`(?:at|to|on|in)\s+(?:the\s+)?(?:start|beginning|front)`;
const END = String.raw`(?:at|to|on|in)\s+(?:the\s+)?end`;
/** What is said of the extension is nothing that a step does: the extension is never changed. */
const BEFORE_EXTENSION = /,?\s*before\s+the\s+(?:file\s+)?extensions?/g;
const ADD = String.raw`(?:add|put|insert|attach|stick|tack)`;
const THE_NAMES = String.raw`(?:the\s+|each\s+)?(?:file\s*)?names?`;

interface Clause {
  match: RegExp;
  build: (found: RegExpExecArray, texts: readonly string[]) => RenameStep | null;
}

/** A step that puts a text in a name, or none when the text is not there. */
function putting(op: 'prefix' | 'suffix'): Clause['build'] {
  return (found, texts) => {
    const added = textAt(texts, found[1]);
    return added === null ? null : { op, text: added };
  };
}

const CLAUSES: readonly Clause[] = [
  {
    match: new RegExp(
      `^(?:replace|change|swap|substitute)\\s+${Q}\\s+(?:with|to|by|for|into)\\s+${Q}$`,
    ),
    build: (found, texts) => {
      const find = textAt(texts, found[1]);
      const replacement = textAt(texts, found[2]);
      return find === null || replacement === null
        ? null
        : { op: 'replace', find, with: replacement };
    },
  },
  {
    match: new RegExp(
      `^(?:remove|delete|strip(?:\\s+out)?|take\\s+out|drop|get\\s+rid\\s+of)\\s+${Q}${NAMES}$`,
    ),
    build: (found, texts) => {
      const find = textAt(texts, found[1]);
      return find === null ? null : { op: 'replace', find, with: '' };
    },
  },
  {
    match: new RegExp(
      `^(?:${ADD}|prepend)\\s+${Q}\\s+(?:${START}|before\\s+${THE_NAMES}|in\\s+front\\s+of\\s+${THE_NAMES})${NAMES}$`,
    ),
    build: putting('prefix'),
  },
  {
    match: new RegExp(`^(?:prefix|prepend)(?:\\s+them|\\s+${THE_NAMES})?(?:\\s+with)?\\s+${Q}$`),
    build: putting('prefix'),
  },
  {
    match: new RegExp(
      `^(?:${ADD}|append)\\s+${Q}\\s+(?:${END}|after\\s+${THE_NAMES}|behind\\s+${THE_NAMES})${NAMES}$`,
    ),
    build: putting('suffix'),
  },
  {
    match: new RegExp(`^(?:suffix|append)(?:\\s+them|\\s+${THE_NAMES})?(?:\\s+with)?\\s+${Q}$`),
    build: putting('suffix'),
  },
  {
    match: new RegExp(
      `^(?:make|change|convert|turn|set|put)(?:\\s+(?:them|it|${THE_NAMES}|all\\s+the\\s+names|the\\s+letters))?\\s+(?:(?:to|into|in)\\s+)?${CASE}$`,
    ),
    build: (found) => {
      const to = caseOf(found[1]);
      return to === undefined ? null : { op: 'case', to };
    },
  },
  {
    match: new RegExp(
      `^(?:(?:to|into)\\s+)?${CASE}(?:\\s+(?:them|${THE_NAMES}|all\\s+the\\s+names))?$`,
    ),
    build: (found) => {
      const to = caseOf(found[1]);
      return to === undefined ? null : { op: 'case', to };
    },
  },
  {
    match:
      /^(?:replace|change|turn|convert|swap)\s+(?:all\s+)?(?:the\s+)?spaces\s+(?:with|to|by|into|for)\s+(?:an?\s+)?(underscores?|hyphens?|dash(?:es)?)$/,
    build: (found) => {
      const to = SPACE_WORDS[found[1] ?? ''];
      return to === undefined ? null : { op: 'spaces', to };
    },
  },
  {
    match: /^(?:remove|delete|strip|take\s+out|get\s+rid\s+of)\s+(?:all\s+)?(?:the\s+)?spaces$/,
    build: () => ({ op: 'spaces', to: 'none' }),
  },
  {
    match: new RegExp(
      `^(${ADD}|append|prepend)\\s+(?:the\\s+)?(?:(?:last\\s+)?(?:modified|changed|edited)\\s+)?(?:date|day)(?:\\s+(?:modified|changed|edited))?(?:\\s+(${START}|${END}))?${NAMES}$`,
    ),
    build: (found) => {
      const where = found[2] ?? '';
      const atEnd = where === '' ? found[1] === 'append' : new RegExp(`^${END}$`).test(where);
      return { op: 'date', at: atEnd ? 'end' : 'start' };
    },
  },
];

const NUMBER_VERB =
  /^(?:number|numbering|sequence|add\s+(?:a\s+)?(?:numbers?|counters?|sequence\s+numbers?)|put\s+(?:a\s+)?numbers?|give)\b/;
const NUMBER_FILLER =
  /\b(?:them|these|those|the|files?|each|every|all|of|one|ones|a|an|with|numbers?|digits?|in\s+order|and|please|up)\b/g;

/** What the words that follow "number" say: the first number, the digits, the name, and the order. Null when they say something else as well. */
function numbering(clause: string, texts: readonly string[]): RenameStep | null {
  if (!NUMBER_VERB.test(clause)) return null;
  let rest = clause.replace(NUMBER_VERB, '');
  let name: string | null = null;
  let start = 1;
  let digits = 1;
  let order: 'name' | 'date' = 'name';
  const take = (pattern: RegExp, use: (found: RegExpExecArray) => void): void => {
    const found = pattern.exec(rest);
    if (found === null) return;
    use(found);
    rest = rest.replace(pattern, ' ');
  };
  take(new RegExp(`\\b(?:as|called|named|like|using|with\\s+the\\s+name)\\s+${Q}`), (found) => {
    name = textAt(texts, found[1]);
  });
  take(
    /\b(?:starting\s+(?:at|from|with)|starting|start\s+(?:at|from)|from|beginning\s+(?:at|with))\s+(\d{1,6})\b/,
    (found) => {
      start = Number(found[1]);
    },
  );
  take(/\b(?:with\s+|using\s+|of\s+)?(\d)\s+digits?\b/, (found) => {
    digits = Number(found[1]);
  });
  take(
    /\b(?:oldest\s+first|by\s+(?:the\s+)?(?:date|time|age)|in\s+(?:the\s+)?order\s+of\s+(?:the\s+)?(?:date|age))\b/,
    () => {
      order = 'date';
    },
  );
  take(
    /\b(?:by\s+(?:the\s+)?name|in\s+(?:the\s+)?order\s+of\s+(?:the\s+)?names?|alphabetically)\b/,
    () => {
      order = 'name';
    },
  );
  // What is left of the words must say nothing more.
  return rest.replace(NUMBER_FILLER, ' ').replace(/\s+/g, ' ').trim() === ''
    ? { op: 'number', start, digits, name, order }
    : null;
}

/** A clause of the steps as a step, or null when it is not one that is known. */
function stepOf(clause: string, texts: readonly string[]): RenameStep | null {
  const counted = numbering(clause, texts);
  if (counted !== null) return counted;
  const named = new RegExp(`^(?:to|as|like)\\s+${Q}$`).exec(clause);
  if (named !== null) {
    const name = textAt(texts, named[1]);
    return name === null ? null : { op: 'number', start: 1, digits: 1, name, order: 'name' };
  }
  for (const { match, build } of CLAUSES) {
    const found = match.exec(clause);
    if (found !== null) return build(found, texts);
  }
  return null;
}

/** The ways of saying what to do: "by replacing ..." says as much as "replace ...". */
const GERUNDS: Readonly<Record<string, string>> = {
  replacing: 'replace',
  changing: 'change',
  adding: 'add',
  putting: 'put',
  removing: 'remove',
  deleting: 'delete',
  stripping: 'strip',
  numbering: 'number',
  making: 'make',
  converting: 'convert',
  turning: 'turn',
  taking: 'take',
  prefixing: 'prefix',
  appending: 'append',
  inserting: 'insert',
  swapping: 'swap',
};

const LEADING = /^(?:[:;,.\u2013-]\s*|(?:and|then|so\s+that|so|by|using|where|while|just)\s+)+/;
const SEPARATORS =
  /\s*[,;]\s*(?:(?:and\s+then|and|then)\s+)?|\s+(?:and\s+then|and\s+also|and|then|also|plus|after\s+that|next)\s+/;

/** A name for the files and a numbering of them, side by side, are one step, where they stand: "to "Holiday" and number them". Apart, it is not said which comes first, and the request is not taken. */
function merged(steps: RenameStep[]): RenameStep[] | null {
  const at = steps.flatMap((step, index) => (step.op === 'number' ? [index] : []));
  if (at.length < 2) return steps;
  const [from, to, ...more] = at;
  if (from === undefined || to === undefined || more.length > 0 || to !== from + 1) return null;
  const first = steps[from];
  const second = steps[to];
  if (first?.op !== 'number' || second?.op !== 'number') return null;
  const named = first.name === null ? second : first;
  const plain = first.name === null ? first : second;
  if (named.name === null || plain.name !== null) return null;
  return [...steps.slice(0, from), { ...plain, name: named.name }, ...steps.slice(to + 1)];
}

/** The steps that the words after the folder say, or null when there are none or some of them are not understood. */
function stepsOf(tail: string, texts: readonly string[]): RenameStep[] | null {
  const words = tail.replace(BEFORE_EXTENSION, '').replace(LEADING, '').trim();
  const clauses = words
    .split(SEPARATORS)
    .map((clause) => clause.trim())
    .filter((clause) => clause !== '');
  if (clauses.length === 0 || clauses.length > MAX_RENAME_STEPS) return null;
  const steps: RenameStep[] = [];
  for (const clause of clauses) {
    const [first = '', ...more] = clause.split(' ');
    const step = stepOf([GERUNDS[first] ?? first, ...more].join(' '), texts);
    if (step === null || !RenameStepSchema.safeParse(step).success) return null;
    steps.push(step);
  }
  return merged(steps);
}

// ---------------------------------------------------------------------------------------------------------------------
// The request
// ---------------------------------------------------------------------------------------------------------------------

/** The words that a request about many files has: without one of them, "rename this to that" is a request about one file, and not for this. */
const MANY =
  /\b(?:files|photos|pictures|images|documents|docs|pdfs|videos|songs|music|names|everything|downloads?|desktop)\b/;
const ANY_FOLDER = /\b(?:downloads?|documents|docs|pictures|desktop)\b/;

/** What stands before "the names of", when a request says what to do first. */
const OPS_FIRST = /^(.+?)\s+(?:in|of)\s+(?:the\s+)?(?:file\s*)?names?\s+of\s+(.+)$/;
const RENAME_FIRST = /^(?:(?:bulk|batch|mass)\s+)?rename\s+(.*)$/;

/**
 * The folder, the files and the steps that a request asks for. Null when it is not a request to rename files. A request that begins with "rename" and is about many files, and that cannot be
 * read, says what was not understood (and so is not given to a model, which would be sent the words that were typed in it); one that says what to do first ("add "2026-" to the start of the
 * names of my files in downloads") is taken only when all of it is understood.
 */
export function readRenameWords(raw: string): RenameWords | null {
  const quotes = takeQuotes(raw);
  const lowered = normalizeInput(quotes?.shape ?? raw).text;
  const renameFirst = RENAME_FIRST.exec(lowered);
  const opsFirst = renameFirst === null ? OPS_FIRST.exec(lowered) : null;
  const body =
    renameFirst?.[1] ?? (opsFirst === null ? null : `${opsFirst[2] ?? ''} ${opsFirst[1] ?? ''}`);
  if (body === null) return null;
  const unclear = (problem: RenameProblem, folder?: string): RenameWords | null =>
    renameFirst !== null && MANY.test(body) ? { ok: false, problem, folder } : null;
  if (quotes === null) return unclear('quotes');
  const found = TARGET.exec(body);
  // A folder is named in what could not be read: it is the files that were not understood, and not the folder.
  if (found === null) return unclear(ANY_FOLDER.test(body) ? 'selection' : 'folder');
  const folder = FOLDER_WORDS[found[3] ?? ''];
  if (folder === undefined) return unclear('folder');
  const picked = selectionOf(found[1] ?? '');
  if (picked === null) return unclear('selection', folder);
  const words = [found[2], found[4]]
    .map((at) => textAt(quotes.texts, at))
    .filter((word): word is string => word !== null && word !== '');
  const selection: RenameSelection = {
    ...EVERY_FILE,
    ...picked,
    words: words.slice(0, MAX_SELECTION_WORDS),
  };
  const steps = stepsOf(found[5] ?? '', quotes.texts);
  return steps === null ? unclear('steps', folder) : { ok: true, folder, selection, steps };
}
