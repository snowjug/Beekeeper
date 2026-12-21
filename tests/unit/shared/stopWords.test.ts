import { describe, expect, it } from 'vitest';
import { HINGLISH_MARKERS } from '@shared/assistant/hinglish';
import {
  HINDI_EXIT_WORDS,
  HINDI_STOP_COMPANIONS,
  HINDI_STOP_WORDS,
  isStopRequest,
  isStopText,
} from '@shared/assistant/stopWords';
import { HINDI_NOT_STOPS, HINDI_STOPS, NOT_STOPS, STOPS } from './stopPhrases';

describe('isStopRequest', () => {
  it.each(STOPS)('takes %j as a request to stop', (text) => {
    expect(isStopRequest(text)).toBe(true);
  });

  it.each(NOT_STOPS)('does not take %j for one', (text) => {
    expect(isStopRequest(text)).toBe(false);
  });

  it('takes the same words in capitals, with a full stop or a question mark, as it takes them without', () => {
    for (const word of ['stop', 'never mind', 'cancel', 'be quiet', "that's all"]) {
      for (const text of [
        word,
        word.toUpperCase(),
        `${word[0]?.toUpperCase() ?? ''}${word.slice(1)}`,
      ]) {
        for (const end of ['', '.', '!', '?', '...']) {
          expect(isStopRequest(`${text}${end}`), `${text}${end}`).toBe(true);
        }
      }
    }
  });

  it('is a request about something else as soon as it says more than the stop words say', () => {
    expect(isStopRequest('stop')).toBe(true);
    expect(isStopRequest('stop the music')).toBe(false);
    expect(isStopRequest('stop at the second one')).toBe(false);
    expect(isStopRequest('close')).toBe(true);
    expect(isStopRequest('close the window')).toBe(false);
  });
});

describe('isStopText', () => {
  it('reads text that the command engine has normalised, and nothing else: capitals and a full stop are not for it', () => {
    expect(isStopText('stop')).toBe(true);
    expect(isStopText('never mind')).toBe(true);
    expect(isStopText('Stop.')).toBe(false);
    expect(isStopText('stop the music')).toBe(false);
    expect(isStopText('')).toBe(false);
  });

  it('reads English only: Hindi is the commands’ to rewrite first', () => {
    expect(isStopText('रुको')).toBe(false);
    expect(isStopText('chup')).toBe(false);
  });
});

describe('isStopRequest, in Hindi and Hinglish', () => {
  it.each(HINDI_STOPS)('takes %j as a request to stop', (text) => {
    expect(isStopRequest(text)).toBe(true);
  });

  it.each(HINDI_NOT_STOPS)('does not take %j for one', (text) => {
    expect(isStopRequest(text)).toBe(false);
  });

  it('reads a nukta however the recogniser wrote it', () => {
    expect(isStopRequest('\u0959ामोश')).toBe(true);
    expect(isStopRequest('\u0916\u093Cामोश')).toBe(true);
    expect(isStopRequest('छोड\u093Cो')).toBe(true);
    expect(isStopRequest('छो\u095Cो')).toBe(true);
  });

  it('writes every word of its lists the way that it reads what it hears: NFKC and lower case, and with no mark of the vocabulary', () => {
    const words = [
      ...Object.values(HINDI_STOP_WORDS).flatMap((list) => list.split(' ')),
      ...HINDI_EXIT_WORDS.split(' '),
      ...HINGLISH_MARKERS,
    ];
    for (const word of words) {
      expect(word, word).not.toBe('');
      expect(word, word).toBe(word.normalize('NFKC').toLowerCase());
      expect(word.startsWith('!'), word).toBe(false);
    }
  });

  // c-sec 082655 F1 (P0): "quit", "kill", "exit" and "close" (and क्विट, किल, एग्जिट, क्लोज) are no answer to "on or off?": said with a word that stands beside a stop ("quit karo"), or in Devanagari, they are the stop of the
  // user, and the question of a task is not answered with them. "बंद", "off" and "band", which are an answer as often as a stop, stay an answer.
  describe('the words for quit, kill, exit and close', () => {
    const SPELLINGS = HINDI_EXIT_WORDS.split(' ');
    const LATIN = SPELLINGS.filter((word) => /^[a-z]+$/.test(word));
    const DEVANAGARI = SPELLINGS.filter((word) => !/^[a-z]+$/.test(word));

    it('are four words in Latin script and the spellings of them in Devanagari', () => {
      expect(LATIN).toEqual(['close', 'quit', 'exit', 'kill']);
      expect(DEVANAGARI.length).toBeGreaterThanOrEqual(6);
    });

    it.each(LATIN)(
      'takes %s with a word that stands beside a stop as a request to stop',
      (word) => {
        for (const text of [
          `${word} karo`,
          `karo ${word}`,
          `${word} kar do`,
          `please ${word} karo`,
        ]) {
          expect(isStopRequest(text), text).toBe(true);
        }
      },
    );

    it.each(DEVANAGARI)(
      'takes %s alone, and with a word that stands beside a stop, as a request to stop',
      (word) => {
        for (const text of [word, `${word} करो`, `${word} कर दो`, `अभी ${word}`, `${word} जी`]) {
          expect(isStopRequest(text), text).toBe(true);
        }
      },
    );

    it('leaves a word for quit that has nothing of Hindi beside it to English, as the commands do, and what is closed makes a request of its own', () => {
      for (const text of [
        'quit',
        'kill',
        'exit',
        'quit notepad',
        'kill karo notepad',
        'क्विट करो नोटपैड',
      ]) {
        expect(isStopRequest(text), text).toBe(false);
      }
      expect(isStopRequest('close')).toBe(true);
    });

    it.each(['बंद', 'बंद करो', 'ऑफ', 'band', 'band karo', 'off', 'off karo', 'bandh', 'बन्द'])(
      'leaves %j to be the answer to a question that is asked of the user',
      (text) => {
        expect(isStopRequest(text), text).toBe(false);
      },
    );

    it('reads a nukta however the recogniser wrote it', () => {
      expect(isStopRequest('क्लो\u095b')).toBe(true);
      expect(isStopRequest('क्लोज\u093c करो')).toBe(true);
      expect(isStopRequest('एग्\u095bिट')).toBe(true);
    });
  });

  // c-cor 063705 F1 (P0): "रुको जी" is a stop for the commands (`जी` is a filler: every rule of them ignores it) and was an answer for the bar, whose few words that may stand beside a stop did not have it.
  // The words are the vocabulary's own now (it is made of the same lists), and the bar reads them as the vocabulary writes them, with the mark of how a spelling is matched taken off: so each spelling
  // must be one that is left as it is read when the mark is off, lower case and as NFKC writes it, like the lists of the stops.
  it.each(Object.entries(HINDI_STOP_COMPANIONS))(
    'has the words of %s as the vocabulary writes them, each lower case and as NFKC writes it once the mark of how it is matched is taken off',
    (_tag, list) => {
      const spellings = list.split(' ');
      expect(spellings.length).toBeGreaterThan(0);
      for (const spelling of spellings) {
        const word = spelling.replace(/^!+/, '');
        expect(word, spelling).not.toBe('');
        expect(word.startsWith('!'), spelling).toBe(false);
        expect(word, spelling).toBe(word.normalize('NFKC').toLowerCase());
      }
    },
  );

  // A filler that is written with the nukta as a mark apart is the same word as the one that is written with it built in: the bar reads both as the vocabulary does, and a filler of two words as one.
  it('reads a filler beside a stop however the nukta was written', () => {
    expect(isStopRequest('ज\u093cरा रुको')).toBe(true);
    expect(isStopRequest('\u095b\u0930\u093e रुको')).toBe(true);
    expect(isStopRequest('ज\u093cरा सा रुको')).toBe(true);
  });
});
