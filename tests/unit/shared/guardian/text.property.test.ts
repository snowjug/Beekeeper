/**
 * Properties of the text hygiene that everything from outside goes through (window titles, control names, monitor
 * names, screen text): whatever the text, what comes out has nothing hidden in it and is not longer than asked.
 */
import { describe, expect, it } from 'vitest';
import { countHidden, singleLine, stripHidden } from '@shared/guardian/text';
import { normalizeAppName } from '@shared/guardian/policy';
import { property, type Random } from '../../support/property';

// The hidden characters of the generator's alphabet, listed here and not taken from the code under test, so that a
// range lost from the code is noticed.
const HIDDEN = new Set([
  '\u0000',
  '\u001b',
  '\u007f',
  '\u0085',
  '\u00ad',
  '\u200b',
  '\u200e',
  '\u202e',
  '\u2066',
  '\ufeff',
  '\u{e0041}',
]);
const hiddenIn = (text: string): boolean => Array.from(text).some((char) => HIDDEN.has(char));

describe('stripHidden, for any text', () => {
  property('takes away exactly the hidden characters, whatever the text', (random) => {
    const text = random.text(0, 60);
    expect(stripHidden(text)).toBe(
      Array.from(text)
        .filter((char) => !HIDDEN.has(char))
        .join(''),
    );
  });

  property(
    'leaves nothing hidden, keeps the line breaks, and only ever takes characters away',
    (random) => {
      const text = random.text(0, 60);
      const clean = stripHidden(text);
      expect(countHidden(clean)).toBe(0);
      expect(hiddenIn(clean)).toBe(false);
      // What is left is the text with some characters taken out, in the same order.
      const rest = Array.from(clean);
      let at = 0;
      for (const char of Array.from(text)) {
        if (rest[at] === char) at += 1;
      }
      expect(at).toBe(rest.length);
      // Line breaks and tabs are the only whitespace of the control range that stays.
      for (const kept of ['\n', '\r', '\t']) {
        expect(clean.split(kept).length).toBe(text.split(kept).length);
      }
    },
  );

  property('does nothing the second time', (random) => {
    const once = stripHidden(random.text(0, 60));
    expect(stripHidden(once)).toBe(once);
  });
});

describe('singleLine, for any text and any length', () => {
  property(
    'is one line with nothing hidden, no longer than asked, and does nothing the second time',
    (random) => {
      const max = random.int(1, 40);
      const line = singleLine(random.text(0, 120), max);
      expect(countHidden(line)).toBe(0);
      expect(hiddenIn(line)).toBe(false);
      expect(/[\n\r\t]/.test(line)).toBe(false);
      expect(Array.from(line).length).toBeLessThanOrEqual(max);
      expect(line).toBe(line.trim());
      expect(singleLine(line, max)).toBe(line);
    },
  );

  property(
    'keeps a text that is short enough, apart from its whitespace and what is hidden in it',
    (random) => {
      const words = random.list(0, 6, () => random.text(1, 6, [...'abcxyz019']));
      const text = words.join(random.pick([' ', '  ', '\n', '\t ']));
      expect(singleLine(text, 200)).toBe(words.join(' '));
    },
  );

  it('cuts at the characters a person sees: a character of two code units is never split', () => {
    const line = singleLine('\u{1f41d}'.repeat(30), 10);
    expect(Array.from(line)).toHaveLength(10);
    expect(line.endsWith('\u2026')).toBe(true);
    expect(line.includes('\ufffd')).toBe(false);
  });
});

describe('normalizeAppName, for any name a window or a tool may give', () => {
  const pieces = ['notepad', 'Notepad', 'NOTEPAD.EXE', 'a b', 'x.y', '.exe', ''];
  const folders = ['', 'C:\\Windows\\System32\\', 'D:\\Apps\\', '/usr/bin/', '  ', ' C:\\x\\'];

  property('has no folder in it, no capitals and no spaces at the ends', (random: Random) => {
    const name = random.pick(folders) + random.pick(pieces);
    const normal = normalizeAppName(name);
    expect(/[\\/]/.test(normal)).toBe(false);
    expect(normal).toBe(normal.toLowerCase());
    expect(normal).toBe(normal.trim());
  });

  property('gives the same answer for a program, whichever way it is written', (random: Random) => {
    const base = random.pick(['notepad', 'keepass', 'taskmgr', 'chrome']);
    const spelled = [
      base,
      `${base}.exe`,
      `${base.toUpperCase()}.EXE`,
      `C:\\Program Files\\${base}\\${base}.exe`,
      ` ${base} `,
    ];
    const answers = new Set(spelled.map(normalizeAppName));
    expect(answers.size).toBe(1);
  });
});
