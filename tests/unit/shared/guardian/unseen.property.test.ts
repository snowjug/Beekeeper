/**
 * The characters of a text that a reader does not see, for any text that the alphabet of `support/unseenText` can make (see there): one function names them, the check of a tool and the
 * question about a step are made from it, and so a text is shown as it is kept, or it is refused. A failure says the seed that made the text: BEEKEEPER_SEED=<seed> BEEKEEPER_RUNS=1.
 */
import { describe, expect, it } from 'vitest';
import {
  asAsked,
  askedLine,
  askedLineCut,
  askedLineEnds,
  hasUnseen,
  stripHidden,
  unseenPlaces,
} from '@shared/guardian/text';
import { property } from '../../support/property';
import {
  LOOSE_CHARACTERS,
  NEIGHBOURS,
  WHOLE,
  anyText,
  hiddenText,
  seenText,
} from '../../support/unseenText';

/** A text with the characters of some places left out, written here and not taken from the code under test. */
const without = (text: string, places: readonly number[]): string => {
  const gone = new Set(places);
  return Array.from(text)
    .filter((_character, at) => !gone.has(at))
    .join('');
};

/** What a question does to a text by design, as `\s` has it with the three hidden characters that it takes for blanks put back: a run of blanks is one space, and there is none at the ends. */
const lineOf = (text: string): string =>
  text.replace(/[^\S\v\f\ufeff]+/g, ' ').replace(/^ | $/g, '');

describe('the characters that a reader does not see, in any text', () => {
  property('are named by one function, which hasUnseen and asAsked are made from', (random) => {
    const text = anyText(random);
    const places = unseenPlaces(text);
    expect(hasUnseen(text)).toBe(places.length > 0);
    expect(asAsked(text)).toBe(without(text, places));
    expect(places).toEqual([...new Set(places)].sort((one, other) => one - other));
    for (const place of places) {
      expect(place).toBeLessThan(Array.from(text).length);
      // Only a hidden character is ever named, and a blank never.
      expect(stripHidden(Array.from(text)[place] ?? 'x')).toBe('');
    }
  });

  property(
    'are the one difference between a question and the text: the question is the text when none is named',
    (random) => {
      const text = anyText(random);
      expect(lineOf(asAsked(text)) === lineOf(text)).toBe(!hasUnseen(text));
    },
  );

  property(
    'leave a text that has none of them when they are left out, and hidden characters are the only ones that are',
    (random) => {
      const text = anyText(random);
      const left = asAsked(text);
      expect(hasUnseen(left)).toBe(false);
      expect(asAsked(left)).toBe(left);
      expect(stripHidden(left)).toBe(stripHidden(text));
    },
  );

  property(
    'are none in a text in which a reader sees everything: plain characters and whole sequences',
    (random) => {
      expect(hasUnseen(seenText(random))).toBe(false);
    },
  );

  property(
    'are named when a character that no reader sees is put in a text, wherever it is put',
    (random) => {
      expect(hasUnseen(hiddenText(random))).toBe(true);
    },
  );

  property('are none of the ones in a whole sequence, whatever is written around it', (random) => {
    const whole = random.pick(WHOLE);
    const around = (): string => random.pick(['', ' ', 'a', '1', '\n', '\u8fbb', '\u0915', '.']);
    expect(hasUnseen(`${around()}${whole}${around()}`)).toBe(false);
  });

  property(
    'have a question that is one line of what is seen, no longer than asked, and the text on one line when that fits',
    (random) => {
      const text = anyText(random);
      const max = random.int(1, 30);
      for (const shown of [
        askedLine(text, max),
        askedLineEnds(text, max),
        askedLineCut(text, max).text,
      ]) {
        expect(hasUnseen(shown)).toBe(false);
        expect(Array.from(shown).length).toBeLessThanOrEqual(max);
      }
      const whole = lineOf(asAsked(text));
      expect(askedLineCut(text, max).cut).toBe(Array.from(whole).length > max);
      if (!hasUnseen(text) && Array.from(lineOf(text)).length <= max) {
        expect(askedLine(text, max)).toBe(lineOf(text));
        expect(askedLineEnds(text, max)).toBe(lineOf(text));
        expect(askedLineCut(text, max)).toEqual({ text: lineOf(text), cut: false });
      }
    },
  );
});

describe('a joiner, a selector or a hidden character between two characters', () => {
  it('is named, or not, by the same rule that makes the question, for every pair of neighbours that the alphabet has', () => {
    const disagree: string[] = [];
    for (const left of NEIGHBOURS) {
      for (const middle of LOOSE_CHARACTERS) {
        for (const right of NEIGHBOURS) {
          for (const mark of ['', '\u0301', '\u064e', '\u094d']) {
            const text = `${left}${mark}${middle}${right}`;
            if (hasUnseen(text) === (lineOf(asAsked(text)) === lineOf(text))) {
              disagree.push(JSON.stringify(text));
            }
          }
        }
      }
    }
    expect(disagree).toEqual([]);
  });
});
