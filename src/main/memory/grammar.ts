/**
 * What the user says to the memory, in the few words that it understands. It is read before anything else of a request: before the commands, the
 * history, the audit and the model, so that what is to be remembered, or forgotten, is the user's own words and goes nowhere but the memory.
 * Pure, so that it is tested on its own; `MemoryAssistant` answers what it makes of the words.
 *
 * Only these forms are taken, and the rest of what begins with "remember" is told to be said in these words, so that it never goes on to the
 * history or to a model (or to a search of the web): "remember that <one thing>", "remember: <one thing>" (with "please", "can you ..."),
 * "forget that", "forget number 2", "what do you remember". A request to forget is only taken in these exact words, since "forget it" and
 * "forget that" are also what the user says to dismiss the bar: the rest of them are left to the rest of the assistant.
 */
import { asMatched, asShown } from '@shared/guardian/text';
import { namesSecret } from '@shared/hive/ui';
import { redactString } from '@shared/redact';

/** Why words that begin like a request to remember are not kept. */
export type NotUnderstood =
  /** "remember that" and nothing after it. */
  | 'empty'
  /** More than one thing in it: a second sentence, a "then", a request to do something besides. */
  | 'compound'
  /** What is to be remembered names a credential (a password, a PIN, a key, a token). It is never kept, and the refusal holds none of it. */
  | 'secret'
  /** About remembering, but not in the words that are understood. */
  | 'unsupported';

export type MemoryRequest =
  | { type: 'remember'; text: string }
  /** "forget that": what was shown last, when that is one thing. */
  | { type: 'forget-that' }
  /** "forget number 2": the one that is numbered so in the list that was shown last. */
  | { type: 'forget-number'; number: number }
  /**
   * "forget memory <id> version <n>": what a button of a card says, naming the memory that the card is about and the version that was shown, so that a card
   * that was shown before another is still about its own memory, and a button that is pressed late forgets that one and never the newest.
   */
  | { type: 'forget-exact'; id: string; version: number }
  /** "forget everything": which the bar does not do, and says where it is done. */
  | { type: 'forget-all' }
  | { type: 'show' }
  | { type: 'not-understood'; why: NotUnderstood };

const refused = (why: NotUnderstood): MemoryRequest => ({ type: 'not-understood', why });

/** "please", "kindly", "can you (please)": how a request to the memory may begin. */
const POLITE = String.raw`(?:(?:please|kindly)[\s,]+)?`;
const REMEMBER = new RegExp(
  String.raw`^${POLITE}((?:can|could|would|will)\s+you(?:\s+please)?[\s,]+)?remember(?![\w'’])([\s\S]*)$`,
  'i',
);
/** What follows "remember" in the forms that are understood: "that" (the comma before it is a pause), or a colon. */
const REMEMBER_TAIL = /^(?:\s*,?\s*that(?![\w'’])|\s*:)[\s,:]*([\s\S]*)$/i;

/** A second sentence: a full stop, a bang or a question mark, a space and more. */
const SECOND_SENTENCE = /[.!?]\s+\S/;
/**
 * What says that another request follows: a line, a semicolon, a "then" or a question, and a request to do something after "and" (or
 * after a comma): "and open it", "and summarize this page". Two things that are named are not two requests ("tea and coffee").
 */
const ANOTHER_REQUEST = new RegExp(
  [
    String.raw`[\r\n;?]`,
    String.raw`\bthen\b`,
    // A request to open an app, to download or to e-mail is one when only a name follows ("and open Chrome"), written however it is written; the other verbs
    // are verbs of a fact too ("I open at nine and close at five", "I like to read and write"), and are a request only when what they are about is pointed at.
    String.raw`(?:\band\b|,)\s+(?:please\s+)?(?:(?:open|launch|google|email|download|install|click|summari[sz]e|remind|schedule)\s+\S|(?:search|find|play|send|write|type|close|delete|run|create|tell|call|save|book|buy|order|read|show)\s+(?:it|this|that|these|those|them|the|my|a|an|me)\b)`,
  ].join('|'),
  'i',
);

/**
 * A question that is put as the thing to remember ("can you remember that who is Maya?"): the question mark that the polite words ask with is
 * cut off before the words are looked at, so that what is left must be looked at for being one. A word that asks begins a question when the verb comes
 * before what the clause is about ("what is my name", "how do I open the settings", "when did I buy it"); when what it is about comes first ("what I
 * prefer is tea", "when I work late I drink tea"), it begins a clause of a fact, which is one thing to remember.
 */
const ASKS_SOMETHING =
  /^(?:who|what|when|where|why|how|which|whose|whom)\s+(?:is|are|was|were|am|do|does|did|can|could|will|would|shall|should|may|might|must|has|have|had)\b/i;

/**
 * The key of a network, a licence or a machine is a credential, though its name is not one of the few that the reader of a screen holds
 * (`namesSecret`: an "api key", a "private key", a "recovery key"): "my Wi-Fi key", "my product key". A key of a house or a car is not.
 */
const CREDENTIAL_KEY =
  /(?:wi[^a-z0-9]*fi|wlan|network|security|encryption|licen[cs]e|product|activation|serial|registration|access|secret|ssh|gpg|pgp|master|session|bitlocker|vpn)[^a-z0-9]*keys?(?![a-z])/i;

function parseRemember(question: boolean, rest: string, restShown: string): MemoryRequest {
  const tail = REMEMBER_TAIL.exec(rest);
  if (tail === null) return refused('unsupported');
  const payload = tail[1] ?? '';
  // A question mark at the end is the question that "can you" asked; anywhere else it is another request.
  const ends = question ? /[\s.!?…]+$/u : /[\s.!…]+$/u;
  const said = payload
    .replace(ends, '')
    .replace(/[\s,]*\bplease$/i, '')
    .replace(ends, '');
  if (said === '') return refused('empty');
  // A secret is told first: it is what must not be kept, and whatever else is wrong with the words comes second.
  if (namesSecret(said) || CREDENTIAL_KEY.test(asMatched(said)) || redactString(said) !== said) {
    return refused('secret');
  }
  if (SECOND_SENTENCE.test(said) || ANOTHER_REQUEST.test(said) || ASKS_SOMETHING.test(said)) {
    return refused('compound');
  }
  // What is kept is what the user said, as it is shown: the words were read with a Turkish I and i for the request, and a name is not rewritten by that.
  // `said` is the start of the payload (only its end was cut), and the two forms are as long as each other.
  return {
    type: 'remember',
    text: restShown.slice(rest.length - payload.length).slice(0, said.length),
  };
}

const FORGET_THAT = new RegExp(
  String.raw`^${POLITE}forget\s+(?:that|this)(?:\s+(?:one|item|memory|thing))?[\s.!]*$`,
  'i',
);
const FORGET_NUMBER = new RegExp(
  String.raw`^${POLITE}forget\s+(?:(?:the\s+)?(?:number|item|memory|entry)\s*)?#?\s*(\d{1,3})(?:\s+(?:one|item|memory))?[\s.!]*$`,
  'i',
);
const ORDINALS = [
  'first',
  'second',
  'third',
  'fourth',
  'fifth',
  'sixth',
  'seventh',
  'eighth',
  'ninth',
  'tenth',
];
const FORGET_ORDINAL = new RegExp(
  String.raw`^${POLITE}forget\s+the\s+(${ORDINALS.join('|')})(?:\s+(?:one|item|memory|entry))?[\s.!]*$`,
  'i',
);
const FORGET_ALL = new RegExp(
  String.raw`^${POLITE}forget\s+(?:everything|all)(?:\s+of\s+it|\s+(?:that\s+)?you\s+(?:know|remember))?(?:\s+about\s+me)?[\s.!]*$`,
  'i',
);
/** An id of a memory is 8 to 64 letters, digits, `-` and `_`; its version is a number that begins at 1. */
const FORGET_EXACT = /^forget\s+memory\s+([A-Za-z0-9_-]{8,64})\s+version\s+([1-9]\d{0,6})$/i;

/** What a button of a card says to forget the memory that the card is about. */
export function forgetExactWords(id: string, version: number): string {
  return `forget memory ${id} version ${version}`;
}

function parseForget(read: string): MemoryRequest | null {
  const exact = FORGET_EXACT.exec(read);
  if (exact !== null) {
    return { type: 'forget-exact', id: exact[1] ?? '', version: Number(exact[2]) };
  }
  if (FORGET_THAT.test(read)) return { type: 'forget-that' };
  const digits = FORGET_NUMBER.exec(read)?.[1];
  if (digits !== undefined) return { type: 'forget-number', number: Number(digits) };
  const ordinal = FORGET_ORDINAL.exec(read)?.[1];
  if (ordinal !== undefined)
    return { type: 'forget-number', number: ORDINALS.indexOf(ordinal.toLowerCase()) + 1 };
  if (FORGET_ALL.test(read)) return { type: 'forget-all' };
  return null;
}

const SHOW = new RegExp(
  String.raw`^${POLITE}(?:what\s+do\s+you\s+(?:remember|know)\s+about\s+me|what\s+do\s+you\s+remember|(?:show|list|tell)\s+(?:me\s+)?(?:what\s+you\s+remember|(?:my|the)\s+memor(?:y|ies)|everything\s+you\s+remember))[\s.!?]*$`,
  'i',
);

/** The dotted capital I and the dotless i of Turkish, which the words of a request are read with as I and i (as `asRead` reads them: this is its last step). */
const TURKISH_I = /[\u0130\u0131]/g;
const readAsLatin = (shown: string): string =>
  shown.replace(TURKISH_I, (letter) => (letter === '\u0130' ? 'I' : 'i'));

/** What the memory is asked to do by these words, or null when they are no request to it (and the rest of the assistant answers them). */
export function parseMemoryRequest(text: string): MemoryRequest | null {
  // The words as they are shown (what is not seen is gone, a letter that is a form of another is written plainly), and as they are read for the request: a
  // letter that looks like another, or a Turkish I, does not make the request another. The second is the first with letters put for letters, so that they are
  // as long as each other and what follows a word is the same stretch of both: what is kept of the words is the first, since they are the user's.
  const shown = asShown(text)
    .replace(/[^\S\r\n]+/g, ' ')
    .trim();
  if (shown === '') return null;
  const read = readAsLatin(shown);
  const remember = REMEMBER.exec(read);
  if (remember !== null) {
    const rest = remember[2] ?? '';
    return parseRemember(remember[1] !== undefined, rest, shown.slice(shown.length - rest.length));
  }
  return parseForget(read) ?? (SHOW.test(read) ? { type: 'show' } : null);
}
