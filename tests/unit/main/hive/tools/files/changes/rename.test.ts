import { describe, expect, it } from 'vitest';
import type { RenameSelection, RenameStep } from '@shared/hive/tools/fileRename';
import {
  compareNames,
  dayText,
  inNumberOrder,
  inSelection,
  newNameOf,
} from '@main/hive/tools/files/changes/rename';

const SUBJECT = { index: 0, modifiedAt: new Date(2026, 10, 10, 15, 42, 0).getTime() };
const name = (name: string, steps: RenameStep[], subject = SUBJECT): string =>
  newNameOf(name, steps, subject);
const ANY: RenameSelection = { kinds: [], extensions: [], words: [] };
const selecting = (over: Partial<RenameSelection>): RenameSelection => ({ ...ANY, ...over });

describe('the new name that the steps make', () => {
  describe('replace', () => {
    it('puts the new text in every place where the old one is, whatever its case', () => {
      expect(name('IMG_1 img_2 Img.jpg', [{ op: 'replace', find: 'img', with: 'Holiday' }])).toBe(
        'Holiday_1 Holiday_2 Holiday.jpg',
      );
    });

    it('takes the text out when the new one is nothing', () => {
      expect(name('Copy of report.docx', [{ op: 'replace', find: 'Copy of ', with: '' }])).toBe(
        'report.docx',
      );
    });

    it('finds what it is given and nothing else: it is no pattern, and the new text is no template', () => {
      expect(name('a.b (1) axb.txt', [{ op: 'replace', find: 'a.b', with: '$&' }])).toBe(
        '$& (1) axb.txt',
      );
      expect(name('a(1)b[2].txt', [{ op: 'replace', find: '(1)', with: '' }])).toBe('ab[2].txt');
      expect(name('x+y.txt', [{ op: 'replace', find: '+', with: '$1' }])).toBe('x$1y.txt');
    });

    it('never looks at the extension', () => {
      expect(name('jpg.jpg', [{ op: 'replace', find: 'jpg', with: 'png' }])).toBe('png.jpg');
      expect(name('photo.jpeg', [{ op: 'replace', find: 'jpeg', with: 'jpg' }])).toBe('photo.jpeg');
    });
  });

  describe('prefix and suffix', () => {
    it('puts the text at the start, and the end text before the extension', () => {
      expect(name('report.pdf', [{ op: 'prefix', text: '2026-' }])).toBe('2026-report.pdf');
      expect(name('report.pdf', [{ op: 'suffix', text: '_final' }])).toBe('report_final.pdf');
    });

    it('puts the end text before the last extension only, and at the end of a name that has none', () => {
      expect(name('archive.tar.gz', [{ op: 'suffix', text: '_old' }])).toBe('archive.tar_old.gz');
      expect(name('README', [{ op: 'suffix', text: '_old' }])).toBe('README_old');
      expect(name('.gitignore', [{ op: 'suffix', text: '_old' }])).toBe('.gitignore_old');
    });
  });

  describe('number', () => {
    const numbered = (over: Partial<Extract<RenameStep, { op: 'number' }>>): RenameStep => ({
      op: 'number',
      start: 1,
      digits: 1,
      name: null,
      order: 'name',
      ...over,
    });

    it('puts the number of the file in the order after the name that it has', () => {
      expect(name('beach.jpg', [numbered({})], { ...SUBJECT, index: 0 })).toBe('beach 1.jpg');
      expect(name('beach.jpg', [numbered({})], { ...SUBJECT, index: 11 })).toBe('beach 12.jpg');
    });

    it('starts from the number that it is told to, and has as many digits as it is told to have at least', () => {
      expect(name('beach.jpg', [numbered({ start: 7, digits: 3 })], { ...SUBJECT, index: 2 })).toBe(
        'beach 009.jpg',
      );
      expect(
        name('beach.jpg', [numbered({ start: 998, digits: 2 })], { ...SUBJECT, index: 3 }),
      ).toBe('beach 1001.jpg');
      expect(name('beach.jpg', [numbered({ start: 0 })], { ...SUBJECT, index: 0 })).toBe(
        'beach 0.jpg',
      );
    });

    it('names each file by the name that it is given when there is one, and the name that the file had is gone', () => {
      expect(
        name('IMG_4471.jpg', [numbered({ name: 'Holiday', digits: 2 })], { ...SUBJECT, index: 4 }),
      ).toBe('Holiday 05.jpg');
    });
  });

  describe('case', () => {
    it('makes the letters of the whole name, the extension too, small or capital', () => {
      expect(name('My Report.PDF', [{ op: 'case', to: 'lower' }])).toBe('my report.pdf');
      expect(name('My Report.pdf', [{ op: 'case', to: 'upper' }])).toBe('MY REPORT.PDF');
    });

    it('gives each word of the name a capital letter and leaves the extension as it is', () => {
      expect(name('my TRIP to the lake_2026.Jpg', [{ op: 'case', to: 'title' }])).toBe(
        'My Trip To The Lake_2026.Jpg',
      );
      // A word that begins with a digit is one word: the letters after it are not the beginning of another.
      expect(name('3d MODEL 2b.txt', [{ op: 'case', to: 'title' }])).toBe('3d Model 2b.txt');
    });

    it('keeps the marks of a letter with it', () => {
      // An e and the accent after it, as a disk may keep it.
      expect(name('e\u0301cole.txt', [{ op: 'case', to: 'title' }])).toBe('E\u0301cole.txt');
      expect(name('O\u2019BRIEN.txt', [{ op: 'case', to: 'title' }])).toBe('O\u2019Brien.txt');
    });
  });

  describe('spaces', () => {
    it('puts one character, or none, in place of each run of spaces of the name, and none in the extension', () => {
      expect(name('my  big\u00a0trip.txt', [{ op: 'spaces', to: 'underscore' }])).toBe(
        'my_big_trip.txt',
      );
      expect(name('my big trip.txt', [{ op: 'spaces', to: 'hyphen' }])).toBe('my-big-trip.txt');
      expect(name('my big trip.txt', [{ op: 'spaces', to: 'none' }])).toBe('mybigtrip.txt');
      expect(name('a b.c d', [{ op: 'spaces', to: 'underscore' }])).toBe('a_b.c d');
    });
  });

  describe('date', () => {
    it('puts the day that the file was last changed, in the time zone of the PC, at the start or at the end', () => {
      expect(name('report.pdf', [{ op: 'date', at: 'start' }])).toBe('2026-11-10 report.pdf');
      expect(name('report.pdf', [{ op: 'date', at: 'end' }])).toBe('report 2026-11-10.pdf');
    });

    it('writes the day with two digits for the month and the day', () => {
      expect(dayText(new Date(2026, 0, 5, 9, 0, 0).getTime())).toBe('2026-01-05');
      expect(dayText(new Date(2026, 11, 31, 23, 59, 59).getTime())).toBe('2026-12-31');
    });
  });

  it('puts the steps on the name one after the other, each on what the one before made', () => {
    expect(
      name('Holiday Photo 3.JPG', [
        { op: 'replace', find: 'photo', with: 'pic' },
        { op: 'spaces', to: 'underscore' },
        { op: 'case', to: 'lower' },
        { op: 'prefix', text: '2026_' },
      ]),
    ).toBe('2026_holiday_pic_3.jpg');
    expect(
      name('aab.txt', [
        { op: 'replace', find: 'a', with: 'b' },
        { op: 'replace', find: 'b', with: 'c' },
      ]),
    ).toBe('ccc.txt');
  });
});

describe('which files the selection takes', () => {
  it('takes every file when it says nothing', () => {
    expect(inSelection('anything.xyz', ANY)).toBe(true);
    expect(inSelection('noextension', ANY)).toBe(true);
  });

  it('takes the files of a kind, and the files that end with an extension that it names, and no other', () => {
    expect(inSelection('beach.JPG', selecting({ kinds: ['image'] }))).toBe(true);
    expect(inSelection('report.pdf', selecting({ kinds: ['image'] }))).toBe(false);
    expect(inSelection('notes.xyz', selecting({ extensions: ['xyz'] }))).toBe(true);
    expect(inSelection('notes.xyzz', selecting({ extensions: ['xyz'] }))).toBe(false);
    expect(inSelection('xyz', selecting({ extensions: ['xyz'] }))).toBe(false);
    // A kind or an extension is enough.
    const both = selecting({ kinds: ['image'], extensions: ['xyz'] });
    expect(inSelection('a.png', both)).toBe(true);
    expect(inSelection('a.xyz', both)).toBe(true);
    expect(inSelection('a.pdf', both)).toBe(false);
  });

  it('takes the files that have one of the words in the name, whatever the case and the accents', () => {
    const words = selecting({ words: ['invoice', 'café'] });
    expect(inSelection('Invoice 12.pdf', words)).toBe(true);
    expect(inSelection('CAFE menu.docx', words)).toBe(true);
    expect(inSelection('receipt.pdf', words)).toBe(false);
  });

  it('wants the kind and the word both when it says both', () => {
    const both = selecting({ kinds: ['document'], words: ['invoice'] });
    expect(inSelection('invoice.pdf', both)).toBe(true);
    expect(inSelection('invoice.png', both)).toBe(false);
    expect(inSelection('report.pdf', both)).toBe(false);
  });
});

describe('the order in which files are numbered, and the first of two that come to one name keeps it', () => {
  it('puts the names as a person does: 2 before 10, whatever the case', () => {
    const names = ['IMG_10.jpg', 'img_2.jpg', 'IMG_1.jpg', 'Zed.jpg', 'alpha.jpg'];
    expect([...names].sort(compareNames)).toEqual([
      'alpha.jpg',
      'IMG_1.jpg',
      'img_2.jpg',
      'IMG_10.jpg',
      'Zed.jpg',
    ]);
  });

  it('puts two names that differ only in case in the same order on every run', () => {
    expect(['b.txt', 'B.txt', 'a.txt', 'A.txt'].sort(compareNames)).toEqual([
      'A.txt',
      'a.txt',
      'B.txt',
      'b.txt',
    ]);
    expect(['A.txt', 'a.txt'].sort(compareNames)).toEqual(['A.txt', 'a.txt']);
  });

  it('puts the oldest first when the order is by date, and the names settle files of the same date', () => {
    const files = [
      { name: 'c.jpg', modifiedAt: 300 },
      { name: 'a.jpg', modifiedAt: 200 },
      { name: 'b.jpg', modifiedAt: 200 },
      { name: 'd.jpg', modifiedAt: 100 },
    ];
    expect(inNumberOrder(files, 'date').map((file) => file.name)).toEqual([
      'd.jpg',
      'a.jpg',
      'b.jpg',
      'c.jpg',
    ]);
    expect(inNumberOrder(files, 'name').map((file) => file.name)).toEqual([
      'a.jpg',
      'b.jpg',
      'c.jpg',
      'd.jpg',
    ]);
  });
});
