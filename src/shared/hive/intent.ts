/**
 * Does a request ask for something to be done? The commands answer what they know; when none matches, a request
 * that asks Beekeeper to do something (open, find, send, set) goes to the Queen, and a question or a chat stays a
 * streamed answer. A wrong guess costs little either way: the Queen answers a question in words too, and a
 * request she did not get can be asked again. English only, on purpose: this is a plain list, not a model.
 */

/** Words with which a request starts to be polite or friendly; they say nothing about what is asked. */
const FILLER: readonly (readonly string[])[] = [
  ['hey', 'beekeeper'],
  ['ok', 'beekeeper'],
  ['okay', 'beekeeper'],
  ['beekeeper'],
  ['please'],
  ['kindly'],
  ['can', 'you'],
  ['could', 'you'],
  ['would', 'you'],
  ['will', 'you'],
  ['i', 'want', 'you', 'to'],
  ['i', 'need', 'you', 'to'],
  ['i', "'d", 'like', 'you', 'to'],
  ['i', 'would', 'like', 'you', 'to'],
  ['go', 'ahead', 'and'],
  ['just'],
  ['also'],
  ['now'],
];

/** Verbs that, first in a request, ask for something to be done on the PC. */
const ACTIONS: ReadonlySet<string> = new Set([
  'open',
  'launch',
  'start',
  'run',
  'close',
  'quit',
  'find',
  'locate',
  'look',
  'send',
  'email',
  'e-mail',
  'mail',
  'forward',
  'reply',
  'attach',
  'share',
  'set',
  'change',
  'turn',
  'switch',
  'toggle',
  'enable',
  'disable',
  'play',
  'pause',
  'mute',
  'unmute',
  'raise',
  'lower',
  'increase',
  'decrease',
  'copy',
  'paste',
  'save',
  'delete',
  'remove',
  'clear',
  'empty',
  'rename',
  'move',
  'remind',
  'schedule',
  'add',
  'note',
  'show',
  'list',
  'read',
  'check',
  'take',
  'lock',
  'restart',
  'shutdown',
  'sleep',
  'minimize',
  'maximize',
  'organize',
  'sort',
  'download',
  'upload',
  'print',
  'book',
  'call',
  'text',
  'message',
  'tell',
]);

/** Verbs that are also what one asks a model to write: they count only next to something on the PC. */
const MAKING: ReadonlySet<string> = new Set(['write', 'compose', 'draft', 'create', 'make']);

const THINGS: ReadonlySet<string> = new Set([
  'email',
  'e-mail',
  'mail',
  'message',
  'file',
  'folder',
  'note',
  'notes',
  'reminder',
  'timer',
  'alarm',
  'document',
  'doc',
  'report',
]);

const QUESTIONS: ReadonlySet<string> = new Set([
  'what',
  "what's",
  'whats',
  'who',
  'whom',
  'whose',
  'why',
  'how',
  'when',
  'where',
  'which',
  'is',
  'are',
  'was',
  'were',
  'do',
  'does',
  'did',
  'explain',
  'define',
  'describe',
  'translate',
]);

/** "then", "and then", "after that": the sign of a request with more than one step. */
const SEQUENCE = /\b(?:and then|then|after that|afterwards|after which|next)\b/;
/** The same, without "next", which is also part of a name ("next song") and does not part one step from another. */
const STEPS_APART = /\b(?:and then|then|after that|afterwards|after which)\b/g;

/** Verbs that work an app on the screen with the mouse and the keyboard, as a person does. */
const DESKTOP: ReadonlySet<string> = new Set([
  'click',
  'double-click',
  'right-click',
  'doubleclick',
  'rightclick',
  'tap',
  'press',
  'type',
  'scroll',
  'drag',
  'hover',
]);

/** What is said before "click" or "tap" as another word, as speech is written: "double click", "right click". */
const CLICK_KINDS: ReadonlySet<string> = new Set([
  'double',
  'triple',
  'single',
  'left',
  'right',
  'middle',
]);
const CLICKS: ReadonlySet<string> = new Set(['click', 'tap']);

/** Where a screen step is done, said first: "in Edge click the address bar", "on the Settings page click Apply". */
const PLACES: ReadonlySet<string> = new Set(['in', 'inside', 'on', 'within']);
/** How far into a request the verb may come after such a word: "in the Notepad window click Save". */
const MAX_WORDS_TO_VERB = 6;

/** The things that a screen is made of, when what is asked is what is on one. */
const SCREEN_THINGS: ReadonlySet<string> = new Set([
  'screen',
  'window',
  'desktop',
  'monitor',
  'display',
]);

/** A verb that is also a noun: "press releases", "press conference", "type of pasta" are not steps on a screen. */
const NOT_A_STEP: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['press', new Set(['release', 'releases', 'conference', 'conferences', 'freedom', 'secretary'])],
  ['type', new Set(['of'])],
]);

const isScreenStep = (words: readonly string[], at: number): boolean => {
  const verb = words[at];
  if (verb === undefined) return false;
  const next = words[at + 1];
  // "double click" and "right click" are two words when they are said, and one when they are written with a hyphen.
  if (CLICK_KINDS.has(verb) && next !== undefined && CLICKS.has(next)) return true;
  if (!DESKTOP.has(verb)) return false;
  return next === undefined || !(NOT_A_STEP.get(verb)?.has(next) ?? false);
};

/** Whether the word at `at` begins something to be done: an action, a thing to write, a step on a screen. */
const isStep = (words: readonly string[], at: number): boolean => {
  const word = words[at];
  if (word === undefined) return false;
  const making = MAKING.has(word) && words.some((other) => THINGS.has(other));
  return ACTIONS.has(word) || making || isScreenStep(words, at);
};

function wordsOf(text: string): string[] {
  return (
    text
      .toLowerCase()
      .replace(/[“”"]/g, ' ')
      .replace(/(\w)'(\w)/g, "$1 '$2")
      .match(/[a-z0-9]+(?:-[a-z0-9]+)*|'[a-z]+/g) ?? []
  );
}

function withoutFiller(words: readonly string[]): string[] {
  let rest = [...words];
  for (let again = true; again;) {
    again = false;
    for (const filler of FILLER) {
      if (filler.every((word, index) => rest[index] === word)) {
        rest = rest.slice(filler.length);
        again = true;
        break;
      }
    }
  }
  return rest;
}

export function wantsAction(text: string): boolean {
  const words = withoutFiller(wordsOf(text));
  const first = words[0];
  if (first === undefined) return false;
  // "describe what is on the screen" is a look at the screen, which only a task can take; "describe a sunset" is a chat.
  if (first === 'describe' && words.some((word) => SCREEN_THINGS.has(word))) return true;
  if (QUESTIONS.has(first)) return false;
  // "tell me a joke" is a chat; "tell Priya I will be late" is a message to send.
  if (first === 'tell' && words[1] === 'me') return false;
  if (isStep(words, 0)) return true;
  // "in Edge click the address bar": where it is done comes first, then what is done.
  if (PLACES.has(first)) {
    for (let at = 1; at <= MAX_WORDS_TO_VERB && at < words.length; at += 1) {
      if (isScreenStep(words, at)) return true;
    }
  }
  // "first open the report, then e-mail it": a sequence with something to do in it.
  return SEQUENCE.test(text.toLowerCase()) && words.some((_, at) => isStep(words, at));
}

/**
 * Whether a request says one thing and then another: there are words on both sides of a "then" ("open Notepad then
 * Word"), or a request to do something has a verb of its own after an "and" ("open Notepad and launch Word"). A command
 * that fits such a request only as a whole, as an app called "notepad and launch word", is only guessing. An "and" that
 * joins two names ("open Mail and Calendar") or two words of a note ("buy milk and eggs") has no verb after it.
 */
export function inSeveralSteps(text: string): boolean {
  const lower = text.toLowerCase();
  for (const apart of lower.matchAll(STEPS_APART)) {
    const before = wordsOf(lower.slice(0, apart.index));
    const after = wordsOf(lower.slice(apart.index + apart[0].length));
    if (before.length > 0 && after.length > 0) return true;
  }
  if (!wantsAction(text)) return false;
  const words = withoutFiller(wordsOf(text));
  return words.some((word, at) => word === 'and' && isStep(withoutFiller(words.slice(at + 1)), 0));
}
