import { describe, expect, it } from 'vitest';
import {
  HINDI_STOP_COMPANIONS,
  HINDI_STOP_WORDS,
  HINGLISH_STOP_MARKERS,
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

/** Every spelling of the lists, a phrase as the words that it is said with. */
const SPELLINGS = Object.entries(HINDI_STOP_WORDS).flatMap(([tag, list]) =>
  list.split(' ').map((spelling) => ({ tag, text: spelling.replace(/_/g, ' ') })),
);

/** Every spelling of the words that the commands set aside beside a stop, as it is said: without the mark of how the vocabulary matches it. */
const COMPANIONS = Object.entries(HINDI_STOP_COMPANIONS).flatMap(([tag, list]) =>
  list
    .split(' ')
    .map((spelling) => ({ tag, text: spelling.replace(/^!+/, '').replace(/_/g, ' ') })),
);
const TAILS: readonly string[] = COMPANIONS.map(({ text }) => text);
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
  const firsts = Object.keys(HINDI_STOP_WORDS).map(
    (tag) => SPELLINGS.find((spelling) => spelling.tag === tag)?.text ?? '',
  );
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
    const firsts = Object.keys(HINDI_STOP_WORDS).map(
      (tag) => SPELLINGS.find((spelling) => spelling.tag === tag)?.text ?? '',
    );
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

  it.each(HINGLISH_STOP_MARKERS)('%s is a word that the commands take for Hindi', (marker) => {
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
