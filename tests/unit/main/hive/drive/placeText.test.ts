import { describe, expect, it } from 'vitest';
import type { ScreenReading, ScreenWord } from '@main/hive/drive/ports';
import { MAX_SEEN_CHARS, readPlaces } from '@main/hive/drive/placeText';

const word = (text: string, x: number, y: number, width = 40, height = 14): ScreenWord => ({
  text,
  x,
  y,
  width,
  height,
});
const picture = (...words: ScreenWord[]): ScreenReading => ({ width: 1000, height: 800, words });
/** A place of the picture, as the fractions a model gives, from the pixels it is at. */
const at = (x: number, y: number) => ({ x: x / 1000, y: y / 800 });

describe('what is written at a place of a picture', () => {
  it('is the word that the place is on', () => {
    const reading = picture(word('Send', 500, 400), word('Cancel', 300, 400, 60));
    expect(readPlaces(reading, [at(520, 407)])).toEqual({ seen: 'Send', unread: false });
  });

  it('is the word beside the place when it is within reach, as a click on the padding of a button is', () => {
    const reading = picture(word('Send', 500, 400));
    expect(readPlaces(reading, [at(560, 407)])).toEqual({ seen: 'Send', unread: false });
  });

  it('is nothing, and the place is unread, when no word is within reach: an icon, an empty field', () => {
    const reading = picture(word('Send', 500, 400));
    expect(readPlaces(reading, [at(700, 407)])).toEqual({ seen: '', unread: true });
    expect(readPlaces(reading, [at(520, 600)])).toEqual({ seen: '', unread: true });
  });

  it('is unread when the words of the picture could not be read at all, or there are none', () => {
    expect(readPlaces(null, [at(520, 407)])).toEqual({ seen: '', unread: true });
    expect(readPlaces(picture(), [at(520, 407)])).toEqual({ seen: '', unread: true });
  });

  it('is the nearest word and the ones about as near, and not the rows above and below', () => {
    // A menu: Copy, Paste, Delete, one under the other, 30 pixels apart.
    const menu = picture(word('Copy', 200, 100), word('Paste', 200, 130), word('Delete', 200, 160));
    expect(readPlaces(menu, [at(215, 107)]).seen).toBe('Copy');
    expect(readPlaces(menu, [at(215, 137)]).seen).toBe('Paste');
    expect(readPlaces(menu, [at(215, 167)]).seen).toBe('Delete');
  });

  it('is both words when the place is between two that are about equally near, so that neither is left out', () => {
    const reading = picture(word('Cancel', 300, 400, 60), word('Send', 380, 400));
    const both = readPlaces(reading, [at(372, 407)]);
    expect(both.seen).toBe('Cancel Send');
    expect(both.unread).toBe(false);
  });

  it('is everything written at the two ends of a drag, and unread when either end is', () => {
    const reading = picture(word('Volume', 100, 100), word('Delete', 700, 500));
    expect(readPlaces(reading, [at(120, 107), at(720, 507)])).toEqual({
      seen: 'Volume Delete',
      unread: false,
    });
    expect(readPlaces(reading, [at(120, 107), at(900, 700)])).toMatchObject({
      seen: 'Volume',
      unread: true,
    });
    expect(readPlaces(reading, [at(900, 700), at(120, 107)])).toMatchObject({
      seen: 'Volume',
      unread: true,
    });
  });

  it('reaches further for big words than for small ones', () => {
    const big = picture(word('Send', 500, 400, 120, 40));
    expect(readPlaces(big, [at(560, 470)]).unread).toBe(false);
    const small = picture(word('Send', 500, 400, 30, 10));
    expect(readPlaces(small, [at(560, 470)]).unread).toBe(true);
  });

  it('keeps what it says short, and says each word once', () => {
    const many = picture(
      ...Array.from({ length: 40 }, (_, index) => word('Delete', 500 + (index % 2), 400, 40, 14)),
    );
    const { seen } = readPlaces(many, [at(520, 407)]);
    expect(seen).toBe('Delete');
    const wide = picture(
      ...Array.from({ length: 80 }, (_, index) => word(`word${index}`, 500, 400, 40, 14)),
    );
    expect(readPlaces(wide, [at(520, 407)]).seen.length).toBeLessThanOrEqual(MAX_SEEN_CHARS);
  });

  it('is unread when what is there did not all fit: the words that were left out may be the ones that make a step risky', () => {
    const reading = picture(word('a'.repeat(399), 0, 0, 900, 16), word('Delete', 850, 700, 80, 16));
    const read = readPlaces(reading, [at(10, 8), at(860, 708)]);
    expect(read.unread).toBe(true);
    // What fitted is still said, for the person who is asked.
    expect(read.seen).toBe('a'.repeat(399));
    // With room for both words the same two places are read, and the destination is what it is.
    const short = picture(word('a'.repeat(300), 0, 0, 900, 16), word('Delete', 850, 700, 80, 16));
    expect(readPlaces(short, [at(10, 8), at(860, 708)])).toEqual({
      seen: `${'a'.repeat(300)} Delete`,
      unread: false,
    });
  });
});

describe('a phrase that makes a step risky and is split over two words', () => {
  // "Don't Save" and "Run anyway" are one control; the word under the place is only half of it.
  const dont = word("Don't", 100, 100);
  const save = word('Save', 148, 100);

  it.each([
    ['the second word', 168],
    ['the first word', 120],
  ])('is read whole when the place is on %s', (_which, x) => {
    const reading = picture(dont, save, word('Cancel', 300, 100, 60));
    expect(readPlaces(reading, [at(x, 108)])).toEqual({ seen: "Don't Save", unread: false });
  });

  it('is read whole for the other phrases that are made of two words, whatever the apostrophe', () => {
    for (const [first, second] of [
      ['Run', 'anyway'],
      ['Sign', 'out'],
      ['Log', 'out'],
      ['Don\u2019t', 'Save'],
      ['Dont', 'Save'],
      ['Sign', 'o\u00fat'],
      ['Ru\u0301n', 'anyway'],
    ] as const) {
      const reading = picture(word(first, 100, 100, 40), word(second, 148, 100, 50));
      expect(readPlaces(reading, [at(170, 108)]).seen).toBe(`${first} ${second}`);
      expect(readPlaces(reading, [at(120, 108)]).seen).toBe(`${first} ${second}`);
    }
  });

  it('is not made of words that are on another line, or far away: they are other controls', () => {
    const below = picture(word("Don't", 100, 100), word('Save', 148, 130));
    expect(readPlaces(below, [at(170, 138)]).seen).toBe('Save');
    const apart = picture(word("Don't", 100, 100), word('Save', 400, 100));
    expect(readPlaces(apart, [at(420, 108)]).seen).toBe('Save');
  });

  it('takes no neighbour that is not needed to make the phrase: a button next to a risky one is not read as risky', () => {
    const row = picture(word('Cancel', 100, 100, 60), word('Delete', 176, 100, 50));
    expect(readPlaces(row, [at(120, 108)]).seen).toBe('Cancel');
    expect(readPlaces(row, [at(190, 108)]).seen).toBe('Delete');
    // A word that says it with an accent on a letter says it all the same, so it needs no neighbour either.
    const accent = picture(word('Cancel', 100, 100, 60), word('D\u00e9lete', 176, 100, 50));
    expect(readPlaces(accent, [at(120, 108)]).seen).toBe('Cancel');
    expect(readPlaces(accent, [at(190, 108)]).seen).toBe('D\u00e9lete');
    const before = picture(word('D\u00e9lete', 100, 100, 50), word('Cancel', 160, 100, 60));
    expect(readPlaces(before, [at(180, 108)]).seen).toBe('Cancel');
    expect(readPlaces(before, [at(120, 108)]).seen).toBe('D\u00e9lete');
  });

  it('takes the neighbour on each side, so that a word in the middle of a longer line is read with the one that completes it', () => {
    const line = picture(
      word('Press', 40, 100),
      word('Run', 100, 100, 30),
      word('anyway', 138, 100, 50),
    );
    expect(readPlaces(line, [at(112, 108)]).seen).toBe('Run anyway');
  });
});
