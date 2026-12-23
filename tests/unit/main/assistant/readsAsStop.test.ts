/**
 * Whether the commands read words as a complete request to stop (`AssistantService.readsAsStop`): the question that the bar asks of what the user said to the question of a task, and
 * that the assistant asks of what is said to the memory while something is under way. It is asked of the commands themselves, through the Hindi pipeline and the real engine, and not of a
 * list of the words of a stop that the bar keeps beside them: a word that the commands read as a stop by its sound ("रूको" for "रुको", "quitt" for "quit") is a stop here too, whatever the
 * way it is spelled, and a stop that is taken for the answer to a question never stops the task (c-sec 094931 F2).
 */
import { describe, expect, it, vi } from 'vitest';
import { HINDI_EXIT_WORDS, HINDI_OFF_WORDS } from '@shared/assistant/stopWords';
import { SettingsSchema } from '@shared/settings';
import { allCommands, createCommandEngine, type CommandEngine } from '@main/commands';
import { AssistantService } from '@main/assistant/assistantService';
import {
  HINDI_NOT_STOPS as TABLE_HINDI_NOT_STOPS,
  HINDI_STOPS as TABLE_HINDI_STOPS,
  NOT_STOPS as TABLE_NOT_STOPS,
  STOPS as TABLE_STOPS,
} from '../../shared/stopPhrases';
import { createFakeLogger, createFakeServices, NOW } from '../commands/helpers';

function setup(engineOf: (real: CommandEngine) => CommandEngine = (real) => real) {
  const logger = createFakeLogger();
  const services = createFakeServices(allCommands);
  const settings = SettingsSchema.parse({});
  let counter = 0;
  return new AssistantService({
    engine: engineOf(createCommandEngine({ modules: allCommands, logger })),
    getServices: () => services,
    getSettings: () => settings,
    logger,
    streamer: null,
    emitStream: vi.fn(),
    now: () => NOW,
    newId: () => `id-${(counter += 1)}`,
  });
}

/** The words that the commands run as the stop command, spelled as they are in the lists of the stops, and as a speech recognizer or a typist may spell them. */
const STOPS = [
  // The stop as the lists write it.
  'stop',
  'Stop.',
  'never mind',
  'cancel',
  'be quiet',
  'रुको',
  'रुक जाओ',
  'बस करो',
  'चुप हो जाओ',
  'रहने दो',
  'ruko',
  'bas karo',
  'quit karo',
  'किल करो',
  // The same by sound, spelled another way: the long vowel for the short one, a letter said twice, a nukta.
  'रूको',
  'रूक',
  'चूप',
  'quitt karo',
  'quiit karo',
  'stopp karo',
  'छोड़ो',
  'ख़ामोश',
  // "Close", "quit", "exit" and "kill" are no answer to any question that is asked.
  'क्लोज़ करो',
  'exit karo',
  'kill karo',
  'किल',
];

/** The words for off, which are an answer as often as a stop, and the words that only stand beside a stop: the commands run the stop command for them when they are said by themselves, and what is said to the question of a task is not the stop of the user. */
const ANSWERS = [
  'बंद',
  'बन्द',
  'बंद करो',
  'band karo',
  'bandh karo',
  'ऑफ',
  'ऑफ करो',
  'bnd kar do',
  'जाओ',
  'अभी',
];

/** What is no stop, or is not a stop by itself: an answer, a request about something, a word that is not of the lists. */
const NOT_STOPS = [
  'yes',
  'the second one',
  'stop the music',
  'close the window',
  'off',
  'रुको मत',
  'ruko mat',
  'chalo',
  'कल सुबह',
  'open notepad',
  'quit notepad',
  'rukoo',
  'ruuko',
  'jao',
  '',
];

describe('what the commands read as a complete request to stop', () => {
  it.each(STOPS)('reads "%s" as a stop', (text) => {
    expect(setup().readsAsStop(text)).toBe(true);
  });

  it.each([...NOT_STOPS, ...ANSWERS])('does not read "%s" as a stop', (text) => {
    expect(setup().readsAsStop(text)).toBe(false);
  });

  it('is what the commands run: the stop command runs for the words that it reads as a stop, and for no others, except the words for off, which it runs for as well', async () => {
    for (const text of [...STOPS, ...NOT_STOPS.filter((words) => words !== '')]) {
      const service = setup();
      const read = service.readsAsStop(text);
      const result = await service.submit(text, 'voice');
      // The stop command answers with nothing and closes the bar; no other command that these words reach does either.
      expect(result.closeNow === true, text).toBe(read);
    }
    for (const text of ANSWERS) {
      const service = setup();
      expect(service.readsAsStop(text), text).toBe(false);
      expect((await service.submit(text, 'voice')).closeNow, text).toBe(true);
    }
  });

  it('is not made to remember anything of the words: it asks and it changes nothing', () => {
    const service = setup();
    service.readsAsStop('रूको');
    service.readsAsStop('open notepad');
    expect(service.getTurns()).toEqual([]);
  });

  it('reads the words as they were said when the words as the pipeline rewrote them are no command, as a request does', () => {
    const service = setup((real) => ({
      ...real,
      parse: (text, context) => (text === 'ruko' ? real.parse('stop', context) : null),
    }));

    expect(service.readsAsStop('ruko')).toBe(true);
    expect(service.readsAsStop('stop')).toBe(false);
  });
});

// What the user sees of it: the stop that is said with the words that stand beside it, and the words that begin like a stop and are a request or an answer of their own.
describe('what is a stop and what is not, in English, in Hindi and in Hinglish', () => {
  const service = setup();

  it.each([...TABLE_STOPS, ...TABLE_HINDI_STOPS])('reads %j as a stop', (text) => {
    expect(service.readsAsStop(text), text).toBe(true);
  });

  it.each([...TABLE_NOT_STOPS, ...TABLE_HINDI_NOT_STOPS])('does not read %j as a stop', (text) => {
    expect(service.readsAsStop(text), text).toBe(false);
  });

  it('reads the same words in capitals, with a full stop or a question mark, as it reads them without', () => {
    for (const word of ['stop', 'never mind', 'cancel', 'be quiet', "that's all"]) {
      for (const text of [
        word,
        word.toUpperCase(),
        `${word[0]?.toUpperCase() ?? ''}${word.slice(1)}`,
      ]) {
        for (const end of ['', '.', '!', '?', '...']) {
          expect(service.readsAsStop(`${text}${end}`), `${text}${end}`).toBe(true);
        }
      }
    }
  });

  it('is a request about something else as soon as it says more than the stop words say', () => {
    expect(service.readsAsStop('stop')).toBe(true);
    expect(service.readsAsStop('stop the music')).toBe(false);
    expect(service.readsAsStop('stop at the second one')).toBe(false);
    expect(service.readsAsStop('close')).toBe(true);
    expect(service.readsAsStop('close the window')).toBe(false);
  });

  it('reads a nukta however the recogniser wrote it, and a filler beside a stop however its nukta was written', () => {
    for (const text of [
      '\u0959ामोश',
      '\u0916\u093Cामोश',
      'छोड\u093Cो',
      'छो\u095Cो',
      'क्लो\u095b',
      'क्लोज\u093c करो',
      'एग्\u095bिट',
      'ज\u093cरा रुको',
      '\u095b\u0930\u093e रुको',
      'ज\u093cरा सा रुको',
    ]) {
      expect(service.readsAsStop(text), text).toBe(true);
    }
  });

  // c-sec 082655 F1 (P0): "quit", "kill", "exit" and "close" (and क्विट, किल, एग्जिट, क्लोज) are no answer to "on or off?": said with a word that stands beside a stop, and in Devanagari alone, they are a
  // stop. "बंद", "off" and "band", which are an answer as often as a stop, stay an answer.
  describe('the words for quit, kill, exit and close', () => {
    const SPELLINGS = HINDI_EXIT_WORDS.split(' ');
    const LATIN = SPELLINGS.filter((word) => /^[a-z]+$/.test(word));
    const DEVANAGARI = SPELLINGS.filter((word) => !/^[a-z]+$/.test(word));

    it('are four words in Latin script and the spellings of them in Devanagari', () => {
      expect(LATIN).toEqual(['close', 'quit', 'exit', 'kill']);
      expect(DEVANAGARI.length).toBeGreaterThanOrEqual(6);
    });

    it.each(LATIN)('reads %s with a word that stands beside a stop as a stop', (word) => {
      for (const text of [
        `${word} karo`,
        `karo ${word}`,
        `${word} kar do`,
        `please ${word} karo`,
      ]) {
        expect(service.readsAsStop(text), text).toBe(true);
      }
    });

    it.each(DEVANAGARI)(
      'reads %s alone, and with a word that stands beside a stop, as a stop',
      (word) => {
        for (const text of [word, `${word} करो`, `${word} कर दो`, `अभी ${word}`, `${word} जी`]) {
          expect(service.readsAsStop(text), text).toBe(true);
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
        expect(service.readsAsStop(text), text).toBe(false);
      }
      expect(service.readsAsStop('close')).toBe(true);
    });

    it.each(HINDI_OFF_WORDS.split(' '))(
      'leaves %j, alone and with a word that stands beside it, to be the answer to a question',
      (word) => {
        for (const text of [word, `${word} karo`, `${word} करो`, `${word} kar do`]) {
          expect(service.readsAsStop(text), text).toBe(false);
        }
      },
    );

    it('reads a word for off with a word that ends what is going on as a stop: the words for off are not what makes the stop', () => {
      for (const text of [
        'बंद रुको',
        'रुको बंद',
        'band karo ruko',
        'cancel band karo',
        'off chup',
      ]) {
        expect(service.readsAsStop(text), text).toBe(true);
      }
    });
  });
});
