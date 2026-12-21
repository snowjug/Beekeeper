import { describe, expect, it, vi } from 'vitest';
import { HINGLISH_MARKERS } from '@shared/assistant/hinglish';
import {
  HINDI_EXIT_WORDS,
  HINDI_OFF_WORDS,
  HINDI_STOP_COMPANIONS,
  HINDI_STOP_WORDS,
} from '@shared/assistant/stopWords';
import { normalizeUtterance } from '@main/commands/hindi';
import { endsWhatIsGoingOn } from '@main/commands/hindi/ending';
import { Utterance } from '@main/commands/hindi/utterance';
import { VOCABULARY } from '@main/commands/hindi/vocabulary';
import { understand } from './support';

// The vocabulary of the commands is made of these lists: the words that end what is going on, the words that stand beside them, the words for off. Whether the commands read words as a stop is
// asked of the commands (`AssistantService.readsAsStop`, tested with the real engine in tests/unit/main/assistant/readsAsStop.test.ts), and no list of the stops is kept beside them.

/** Whether the commands run a stop for these words, as the assistant reads them: through the Hindi pipeline and the real command engine. */
const commandsStop = (text: string): boolean => understand(text).intent?.command.id === 'stop';

describe('the words that end what is going on are the vocabulary of the commands', () => {
  it.each(Object.entries(HINDI_STOP_WORDS))(
    '%s of the vocabulary is the list, and no other word is added to it by hand',
    (tag, list) => {
      const entries = VOCABULARY.filter(([symbol]) => symbol === tag);
      expect(entries.map(([, spellings]) => spellings)).toEqual([list]);
    },
  );

  it.each(Object.entries(HINDI_STOP_COMPANIONS))(
    '%s of the vocabulary is the list of the words that stand beside a stop',
    (tag, list) => {
      const entries = VOCABULARY.filter(([symbol]) => symbol === tag);
      expect(entries.map(([, spellings]) => spellings)).toEqual([list]);
    },
  );

  // c-sec 082655 F1 (P0): the words for "quit", "kill", "exit" and "close" are words for off in the vocabulary (it closes a program with them), and they are told from the words for off that are an
  // answer ("बंद", "off") by their payload: the question of a task is answered with the second kind and not with the first.
  it('has the words for off of both kinds, written as the vocabulary writes a word of its own: the exit words with the payload that tells them, the others without', () => {
    const marked = (list: string): string[] => list.split(' ').map((word) => `!${word}`);
    expect(
      VOCABULARY.filter(([symbol]) => symbol === 'OFF').map(([, spellings]) => spellings),
    ).toEqual([marked(HINDI_OFF_WORDS).join(' ')]);
    expect(
      VOCABULARY.filter(([symbol]) => symbol === 'OFF=exit').map(([, spellings]) => spellings),
    ).toEqual([marked(HINDI_EXIT_WORDS).join(' ')]);
  });

  it.each(HINGLISH_MARKERS)('%s is a word that the commands take for Hindi', (marker) => {
    expect(normalizeUtterance(marker).locale).toBe('hi');
  });
});

describe('what ends what is going on, of the words that the commands read as a stop', () => {
  it('is a word for stop, cancel, be quiet and never mind, and a word for quit, kill, exit and close, whatever stands beside it', () => {
    for (const list of [...Object.values(HINDI_STOP_WORDS), HINDI_EXIT_WORDS]) {
      for (const spelling of list.split(' ')) {
        const text = `${spelling.replace(/_/g, ' ')} करो`;
        expect(endsWhatIsGoingOn(text), text).toBe(true);
      }
    }
  });

  it('is no word for off, and no word that only stands beside a stop: the commands run those as a stop when they are said by themselves, and they are an answer to a question', () => {
    for (const text of ['बंद', 'band karo', 'ऑफ करो', 'जाओ', 'अभी', 'मुझे']) {
      expect(commandsStop(text), text).toBe(true);
      expect(endsWhatIsGoingOn(text), text).toBe(false);
    }
  });

  it('is English as the stop command reads it: its words alone decide', () => {
    for (const text of ['stop', 'enough', 'close', 'stop it now', "that's all"]) {
      expect(endsWhatIsGoingOn(text), text).toBe(true);
    }
  });

  it('is so when the pipeline cannot read the words: a stop is never taken for an answer on a guess', () => {
    const read = vi.spyOn(Utterance, 'from').mockImplementation(() => {
      throw new Error('not read');
    });
    try {
      expect(endsWhatIsGoingOn('बंद')).toBe(true);
      expect(read).toHaveBeenCalled();
    } finally {
      read.mockRestore();
    }
  });
});
