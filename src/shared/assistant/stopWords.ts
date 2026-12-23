/**
 * A complete request to stop, once it is normalised (see `normalizeInput`): a word that ends what is going on, and at most one of the
 * few words that say what, and nothing more. "stop the music" is a request about the music, and "close the window" is about a window:
 * they are not this. It is the English reading, which the stop command makes (what is said in Hindi or Hinglish is rewritten to it by the pipeline of the commands first, and
 * whether the commands read words as a stop is asked of them: `AssistantService.readsAsStop`).
 */
const STOP_WORDS =
  /^(?:stop|cancel|never ?mind|nvm|forget (?:it|that|about it)|be quiet|quiet|silence|hush|shush|enough|that'?s (?:all|enough)|that will be all|that'?ll be all|dismiss|close)(?:\s+(?:that|it|this|now|listening|talking|speaking|everything))?$/;

/**
 * Of the words that are a stop, those that only close the bar or quiet it, and do not say that Beekeeper is to stop what it does ("stop" and "cancel" do): "close", "dismiss", "never mind", "that's all",
 * "enough", "be quiet". They stop everything that is under way all the same, as they always did, but what works in the background for the person's own purpose (focus mode keeping windows out of the way) is
 * not what they were said to.
 */
const DISMISSAL_WORDS = /^(?!stop\b|cancel\b)/;

/** Whether text that the command engine has already normalised is a complete request to stop. */
export function isStopText(normalized: string): boolean {
  return STOP_WORDS.test(normalized);
}

/** Whether a request to stop is one that only closes the bar or quiets it: "never mind", "close", "be quiet" and the others, which are not "stop" or "cancel". */
export function isDismissalText(normalized: string): boolean {
  return isStopText(normalized) && DISMISSAL_WORDS.test(normalized);
}

/**
 * The Hindi and Hinglish words that end what is going on, by the tag that the command pipeline gives them (STOPW is "stop", QUIET "be
 * quiet", CANCEL "cancel", NEVERMIND "never mind"). Spellings are separated by spaces and `_` joins the words of a phrase, which is how
 * the vocabulary of the commands writes them: that vocabulary (main/commands/hindi/vocabulary.ts) is made of this list, so that a word
 * that is here is a stop for the commands, and nothing is added to the vocabulary by hand. A spelling has no `!` before it, and is
 * written lower case and as NFKC writes it. "बंद" and "off" are not in it: as the answer to a question ("on or off?") they are an answer
 * (`HINDI_OFF_WORDS`).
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
 * them for a stop, as they take the words of `HINDI_STOP_WORDS`, with the words that stand beside a stop ("quit karo", "किल करो") and, in Devanagari, bare; and so does what is said to the question of a task, which is not an answer
 * but the stop of the user. They are written as `HINDI_STOP_WORDS` are, and the vocabulary of the commands has them among its words for off, as a word for off of another kind (`OFF=exit`: the commands close a program with them,
 * "quit Notepad").
 */
export const HINDI_EXIT_WORDS = 'क्लोज़ क्लोज close क्विट quit एग्जिट एग्ज़िट exit किल kill';

/**
 * The words for "off" that are an answer to a question as often as a stop ("on or off?" is answered with "बंद" or "off"): the commands take them for a stop when they are said by themselves (a bare "बंद" closes the
 * bar), and what is said to the question of a task is their answer and not the stop of the user (`AssistantService.readsAsStop`). They are written as `HINDI_STOP_WORDS` are, with the mark of how a spelling is matched in
 * the vocabulary of the commands, which has them as the words for off (`OFF`).
 */
export const HINDI_OFF_WORDS = 'बंद बन्द band bandh bnd ऑफ off';

/**
 * The words that the command pipeline sets aside, or lets stand, beside a stop ("बस करो", "रुक जाओ", "अभी रुको", "रुको जी"), by the tag that it gives them, written as its
 * vocabulary writes them: `!` and `!!` say how a spelling is matched there, and `_` joins the
 * words of a phrase. That vocabulary is made of these lists, so a word that the commands set aside beside a stop is listed here, and nothing is added to the vocabulary by hand. The first ten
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
