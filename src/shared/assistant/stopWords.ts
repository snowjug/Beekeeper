import { HINGLISH_MARKERS } from './hinglish';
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
 * "Close", "quit", "exit" and "kill", and their spellings in Devanagari: the words for "off" that are no answer to a question ("on or off?" is answered with "बंद" or "off", and nothing asks "quit or kill?"). The commands take
 * them for a stop, as they take the words of `HINDI_STOP_WORDS`, with the words that stand beside a stop ("quit karo", "किल करो") and, in Devanagari, bare; so does the bar, which must not keep them for the answer to the question of a
 * task. They are written as `HINDI_STOP_WORDS` are, and the vocabulary of the commands has them among its words for off, with the mark of how a spelling is matched there (the commands close a program with them: "quit Notepad").
 */
export const HINDI_EXIT_WORDS = 'क्लोज़ क्लोज close क्विट quit एग्जिट एग्ज़िट exit किल kill';

/**
 * The words that the command pipeline sets aside, or lets stand, beside a stop ("बस करो", "रुक जाओ", "अभी रुको", "रुको जी"), by the tag that it gives them, written as its
 * vocabulary writes them: `!` and `!!` say how a spelling is matched there (the reader of the bar takes the mark off and matches the spelling as it stands), and `_` joins the
 * words of a phrase. That vocabulary is made of these lists too, so a word that the commands set aside is one for the bar, and nothing is added to the bar by hand. The first ten
 * are the words that every rule of the commands ignores (`NOISE`: the fillers and the polite words, the light verbs, "to be", "you", the articles); the last five are the words that
 * the stop rule lets stand beside a stop, a cancel and a "be quiet" ("this", "me", "now", the particle "ko", "go"), and a "never mind" takes "this" and "me" only. The words for
 * "off" are in neither: as the answer to a question ("on or off?") they are an answer.
 */
export const HINDI_STOP_COMPANIONS = {
  FILLER:
    '!!कृपया !प्लीज़ !प्लीज !ज़रा !जरा !जी !अच्छा !हेलो !हैलो !हाय !अरे !सुनो !सुनिए !सुनिये !बीकीपर ' +
    '!!तो !!ही !!भी !!ना !ज़रा_सा !जरा_सा !please !pls !plz !zara !!अ !!एन !!a !!an !!the ' +
    '!ji !accha !acha !toh !hi !hello !hey !okay !ok !beekeeper !bee_keeper !!द !!दि !!yaar !!yar ' +
    '!!bhai !!bhaiya !!bro !!boss !!arre !!arey !!oye !!यार !!भाई !!भैया !!ओए',
  DO:
    'करो करें कीजिए कीजिये कीजिएगा करिए करिये करना करता करती करते करके !!कर !!kar !!kr karo kro ' +
    'karein kare kijiye kijiyega kariye karna',
  GIVE: '!!दो !!दीजिए !!दीजिये !!दीजिएगा !!दें !!दे !!देना !!do !!de !!dijiye !!dijiyega !!dena',
  BE: '!!है !!हैं !!हें !!हूँ !!हूं !!हो !!hai !!hain !!hun !!ho !!hein !!इज़ !!इज !!आर !!is !!are',
  HOTA:
    '!!हुआ !!हुई !!हुए !!हुयी !!होता !!होती !!होते !!होने !!रहा !!रही !!रहे !!hua !!hui !!hue !!hota ' +
    '!!hoti !!hote !!raha !!rahi !!rahe',
  YOU: '!!आप !!तुम !!तू !!तुम्हें !!आपको !!तुमने !!आपने !!aap !!tum !!tu !!tumhe !!apko !!aapko !!tumne !!aapne',
  CAN: '!सकता !सकती !सकते !सकूँ !सकूं !सकें !सकोगे !sakta !sakti !sakte !sakun',
  WANT: '!चाहिए !चाहिये !चाहता !चाहती !चाहते !chahiye !chahta !chahti !chahte',
  TURN: '!!टर्न !!turn',
  LIKE: '!!लाइक !!like',
  THAT: '!!यह !!ये !!इस !!इसे !!इसको !!वह !!वो !!उस !!उसे !!उसको !!जो !!yeh !!ye !!ise !!isko !!woh !!wo !!jo',
  ME: '!!मुझे !!मुझको !!मुझ !!mujhe !!mujhko !!mujh !मेरे_लिए !mere_liye !!मी',
  NOW: '!!अभी !!अब !!फिलहाल !इस_समय !!abhi !!ab !!filhal',
  KO: '!!को !!ko',
  GO: '!जाओ !जा !जाइए !जाइये !jao !ja',
} as const;

/** Hindi for the command pipeline by its script: a letter of Devanagari, and the danda, which ends a sentence, is none. */
const DEVANAGARI = /[\u0900-\u0963\u0966-\u097F]/;
const PAUSES = /[.,;:!?"'()[\]\u0964\u0965\u2026-]+/g;

type Phrase = readonly string[];

/**
 * A spelling of the vocabulary as the bar reads what it hears: without the mark of how it is matched there. It is written lower case and as NFKC writes it, as the lists of the stops are (what
 * it hears is read that way), and a test holds the lists to that.
 */
const spelled = (spelling: string): string => spelling.replace(/^!+/, '');

const phrasesOf = (spellings: string): Phrase[] =>
  spellings.split(' ').map((spelling) => spelled(spelling).split('_'));

type Companion = keyof typeof HINDI_STOP_COMPANIONS;

/** The words that every rule of the commands ignores: the first ten of `HINDI_STOP_COMPANIONS`. */
const IGNORED: readonly Companion[] = [
  'FILLER',
  'DO',
  'GIVE',
  'BE',
  'HOTA',
  'YOU',
  'CAN',
  'WANT',
  'TURN',
  'LIKE',
];

/** The phrases of the lists of these words, the longest first: "ज़रा सा" is one word, and not "ज़रा" with a word left over. */
const tailsOf = (tags: readonly Companion[]): Phrase[] =>
  tags
    .flatMap((tag) => phrasesOf(HINDI_STOP_COMPANIONS[tag]))
    .sort((one, other) => other.length - one.length);

/** The stop, the cancel and the "be quiet" go together, and "quit", "kill", "exit" and "close" with them; the "never mind" has words of its own and is not mixed with them. */
const STOP_PHRASES = [
  HINDI_STOP_WORDS.STOPW,
  HINDI_STOP_WORDS.QUIET,
  HINDI_STOP_WORDS.CANCEL,
  HINDI_EXIT_WORDS,
].flatMap(phrasesOf);
const NEVERMIND_PHRASES = phrasesOf(HINDI_STOP_WORDS.NEVERMIND);
/** What the pipeline lets stand beside a "never mind", and beside a stop, a cancel and a "be quiet": see `HINDI_STOP_COMPANIONS`. */
const NEVERMIND_TAILS = tailsOf([...IGNORED, 'THAT', 'ME']);
const STOP_TAILS = tailsOf([...IGNORED, 'THAT', 'ME', 'NOW', 'KO', 'GO']);
/**
 * A text in Latin script is Hindi for the command pipeline, and so one of the stops of the lists above, only with one of the words of `HINGLISH_MARKERS`, the pipeline's own; without one it is English there, and is
 * read by the English words alone ("stop stop" is no stop, "stop zara" is).
 */
const MARKERS: ReadonlySet<string> = new Set<string>(HINGLISH_MARKERS);

function phraseAt(
  words: readonly string[],
  at: number,
  phrases: readonly Phrase[],
): Phrase | undefined {
  return phrases.find((phrase) => phrase.every((word, offset) => words[at + offset] === word));
}

/** Whether the words are phrases of one class and, beside them, only the words that go with it: "रुको", "बस करो", "चुप हो जाओ", "रुको जी", "रहने दो". */
function readsAs(
  words: readonly string[],
  phrases: readonly Phrase[],
  tails: readonly Phrase[],
): boolean {
  let found = 0;
  let at = 0;
  while (at < words.length) {
    const phrase = phraseAt(words, at, phrases);
    if (phrase !== undefined) {
      found += 1;
      at += phrase.length;
      continue;
    }
    const tail = phraseAt(words, at, tails);
    if (tail === undefined) return false;
    at += tail.length;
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
    (readsAs(words, STOP_PHRASES, STOP_TAILS) || readsAs(words, NEVERMIND_PHRASES, NEVERMIND_TAILS))
  );
}

/**
 * Whether what was typed or said is, as the command engine reads it, a complete request to stop: the stop command takes it, whatever
 * capitals, full stops, politeness or wake phrase it comes with ("Stop.", "Hey Beekeeper, stop please"), and in Hindi and Hinglish the
 * stop words of `HINDI_STOP_WORDS` and the words for "quit", "kill", "exit" and "close" of `HINDI_EXIT_WORDS` with, beside them, the words that the commands set aside (`HINDI_STOP_COMPANIONS`: "रुको", "बस करो", "chup ho jao",
 * "रुको जी", "रुक जाइए", "quit karo").
 * A caller that must not keep such words for itself (the answer to the question of a task) asks this, and sends them on as the request
 * that they are.
 */
export function isStopRequest(text: string): boolean {
  const { text: normalized } = normalizeInput(text);
  return isStopText(normalized) || isHindiStop(normalized);
}
