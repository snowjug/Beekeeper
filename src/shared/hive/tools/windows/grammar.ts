/**
 * The words that ask for windows to be arranged (TO-10): "snap this window left", "maximize this window", "move this window to my other monitor", "tile my windows", "put chrome and
 * notepad side by side", "put my windows back". Read by rules, with no model. Pure: the text is the words of the user, already in lower case, and what comes out is what is asked of which windows.
 */
import type { ArrangeRequest, MonitorTarget, Operation, Snap, Subject, Tile } from './types';

export type ParsedArrange = { kind: 'arrange'; request: ArrangeRequest } | { kind: 'undo' };

/** How many programs one request may name. */
export const MAX_NAMED_APPS = 4;

const THIS = String.raw`(?:this|the\s+current|my\s+current|the\s+active|current)`;
const WINDOW = String.raw`(?:window|app|program)`;
const THIS_WINDOW = String.raw`${THIS}(?:\s+${WINDOW})?`;

/** The places of a monitor, by the words that name them. Each is a group that is matched as a whole: the order is that of the alternatives, the longest first. */
const PLACES: ReadonlyArray<readonly [RegExp, Snap]> = [
  [/^(?:top|upper)[\s-]+left(?:\s+(?:corner|quarter))?$/, 'top-left'],
  [/^(?:top|upper)[\s-]+right(?:\s+(?:corner|quarter))?$/, 'top-right'],
  [/^(?:bottom|lower)[\s-]+left(?:\s+(?:corner|quarter))?$/, 'bottom-left'],
  [/^(?:bottom|lower)[\s-]+right(?:\s+(?:corner|quarter))?$/, 'bottom-right'],
  [/^left\s+two\s+thirds$|^left\s+2\/3$|^left\s+two-thirds$/, 'left-two-thirds'],
  [/^right\s+two\s+thirds$|^right\s+2\/3$|^right\s+two-thirds$/, 'right-two-thirds'],
  [/^left\s+third$|^left\s+1\/3$/, 'left-third'],
  [/^(?:middle|center|centre)\s+third$/, 'middle-third'],
  [/^right\s+third$|^right\s+1\/3$/, 'right-third'],
  [/^(?:top|upper)(?:\s+half)?$/, 'top'],
  [/^(?:bottom|lower)(?:\s+half)?$/, 'bottom'],
  [/^left(?:\s+(?:half|side))?$/, 'left'],
  [/^right(?:\s+(?:half|side))?$/, 'right'],
  [/^(?:the\s+)?(?:center|centre|middle)$/, 'center'],
];

const PLACE_WORDS = String.raw`((?:top|upper|bottom|lower|left|right|middle|center|centre)(?:[\s-]+(?:left|right|half|side|corner|quarter|third|two\s+thirds|two-thirds|1\/3|2\/3))*)`;

function placeOf(words: string | undefined): Snap | null {
  if (words === undefined) return null;
  const text = words.trim().replace(/\s+/g, ' ');
  for (const [pattern, snap] of PLACES) if (pattern.test(text)) return snap;
  return null;
}

/** Words that are never the name of a program. */
const NOT_NAMES = new Set([
  'this',
  'that',
  'it',
  'my',
  'the',
  'all',
  'everything',
  'window',
  'windows',
  'app',
  'apps',
  'program',
  'programs',
  'them',
  'these',
  'those',
]);

/** One to four programs from "chrome", "chrome and notepad", "chrome, code and notepad"; null when what is there is no list of names. */
function namesOf(words: string): readonly string[] | null {
  const parts = words
    .split(/\s*(?:,|\band\b|&)\s*/)
    .map((part) => part.trim())
    .filter((part) => part !== '');
  if (parts.length === 0 || parts.length > MAX_NAMED_APPS) return null;
  for (const part of parts) {
    if (part.length < 2 || part.length > 30 || /^[\d\s]+$/.test(part)) return null;
    if (part.split(' ').some((word) => NOT_NAMES.has(word))) return null;
    // A name that is short takes the "to" that follows it in "snap x to the left" into itself: that is no name.
    if (/(?:^|\s)(?:to|on|at|in|into)$/.test(part)) return null;
  }
  return parts;
}

const NAMES = String.raw`([a-z0-9][a-z0-9 .+#'&,-]{1,60}?)`;

const TILE_WORDS: ReadonlyArray<readonly [RegExp, Tile]> = [
  [/^(?:side\s+by\s+side|next\s+to\s+each\s+other|horizontally|in\s+columns)$/, 'side-by-side'],
  [/^(?:stacked|on\s+top\s+of\s+each\s+other|vertically|in\s+a\s+stack|in\s+rows)$/, 'stacked'],
  [/^(?:in\s+a\s+grid|as\s+a\s+grid|in\s+a\s+tile|tiled)$/, 'grid'],
  [/^(?:in\s+a\s+cascade|cascaded|as\s+a\s+cascade|cascade)$/, 'cascade'],
];

function tileOf(words: string | undefined): Tile | null {
  if (words === undefined) return null;
  const text = words.trim().replace(/\s+/g, ' ');
  for (const [pattern, tile] of TILE_WORDS) if (pattern.test(text)) return tile;
  return null;
}

const TILE_PHRASE = String.raw`(side\s+by\s+side|next\s+to\s+each\s+other|horizontally|in\s+columns|stacked|on\s+top\s+of\s+each\s+other|vertically|in\s+a\s+stack|in\s+rows|in\s+a\s+grid|as\s+a\s+grid|in\s+a\s+tile|tiled|in\s+a\s+cascade|cascaded|as\s+a\s+cascade|cascade)`;

const arrange = (operation: Operation, subject: Subject): ParsedArrange => ({
  kind: 'arrange',
  request: { operation, subject },
});

const UNDO = [
  /^put\s+(?:my\s+|the\s+)?windows\s+back(?:\s+(?:where\s+they\s+were|as\s+they\s+were|the\s+way\s+they\s+were))?$/,
  /^put\s+(?:this|that|the\s+last)\s+window\s+back$/,
  /^undo\s+(?:the\s+|my\s+|that\s+)?(?:window\s+)?(?:arrangement|layout|snap|snapping|tiling|window\s+(?:moves?|changes?|layout|arrangement))$/,
  /^undo\s+(?:the\s+)?(?:last\s+)?window\s+(?:snap|move|arrangement|layout)$/,
  /^restore\s+(?:my\s+)?(?:window\s+)?(?:layout|arrangement)$/,
  /^put\s+everything\s+back\s+where\s+it\s+was$/,
] as const;

const SNAP_THIS = new RegExp(
  String.raw`^(?:snap|put|move|dock|place|send|set)\s+${THIS_WINDOW}\s+(?:to\s+|on\s+|in\s+|at\s+|into\s+)?(?:the\s+)?${PLACE_WORDS}$`,
);
const SNAP_SHORT = new RegExp(
  String.raw`^snap\s+(?:(?:${THIS_WINDOW}|${WINDOW})\s+)?(?:to\s+)?(?:the\s+)?${PLACE_WORDS}$`,
);
const SNAP_APP = new RegExp(
  String.raw`^snap\s+${NAMES}\s+(?:to\s+|on\s+)?(?:the\s+)?${PLACE_WORDS}$`,
);
const CENTER_THIS = new RegExp(String.raw`^(?:center|centre)\s+(?:${THIS_WINDOW}|the\s+window)?$`);
const STATE_THIS = new RegExp(
  String.raw`^(maximi[sz]e|minimi[sz]e|restore)\s+(?:${THIS_WINDOW}|the\s+window)$`,
);
const STATE_APP = new RegExp(String.raw`^(maximi[sz]e|minimi[sz]e)\s+${NAMES}$`);
const MINIMIZE_ALL =
  /^minimi[sz]e\s+(?:everything|all(?:\s+(?:of\s+)?(?:my\s+|the\s+)?(?:open\s+)?(?:windows|apps|programs)?)?|(?:my\s+|the\s+)?(?:open\s+)?(?:windows|apps|programs))$/;
const MONITOR = new RegExp(
  String.raw`^(?:move|send|put|throw|push|take)\s+${THIS_WINDOW}\s+to\s+(?:my\s+|the\s+)?(?:(other|next|previous|last|second|left|right)\s+)?(?:monitor|screen|display)$`,
);
/** The monitor that a word names: "other" is the next one, as is no word at all ("to my monitor"). */
const MONITOR_NAMED: Readonly<Record<string, MonitorTarget>> = {
  other: 'next',
  next: 'next',
  previous: 'previous',
  left: 'left',
  right: 'right',
  second: 'second',
  last: 'last',
};
const TILE_ALL = new RegExp(
  String.raw`^(?:tile|arrange|organi[sz]e|line\s+up|lay\s+out)\s+(?:all\s+(?:of\s+)?)?(?:my\s+|the\s+)?(?:open\s+)?(?:windows|apps|programs)(?:\s+${TILE_PHRASE})?$`,
);
const TILE_SHORT =
  /^(cascade|stack)\s+(?:all\s+(?:of\s+)?)?(?:my\s+|the\s+)?(?:open\s+)?(?:windows|apps|programs)$/;
const TILE_NAMED = new RegExp(
  String.raw`^(?:put|place|show|arrange|line\s+up|tile|open)\s+${NAMES}\s+${TILE_PHRASE}$`,
);

/** The request that these words make, or null when they are no request to arrange windows. */
export function parseArrange(text: string): ParsedArrange | null {
  const words = text.trim().replace(/\s+/g, ' ');
  if (UNDO.some((pattern) => pattern.test(words))) return { kind: 'undo' };

  const monitor = MONITOR.exec(words);
  if (monitor !== null) {
    const which = monitor[1];
    const to = (which === undefined ? undefined : MONITOR_NAMED[which]) ?? 'next';
    return arrange({ kind: 'monitor', to }, { kind: 'this' });
  }

  if (CENTER_THIS.test(words)) {
    return arrange({ kind: 'snap', where: 'center' }, { kind: 'this' });
  }

  for (const pattern of [SNAP_THIS, SNAP_SHORT]) {
    const where = placeOf(pattern.exec(words)?.[1]);
    if (where !== null) return arrange({ kind: 'snap', where }, { kind: 'this' });
  }

  const snapApp = SNAP_APP.exec(words);
  if (snapApp !== null) {
    const names = namesOf(snapApp[1] ?? '');
    const where = placeOf(snapApp[2]);
    if (names !== null && where !== null) {
      return arrange({ kind: 'snap', where }, { kind: 'apps', names });
    }
  }

  const stateThis = STATE_THIS.exec(words);
  if (stateThis !== null) {
    const verb = stateThis[1] ?? '';
    const state = verb.startsWith('maxi')
      ? 'maximize'
      : verb.startsWith('mini')
        ? 'minimize'
        : 'restore';
    return arrange({ kind: 'state', state }, { kind: 'this' });
  }

  if (MINIMIZE_ALL.test(words)) {
    return arrange({ kind: 'state', state: 'minimize' }, { kind: 'all' });
  }

  const stateApp = STATE_APP.exec(words);
  if (stateApp !== null) {
    const names = namesOf(stateApp[2] ?? '');
    if (names !== null) {
      const state = (stateApp[1] ?? '').startsWith('maxi') ? 'maximize' : 'minimize';
      return arrange({ kind: 'state', state }, { kind: 'apps', names });
    }
  }

  const tileAll = TILE_ALL.exec(words);
  if (tileAll !== null) {
    return arrange({ kind: 'tile', how: tileOf(tileAll[1]) ?? 'grid' }, { kind: 'all' });
  }
  const tileShort = TILE_SHORT.exec(words);
  if (tileShort !== null) {
    return arrange(
      { kind: 'tile', how: tileShort[1] === 'cascade' ? 'cascade' : 'stacked' },
      { kind: 'all' },
    );
  }

  const tileNamed = TILE_NAMED.exec(words);
  if (tileNamed !== null) {
    const names = namesOf(tileNamed[1] ?? '');
    const how = tileOf(tileNamed[2]);
    if (names !== null && how !== null && names.length >= 2) {
      return arrange({ kind: 'tile', how }, { kind: 'apps', names });
    }
  }
  return null;
}
