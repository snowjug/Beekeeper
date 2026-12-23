import { describe, expect, it } from 'vitest';
import {
  describeFileQuery,
  matchesFileQuery,
  matchesName,
  parseFileQuery,
  rankName,
  refineFileQuery,
  type FileQuery,
} from '@shared/hive/tools/fileQuery';
import { extensionsOfKind, FILE_KIND_NAMES, kindOfFileName } from '@shared/hive/tools/fileKinds';

/** Tuesday, November 10 2026, 3:42 PM in the machine's own time zone. */
const NOW = new Date(2026, 10, 10, 15, 42, 0);
const day = (year: number, month: number, date: number): number =>
  new Date(year, month - 1, date).getTime();
const MB = 1024 * 1024;
const GB = 1024 * MB;

const parse = (text: string): FileQuery => parseFileQuery(text, NOW);

describe('what the words of a request for files come to', () => {
  it.each<[string, Partial<FileQuery>]>([
    ['budget spreadsheet', { words: ['budget'], kinds: ['spreadsheet'] }],
    ['the final report', { words: ['final', 'report'] }],
    ['files named holiday photos', { words: ['holiday', 'photos'] }],
    ['my tax documents', { words: ['tax'], kinds: ['document'] }],
    ['anything called invoice', { words: ['invoice'] }],
  ])('"%s"', (text, expected) => {
    expect(parse(text)).toMatchObject(expected);
  });

  it('turns the kind of file into the extensions that it comes to, and no extension for a name only', () => {
    const query = parse('pdfs about taxes');
    expect(query.words).toEqual(['taxes']);
    expect(query.extensions).toEqual(['.pdf']);
    // A PDF is a typed extension and no kind of its own; a "document" is any written text, a PDF too.
    expect(query.kinds).toEqual([]);
    expect(parse('my reports documents').extensions).toContain('.pdf');
    expect(parse('presentation roadmap').extensions).toEqual([...extensionsOfKind('presentation')]);
    expect(parse('roadmap').extensions).toEqual([]);
  });

  it('takes a typed extension as the kind of file that it is, with or without the dot', () => {
    expect(parse('notes.txt').extensions).toEqual([]);
    expect(parse('files ending in .docx').extensions).toEqual(['.docx']);
    expect(parse('*.xlsx from last week').extensions).toEqual(['.xlsx']);
    expect(parse('docx files').extensions).toEqual(['.docx']);
  });

  it('knows more than one name for a kind, and the plural of each', () => {
    for (const word of ['photo', 'photos', 'picture', 'pictures', 'image', 'images']) {
      expect(parse(`${word} from yesterday`).kinds, word).toEqual(['image']);
    }
    for (const word of ['video', 'videos', 'movie', 'movies']) {
      expect(parse(`${word} in downloads`).kinds, word).toEqual(['video']);
    }
    for (const word of ['song', 'songs', 'music', 'audio']) {
      expect(parse(`${word} in downloads`).kinds, word).toEqual(['audio']);
    }
    for (const word of ['zip', 'zips', 'archive', 'archives']) {
      expect(parse(`${word} in downloads`).kinds, word).toEqual(['archive']);
    }
    for (const word of ['spreadsheet', 'spreadsheets', 'excel']) {
      expect(parse(`${word} from last week`).kinds, word).toEqual(['spreadsheet']);
    }
  });

  it('asks for folders when it says folders, for both when it says both, and for files and folders when it says neither', () => {
    expect(parse('folders called projects')).toMatchObject({
      include: 'folders',
      words: ['projects'],
    });
    expect(parse('files and folders named budget').include).toBe('both');
    expect(parse('budget').include).toBe('both');
    expect(parse('files named budget').include).toBe('files');
    // A kind of file is a file, whatever else is said.
    expect(parse('pdfs named budget').include).toBe('files');
    // "in my downloads folder" says where, and is no request for a folder.
    expect(parse('pdfs in my downloads folder').include).toBe('files');
  });
});

describe('where a request says to look', () => {
  it.each([
    ['pdfs in downloads', 'downloads'],
    ['pdfs in my downloads folder', 'downloads'],
    ['photos on the desktop', 'desktop'],
    ['reports in my documents', 'documents'],
    ['screenshots from my pictures folder', 'pictures'],
    ['files inside documents', 'documents'],
  ])('"%s" is in %s', (text, root) => {
    expect(parse(text).root).toBe(root);
  });

  it('leaves the folder out of the words, and says nothing of a place that it was not told', () => {
    expect(parse('budget in downloads').words).toEqual(['budget']);
    expect(parse('budget').root).toBeUndefined();
  });
});

describe('when a request says that a file changed', () => {
  it.each<[string, number | undefined, number | undefined]>([
    ['pdfs from today', day(2026, 11, 10), day(2026, 11, 11)],
    ['photos from yesterday', day(2026, 11, 9), day(2026, 11, 10)],
    // The week begins on Monday: Tuesday the 10th is in the week of the 9th.
    ['files from this week', day(2026, 11, 9), day(2026, 11, 16)],
    ['files from last week', day(2026, 11, 2), day(2026, 11, 9)],
    ['files from this month', day(2026, 11, 1), day(2026, 12, 1)],
    ['pdfs from last month', day(2026, 10, 1), day(2026, 11, 1)],
    ['files from this year', day(2026, 1, 1), day(2027, 1, 1)],
    ['files from last year', day(2025, 1, 1), day(2026, 1, 1)],
    ['files from 2024', day(2024, 1, 1), day(2025, 1, 1)],
    ['documents from march', day(2026, 3, 1), day(2026, 4, 1)],
    ['documents from march 2025', day(2025, 3, 1), day(2025, 4, 1)],
    // A month that has not come yet this year is the one of the year before.
    ['documents from december', day(2025, 12, 1), day(2026, 1, 1)],
    ['documents in november', day(2026, 11, 1), day(2026, 12, 1)],
    ['files from the last 3 days', day(2026, 11, 7), undefined],
    ['files from the past 2 weeks', day(2026, 10, 27), undefined],
    ['files from the last 6 months', day(2026, 5, 10), undefined],
    ['files changed in the last 2 hours', new Date(2026, 10, 10, 13, 42).getTime(), undefined],
    ['recent files', day(2026, 11, 3), undefined],
    ['files older than 90 days', undefined, day(2026, 8, 12)],
    ['files older than 2 years', undefined, day(2024, 11, 10)],
    ['files since march', day(2026, 3, 1), undefined],
    ['files before 2023', undefined, day(2023, 1, 1)],
    ['files modified after june 2025', day(2025, 7, 1), undefined],
  ])('"%s"', (text, after, before) => {
    const query = parse(text);
    expect(query.modifiedAfter, 'after').toBe(after);
    expect(query.modifiedBefore, 'before').toBe(before);
  });

  it.each<[string, number | undefined, number | undefined]>([
    // Phrases that contradict each other never leave a range with nothing in it: the date that is named wins over the phrase counted from today.
    ['photos from last week before 2024', undefined, day(2024, 1, 1)],
    ['photos find last *.xlsx between last huge month before 2024', undefined, day(2024, 1, 1)],
    ['photos find before 2024 large since in last week', undefined, day(2024, 1, 1)],
    ['files older than 2 years from march', day(2026, 3, 1), day(2026, 4, 1)],
    ['pdfs from last month since 2027', day(2027, 1, 1), undefined],
    ['files older than 90 days from yesterday', day(2026, 11, 9), day(2026, 11, 10)],
    // "recent" is the vaguest of them: it gives way to a date that it contradicts.
    ['recent photos from march', day(2026, 3, 1), day(2026, 4, 1)],
  ])('"%s" asks for a range that holds something', (text, after, before) => {
    const query = parse(text);
    expect(query.modifiedAfter, 'after').toBe(after);
    expect(query.modifiedBefore, 'before').toBe(before);
  });

  it('keeps the words of the date out of the name', () => {
    expect(parse('invoice from last month').words).toEqual(['invoice']);
    expect(parse('invoice march 2025').words).toEqual(['invoice']);
    // A word that looks like a month is a month only after "from", "in", "since" and "before".
    expect(parse('may report').words).toEqual(['may', 'report']);
    expect(parse('march madness').words).toEqual(['march', 'madness']);
  });
});

describe('when a request says how big a file is', () => {
  it.each<[string, number | undefined, number | undefined]>([
    ['files bigger than 100 mb', 100 * MB, undefined],
    ['files larger than 2 gb', 2 * GB, undefined],
    ['files over 500 kb', 500 * 1024, undefined],
    ['files smaller than 1 mb', undefined, MB],
    ['files under 10 mb', undefined, 10 * MB],
    ['files at least 5 mb', 5 * MB, undefined],
    ['files at most 5 mb', undefined, 5 * MB],
    ['files bigger than 1.5 gb', 1.5 * GB, undefined],
    ['files between 5 mb and 20 mb', 5 * MB, 20 * MB],
    ['large videos', 100 * MB, undefined],
    ['big files', 100 * MB, undefined],
    ['huge files', GB, undefined],
  ])('"%s"', (text, min, max) => {
    const query = parse(text);
    expect(query.minBytes, 'min').toBe(min);
    expect(query.maxBytes, 'max').toBe(max);
  });

  it('keeps the size out of the name, and never asks for a folder by size', () => {
    expect(parse('report bigger than 5 mb').words).toEqual(['report']);
    expect(parse('files bigger than 5 mb').include).toBe('files');
  });
});

describe('a name that a request gives after "named" or "called"', () => {
  it.each(['large report.pdf', 'yesterday.pdf', 'last month.pdf', 'yesterday', 'last month'])(
    'finds the small, old file called %s: no size or date is read in the name',
    (name) => {
      const query = parse(`files named ${name}`);
      const old = { name, kind: 'file' as const, sizeBytes: 1024, modifiedAt: day(2026, 9, 1) };
      expect(matchesFileQuery(query, old)).toBe(true);
    },
  );

  it('still reads the time, the size and the place that follow the name', () => {
    expect(parse('files named large report.pdf from last week in downloads')).toMatchObject({
      words: ['large', 'report.pdf'],
      root: 'downloads',
      modifiedAfter: day(2026, 11, 2),
      modifiedBefore: day(2026, 11, 9),
    });
    expect(parse('files named budget bigger than 1.5 gb')).toMatchObject({
      words: ['budget'],
      minBytes: 1.5 * GB,
    });
    expect(parse('folders called big ideas')).toMatchObject({ words: ['big', 'ideas'] });
    expect(parse('folders called big ideas').minBytes).toBeUndefined();
  });

  it('takes a name in quotes as it is, whatever it holds', () => {
    const query = parse('files named "huge photos from last month" from yesterday');
    expect(query.words).toEqual(['huge', 'photos', 'from', 'last', 'month']);
    expect(query.minBytes).toBeUndefined();
    expect(query.modifiedAfter).toBe(day(2026, 11, 9));
    expect(query.modifiedBefore).toBe(day(2026, 11, 10));
  });

  it('reads "called.pdf" as a name and not as the word that introduces one', () => {
    expect(parse('find called.pdf').words).toEqual(['called.pdf']);
  });

  it.each(['constructor', '__proto__', 'toString', 'valueOf'])(
    'keeps "%s", which every dictionary has a key for, as a word of the name',
    (name) => {
      expect(parse(`files ${name}`).words).toEqual([name.toLowerCase()]);
    },
  );
});

describe('what a request may come to at most', () => {
  it('holds a few short words, whatever it was given', () => {
    const query = parse(
      'find x1 x2 x3 x4 x5 x6 x7 x8 x9 x10 x11 x12 ' + 'y'.repeat(300) + ' z'.repeat(50),
    );
    expect(query.words.length).toBeLessThanOrEqual(8);
    for (const word of query.words) expect(word.length).toBeLessThanOrEqual(40);
  });

  it('reads a word as it is seen: what cannot be seen in it is no part of it', () => {
    expect(parse('bud\u200bget').words).toEqual(['budget']);
    expect(parse('\u202ebudget\u2066').words).toEqual(['budget']);
    expect(parse('fin\u00adal report').words).toEqual(['final', 'report']);
  });

  it('keeps a word of letters outside ASCII whole, in whichever case it was typed', () => {
    expect(parse('Caf\u00C9 men\u00FC').words).toEqual(['caf\u00E9', 'men\u00FC']);
    expect(parse('\u043E\u0442\u0447\u0451\u0442 2025').words).toEqual([
      '\u043E\u0442\u0447\u0451\u0442',
      '2025',
    ]);
    expect(parse('files named \u65E5\u672C\u8A9E').words).toEqual(['\u65E5\u672C\u8A9E']);
  });

  it('is empty for words that say nothing, and does not throw for anything', () => {
    for (const text of [
      '',
      '   ',
      'the',
      'find my files',
      '!!!',
      '\u0000\u202e',
      'a'.repeat(10_000),
    ]) {
      const query = parse(text);
      expect(Array.isArray(query.words), text.slice(0, 20)).toBe(true);
    }
    expect(parse('the files').words).toEqual([]);
  });

  it('describes itself in words that a person can check', () => {
    expect(describeFileQuery(parse('pdfs about taxes from last month in downloads'))).toBe(
      'PDF files named "taxes", changed in October 2026, in Downloads',
    );
    expect(describeFileQuery(parse('large videos'))).toBe('video files of at least 100 MB');
    expect(describeFileQuery(parse('folders called projects'))).toBe('folders named "projects"');
    expect(describeFileQuery(parse('budget'))).toBe('files and folders named "budget"');
    expect(describeFileQuery(parse('files from 2024'))).toBe('files changed in 2024');
    expect(describeFileQuery(parse('files older than 90 days'))).toBe(
      'files last changed before Aug 12, 2026',
    );
  });
});

describe('whether a file is what a request asks for', () => {
  const entry = (
    name: string,
    over: Partial<{ kind: 'file' | 'folder'; sizeBytes: number; modifiedAt: number }> = {},
  ) => ({
    name,
    kind: 'file' as const,
    sizeBytes: 1000,
    modifiedAt: day(2026, 11, 5),
    ...over,
  });

  it('wants every word in the name, in any order and in any case, and takes the extension for part of the name', () => {
    const query = parse('report final');
    expect(matchesFileQuery(query, entry('Final REPORT.docx'))).toBe(true);
    expect(matchesFileQuery(query, entry('report.docx'))).toBe(false);
    expect(matchesFileQuery(parse('docx'), entry('notes.docx'))).toBe(true);
  });

  it('does not tell a Latin letter from the same letter with an accent, in a name that is composed or in pieces', () => {
    expect(matchesName(parse('cafe menu'), 'Caf\u00E9 Men\u00FC.txt')).toBe(true);
    expect(matchesName(parse('caf\u00E9'), 'cafe.txt')).toBe(true);
    expect(matchesName(parse('resume'), 'r\u00E9sum\u00E9 2026.pdf')).toBe(true);
    // The name as some disks keep it: the e, and the accent after it.
    expect(matchesName(parse('caf\u00E9'), 'Cafe\u0301 menu.txt')).toBe(true);
    expect(matchesName(parse('cafe'), 'Cafe\u0301 menu.txt')).toBe(true);
    expect(matchesName(parse('cafe'), 'cofe.txt')).toBe(false);
  });

  it('keeps the marks of letters that are not Latin: they make other letters and other words', () => {
    expect(
      matchesName(parse('\u043C\u043E\u0438'), '\u043C\u043E\u0439 \u0444\u0430\u0439\u043B.txt'),
    ).toBe(false);
    expect(
      matchesName(parse('\u043C\u043E\u0439'), '\u041C\u043E\u0439 \u0444\u0430\u0439\u043B.txt'),
    ).toBe(true);
    // Hindi: \u0915\u093F (ki) and \u0915\u0940 (kee) are not one word.
    expect(
      matchesName(parse('\u0915\u093F\u0924\u093E\u092C'), '\u0915\u0940\u0924\u093E\u092C.txt'),
    ).toBe(false);
    expect(
      matchesName(parse('\u0915\u093F\u0924\u093E\u092C'), '\u0915\u093F\u0924\u093E\u092C.txt'),
    ).toBe(true);
  });

  it('ranks a name by the letters of the words, and a name that is the words with an accent is the whole name too', () => {
    expect(rankName(parse('cafe'), 'Caf\u00E9.txt')).toBe(rankName(parse('cafe'), 'Cafe.txt'));
    // The words as they were typed, accent and all, come to the same.
    expect(rankName(parse('caf\u00E9'), 'Cafe.txt')).toBe(rankName(parse('cafe'), 'Cafe.txt'));
    expect(rankName(parse('cafe'), 'Caf\u00E9.txt')).toBeGreaterThan(
      rankName(parse('cafe'), 'My Caf\u00E9 menu.txt'),
    );
  });

  it('holds a file to its kind, its time and its size, each end of them as written', () => {
    const query = parse('pdfs from last week bigger than 1 mb');
    const inside = entry('a.pdf', { modifiedAt: day(2026, 11, 3), sizeBytes: 2 * MB });
    expect(matchesFileQuery(query, inside)).toBe(true);
    expect(matchesFileQuery(query, { ...inside, name: 'a.docx' })).toBe(false);
    expect(matchesFileQuery(query, { ...inside, modifiedAt: day(2026, 11, 9) })).toBe(false);
    // The start of the week is in, the start of the next one is out.
    expect(matchesFileQuery(query, { ...inside, modifiedAt: day(2026, 11, 2) })).toBe(true);
    expect(matchesFileQuery(query, { ...inside, modifiedAt: day(2026, 11, 9) - 1 })).toBe(true);
    expect(matchesFileQuery(query, { ...inside, sizeBytes: MB })).toBe(true);
    expect(matchesFileQuery(query, { ...inside, sizeBytes: MB - 1 })).toBe(false);
  });

  it('never lets a folder through a request that is about the size, the kind or the files', () => {
    expect(matchesFileQuery(parse('budget'), entry('budget', { kind: 'folder' }))).toBe(true);
    expect(matchesFileQuery(parse('files named budget'), entry('budget', { kind: 'folder' }))).toBe(
      false,
    );
    expect(matchesFileQuery(parse('pdfs named budget'), entry('budget', { kind: 'folder' }))).toBe(
      false,
    );
    expect(
      matchesFileQuery(parse('budget bigger than 1 mb'), entry('budget', { kind: 'folder' })),
    ).toBe(false);
    expect(matchesFileQuery(parse('folders'), entry('budget', { kind: 'folder' }))).toBe(true);
    // A request with no word in it is not one that a folder answers.
    expect(matchesFileQuery(parse('from last week'), entry('budget', { kind: 'folder' }))).toBe(
      false,
    );
  });
});

describe('the kinds of file', () => {
  it('say what kind a name is, by its extension and in any case', () => {
    expect(kindOfFileName('Photo.JPG')).toBe('image');
    expect(kindOfFileName('report.docx')).toBe('document');
    expect(kindOfFileName('budget.xlsx')).toBe('spreadsheet');
    expect(kindOfFileName('deck.pptx')).toBe('presentation');
    expect(kindOfFileName('a.pdf')).toBe('document');
    expect(kindOfFileName('song.mp3')).toBe('audio');
    expect(kindOfFileName('film.mkv')).toBe('video');
    expect(kindOfFileName('backup.7z')).toBe('archive');
    expect(kindOfFileName('setup.exe')).toBe('installer');
    expect(kindOfFileName('notes')).toBeNull();
    expect(kindOfFileName('.gitignore')).toBeNull();
    expect(kindOfFileName('weird.xyz')).toBeNull();
  });

  it('give each kind its extensions, each once, in one kind only', () => {
    const seen = new Map<string, string>();
    for (const kind of FILE_KIND_NAMES) {
      for (const extension of extensionsOfKind(kind)) {
        expect(extension.startsWith('.'), extension).toBe(true);
        expect(extension, extension).toBe(extension.toLowerCase());
        expect(
          seen.get(extension),
          `${extension} is in ${seen.get(extension) ?? ''} and ${kind}`,
        ).toBeUndefined();
        seen.set(extension, kind);
      }
    }
  });
});

describe('a request that is given filters as well as words', () => {
  it('adds the kind to the extensions that the words already asked for, and the folder replaces the one that the words named', () => {
    const query = refineFileQuery(parse('pdfs in documents'), {
      kind: 'image',
      folder: 'downloads',
    });
    expect(query.kinds).toEqual(['image']);
    expect(query.extensions).toEqual(['.pdf', ...extensionsOfKind('image')]);
    expect(query.root).toBe('downloads');
    expect(query.include).toBe('files');
  });

  it('takes a day as the start of that day in the time zone of the PC: changed after it, and before it', () => {
    const query = refineFileQuery(parse('budget'), {
      changedAfter: '2026-11-02',
      changedBefore: '2026-11-09',
    });
    expect(query.modifiedAfter).toBe(day(2026, 11, 2));
    expect(query.modifiedBefore).toBe(day(2026, 11, 9));
    // What the filters say replaces what the words said.
    expect(
      refineFileQuery(parse('budget from last year'), { changedAfter: '2026-11-02' }).modifiedAfter,
    ).toBe(day(2026, 11, 2));
    // Also the other end of the range, when the filters leave nothing between it and what they ask.
    expect(
      refineFileQuery(parse('budget before 2023'), { changedAfter: '2026-11-02' }).modifiedBefore,
    ).toBeUndefined();
  });

  it.each(['2026-02-31', '2026-13-01', 'yesterday', '', '2026-1-1', '20261102'])(
    'ignores "%s", which is no day',
    (text) => {
      const query = refineFileQuery(parse('budget'), { changedAfter: text, changedBefore: text });
      expect(query.modifiedAfter).toBeUndefined();
      expect(query.modifiedBefore).toBeUndefined();
    },
  );

  it('takes sizes in megabytes, and makes a request about a size one about files', () => {
    const query = refineFileQuery(parse('budget'), { largerThanMB: 1.5, smallerThanMB: 20 });
    expect(query.minBytes).toBe(Math.round(1.5 * MB));
    expect(query.maxBytes).toBe(20 * MB);
    expect(query.include).toBe('files');
    expect(refineFileQuery(parse('budget'), { largerThanMB: 0 }).minBytes).toBe(0);
  });

  it('asks only for files or only for folders when told to, unless a kind or a size says that it is about files', () => {
    expect(refineFileQuery(parse('budget'), { only: 'folders' }).include).toBe('folders');
    expect(refineFileQuery(parse('budget'), { only: 'files' }).include).toBe('files');
    expect(refineFileQuery(parse('budget'), { only: 'folders', kind: 'video' }).include).toBe(
      'files',
    );
    expect(refineFileQuery(parse('budget'), { only: 'folders', smallerThanMB: 1 }).include).toBe(
      'files',
    );
    expect(refineFileQuery(parse('budget'), {}).include).toBe('both');
  });

  it('leaves the request that it was given as it was', () => {
    const query = parse('budget');
    const before = JSON.stringify(query);
    refineFileQuery(query, { kind: 'video', folder: 'desktop', largerThanMB: 5, only: 'files' });
    expect(JSON.stringify(query)).toBe(before);
  });
});
