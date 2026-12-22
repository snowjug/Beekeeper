import { describe, expect, it } from 'vitest';
import {
  entryName,
  formatAgo,
  formatBytes,
  formatDuration,
  formatMillis,
  formatPercent,
  formatSpeed,
  MAX_PROGRAM_NAME,
  plain,
  programName,
  slug,
  spokenBytes,
  spokenSpeed,
  startupProgramName,
} from '@shared/hive/doctor/text';
import { property, TROUBLE } from '../../../support/property';

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

describe('plain', () => {
  it('makes one line of what a reader would see, and cuts it', () => {
    expect(plain('  two\n\tlines   and\u200b hidden\u202e', 100)).toBe('two lines and hidden');
    expect(plain('\uff21\uff22\uff23 and \ufb01', 100)).toBe('ABC and fi');
    expect(plain('abcdefghij', 5)).toBe('abcd\u2026');
  });

  property(
    'never leaves a character that is not seen, a line break or more than the length asked for',
    (random) => {
      const text = random.text(0, 60);
      const said = plain(text, 20);
      expect(Array.from(said).length).toBeLessThanOrEqual(20);
      expect(said).not.toMatch(/[\p{Cc}\p{Cf}\u2028\u2029]/u);
      expect(said).toBe(said.trim());
    },
  );
});

describe('the name of a program', () => {
  it.each([
    ['chrome', 'chrome'],
    ['msedge.exe', 'msedge'],
    ['  Notepad.EXE ', 'Notepad'],
    ['Code - Insiders', 'Code - Insiders'],
    ['Adobe Desktop Service', 'Adobe Desktop Service'],
    ['node.js (x64)', 'node.js (x64)'],
    ['7zFM', '7zFM'],
    ['Zoom & Co', 'Zoom & Co'],
    [
      '\u0915\u0949\u0932\u0915\u0941\u0932\u0947\u091f\u0930',
      '\u0915\u0949\u0932\u0915\u0941\u0932\u0947\u091f\u0930',
    ],
  ])('keeps %j as %j', (raw, name) => {
    expect(programName(raw)).toBe(name);
  });

  it.each([
    ['a path', 'C:\\Windows\\System32\\cmd.exe'],
    ['a path with a slash', 'a/b'],
    ['a quote', 'say "hi"'],
    ['an apostrophe-led name', "'; drop"],
    ['a control character', 'a\u0007b'],
    ['a line break', 'a\nb'],
    ['a character that is not seen', 'chr\u200bome'],
    ['a direction override', 'exe\u202etxt'],
    ['a tag character', 'a\u{e0041}b'],
    ['nothing', ''],
    ['only blanks', '   '],
    ['only ".exe"', '.exe'],
    ['a name that starts with a mark', '.hidden'],
    ['a name that starts with a dash', '-rf'],
    ['a name that is too long', 'a'.repeat(MAX_PROGRAM_NAME + 1)],
    ['a letter in its full-width form', '\uff43hrome'],
    ['a name that is a smear of marks', 'a\u0301\u0302\u0303\u0304\u0305'],
    ['a ligature', '\ufb01nder'],
  ])('refuses %s', (_what, raw) => {
    expect(programName(raw)).toBeNull();
  });

  it('takes the longest name that is allowed, and no longer one', () => {
    expect(programName('a'.repeat(MAX_PROGRAM_NAME))).toBe('a'.repeat(MAX_PROGRAM_NAME));
    expect(programName(`${'a'.repeat(MAX_PROGRAM_NAME)}.exe`)).toBe('a'.repeat(MAX_PROGRAM_NAME));
  });

  it('refuses what is not a text', () => {
    for (const raw of [undefined, null, 42, {}, [], true]) expect(programName(raw)).toBeNull();
  });

  property('is a plain name or nothing, whatever the text', (random) => {
    const name = programName(random.text(0, 70));
    if (name === null) return;
    expect(name.length).toBeLessThanOrEqual(MAX_PROGRAM_NAME);
    expect(plain(name, 200)).toBe(name);
    expect(name).not.toMatch(/["'\\/\n]/);
  });
});

// c-adv F1 (P1): the script already takes the ending off the name of the program that an entry starts, and the reader took another one off (and trimmed the blanks), so an entry that starts
// "Spotify.exe.exe" or "Spotify .exe" was taken for Spotify and the doctor offered to turn off Spotify in its place. The name is held to what it is, as it is: a name that cleaning would
// change is none.
describe('the name of the program that an entry starts with Windows starts', () => {
  it.each([
    ['Spotify', 'Spotify'],
    ['Code - Insiders', 'Code - Insiders'],
    ['node.js (x64)', 'node.js (x64)'],
    ['7zFM', '7zFM'],
    [
      '\u0915\u0949\u0932\u0915\u0941\u0932\u0947\u091f\u0930',
      '\u0915\u0949\u0932\u0915\u0941\u0932\u0947\u091f\u0930',
    ],
  ])('keeps %j as the script made it', (raw, name) => {
    expect(startupProgramName(raw)).toBe(name);
  });

  it.each([
    ['a second ending of an executable', 'Spotify.exe'],
    ['a second ending in upper case', 'Spotify.EXE'],
    ['a blank at the end', 'Spotify '],
    ['a blank at the start', ' Spotify'],
    ['a tab at the end', 'Spotify\t'],
    ['only blanks', '   '],
    ['nothing', ''],
    ['only an ending', '.exe'],
    ['a path', 'C:\\apps\\Spotify'],
    ['a name that is too long', 'a'.repeat(MAX_PROGRAM_NAME + 1)],
    ['a character that is not seen', 'Spot\u200bify'],
  ])('is none for %s: a name that would be another once it is cleaned is no name', (_what, raw) => {
    expect(startupProgramName(raw)).toBeNull();
  });

  it('refuses what is not a text', () => {
    for (const raw of [undefined, null, 42, {}, [], true])
      expect(startupProgramName(raw)).toBeNull();
  });

  property(
    'is the text as it was given or nothing, and a plain name when it is something',
    (random) => {
      const raw = random.text(0, 70);
      const name = startupProgramName(raw);
      if (name === null) return;
      expect(name).toBe(raw);
      expect(programName(name)).toBe(name);
    },
  );
});

describe('the name of an entry that starts with Windows', () => {
  it.each([
    ['Spotify', 'Spotify'],
    ['  OneDrive  ', 'OneDrive'],
    ['Dropbox.lnk', 'Dropbox.lnk'],
    ['Steam Client Bootstrapper', 'Steam Client Bootstrapper'],
    ['My App (x64).lnk', 'My App (x64).lnk'],
    ['7-Zip & Co', '7-Zip & Co'],
    ['\u042f\u043d\u0434\u0435\u043a\u0441.lnk', '\u042f\u043d\u0434\u0435\u043a\u0441.lnk'],
    // Unlike the name of a program, it keeps its ending.
    ['tool.exe', 'tool.exe'],
  ])('keeps %j as %j', (raw, name) => {
    expect(entryName(raw)).toBe(name);
  });

  it.each([
    ['a path', 'C:\\Users\\ana\\app.exe'],
    ['a quote', 'say "hi"'],
    ['a command', 'app.exe --silent /x'],
    ['a control character', 'a\u0007b'],
    ['a line break', 'a\nb'],
    ['a tab', 'a\tb'],
    ['a character that is not seen', 'Drop\u200bbox'],
    ['a direction override', 'exe\u202etxt'],
    ['a letter in its full-width form', '\uff2fneDrive'],
    ['a smear of marks', 'a\u0301\u0302\u0303\u0304\u0305'],
    ['a smear of marks that do not combine into a letter', 'a\u0334\u0335\u0336\u0337'],
    ['nothing', ''],
    ['only blanks', '   '],
    ['a name that starts with a mark', '.hidden'],
    ['a name that is too long', 'a'.repeat(MAX_PROGRAM_NAME + 1)],
  ])('refuses %s', (_what, raw) => {
    expect(entryName(raw)).toBeNull();
  });

  it('takes the longest name that is allowed, and no longer one', () => {
    expect(entryName('a'.repeat(MAX_PROGRAM_NAME))).toBe('a'.repeat(MAX_PROGRAM_NAME));
    expect(entryName(`${'a'.repeat(MAX_PROGRAM_NAME)}.lnk`)).toBeNull();
  });

  it('refuses what is not a text', () => {
    for (const raw of [undefined, null, 42, {}, [], true]) expect(entryName(raw)).toBeNull();
  });

  property('is a plain name or nothing, whatever the text', (random) => {
    const name = entryName(random.text(0, 70));
    if (name === null) return;
    expect(name.length).toBeLessThanOrEqual(MAX_PROGRAM_NAME);
    expect(plain(name, 200)).toBe(name);
    expect(name).not.toMatch(/["'\\/\n]/);
  });
});

describe('a name as a part of an id', () => {
  it.each([
    ['Google Chrome', 'google-chrome'],
    ['msedge', 'msedge'],
    ['  --x--  ', 'x'],
    ['\u00c6\u00d8', 'aeo'],
    ['', 'x'],
    ['\u0915\u0949', 'x'],
  ])('writes %j as %j', (text, id) => {
    expect(slug(text)).toBe(id);
  });

  it('is cut at the length asked for and never ends in a dash', () => {
    expect(slug('a'.repeat(40))).toBe('a'.repeat(24));
    expect(slug('abcdefgh ijklmnop qrstuvwx yz', 17)).toBe('abcdefgh-ijklmnop');
    expect(slug('abcdefgh ijklmnop qrstuvwx yz', 18)).toBe('abcdefgh-ijklmnop');
  });

  property('is always a short id of letters, digits and dashes', (random) => {
    const id = slug(random.text(0, 50, TROUBLE), 12);
    expect(id).toMatch(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/);
    expect(id.length).toBeLessThanOrEqual(12);
  });
});

describe('sizes, percentages and times', () => {
  it.each([
    [0, '1 KB'],
    [512, '1 KB'],
    [40 * 1024, '40 KB'],
    [MIB, '1 MB'],
    [512 * MIB, '512 MB'],
    [1023 * MIB, '1023 MB'],
    [GIB, '1 GB'],
    [1.5 * GIB, '1.5 GB'],
    [4.2 * GIB, '4.2 GB'],
    [15.94 * GIB, '15.9 GB'],
  ])('says %d bytes as %s', (bytes, words) => {
    expect(formatBytes(bytes)).toBe(words);
  });

  it('does not make a size of what is not one', () => {
    for (const bytes of [Number.NaN, -1, Number.POSITIVE_INFINITY]) {
      expect(formatBytes(bytes)).toBe('an unknown amount');
      expect(spokenBytes(bytes)).toBe('an unknown amount');
    }
  });

  it('says a size for a voice in words', () => {
    expect(spokenBytes(4.2 * GIB)).toBe('4.2 gigabytes');
    expect(spokenBytes(GIB)).toBe('1 gigabyte');
    expect(spokenBytes(300 * MIB)).toBe('300 megabytes');
  });

  it('says a percentage as a whole number', () => {
    expect(formatPercent(92.6)).toBe('93%');
    expect(formatPercent(0.2)).toBe('0%');
  });

  it.each([
    [30, '1 minute'],
    [59 * 60, '59 minutes'],
    [3600, '1 hour'],
    [5 * 3600 + 1800, '5 hours'],
    [86_400, '1 day'],
    [19 * 86_400 + 5, '19 days'],
  ])('says %d seconds as %s', (seconds, words) => {
    expect(formatDuration(seconds)).toBe(words);
  });

  it('does not make a time of what is not one', () => {
    expect(formatDuration(-5)).toBe('an unknown time');
    expect(formatDuration(Number.NaN)).toBe('an unknown time');
  });

  it.each([
    [0, 'less than a minute ago'],
    [59, 'less than a minute ago'],
    [60, '1 minute ago'],
    [3 * 3600 + 20, '3 hours ago'],
    [86_400, '1 day ago'],
    [5 * 86_400, '5 days ago'],
    // A time that is not yet (a clock that was set back) is just now.
    [-3600, 'less than a minute ago'],
  ])('says that something was written %d seconds ago as %s', (seconds, words) => {
    expect(formatAgo(seconds)).toBe(words);
  });

  it('does not make an age of what is not one', () => {
    expect(formatAgo(Number.NaN)).toBe('at an unknown time');
    expect(formatAgo(Number.POSITIVE_INFINITY)).toBe('at an unknown time');
  });

  it.each([
    [1, '1 Mbps', '1 megabit a second'],
    [54, '54 Mbps', '54 megabits a second'],
    [866.7, '867 Mbps', '867 megabits a second'],
    [999.4, '999 Mbps', '999 megabits a second'],
    [999.6, '1 Gbps', '1 gigabit a second'],
    [1000, '1 Gbps', '1 gigabit a second'],
    [2500, '2.5 Gbps', '2.5 gigabits a second'],
    [10_000, '10 Gbps', '10 gigabits a second'],
  ])('says a link of %d megabits as %s', (speed, written, spoken) => {
    expect(formatSpeed(speed)).toBe(written);
    expect(spokenSpeed(speed)).toBe(spoken);
  });

  it('does not make a speed of what is not one', () => {
    for (const speed of [Number.NaN, -1, Number.POSITIVE_INFINITY]) {
      expect(formatSpeed(speed)).toBe('an unknown speed');
      expect(spokenSpeed(speed)).toBe('an unknown speed');
    }
  });

  it.each([
    [0, '0 ms'],
    [3, '3 ms'],
    [24.4, '24 ms'],
    [999.4, '999 ms'],
    [999.6, '1 s'],
    [1000, '1 s'],
    [1540, '1.5 s'],
    [5000, '5 s'],
    [61_000, '61 s'],
  ])('says %d milliseconds as %s', (milliseconds, words) => {
    expect(formatMillis(milliseconds)).toBe(words);
  });

  it('does not make a time of what is not one, in milliseconds either', () => {
    for (const milliseconds of [Number.NaN, -1, Number.POSITIVE_INFINITY]) {
      expect(formatMillis(milliseconds)).toBe('an unknown time');
    }
  });
});
