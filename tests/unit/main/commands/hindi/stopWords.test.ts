import { describe, expect, it } from 'vitest';
import { HINGLISH_MARKERS } from '@shared/assistant/hinglish';
import {
  HINDI_EXIT_WORDS,
  HINDI_STOP_COMPANIONS,
  HINDI_STOP_WORDS,
  isStopRequest,
} from '@shared/assistant/stopWords';
import { normalizeUtterance } from '@main/commands/hindi';
import { VOCABULARY } from '@main/commands/hindi/vocabulary';
import { HINDI_STOPS } from '../../../shared/stopPhrases';
import { understand } from './support';

// The bar keeps the words of a stop for the stop, and does not take them for the answer to the question of a task; the commands run them as
// a stop, through the Hindi pipeline and the stop command. One list of words is read by both (the vocabulary is made of it), and what the bar
// keeps must be a stop for the commands, or it would be neither an answer nor a stop.

/** Whether the commands run a stop for these words, as the assistant reads them: through the Hindi pipeline and the real command engine. */
const commandsStop = (text: string): boolean => understand(text).intent?.command.id === 'stop';

/** The words that the bar and the commands take for a stop by themselves: the stop, the "be quiet", the cancel and the "never mind", and "quit", "kill", "exit" and "close" (c-sec 082655 F1). */
const STOP_WORDS_OF_BOTH = { ...HINDI_STOP_WORDS, EXIT: HINDI_EXIT_WORDS };

/** Every spelling of the lists, a phrase as the words that it is said with. */
const SPELLINGS = Object.entries(STOP_WORDS_OF_BOTH).flatMap(([tag, list]) =>
  list.split(' ').map((spelling) => ({ tag, text: spelling.replace(/_/g, ' ') })),
);

/** Every spelling of the words that the commands set aside beside a stop, as it is said: without the mark of how the vocabulary matches it. */
const COMPANIONS = Object.entries(HINDI_STOP_COMPANIONS).flatMap(([tag, list]) =>
  list
    .split(' ')
    .map((spelling) => ({ tag, text: spelling.replace(/^!+/, '').replace(/_/g, ' ') })),
);
const TAILS: readonly string[] = COMPANIONS.map(({ text }) => text);
/**
 * The first spelling of each kind of stop (the stop, the "be quiet", the cancel, the "never mind", "quit" and the like), and the words in Latin script that are no word of Hindi by themselves (they are English to the
 * commands unless a word that is Hindi stands beside them: "stop zara", "quit hai"; c-sec 082655 F1).
 */
const FIRSTS: readonly string[] = [
  ...Object.keys(STOP_WORDS_OF_BOTH).map(
    (tag) => SPELLINGS.find((spelling) => spelling.tag === tag)?.text ?? '',
  ),
  'stop',
  'bas',
  'ruk',
  'quiet',
  'shant',
  'cancel',
  'nevermind',
  'chhodo',
  'close',
  'quit',
  'exit',
  'kill',
];
/** One of each, for the texts that have two of them. */
const FEW: readonly string[] = Object.keys(HINDI_STOP_COMPANIONS).map(
  (tag) => COMPANIONS.find((companion) => companion.tag === tag)?.text ?? '',
);

/** Each spelling alone, twice, and with one of each kind of word that may stand beside it, before and after; the first of each class with every such word; a few with two, and the classes mixed. */
function candidates(): string[] {
  const texts: string[] = [];
  for (const { text } of SPELLINGS) {
    texts.push(text, `${text} ${text}`);
    for (const tail of FEW) texts.push(`${text} ${tail}`, `${tail} ${text}`);
  }
  const firsts = FIRSTS;
  for (const first of firsts) {
    for (const tail of TAILS) texts.push(`${first} ${tail}`, `${tail} ${first}`);
    for (const one of FEW) {
      for (const other of FEW) texts.push(`${first} ${one} ${other}`, `${one} ${first} ${other}`);
    }
    for (const second of firsts) texts.push(`${first} ${second}`);
  }
  return texts;
}

describe('the stop words of the commands and of the assistant bar are one list', () => {
  it.each(Object.entries(HINDI_STOP_WORDS))(
    '%s of the vocabulary is the list that the bar reads, and no other word is added to it by hand',
    (tag, list) => {
      const entries = VOCABULARY.filter(([symbol]) => symbol === tag);
      expect(entries.map(([, spellings]) => spellings)).toEqual([list]);
    },
  );

  // c-sec 082655 F1 (P0): the words for "quit", "kill", "exit" and "close" are words for off in the vocabulary (it closes a program with them), and the list of them is the bar's: the bar was not told them.
  it('has the words for quit, kill, exit and close among the words for off in the vocabulary, written as the vocabulary writes a word of its own, and the words that are an answer stay among them', () => {
    const off = VOCABULARY.filter(([symbol]) => symbol === 'OFF').flatMap(([, spellings]) =>
      spellings.split(' '),
    );
    for (const word of HINDI_EXIT_WORDS.split(' ')) expect(off, word).toContain(`!${word}`);
    for (const word of ['!बंद', '!band', '!ऑफ', '!off']) expect(off, word).toContain(word);
  });

  it.each(SPELLINGS)('agree on the word "$text" ($tag)', ({ text }) => {
    expect(isStopRequest(text), text).toBe(commandsStop(text));
  });

  it('keeps for the stop only what the commands run as a stop, with each word that may stand beside it', () => {
    const kept = candidates().filter((text) => isStopRequest(text));
    const lost = kept.filter((text) => !commandsStop(text));

    expect(lost).toEqual([]);
    expect(kept.length).toBeGreaterThan(300);
  }, 60_000);

  // c-cor 063705 F1 (P0): the other way as well. A word that the commands set aside beside a stop ("रुको जी") was an answer for the bar, which had a few of them by hand. The words are
  // the vocabulary's own now, and a stop that has any of them beside it is the same for both: what the commands run as a stop is a stop for the bar, and what the bar keeps is one for the commands.
  it('agrees with the commands on a stop with each word that they set aside beside it, before and after, for each kind of stop', () => {
    const firsts = FIRSTS;
    const different: string[] = [];
    let stops = 0;
    for (const first of firsts) {
      for (const tail of TAILS) {
        for (const text of [`${first} ${tail}`, `${tail} ${first}`]) {
          const commands = commandsStop(text);
          if (commands) stops += 1;
          if (isStopRequest(text) !== commands) different.push(text);
        }
      }
    }
    expect(different).toEqual([]);
    expect(stops).toBeGreaterThan(1_000);
  }, 120_000);

  it.each(Object.entries(HINDI_STOP_COMPANIONS))(
    '%s of the vocabulary is the list that the bar reads for the words that stand beside a stop',
    (tag, list) => {
      const entries = VOCABULARY.filter(([symbol]) => symbol === tag);
      expect(entries.map(([, spellings]) => spellings)).toEqual([list]);
    },
  );

  it.each(HINGLISH_MARKERS)('%s is a word that the commands take for Hindi', (marker) => {
    expect(normalizeUtterance(marker).locale).toBe('hi');
  });
});

describe('what the bar keeps for the stop in Hindi and Hinglish is a stop for the commands', () => {
  it.each(HINDI_STOPS)('%j', (text) => {
    expect(isStopRequest(text)).toBe(true);
    expect(commandsStop(text), `the commands read "${understand(text).spoken.text}"`).toBe(true);
  });

  it.each(['बस स्टॉप कहाँ है', 'बस नंबर बयालीस', 'रुको मत'])(
    '%j is no stop for the bar and none for the commands',
    (text) => {
      expect(isStopRequest(text)).toBe(false);
      expect(commandsStop(text)).toBe(false);
    },
  );

  it('leaves to the commands what is an answer as often as a stop: "बंद करो" is a stop for them and not for the bar', () => {
    expect(commandsStop('बंद करो')).toBe(true);
    expect(isStopRequest('बंद करो')).toBe(false);
  });
});
