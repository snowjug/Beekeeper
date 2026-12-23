/**
 * GU-07: which places of a picture of the screen are covered before it goes to a model: every word of a line in which a password, a card number or a key was read.
 */
import { describe, expect, it } from 'vitest';
import { secretBoxes } from '@main/hive/drive/secretPixels';
import type { ScreenWord } from '@main/hive/drive/ports';
import { readingOf, wordAt } from './fakeScreenText';

/** The words of a line of text, side by side, sixty pixels wide and sixteen high. */
const line = (text: string, y: number): ScreenWord[] =>
  text.split(' ').map((word, at) => wordAt(word, 100 + at * 70, y));

describe('the places of a picture that are covered', () => {
  it('are every word of a line with a card number or a password, a little larger than the word, and of no other line', () => {
    const boxes = secretBoxes(
      readingOf(
        ...line('Your order is ready', 100),
        ...line('Card 4111 1111 1111 1111', 200),
        ...line('password: hunter2swordfish', 300),
      ),
    );

    expect([...new Set(boxes.map((box) => box.y))]).toEqual([196, 296]);
    expect(boxes).toHaveLength(7);
    expect(boxes[0]).toEqual({ x: 96, y: 196, width: 68, height: 24 });
  });

  it('are none where nothing is secret', () => {
    expect(secretBoxes(readingOf(...line('Your order number is 12 and ready', 100)))).toEqual([]);
  });

  it('are the whole of a key of several lines, and of no line after it', () => {
    const dashes = '-'.repeat(5);
    const key = [
      ...line(`${dashes}BEGIN PRIVATE KEY${dashes}`, 100),
      ...line('MIIBVQIBADANBgkqhkiG9w0BAQEFAASCAT8wggE7AgEAAkEA', 120),
      ...line('q7HKtmkW3FhWuMCxvTq6dN8Jc3LkYF2H4pQeXkfBzpxVUp5V', 140),
      ...line(`${dashes}END PRIVATE KEY${dashes}`, 160),
    ];

    expect(secretBoxes(readingOf(...key, ...line('Saved to your documents', 180)))).toHaveLength(
      key.length,
    );
  });

  it('covers a number whose groups were each read on a line of its own, and every line of it', () => {
    const boxes = secretBoxes(
      readingOf(
        ...line('Card 4111 1111', 200),
        ...line('1111 1111 paid', 220),
        ...line('Saved to your documents', 240),
      ),
    );

    expect([...new Set(boxes.map((box) => box.y))]).toEqual([196, 216]);
    expect(boxes).toHaveLength(6);
  });

  it('follow the lines that the reading gives, however the words of a line stand', () => {
    // A line that is read on a slant: by where they stand, these words are on different lines.
    const slanted = ['4111', '1111', '1111', '1111'].map((word, at) => ({
      ...wordAt(word, 100 + at * 70, 200 + at * 30),
      line: 3,
    }));

    expect(secretBoxes(readingOf(...slanted))).toHaveLength(4);
  });

  // A window breaks a long value in the middle where its line is full, and each piece alone is no key.
  it('covers a key that the window wrapped, on both of its lines', () => {
    const key = `ghp_${'A1'.repeat(18)}`;
    const boxes = secretBoxes(
      readingOf(
        ...line(`token: ${key.slice(0, 20)}`, 100),
        ...line(key.slice(20), 120),
        ...line('Saved to your documents', 140),
      ),
    );

    expect([...new Set(boxes.map((box) => box.y))]).toEqual([96, 116]);
  });

  it('covers the rest of a password that the window wrapped, and no button that stands beside its text', () => {
    const wrapped = secretBoxes(
      readingOf(...line('password: abcdefgh', 100), ...line('ijklmnop', 120)),
    );
    expect([...new Set(wrapped.map((box) => box.y))]).toEqual([96, 116]);

    const dialog = secretBoxes(
      readingOf(...line('Password: hunter2swordfish', 100), wordAt('Submit', 300, 130)),
    );
    expect([...new Set(dialog.map((box) => box.y))]).toEqual([96]);
  });

  // c-adv 020100 F5: a hanging indent puts the rest of a value under the value, not at the left edge of its line.
  it('covers the rest of a key that is wrapped under the value', () => {
    const key = `ghp_${'A1'.repeat(18)}`;
    const reading = readingOf(
      wordAt('token:', 100, 100),
      wordAt(key.slice(0, 20), 200, 100),
      wordAt(key.slice(20), 200, 120),
    );

    expect([...new Set(secretBoxes(reading).map((box) => box.y))]).toEqual([96, 116]);
  });

  it('are kept inside the picture', () => {
    const [box] = secretBoxes(readingOf(wordAt('4111111111111111', 1250, 714, 60, 16)));

    expect(box).toEqual({ x: 1246, y: 710, width: 34, height: 10 });
  });
});
