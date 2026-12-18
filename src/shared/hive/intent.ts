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
  if (QUESTIONS.has(first)) return false;
  // "tell me a joke" is a chat; "tell Priya I will be late" is a message to send.
  if (first === 'tell' && words[1] === 'me') return false;
  const making = (word: string): boolean =>
    MAKING.has(word) && words.some((other) => THINGS.has(other));
  if (ACTIONS.has(first) || making(first)) return true;
  // "first open the report, then e-mail it": a sequence with something to do in it.
  return (
    SEQUENCE.test(text.toLowerCase()) && words.some((word) => ACTIONS.has(word) || making(word))
  );
}
