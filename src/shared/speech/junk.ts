/**
 * Transcripts that no person said as a request: what a recognizer writes for sound that holds no words (music, typing, a
 * cough), the lines that it has learnt from the subtitles of videos, and words stuck in a loop. They are dropped without
 * a word, and nothing is searched, opened or answered for them.
 */

/** Tags for sounds, as Whisper writes them: [Music], (applause), *coughs*, ♪ la ♪. A long one may be cut off before it closes. */
const SOUND_TAGS = /\[[^\]]*(?:\]|$)|\([^)]*(?:\)|$)|\*[^*]*(?:\*|$)|♪[^♪]*(?:♪|$)/g;

/** Phrases that come out of noise far more often than out of a mouth that asks for something. */
const PHANTOMS: ReadonlySet<string> = new Set([
  'you',
  'thank you',
  'thank you very much',
  'thank you so much',
  'thanks',
  'thanks for watching',
  'thank you for watching',
  'thank you so much for watching',
  'please subscribe',
  'subscribe',
  'like and subscribe',
  'see you next time',
  'see you in the next video',
  'see you',
  'bye',
  'bye bye',
  'okay',
  'ok',
  'so',
  'the',
  'a',
  'uh',
  'um',
  'hmm',
  'hm',
  'mm',
  'mhm',
  'oh',
  'ah',
  'huh',
  // the wake phrase, or the end of it, said again into the bar asks for nothing
  'hey beekeeper',
  'hey bee keeper',
  'beekeeper',
  'bee keeper',
  'धन्यवाद',
  'शुक्रिया',
]);

/**
 * Lines that are read off the credits of videos, as a whole: a request that only holds one of their words ("open amara.org", a
 * Hindi question about subscribing) is a request.
 */
const SUBTITLE_LINE =
  /^(?:subtitles?|subtitled|subtitling|captions?|transcribed|transcription|translated|translation)\s+(?:by|provided)\b|^(?:(?:by|from) )?(?:the )?amara\.org(?: community)?$|^(?:कृपया )?(?:(?:हमारे |मेरे |इस )?(?:चैनल|वीडियो) को )?(?:लाइक (?:और |एवं )?(?:शेयर (?:और |एवं )?)?)?सब्सक्राइब(?: (?:करें|करे|कीजिए|कीजिये|करना न भूलें|करना ना भूलें))?(?: धन्यवाद)?$/;

const plain = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}'.\s]+/gu, ' ')
    .replace(/(?<![\p{L}\p{N}])[.']|[.'](?![\p{L}\p{N}])/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** The same word four times in a row, or the same phrase of up to sixteen words three times (two words: five): a recognizer that is stuck. */
function loops(words: readonly string[]): boolean {
  for (let size = 1; size <= 16; size += 1) {
    const times = size === 1 ? 4 : size < 3 ? 5 : 3;
    for (let start = 0; start + size * times <= words.length; start += 1) {
      let same = true;
      for (let at = start + size; same && at < start + size * times; at += 1) {
        same = words[at] === words[at - size];
      }
      if (same) return true;
    }
  }
  return false;
}

/** Whether the words are only sounds, or stuck in a loop: not speech in any setting. */
export function isNotSpeech(text: string): boolean {
  const words = plain(text.replace(SOUND_TAGS, ' '));
  if (!/[\p{L}\p{N}]/u.test(words)) return true;
  return SUBTITLE_LINE.test(words) || loops(words.split(' '));
}

/** Whether a transcript asks for nothing: not speech, one letter, or a phrase that noise is taken for. */
export function isJunkRequest(text: string): boolean {
  if (isNotSpeech(text)) return true;
  const words = plain(text.replace(SOUND_TAGS, ' '));
  return words.replace(/[^\p{L}\p{N}]/gu, '').length < 2 || PHANTOMS.has(words);
}
