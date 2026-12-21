import { normalizeInput } from './normalize';

/**
 * A complete request to stop, once it is normalised (see `normalizeInput`): a word that ends what is going on, and at most one of the
 * few words that say what, and nothing more. "stop the music" is a request about the music, and "close the window" is about a window:
 * they are not this.
 */
const STOP_WORDS =
  /^(?:stop|cancel|never ?mind|nvm|forget (?:it|that|about it)|be quiet|quiet|silence|hush|shush|enough|that'?s (?:all|enough)|that will be all|that'?ll be all|dismiss|close)(?:\s+(?:that|it|this|now|listening|talking|speaking|everything))?$/;

/** Whether text that the command engine has already normalised is a complete request to stop. */
export function isStopText(normalized: string): boolean {
  return STOP_WORDS.test(normalized);
}

/**
 * The Hindi and Hinglish words that end what is going on, by the tag that the command pipeline gives them (STOPW is "stop", QUIET "be
 * quiet", CANCEL "cancel", NEVERMIND "never mind"). Spellings are separated by spaces and `_` joins the words of a phrase, which is how
 * the vocabulary of the commands writes them: that vocabulary (main/commands/hindi/vocabulary.ts) is made of this list, and
 * `isStopRequest` reads it, so that a word is a stop for the bar and for the commands at once. A spelling has no `!` before it, and is
 * written lower case and as NFKC writes it, which is how what was said is read. "बंद" and "off" are not in it: as the answer to a question
 * ("on or off?") they are an answer.
 */
export const HINDI_STOP_WORDS = {
  STOPW: 'रुको रुक रोको रोक स्टॉप स्टाप बस ruko ruk roko stop bas',
  QUIET: 'चुप शांत ख़ामोश खामोश chup shant quiet',
  CANCEL: 'रद्द रद रदद कैंसल कैन्सल कैंसिल निरस्त cancel',
  NEVERMIND:
    'रहने_दो छोड़ो छोड़_दो जाने_दो भूल_जाओ कोई_बात_नहीं नेवर_माइंड नेवरमाइंड कुछ_नहीं rehne_do ' +
    'chhodo koi_baat_nahi nevermind never_mind',
} as const;

/**
 * What may stand beside those words without making the request one of something else ("बस करो", "रुक जाओ", "अभी रुको"). The `light`
 * words are set aside by the command pipeline wherever they are (the light verbs, "to be", the polite word); the `beside` words it lets
 * stand next to a stop, a cancel and a "be quiet", and not next to a "never mind".
 */
export const HINDI_STOP_TAILS = {
  light: ['करो', 'कर', 'दो', 'हो', 'कृपया', 'karo', 'kar', 'ho'],
  beside: ['जाओ', 'जा', 'अब', 'अभी', 'jao', 'ja', 'ab', 'abhi'],
} as const;

/**
 * Latin-script words that the command pipeline takes for Hindi by themselves. A text in Latin script is Hindi for it, and so one of the
 * stops of the lists above, only with one of them; without one it is English there, and is read by the English words alone ("stop stop"
 * is no stop).
 */
export const HINGLISH_STOP_MARKERS = [
  'ruko',
  'roko',
  'chup',
  'karo',
  'kar',
  'abhi',
  'nahi',
] as const;

/** Hindi for the command pipeline by its script: a letter of Devanagari, and the danda, which ends a sentence, is none. */
const DEVANAGARI = /[\u0900-\u0963\u0966-\u097F]/;
const PAUSES = /[.,;:!?"'()[\]\u0964\u0965\u2026-]+/g;

type Phrase = readonly string[];

const phrasesOf = (spellings: string): Phrase[] =>
  spellings.split(' ').map((spelling) => spelling.split('_'));

/** The stop, the cancel and the "be quiet" go together; the "never mind" has words of its own and is not mixed with them. */
const STOP_PHRASES = [
  HINDI_STOP_WORDS.STOPW,
  HINDI_STOP_WORDS.QUIET,
  HINDI_STOP_WORDS.CANCEL,
].flatMap(phrasesOf);
const NEVERMIND_PHRASES = phrasesOf(HINDI_STOP_WORDS.NEVERMIND);
const LIGHT_TAILS: ReadonlySet<string> = new Set<string>(HINDI_STOP_TAILS.light);
const STOP_TAILS: ReadonlySet<string> = new Set<string>([
  ...HINDI_STOP_TAILS.light,
  ...HINDI_STOP_TAILS.beside,
]);
const MARKERS: ReadonlySet<string> = new Set<string>(HINGLISH_STOP_MARKERS);

function phraseAt(
  words: readonly string[],
  at: number,
  phrases: readonly Phrase[],
): Phrase | undefined {
  return phrases.find((phrase) => phrase.every((word, offset) => words[at + offset] === word));
}

/** Whether the words are phrases of one class and, beside them, only the words that go with it: "रुको", "बस करो", "चुप हो जाओ", "रहने दो". */
function readsAs(
  words: readonly string[],
  phrases: readonly Phrase[],
  tails: ReadonlySet<string>,
): boolean {
  let found = 0;
  let at = 0;
  while (at < words.length) {
    const phrase = phraseAt(words, at, phrases);
    if (phrase !== undefined) {
      found += 1;
      at += phrase.length;
    } else if (tails.has(words[at] ?? '')) {
      at += 1;
    } else {
      return false;
    }
  }
  return found > 0;
}

/** Whether normalised text is a complete request to stop in Hindi or Hinglish, and is read as one by the command pipeline. */
function isHindiStop(normalized: string): boolean {
  const words = normalized
    .replace(PAUSES, ' ')
    .split(' ')
    .filter((word) => word !== '');
  const hindi = DEVANAGARI.test(normalized) || words.some((word) => MARKERS.has(word));
  return (
    hindi &&
    (readsAs(words, STOP_PHRASES, STOP_TAILS) || readsAs(words, NEVERMIND_PHRASES, LIGHT_TAILS))
  );
}

/**
 * Whether what was typed or said is, as the command engine reads it, a complete request to stop: the stop command takes it, whatever
 * capitals, full stops, politeness or wake phrase it comes with ("Stop.", "Hey Beekeeper, stop please"), and in Hindi and Hinglish the
 * stop words of `HINDI_STOP_WORDS` with, beside them, only the few words that the commands set aside ("रुको", "बस करो", "chup ho jao").
 * A caller that must not keep such words for itself (the answer to the question of a task) asks this, and sends them on as the request
 * that they are.
 */
export function isStopRequest(text: string): boolean {
  const { text: normalized } = normalizeInput(text);
  return isStopText(normalized) || isHindiStop(normalized);
}
