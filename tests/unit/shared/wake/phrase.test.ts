import { describe, expect, it } from 'vitest';
import {
  checkGrammarFor,
  COMMON_WORDS,
  confirmsPhrase,
  DEFAULT_WAKE_ALIASES,
  DEFAULT_WAKE_PHRASE,
  DEFAULT_WAKE_PHRASE_SHOWN,
  findPhrase,
  FIRST_WORD_CONFIDENCE,
  grammarFor,
  MAX_PHRASE_LENGTH,
  namedWakePhrase,
  normalizePhrase,
  phraseMatches,
  RESERVED_WORDS,
  shownWakePhrase,
  wakeAliasesOf,
} from '@shared/wake/phrase';
import { property, type Random } from '../../support/property';

const heard = (text: string) => ({ text, final: true });
const reason = (text: string) => {
  const result = normalizePhrase(text);
  return result.ok ? 'ok' : result.reason;
};

describe('a phrase that may wake Beekeeper', () => {
  it('is the default one, which stays valid, and nothing else is given to it as an alias', () => {
    expect(normalizePhrase(DEFAULT_WAKE_PHRASE)).toEqual({
      ok: true,
      phrase: 'hey beekeeper',
      words: ['hey', 'beekeeper'],
    });
    expect(DEFAULT_WAKE_PHRASE).toBe('hey beekeeper');
    expect(DEFAULT_WAKE_ALIASES).toEqual(['hey bee keeper']);
    expect(wakeAliasesOf('hey beekeeper')).toEqual(['hey bee keeper']);
    expect(wakeAliasesOf('  HEY  Beekeeper ')).toEqual(['hey bee keeper']);
    expect(wakeAliasesOf('okay jarvis')).toEqual([]);
  });

  it.each([
    ['  Hey   BEEKEEPER  ', 'hey beekeeper'],
    ['ｈｅｙ ｂｅｅｋｅｅｐｅｒ', 'hey beekeeper'],
    ['hey bee\u200bkeeper', 'hey beekeeper'],
    ['hey\u202e \u2066beekeeper', 'hey beekeeper'],
    ['İki ARI', 'iki ari'],
    ['hey jarvis', 'hey jarvis'],
    ['don’t panic beekeeper', "don't panic beekeeper"],
    ['don‘t panic beekeeper', "don't panic beekeeper"],
    ['don\u02bct panic beekeeper', "don't panic beekeeper"],
    ['hey bee-keeper', 'hey bee-keeper'],
    ['hey bee\u2010keeper', 'hey bee-keeper'],
    ['hey bee\u2011keeper', 'hey bee-keeper'],
    ['wake up beekeeper please', 'wake up beekeeper please'],
    ['hey beekeeper\tnow', 'hey beekeeper now'],
  ])('reads %j as %j', (text, phrase) => {
    const result = normalizePhrase(text);
    expect(result).toMatchObject({ ok: true, phrase });
    if (result.ok) expect(result.words.join(' ')).toBe(phrase);
  });

  it.each([
    ['', 'empty'],
    ['   \t ', 'empty'],
    ['\u200b\u200d\u2060', 'empty'],
    ['beekeeper', 'too-short'],
    ['hey', 'too-short'],
    ['hey b', 'too-short'],
    ['hey beekeeper please wake up', 'too-long'],
    ['hey beekeeper2', 'not-letters'],
    ['hey 123', 'not-letters'],
    ['hey bee_keeper', 'not-letters'],
    ['hey beekeeper!', 'not-letters'],
    ['hey, beekeeper', 'not-letters'],
    ["hey 'beekeeper", 'not-letters'],
    ['hey beekeeper-', 'not-letters'],
    ['hey bee--keeper', 'not-letters'],
    ['hey pčela', 'not-letters'],
    ['hey пчела', 'not-letters'],
    ['hey 🐝 jarvis', 'not-letters'],
    ['ok computer', 'too-common'],
    ['hey you', 'too-common'],
    ['yes please', 'too-common'],
    ['hello there', 'too-common'],
    ['Okay, so', 'not-letters'],
    ['stop beekeeper', 'reserved'],
    ['hey CANCEL beekeeper', 'reserved'],
    ['non-stop jarvis', 'reserved'],
    ['stop now', 'reserved'],
    ['stopwatch beekeeper', 'ok'],
    ['cancelled beekeeper', 'ok'],
  ])('refuses or accepts %j: %s', (text, expected) => {
    expect(reason(text)).toBe(expected);
  });

  it('takes two to four words, and not one more or fewer', () => {
    expect(reason('hey beekeeper')).toBe('ok');
    expect(reason('hey beekeeper wake')).toBe('ok');
    expect(reason('hey beekeeper wake jarvis')).toBe('ok');
    expect(reason('hey beekeeper wake jarvis nova')).toBe('too-long');
    expect(reason('jarvis')).toBe('too-short');
  });

  it('takes a word of two letters, and not one of one', () => {
    expect(reason('hi nova')).toBe('ok');
    expect(reason('hey n')).toBe('too-short');
  });

  it('takes a word of twenty letters, and not one of twenty-one', () => {
    expect(reason(`hey ${'z'.repeat(20)}`)).toBe('ok');
    expect(reason(`hey ${'z'.repeat(21)}`)).toBe('too-long');
  });

  it('counts the letters of a word and not the hyphen or the apostrophe inside it', () => {
    expect(reason(`hey ${'z'.repeat(10)}-${'z'.repeat(10)}`)).toBe('ok');
    expect(reason(`hey ${'z'.repeat(10)}-${'z'.repeat(11)}`)).toBe('too-long');
    expect(reason(`hey ${'z'.repeat(10)}'${'z'.repeat(11)}`)).toBe('too-long');
  });

  it('takes a phrase of no more characters than the field that it is sent in holds', () => {
    const longest = Array.from({ length: 4 }, () => 'z'.repeat(20)).join(' ');
    expect(longest.length).toBeGreaterThan(MAX_PHRASE_LENGTH);
    expect(reason(longest)).toBe('too-long');
    const fits = Array.from({ length: 4 }, () => 'z'.repeat(19)).join(' ');
    expect(fits.length).toBeLessThanOrEqual(MAX_PHRASE_LENGTH);
    expect(reason(fits)).toBe('ok');
  });

  it('says what is wrong first with the letters, then with the length, then with the words themselves', () => {
    // Digits and a count of words that is too long: the letters are what is said.
    expect(reason('hey 5 beekeeper please wake up')).toBe('not-letters');
    // Reserved and common at once: reserved is said.
    expect(reason('stop it')).toBe('reserved');
  });

  it('refuses a phrase made only of words that are said all day, and keeps one with a word of its own', () => {
    for (const word of COMMON_WORDS) {
      expect(word, word).toBe(word.toLowerCase());
      expect(word, word).toMatch(/^[a-z]+$/);
    }
    expect(COMMON_WORDS).toEqual(
      expect.arrayContaining(['ok', 'hey', 'yes', 'no', 'stop', 'cancel', 'computer']),
    );
    expect(reason('hey computer')).toBe('too-common');
    expect(reason('hey computer jarvis')).toBe('ok');
    expect(reason('hey bee')).toBe('ok');
  });

  it('never lets the emergency words be part of a phrase', () => {
    expect([...RESERVED_WORDS].sort()).toEqual(['cancel', 'stop']);
    for (const word of RESERVED_WORDS) {
      for (const text of [
        `${word} beekeeper`,
        `hey ${word}`,
        `hey ${word.toUpperCase()} beekeeper`,
        `hey non-${word}`,
        `hey ${word}\u200b beekeeper`,
      ]) {
        expect(reason(text), text).toBe('reserved');
      }
    }
  });

  property('is read the same way again: what it was read as reads as itself', (random) => {
    const text = random.text(0, 40);
    const result = normalizePhrase(text);
    if (!result.ok) return;
    expect(normalizePhrase(result.phrase)).toEqual(result);
  });

  property('is read the same way again for a phrase that is made to be valid', (random) => {
    const result = normalizePhrase(decorated(random, validPhrase(random)));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(normalizePhrase(result.phrase)).toEqual(result);
    expect(result.words.length).toBeGreaterThanOrEqual(2);
    expect(result.words.length).toBeLessThanOrEqual(4);
  });
});

describe('the grammar that the recognizer is given', () => {
  it('is the phrase, its aliases and [unk], as the text of a JSON list', () => {
    expect(JSON.parse(grammarFor('hey beekeeper', ['hey bee keeper']))).toEqual([
      'hey beekeeper',
      'hey bee keeper',
      '[unk]',
    ]);
  });

  it('is the phrase and [unk] for a phrase with no alias', () => {
    expect(JSON.parse(grammarFor('hey beekeeper'))).toEqual(['hey beekeeper', '[unk]']);
  });

  it('has each entry once, however it was written', () => {
    expect(
      JSON.parse(
        grammarFor('hey beekeeper', ['Hey  Beekeeper', 'hey bee keeper', 'hey bee keeper']),
      ),
    ).toEqual(['hey beekeeper', 'hey bee keeper', '[unk]']);
  });

  it('is written as the recognizer says words: lower case, with a hyphen as two words, and nothing else', () => {
    expect(JSON.parse(grammarFor('Hey Bee-Keeper', []))).toEqual(['hey bee keeper', '[unk]']);
    expect(JSON.parse(grammarFor('don’t wake beekeeper', []))).toEqual([
      "don't wake beekeeper",
      '[unk]',
    ]);
  });

  it('is only [unk] for a phrase that has no word', () => {
    expect(JSON.parse(grammarFor('', ['  ']))).toEqual(['[unk]']);
  });

  it('is only [unk] for a phrase that has what was not made out in it', () => {
    expect(JSON.parse(grammarFor('hey [unk] beekeeper', ['[unk]']))).toEqual(['[unk]']);
  });
});

describe('what is heard that is the phrase', () => {
  const phrase = 'hey beekeeper';
  const aliases = ['hey bee keeper'];

  it.each([
    'hey beekeeper',
    'Hey Beekeeper',
    'um hey beekeeper please',
    'hey beekeeper what time is it',
    'ok then hey beekeeper',
    'hey, beekeeper!',
    'hey bee keeper',
    'uh hey bee keeper what time is it',
    'hey  \t beekeeper',
    'ｈｅｙ ｂｅｅｋｅｅｐｅｒ',
    'hey bee\u200bkeeper',
    '[unk] hey beekeeper [unk]',
    'hey beekeeper hey beekeeper',
  ])('is %j', (text) => {
    expect(phraseMatches(heard(text), phrase, aliases)).toBe(true);
  });

  it.each([
    ['hey beekeepers', 'a word that goes on'],
    ['they beekeeper', 'a word that begins sooner'],
    ['hey beekeeper\u0027s', 'a word with an ending'],
    ['hey beekeeperx', 'a word with a letter more'],
    ['xhey beekeeper', 'a word with a letter before'],
    ['heybeekeeper', 'the words run together'],
    ['hey beekeeperhey', 'the words run together after'],
    ['hey be keeper', 'another way of splitting the word'],
    ['hey keeper', 'a word missing'],
    ['beekeeper hey', 'the words the other way round'],
    ['hey please beekeeper', 'a word between'],
    ['hey [unk] beekeeper', 'a word that was not made out between'],
    ['hey', 'a part'],
    ['beekeeper', 'the other part'],
    ['', 'nothing'],
    ['[unk]', 'only what was not made out'],
    ['unk', 'the letters of what was not made out'],
  ])('is not %j: %s', (text) => {
    expect(phraseMatches(heard(text), phrase, aliases)).toBe(false);
  });

  it('is never a partial result, whatever it says', () => {
    for (const text of ['hey beekeeper', 'hey bee keeper', 'um hey beekeeper please']) {
      expect(phraseMatches({ text, final: false }, phrase, aliases)).toBe(false);
      expect(phraseMatches({ text, final: true }, phrase, aliases)).toBe(true);
    }
  });

  it('is the words run together only when that is declared as an alias', () => {
    expect(phraseMatches(heard('heybeekeeper'), phrase, aliases)).toBe(false);
    expect(phraseMatches(heard('um heybeekeeper'), phrase, [...aliases, 'heybeekeeper'])).toBe(
      true,
    );
    expect(phraseMatches(heard('hey bee keeper'), phrase, [])).toBe(false);
  });

  it('is a phrase with a hyphen when the words are heard apart, as the recognizer writes them', () => {
    expect(phraseMatches(heard('hey bee keeper'), 'hey bee-keeper')).toBe(true);
    expect(phraseMatches(heard('hey bee-keeper'), 'hey bee-keeper')).toBe(true);
    expect(phraseMatches(heard('hey beekeeper'), 'hey bee-keeper')).toBe(false);
  });

  it('is a phrase with an apostrophe in the word the way the recognizer writes it', () => {
    expect(phraseMatches(heard("um don't panic beekeeper"), "don't panic beekeeper")).toBe(true);
    expect(phraseMatches(heard('um don’t panic beekeeper'), "don't panic beekeeper")).toBe(true);
    expect(phraseMatches(heard('um dont panic beekeeper'), "don't panic beekeeper")).toBe(false);
  });

  it('reads the letters of Turkish as it reads a phrase', () => {
    expect(phraseMatches(heard('İKİ ARI'), 'iki ari')).toBe(true);
    expect(phraseMatches(heard('ıkı arı'), 'iki ari')).toBe(true);
  });

  it('is nothing for a phrase that has no word, and nothing is made of what is not text', () => {
    expect(phraseMatches(heard('hey beekeeper'), '')).toBe(false);
    expect(phraseMatches(heard('hey beekeeper'), '  ', ['', '[unk]'])).toBe(false);
    expect(phraseMatches(heard(''), '')).toBe(false);
  });

  it('is nothing for a phrase that has what was not made out in it, so that noise is never a wake', () => {
    expect(phraseMatches(heard('[unk]'), '[unk]')).toBe(false);
    expect(phraseMatches(heard('hey [unk] beekeeper'), 'hey [unk] beekeeper')).toBe(false);
    expect(phraseMatches(heard('um [unk] [unk]'), 'hey beekeeper', ['[unk]'])).toBe(false);
  });

  it('does not take what was not made out, which the recognizer writes [unk], for a word that is spelled unk', () => {
    expect(phraseMatches(heard('hey unk'), 'hey unk')).toBe(true);
    expect(phraseMatches(heard('hey [unk]'), 'hey unk')).toBe(false);
    expect(phraseMatches(heard('hey [UNK]'), 'hey unk')).toBe(false);
  });

  property('matches a phrase, and an alias, among other words', (random) => {
    const phraseText = validPhrase(random);
    const alias = validPhrase(random);
    const text = [surrounding(random), decorated(random, phraseText), surrounding(random)].join(
      ' ',
    );
    expect(phraseMatches(heard(text), phraseText, [alias]), text).toBe(true);
    const aliased = [surrounding(random), decorated(random, alias), surrounding(random)].join(' ');
    expect(phraseMatches(heard(aliased), phraseText, [alias]), aliased).toBe(true);
    expect(phraseMatches({ text, final: false }, phraseText, [alias]), text).toBe(false);
  });

  property(
    'does not match when a word of it is only the beginning or the end of a longer one',
    (random) => {
      const words = distinctWords(random, random.int(2, 4));
      const at = random.int(0, words.length - 1);
      const word = words[at] ?? 'qqqqq';
      const longer = random.chance(0.5)
        ? `${word}${random.pick(['q', 'xz', 'kkk'])}`
        : `${random.pick(['q', 'xz', 'kkk'])}${word}`;
      const text = [
        surrounding(random),
        words.map((each, index) => (index === at ? longer : each)).join(' '),
        surrounding(random),
      ].join(' ');
      expect(phraseMatches(heard(text), words.join(' ')), text).toBe(false);
      // And the words run together are not the phrase either.
      expect(
        phraseMatches(heard(`${surrounding(random)} ${words.join('')}`), words.join(' ')),
        text,
      ).toBe(false);
    },
  );

  property('does not throw whatever is heard or asked for, and says yes or no', (random) => {
    const text = random.text(0, 60);
    const phraseText = random.text(0, 20);
    const result = phraseMatches({ text, final: random.chance() }, phraseText, [
      random.text(0, 10),
    ]);
    expect(typeof result).toBe('boolean');
    expect(typeof grammarFor(phraseText, [random.text(0, 10)])).toBe('string');
    expect(typeof normalizePhrase(text).ok).toBe('boolean');
  });
});

describe('the phrase as it is shown', () => {
  it.each([
    ['', 'Hey Beekeeper'],
    ['   ', 'Hey Beekeeper'],
    ['\n\t ', 'Hey Beekeeper'],
    ['okay hive', 'okay hive'],
    ['  Okay Hive ', 'Okay Hive'],
  ])('shows %j as %j', (chosen, shown) => {
    expect(shownWakePhrase(chosen)).toBe(shown);
  });

  it('writes the built-in phrase as the name that people know it by, and not as the recognizer is given it', () => {
    expect(DEFAULT_WAKE_PHRASE_SHOWN).toBe('Hey Beekeeper');
    expect(DEFAULT_WAKE_PHRASE_SHOWN.toLowerCase()).toBe(DEFAULT_WAKE_PHRASE);
  });
});

describe('the phrase as a place that takes no text names it', () => {
  it.each([
    ['', 'Hey Beekeeper'],
    ['   ', 'Hey Beekeeper'],
    ['\n\t ', 'Hey Beekeeper'],
    ['okay hive', 'okay hive'],
    ['  Okay   HIVE ', 'okay hive'],
    ['okay\u202e hive\u200b', 'okay hive'],
    ["o'neil-smith band", "o'neil-smith band"],
  ])(
    'names %j as %j: the built-in phrase, or the phrase as the recognizer is given it',
    (chosen, named) => {
      expect(namedWakePhrase(chosen)).toBe(named);
    },
  );

  it.each([
    ['he said "hello there"'],
    ['okay hive"'],
    ['a'.repeat(300)],
    ['okay hive please wake up now'],
    ['okay'],
    ['stop it'],
    ['hey okay'],
    ['okay 2 hive'],
    ['\u200b'],
  ])('names nothing for %j: it is not a phrase that is listened for', (chosen) => {
    expect(namedWakePhrase(chosen)).toBeNull();
  });

  it('names the longest phrase that may be chosen whole', () => {
    const words = ['abcdefghijklmnopqrs', 'abcdefghijklmnopqrt', 'abcdefghijklmnopqru'];
    const longest = [...words, 'abcdefghijklmnopqrv'].join(' ');
    expect(longest.length).toBeLessThanOrEqual(MAX_PHRASE_LENGTH);
    expect(namedWakePhrase(longest)).toBe(longest);
  });

  property(
    'never names a quote, a hidden character or more than 80 characters, whatever was chosen',
    (random) => {
      const chosen = random.chance()
        ? random.text(0, 120)
        : `${decorated(random, validPhrase(random))}${random.text(0, 3)}`;
      const named = namedWakePhrase(chosen);
      if (named === null || named === DEFAULT_WAKE_PHRASE_SHOWN) return;
      expect(named.length, chosen).toBeLessThanOrEqual(MAX_PHRASE_LENGTH);
      expect(named, chosen).toMatch(/^[a-z'-]+(?: [a-z'-]+){1,3}$/);
    },
    { runs: 200 },
  );
});

/** Letters that no word of English that this is checked against is made of: a phrase of them is always valid. */
const LETTERS = [...'qxzjkvwy'];

function word(random: Random): string {
  return random.list(5, 12, () => random.pick(LETTERS)).join('');
}

function distinctWords(random: Random, count: number): string[] {
  const words: string[] = [];
  while (words.length < count) {
    const next = word(random);
    if (!words.includes(next)) words.push(next);
  }
  return words;
}

function validPhrase(random: Random): string {
  return distinctWords(random, random.int(2, 4)).join(' ');
}

/** Words that are not letters at all, so that they are never a word of a phrase or part of one. */
function surrounding(random: Random): string {
  return random.list(0, 3, () => String(random.int(0, 99999))).join(' ');
}

/** The same phrase written another way: in capitals, with other spaces and a hidden character between the words. */
function decorated(random: Random, phraseText: string): string {
  return phraseText
    .split(' ')
    .map((each) => (random.chance(0.3) ? each.toUpperCase() : each))
    .join(random.pick([' ', '  ', ' \t ', ' \u200b', '\u2060 ']));
}

/** Words as the recognizer gives them with `setWords`, half a second each, with the confidence of each. */
const recognized = (text: string, confidences: readonly number[] = []) =>
  text.split(' ').map((word, index) => ({
    word,
    conf: confidences[index] ?? 1,
    start: index / 2,
    end: index / 2 + 0.4,
  }));

describe('where the phrase stands, its first word heard clearly', () => {
  const aliases = ['hey bee keeper'];
  const found = (text: string, confidences?: number[]) =>
    findPhrase(recognized(text, confidences), DEFAULT_WAKE_PHRASE, aliases);

  it('gives where the phrase or its alias starts and ends in the audio, among other words', () => {
    expect(found('hey beekeeper')).toEqual({ start: 0, end: 0.9 });
    expect(found('um hey bee keeper [unk]')).toEqual({ start: 0.5, end: 1.9 });
  });

  // Confidences as measured: a real "hey" at 1, a "the" or "a" forced into "hey" at 0.5 to 0.72; the other words may be unsure.
  it('does not take a first word that was not heard clearly, whatever the others are', () => {
    expect(found('hey beekeeper', [0.64, 1])).toBeNull();
    expect(found('hey beekeeper', [1, 0.56])).not.toBeNull();
    expect(found('hey bee keeper', [1, 0.84, 0.84])).not.toBeNull();
  });

  it('takes a later phrase whose first word is clear after one whose first word is not', () => {
    expect(found('hey beekeeper hey beekeeper', [0.5, 1, 1, 1])).toEqual({ start: 1, end: 1.9 });
  });

  it.each(['they beekeeper', 'hey keeper', 'hey [unk] beekeeper', ''])(
    'finds no phrase in %j',
    (text) => {
      expect(found(text)).toBeNull();
    },
  );

  property('finds it exactly when the first word is at least as sure as asked', (random) => {
    const phraseText = validPhrase(random);
    const count = phraseText.split(' ').length;
    const confidences = Array.from({ length: count }, () => random.float(0, 1));
    const sure = (confidences[0] ?? 0) >= FIRST_WORD_CONFIDENCE;
    expect(findPhrase(recognized(phraseText, confidences), phraseText) !== null, phraseText).toBe(
      sure,
    );
  });
});

describe('the second look at what was taken for the phrase', () => {
  it('is given the phrase, its alias, their words after the first, and words that sound like them', () => {
    const entries = JSON.parse(
      checkGrammarFor(DEFAULT_WAKE_PHRASE, DEFAULT_WAKE_ALIASES),
    ) as string[];
    expect(entries.slice(0, 2)).toEqual(['hey beekeeper', 'hey bee keeper']);
    expect(entries).toContain('beekeeper');
    expect(entries).toContain('bee keeper');
    expect(entries).toContain('book keeper');
    expect(entries.at(-1)).toBe('[unk]');
    expect(new Set(entries).size).toBe(entries.length);
    expect(JSON.parse(checkGrammarFor('hey jarvis'))).toContain('jarvis');
  });

  // What the second grammar made of speech that was measured: a real "hey beekeeper" often comes back as "a beekeeper".
  it.each(['hey beekeeper', 'a beekeeper', 'hey bee keeper', 'hey bee keeper [unk]'])(
    'confirms %j',
    (text) => {
      expect(confirmsPhrase(text, DEFAULT_WAKE_PHRASE, DEFAULT_WAKE_ALIASES)).toBe(true);
    },
  );

  it.each(['hey bookkeeper', 'a bookkeeper', 'hey keeper', 'keeper bee', 'hey bee', '[unk]', ''])(
    'does not confirm %j',
    (text) => {
      expect(confirmsPhrase(text, DEFAULT_WAKE_PHRASE, DEFAULT_WAKE_ALIASES)).toBe(false);
    },
  );

  it('confirms a phrase of the user by its words that are not said all day', () => {
    expect(confirmsPhrase('jarvis', 'hey jarvis')).toBe(true);
    expect(confirmsPhrase('hey', 'hey jarvis')).toBe(false);
    expect(confirmsPhrase('nova listen', 'wake up nova')).toBe(true);
  });
});
