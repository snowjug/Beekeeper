import { describe, expect, it } from 'vitest';
import { EVERY_FILE, type RenameSelection, type RenameStep } from '@shared/hive/tools/fileRename';
import { readRenameWords } from '@main/commands/tools/renameWords';
import { newNameOf } from '@main/hive/tools/files/changes/rename';

interface Read {
  folder: string;
  selection: RenameSelection;
  steps: RenameStep[];
}

function read(text: string): Read {
  const words = readRenameWords(text);
  if (words === null || !words.ok)
    throw new Error(`not read: ${JSON.stringify(words)} for ${text}`);
  return { folder: words.folder, selection: words.selection, steps: words.steps };
}

const selecting = (over: Partial<RenameSelection>): RenameSelection => ({ ...EVERY_FILE, ...over });

describe('reading a request to rename files', () => {
  it('reads the folder, the kind of file and a replacement', () => {
    expect(read('Rename the photos in my pictures folder: replace "IMG" with "Holiday"')).toEqual({
      folder: 'pictures',
      selection: selecting({ kinds: ['image'] }),
      steps: [{ op: 'replace', find: 'IMG', with: 'Holiday' }],
    });
  });

  it('reads every file when it says files, and the case of the letters', () => {
    expect(read('rename my files in downloads to lowercase')).toEqual({
      folder: 'downloads',
      selection: EVERY_FILE,
      steps: [{ op: 'case', to: 'lower' }],
    });
    expect(read('Rename all the files in the desktop folder, make them title case').steps).toEqual([
      { op: 'case', to: 'title' },
    ]);
    expect(read('rename everything in documents: make them upper case').selection).toEqual(
      EVERY_FILE,
    );
  });

  it('reads an extension for the files, with a dot or without, as a word or as a plural', () => {
    expect(read('rename all the pdfs in documents by adding "2026-" at the start')).toEqual({
      folder: 'documents',
      selection: selecting({ extensions: ['pdf'] }),
      steps: [{ op: 'prefix', text: '2026-' }],
    });
    expect(read('rename my jpg files in pictures: lowercase').selection.extensions).toEqual([
      'jpg',
    ]);
    expect(read('rename the .png files in pictures: lowercase').selection.extensions).toEqual([
      'png',
    ]);
    expect(read('rename my mp3s in downloads: lowercase').selection.extensions).toEqual(['mp3']);
  });

  it('reads the kinds that a person names', () => {
    for (const [word, kind] of [
      ['photos', 'image'],
      ['videos', 'video'],
      ['songs', 'audio'],
      ['spreadsheets', 'spreadsheet'],
      ['presentations', 'presentation'],
      ['zips', 'archive'],
      ['installers', 'installer'],
      ['documents', 'document'],
    ] as const) {
      expect(read(`rename my ${word} in downloads: lowercase`).selection).toEqual(
        selecting({ kinds: [kind] }),
      );
    }
  });

  it('reads the words that the name must have, before the folder or after it', () => {
    expect(
      read('rename the files containing "Invoice" in downloads: add "2026 " at the end'),
    ).toEqual({
      folder: 'downloads',
      selection: selecting({ words: ['Invoice'] }),
      steps: [{ op: 'suffix', text: '2026 ' }],
    });
    expect(
      read('rename the files in my downloads that contain "receipt" in the name: lowercase')
        .selection.words,
    ).toEqual(['receipt']);
  });

  describe('the steps', () => {
    const steps = (tail: string): RenameStep[] =>
      read(`rename my files in downloads ${tail}`).steps;

    it('reads a replacement, and a removal', () => {
      expect(steps('and replace "a" with "b"')).toEqual([{ op: 'replace', find: 'a', with: 'b' }]);
      expect(steps('by replacing "a" with "b"')).toEqual([{ op: 'replace', find: 'a', with: 'b' }]);
      expect(steps(': change "a" to "b"')).toEqual([{ op: 'replace', find: 'a', with: 'b' }]);
      expect(steps(': remove "copy of "')).toEqual([{ op: 'replace', find: 'copy of ', with: '' }]);
      expect(steps('by deleting "x" from the names')).toEqual([
        { op: 'replace', find: 'x', with: '' },
      ]);
    });

    it('reads a text at the start and a text at the end', () => {
      for (const words of [
        'add "x" at the start',
        'add "x" to the beginning',
        'put "x" in front of the names',
        'add "x" at the start of each name',
        'prefix them with "x"',
        'prefix "x"',
      ]) {
        expect(steps(`: ${words}`)).toEqual([{ op: 'prefix', text: 'x' }]);
      }
      for (const words of [
        'add "x" at the end',
        'add "x" to the end of the names',
        'put "x" after the names',
        'append "x"',
        'suffix them with "x"',
        'add "x" at the end, before the extension',
      ]) {
        expect(steps(`: ${words}`)).toEqual([{ op: 'suffix', text: 'x' }]);
      }
    });

    it('reads the case of the letters', () => {
      for (const [words, to] of [
        ['lowercase', 'lower'],
        ['make them lowercase', 'lower'],
        ['to lower case', 'lower'],
        ['convert the names to uppercase', 'upper'],
        ['change them to capital letters', 'upper'],
        ['make them title case', 'title'],
        ['capitalize them', 'title'],
        ['uppercase', 'upper'],
      ] as const) {
        expect(steps(`: ${words}`)).toEqual([{ op: 'case', to }]);
      }
    });

    it('reads what becomes of the spaces', () => {
      expect(steps('and replace spaces with underscores')).toEqual([
        { op: 'spaces', to: 'underscore' },
      ]);
      expect(steps(': replace all the spaces with hyphens')).toEqual([
        { op: 'spaces', to: 'hyphen' },
      ]);
      expect(steps(': change spaces to dashes')).toEqual([{ op: 'spaces', to: 'hyphen' }]);
      expect(steps(': remove the spaces')).toEqual([{ op: 'spaces', to: 'none' }]);
    });

    it('reads the date, at the start unless it is said to be at the end', () => {
      expect(steps(': add the date')).toEqual([{ op: 'date', at: 'start' }]);
      expect(steps(': add the date at the start')).toEqual([{ op: 'date', at: 'start' }]);
      expect(steps(': add the date at the end')).toEqual([{ op: 'date', at: 'end' }]);
      expect(steps(': add the date modified to the end of the names')).toEqual([
        { op: 'date', at: 'end' },
      ]);
      expect(steps(': prepend the date')).toEqual([{ op: 'date', at: 'start' }]);
      expect(steps(': append the date')).toEqual([{ op: 'date', at: 'end' }]);
    });

    it('reads a numbering, with its first number, its digits, its name and its order', () => {
      const number = (over: object = {}): RenameStep => ({
        op: 'number',
        start: 1,
        digits: 1,
        name: null,
        order: 'name',
        ...over,
      });
      expect(steps(': number them')).toEqual([number()]);
      expect(steps('and number the files')).toEqual([number()]);
      expect(steps(': number them from 5 with 3 digits')).toEqual([
        number({ start: 5, digits: 3 }),
      ]);
      expect(steps(': number them starting at 10')).toEqual([number({ start: 10 })]);
      expect(steps(': number them as "Holiday" oldest first')).toEqual([
        number({ name: 'Holiday', order: 'date' }),
      ]);
      expect(steps(': number them by date')).toEqual([number({ order: 'date' })]);
      expect(steps(': add a number')).toEqual([number()]);
    });

    it('reads a name for the files as a numbering that has a name, and one with the numbering said as well as one', () => {
      const named = { op: 'number', start: 1, digits: 1, name: 'Holiday', order: 'name' };
      expect(steps('to "Holiday"')).toEqual([named]);
      expect(steps('to "Holiday" and number them')).toEqual([named]);
      expect(steps('to "Holiday" and number them from 3 with 2 digits')).toEqual([
        { ...named, start: 3, digits: 2 },
      ]);
    });

    it('keeps the steps that come after a name and a numbering after them, and the ones before it before it', () => {
      const trip = { op: 'number', start: 1, digits: 1, name: 'Trip', order: 'name' };
      const lower = { op: 'case', to: 'lower' };
      expect(steps('to "Trip" and number them then lowercase')).toEqual([trip, lower]);
      expect(steps('number them then to "Trip", then lowercase')).toEqual([trip, lower]);
      expect(steps('make them lowercase, then to "Trip" and number them')).toEqual([lower, trip]);
      expect(
        steps('add "x" at the end, to "Trip" and number them, and make them upper case'),
      ).toEqual([{ op: 'suffix', text: 'x' }, trip, { op: 'case', to: 'upper' }]);
    });

    it('does not take a name and a numbering that have something between them: which comes first is not said', () => {
      expect(
        readRenameWords('rename my files in downloads to "Trip", then lowercase, then number them'),
      ).toMatchObject({ ok: false });
      expect(
        readRenameWords('rename my files in downloads: number them, add "x" at the end, to "Trip"'),
      ).toMatchObject({ ok: false });
    });

    it('makes the names that the words say, step after step in the order that they were said', () => {
      const words = read('rename my files in downloads to "Trip" and number them then lowercase');
      const at = { index: 0, modifiedAt: 0 };
      expect(newNameOf('IMG.JPG', words.steps, at)).toBe('trip 1.jpg');
      const after = read(
        'rename my files in downloads to lowercase, then to "Trip" and number them',
      );
      expect(newNameOf('IMG.JPG', after.steps, at)).toBe('Trip 1.jpg');
    });

    it('reads several steps, in the order that they were said', () => {
      expect(
        steps(
          ': replace spaces with underscores, make them lowercase and add the date at the start',
        ),
      ).toEqual([
        { op: 'spaces', to: 'underscore' },
        { op: 'case', to: 'lower' },
        { op: 'date', at: 'start' },
      ]);
      expect(steps('and replace "a" with "b" then add "x" at the end')).toEqual([
        { op: 'replace', find: 'a', with: 'b' },
        { op: 'suffix', text: 'x' },
      ]);
    });

    it('reads a "then" or an "and" after a comma or a semicolon as the one that it is, and not as a step that is not understood', () => {
      const lowerThenX = [
        { op: 'case', to: 'lower' },
        { op: 'suffix', text: 'x' },
      ];
      expect(steps(': make them lowercase, then add "x" at the end')).toEqual(lowerThenX);
      expect(steps(': make them lowercase, and add "x" at the end')).toEqual(lowerThenX);
      expect(steps(': make them lowercase, and then add "x" at the end')).toEqual(lowerThenX);
      expect(steps(': make them lowercase; then add "x" at the end')).toEqual(lowerThenX);
      expect(steps(': make them lowercase, add "x" at the end')).toEqual(lowerThenX);
    });
  });

  describe('the words that the user wants in a name', () => {
    it('are read letter for letter: the case, the accents, the spaces and the marks of punctuation', () => {
      const words = (text: string) => read(`rename my files in downloads: ${text}`).steps;
      expect(words('replace "Foo  Bar" with "\u00dcn\u00ef, Caf\u00e9!"')).toEqual([
        { op: 'replace', find: 'Foo  Bar', with: '\u00dcn\u00ef, Caf\u00e9!' },
      ]);
      expect(words('add " (copy)" at the end')).toEqual([{ op: 'suffix', text: ' (copy)' }]);
      expect(words('add "2026 " at the start')).toEqual([{ op: 'prefix', text: '2026 ' }]);
      expect(words('replace "A.B" with ""')).toEqual([{ op: 'replace', find: 'A.B', with: '' }]);
    });

    it('may be in curly quotes, and may hold the words of the request', () => {
      expect(
        read('rename my files in downloads: replace \u201cIMG\u201d with \u201cHoliday\u201d')
          .steps,
      ).toEqual([{ op: 'replace', find: 'IMG', with: 'Holiday' }]);
      expect(
        read('rename my files in downloads: replace "a and b" with "c, then d"').steps,
      ).toEqual([{ op: 'replace', find: 'a and b', with: 'c, then d' }]);
    });
  });

  it('reads a request that says what to do first, when all of it is understood', () => {
    expect(read('add "2026-" to the start of the names of my files in downloads')).toEqual({
      folder: 'downloads',
      selection: EVERY_FILE,
      steps: [{ op: 'prefix', text: '2026-' }],
    });
    expect(
      read('replace "IMG" with "Holiday" in the names of my photos in pictures'),
    ).toMatchObject({
      folder: 'pictures',
      selection: selecting({ kinds: ['image'] }),
      steps: [{ op: 'replace', find: 'IMG', with: 'Holiday' }],
    });
  });

  it('reads the request of a person who is polite or says it in another way', () => {
    expect(read('Please rename my files in downloads to lowercase').steps).toEqual([
      { op: 'case', to: 'lower' },
    ]);
    expect(read('bulk rename the files in my downloads: lowercase').steps).toEqual([
      { op: 'case', to: 'lower' },
    ]);
    expect(read('Hey Beekeeper, rename my pdfs in documents: lowercase.').folder).toBe('documents');
  });
});

describe('a request that is not understood', () => {
  const problem = (text: string) => {
    const words = readRenameWords(text);
    return words === null || words.ok ? words : { problem: words.problem, folder: words.folder };
  };

  it('says that there is no folder when it names none', () => {
    expect(problem('rename my files')).toEqual({ problem: 'folder', folder: undefined });
    expect(problem('rename all the photos: lowercase')).toEqual({
      problem: 'folder',
      folder: undefined,
    });
  });

  it('says that there are no steps when it says none, and what the folder was', () => {
    expect(problem('rename my files in downloads')).toEqual({
      problem: 'steps',
      folder: 'downloads',
    });
    expect(problem('rename my photos in my pictures folder')).toEqual({
      problem: 'steps',
      folder: 'pictures',
    });
  });

  it('says that the steps are not understood when one of them is not, and does nothing of the rest', () => {
    expect(problem('rename my files in downloads: frobnicate them')).toEqual({
      problem: 'steps',
      folder: 'downloads',
    });
    expect(problem('rename my files in downloads: replace "a" with "b" and shout')).toEqual({
      problem: 'steps',
      folder: 'downloads',
    });
    // A text is wanted for a prefix, and the number is no text.
    expect(problem('rename my files in downloads: add 2026 at the start')).toEqual({
      problem: 'steps',
      folder: 'downloads',
    });
    // Not text that a name could hold.
    expect(problem('rename my files in downloads: add "a/b" at the start')).toEqual({
      problem: 'steps',
      folder: 'downloads',
    });
    // More than one numbering.
    expect(problem('rename my files in downloads: number them and number them from 5')).toEqual({
      problem: 'steps',
      folder: 'downloads',
    });
    // More steps than there may be.
    const nine = Array.from({ length: 9 }, () => 'lowercase').join(', ');
    expect(problem(`rename my files in downloads: ${nine}`)).toEqual({
      problem: 'steps',
      folder: 'downloads',
    });
  });

  it('says that the files are not understood when they are not a kind or an extension that is known', () => {
    expect(problem('rename my zipped things in downloads: lowercase')).toEqual({
      problem: 'selection',
      folder: undefined,
    });
    expect(problem('rename my frobs in downloads: lowercase')).toEqual({
      problem: 'selection',
      folder: 'downloads',
    });
  });

  it('says that a quote is not closed, and does not read the rest', () => {
    expect(problem('rename my files in downloads: replace "a with "b"')).toEqual({
      problem: 'quotes',
      folder: undefined,
    });
    expect(problem('rename my files in downloads: add "x at the start')).toEqual({
      problem: 'quotes',
      folder: undefined,
    });
  });

  it('is not a request to rename many files when it is about one file, or about something else', () => {
    expect(readRenameWords('rename this file to "x"')).toBeNull();
    expect(readRenameWords('rename report.docx to "final.docx"')).toBeNull();
    expect(readRenameWords('organize my downloads')).toBeNull();
    expect(readRenameWords('search for the names of my files in downloads')).toBeNull();
    expect(readRenameWords('add "milk" to my shopping list')).toBeNull();
    expect(readRenameWords('what is the weather')).toBeNull();
    expect(readRenameWords('')).toBeNull();
  });
});

describe('each of the ways to say which files in which folder', () => {
  const folderOf = (text: string): string | null => {
    const words = readRenameWords(text);
    return words?.ok === true ? words.folder : null;
  };

  it.each(['in', 'from', 'inside', 'within', 'of', 'on', 'under'])(
    'says the folder after "%s"',
    (preposition) => {
      expect(folderOf(`rename my files ${preposition} downloads: lowercase`)).toBe('downloads');
    },
  );

  it.each([
    ['in my downloads folder', 'downloads'],
    ['in the downloads folder', 'downloads'],
    ['in download', 'downloads'],
    ['in my documents', 'documents'],
    ['in docs', 'documents'],
    ['in my pictures folder', 'pictures'],
    ['in the desktop', 'desktop'],
  ])('says the folder in "%s"', (where, folder) => {
    expect(folderOf(`rename my files ${where}: lowercase`)).toBe(folder);
  });

  it.each([
    'the files',
    'my files',
    'these files',
    'those files',
    'all the files',
    'all my files',
    'all files',
    'all of the files',
    'files',
    'every file',
  ])('says the files in "rename %s in downloads"', (files) => {
    const words = readRenameWords(`rename ${files} in downloads: lowercase`);
    expect(words?.ok, files).toBe(files === 'every file' ? false : true);
  });

  it.each([
    ['photos', 'image'],
    ['photo', 'image'],
    ['pictures', 'image'],
    ['picture', 'image'],
    ['images', 'image'],
    ['image', 'image'],
    ['pics', 'image'],
    ['pic', 'image'],
    ['documents', 'document'],
    ['document', 'document'],
    ['docs', 'document'],
    ['doc', 'document'],
    ['spreadsheets', 'spreadsheet'],
    ['spreadsheet', 'spreadsheet'],
    ['sheets', 'spreadsheet'],
    ['sheet', 'spreadsheet'],
    ['presentations', 'presentation'],
    ['presentation', 'presentation'],
    ['slides', 'presentation'],
    ['slide', 'presentation'],
    ['videos', 'video'],
    ['video', 'video'],
    ['movies', 'video'],
    ['movie', 'video'],
    ['clips', 'video'],
    ['clip', 'video'],
    ['music', 'audio'],
    ['songs', 'audio'],
    ['song', 'audio'],
    ['audio', 'audio'],
    ['tracks', 'audio'],
    ['track', 'audio'],
    ['archives', 'archive'],
    ['archive', 'archive'],
    ['zips', 'archive'],
    ['zip', 'archive'],
    ['installers', 'installer'],
    ['installer', 'installer'],
    ['setups', 'installer'],
    ['setup', 'installer'],
  ] as const)('says that "%s" are files of the kind %s', (word, kind) => {
    for (const files of [word, `${word} files`]) {
      const words = readRenameWords(`rename my ${files} in downloads: lowercase`);
      expect(words?.ok && words.selection, files).toEqual(selecting({ kinds: [kind] }));
    }
  });

  it('says an extension that is known, in any of its forms, and none that is not', () => {
    for (const files of ['pdf', 'pdfs', '.pdf', 'pdf files', '.pdf files', 'pdfs files']) {
      const words = readRenameWords(`rename my ${files} in downloads: lowercase`);
      expect(words?.ok && words.selection.extensions, files).toEqual(['pdf']);
    }
    for (const extension of ['docx', 'xlsx', 'heic', 'mkv', 'flac', 'tgz', 'msi', 'txt', 'md']) {
      const words = readRenameWords(`rename my ${extension} files in downloads: lowercase`);
      expect(words?.ok && words.selection.extensions, extension).toEqual([extension]);
    }
    for (const extension of ['frob', 'abc', 'xyz']) {
      expect(readRenameWords(`rename my ${extension} files in downloads: lowercase`)).toMatchObject(
        { ok: false, problem: 'selection' },
      );
    }
  });

  it.each([
    'containing',
    'that contain',
    'which contain',
    'that have',
    'having',
    'with',
    'named',
    'called',
  ])('says the word that a name must have after "%s"', (way) => {
    const words = readRenameWords(`rename the files ${way} "Invoice" in downloads: lowercase`);
    expect(words?.ok && words.selection.words, way).toEqual(['Invoice']);
    const after = readRenameWords(`rename the files in downloads ${way} "Invoice": lowercase`);
    expect(after?.ok && after.selection.words, way).toEqual(['Invoice']);
  });

  it.each(['in the name', 'in their names', 'in the file name', 'in the filename', 'in names'])(
    'takes "%s" after the word',
    (tail) => {
      const words = readRenameWords(
        `rename the files containing "a" ${tail} in downloads: lowercase`,
      );
      expect(words?.ok && words.selection.words, tail).toEqual(['a']);
    },
  );

  it('says the words of two places, at most three, and none that is empty', () => {
    const both = readRenameWords(
      'rename the files containing "a" in downloads containing "b": lowercase',
    );
    expect(both?.ok && both.selection.words).toEqual(['a', 'b']);
    const empty = readRenameWords('rename the files containing "" in downloads: lowercase');
    expect(empty?.ok && empty.selection.words).toEqual([]);
  });
});

describe('each of the ways to say a step', () => {
  const steps = (tail: string): RenameStep[] | null => {
    const words = readRenameWords(`rename my files in downloads: ${tail}`);
    return words?.ok === true ? words.steps : null;
  };
  const prefix = [{ op: 'prefix', text: 'x' }];
  const suffix = [{ op: 'suffix', text: 'x' }];

  it.each(['add', 'put', 'insert', 'attach', 'stick', 'tack'])(
    'says a text at the start or at the end with "%s"',
    (verb) => {
      expect(steps(`${verb} "x" at the start`)).toEqual(prefix);
      expect(steps(`${verb} "x" at the end`)).toEqual(suffix);
    },
  );

  it.each([
    'at the start',
    'to the start',
    'on the start',
    'in the start',
    'at the beginning',
    'to the front',
    'at start',
  ])('says the start in "%s"', (where) => {
    expect(steps(`add "x" ${where}`)).toEqual(prefix);
  });

  it.each(['at the end', 'to the end', 'on the end', 'in the end', 'at end'])(
    'says the end in "%s"',
    (where) => {
      expect(steps(`add "x" ${where}`)).toEqual(suffix);
    },
  );

  it.each([
    ['of the names', 'x'],
    ['of each name', 'x'],
    ['of every name', 'x'],
    ['of all the names', 'x'],
    ['of the file names', 'x'],
    ['of the filenames', 'x'],
    ['in the names', 'x'],
    ['from the names', 'x'],
  ])('takes "%s" after where the text goes', (tail) => {
    expect(steps(`add "x" at the start ${tail}`)).toEqual(prefix);
    expect(steps(`add "x" at the end ${tail}`)).toEqual(suffix);
  });

  it.each([
    ['add "x" before the names', prefix],
    ['add "x" before each name', prefix],
    ['add "x" before the file names', prefix],
    ['put "x" in front of the names', prefix],
    ['put "x" in front of each name', prefix],
    ['prepend "x"', prefix],
    ['prepend "x" at the start', prefix],
    ['prefix "x"', prefix],
    ['prefix them with "x"', prefix],
    ['prefix the names with "x"', prefix],
    ['prefix each name with "x"', prefix],
    ['prepend them with "x"', prefix],
    ['add "x" after the names', suffix],
    ['add "x" after each name', suffix],
    ['put "x" behind the names', suffix],
    ['append "x"', suffix],
    ['append "x" at the end', suffix],
    ['suffix "x"', suffix],
    ['suffix them with "x"', suffix],
    ['suffix each name with "x"', suffix],
    ['append them with "x"', suffix],
  ])('says "%s"', (words, expected) => {
    expect(steps(words)).toEqual(expected);
  });

  it.each(['replace', 'change', 'swap', 'substitute'])('says a replacement with "%s"', (verb) => {
    expect(steps(`${verb} "a" with "b"`)).toEqual([{ op: 'replace', find: 'a', with: 'b' }]);
  });

  it.each(['with', 'to', 'by', 'for', 'into'])('says what takes the place with "%s"', (word) => {
    expect(steps(`replace "a" ${word} "b"`)).toEqual([{ op: 'replace', find: 'a', with: 'b' }]);
  });

  it.each(['remove', 'delete', 'strip', 'strip out', 'take out', 'drop', 'get rid of'])(
    'says a removal with "%s"',
    (verb) => {
      expect(steps(`${verb} "a"`)).toEqual([{ op: 'replace', find: 'a', with: '' }]);
      expect(steps(`${verb} "a" from the names`)).toEqual([{ op: 'replace', find: 'a', with: '' }]);
    },
  );

  it.each([
    ['lowercase', 'lower'],
    ['lower case', 'lower'],
    ['small letters', 'lower'],
    ['uppercase', 'upper'],
    ['upper case', 'upper'],
    ['capital letters', 'upper'],
    ['all caps', 'upper'],
    ['titlecase', 'title'],
    ['title case', 'title'],
    ['capitalize', 'title'],
    ['capitalise', 'title'],
    ['capitalized', 'title'],
    ['capitalised', 'title'],
  ] as const)('says the letters in "%s"', (words, to) => {
    expect(steps(words)).toEqual([{ op: 'case', to }]);
    expect(steps(`to ${words}`)).toEqual([{ op: 'case', to }]);
    expect(steps(`into ${words}`)).toEqual([{ op: 'case', to }]);
    expect(steps(`${words} them`)).toEqual([{ op: 'case', to }]);
    expect(steps(`${words} the names`)).toEqual([{ op: 'case', to }]);
    expect(steps(`${words} all the names`)).toEqual([{ op: 'case', to }]);
    for (const verb of ['make', 'change', 'convert', 'turn', 'set', 'put']) {
      expect(steps(`${verb} them ${words}`)).toEqual([{ op: 'case', to }]);
      expect(steps(`${verb} them to ${words}`)).toEqual([{ op: 'case', to }]);
    }
  });

  it.each([
    'them',
    'it',
    'the names',
    'each name',
    'all the names',
    'the letters',
    'the file names',
  ])('takes "%s" between the verb and the letters', (what) => {
    expect(steps(`make ${what} lowercase`)).toEqual([{ op: 'case', to: 'lower' }]);
  });

  it.each([
    ['underscore', 'underscore'],
    ['underscores', 'underscore'],
    ['an underscore', 'underscore'],
    ['hyphen', 'hyphen'],
    ['hyphens', 'hyphen'],
    ['a hyphen', 'hyphen'],
    ['dash', 'hyphen'],
    ['dashes', 'hyphen'],
  ] as const)('says what the spaces become in "%s"', (word, to) => {
    for (const verb of ['replace', 'change', 'turn', 'convert', 'swap']) {
      expect(steps(`${verb} spaces with ${word}`)).toEqual([{ op: 'spaces', to }]);
    }
    for (const link of ['with', 'to', 'by', 'into', 'for']) {
      expect(steps(`replace all the spaces ${link} ${word}`)).toEqual([{ op: 'spaces', to }]);
    }
  });

  it.each(['remove', 'delete', 'strip', 'take out', 'get rid of'])(
    'says that the spaces are taken out with "%s"',
    (verb) => {
      expect(steps(`${verb} spaces`)).toEqual([{ op: 'spaces', to: 'none' }]);
      expect(steps(`${verb} all the spaces`)).toEqual([{ op: 'spaces', to: 'none' }]);
    },
  );

  it.each([
    ['add the date', 'start'],
    ['put the date', 'start'],
    ['insert the date', 'start'],
    ['add the day', 'start'],
    ['add the modified date', 'start'],
    ['add the last modified date', 'start'],
    ['add the changed date', 'start'],
    ['add the last edited date', 'start'],
    ['add the date modified', 'start'],
    ['add the date changed', 'start'],
    ['add the date edited', 'start'],
    ['add date', 'start'],
    ['prepend the date', 'start'],
    ['append the date', 'end'],
    ['add the date at the start', 'start'],
    ['add the date at the beginning', 'start'],
    ['add the date at the end', 'end'],
    ['add the date to the end', 'end'],
    ['add the date to the end of the names', 'end'],
    ['add the date to the start of each name', 'start'],
    ['append the date to the start', 'start'],
    ['prepend the date at the end', 'end'],
  ] as const)('says the date in "%s"', (words, at) => {
    expect(steps(words)).toEqual([{ op: 'date', at }]);
  });

  it.each([
    ['number', {}],
    ['numbering', {}],
    ['sequence', {}],
    ['add a number', {}],
    ['add numbers', {}],
    ['add a counter', {}],
    ['add counters', {}],
    ['add a sequence number', {}],
    ['add sequence numbers', {}],
    ['put a number', {}],
    ['put numbers', {}],
    ['give them numbers', {}],
    ['number them', {}],
    ['number the files', {}],
    ['number each one', {}],
    ['number all of them', {}],
    ['number them in order', {}],
    ['number them please', {}],
    ['number them from 7', { start: 7 }],
    ['number them starting at 7', { start: 7 }],
    ['number them starting from 7', { start: 7 }],
    ['number them starting with 7', { start: 7 }],
    ['number them starting 7', { start: 7 }],
    ['number them start at 7', { start: 7 }],
    ['number them start from 7', { start: 7 }],
    ['number them beginning at 7', { start: 7 }],
    ['number them beginning with 7', { start: 7 }],
    ['number them from 123456', { start: 123456 }],
    ['number them with 4 digits', { digits: 4 }],
    ['number them using 4 digits', { digits: 4 }],
    ['number them of 4 digits', { digits: 4 }],
    ['number them 4 digits', { digits: 4 }],
    ['number them with 1 digit', { digits: 1 }],
    ['number them oldest first', { order: 'date' }],
    ['number them by date', { order: 'date' }],
    ['number them by the date', { order: 'date' }],
    ['number them by time', { order: 'date' }],
    ['number them by age', { order: 'date' }],
    ['number them in order of date', { order: 'date' }],
    ['number them in the order of the date', { order: 'date' }],
    ['number them in order of age', { order: 'date' }],
    ['number them by name', { order: 'name' }],
    ['number them by the name', { order: 'name' }],
    ['number them alphabetically', { order: 'name' }],
    ['number them in order of name', { order: 'name' }],
    ['number them in the order of the names', { order: 'name' }],
    ['number them as "Trip"', { name: 'Trip' }],
    ['number them called "Trip"', { name: 'Trip' }],
    ['number them named "Trip"', { name: 'Trip' }],
    ['number them like "Trip"', { name: 'Trip' }],
    ['number them using "Trip"', { name: 'Trip' }],
    ['number them with the name "Trip"', { name: 'Trip' }],
    [
      'number them as "Trip" from 3 with 2 digits oldest first',
      { name: 'Trip', start: 3, digits: 2, order: 'date' },
    ],
  ] as const)('says the numbering in "%s"', (words, over) => {
    expect(steps(words)).toEqual([
      { op: 'number', start: 1, digits: 1, name: null, order: 'name', ...over },
    ]);
  });

  it.each(['to', 'as', 'like'])('says a name for the files, with a number, in "%s"', (word) => {
    expect(steps(`${word} "Trip"`)).toEqual([
      { op: 'number', start: 1, digits: 1, name: 'Trip', order: 'name' },
    ]);
  });

  it('is not a numbering when it says something more, and is not two when a name comes with it', () => {
    expect(steps('number them and frobnicate')).toBeNull();
    expect(steps('number them sideways')).toBeNull();
    expect(steps('number them from 1234567')).toBeNull();
    expect(steps('number them with 12 digits')).toBeNull();
    expect(steps('to "Trip" and number them from 4')).toEqual([
      { op: 'number', start: 4, digits: 1, name: 'Trip', order: 'name' },
    ]);
    expect(steps('number them from 4 and to "Trip"')).toEqual([
      { op: 'number', start: 4, digits: 1, name: 'Trip', order: 'name' },
    ]);
    expect(steps('to "Trip" and to "Cruise"')).toBeNull();
    expect(steps('number them as "A" and number them as "B"')).toBeNull();
    expect(steps('number them and number them')).toBeNull();
    expect(steps('to "Trip" and number them and number them')).toBeNull();
    expect(steps('lowercase, to "Trip" and number them')).toEqual([
      { op: 'case', to: 'lower' },
      { op: 'number', start: 1, digits: 1, name: 'Trip', order: 'name' },
    ]);
  });

  it.each([
    ['replacing "a" with "b"', [{ op: 'replace', find: 'a', with: 'b' }]],
    ['changing "a" to "b"', [{ op: 'replace', find: 'a', with: 'b' }]],
    ['swapping "a" for "b"', [{ op: 'replace', find: 'a', with: 'b' }]],
    ['adding "x" at the start', prefix],
    ['putting "x" at the end', suffix],
    ['inserting "x" at the start', prefix],
    ['prefixing "x"', prefix],
    ['appending "x"', suffix],
    ['removing "a"', [{ op: 'replace', find: 'a', with: '' }]],
    ['deleting "a"', [{ op: 'replace', find: 'a', with: '' }]],
    ['stripping "a"', [{ op: 'replace', find: 'a', with: '' }]],
    ['taking out "a"', [{ op: 'replace', find: 'a', with: '' }]],
    ['numbering them', [{ op: 'number', start: 1, digits: 1, name: null, order: 'name' }]],
    ['making them lowercase', [{ op: 'case', to: 'lower' }]],
    ['converting them to uppercase', [{ op: 'case', to: 'upper' }]],
    ['turning them to title case', [{ op: 'case', to: 'title' }]],
  ] as const)('says the step in "by %s"', (words, expected) => {
    expect(steps(`by ${words}`)).toEqual(expected);
  });

  it.each([
    [', ', 'lowercase, add "x" at the start'],
    ['; ', 'lowercase; add "x" at the start'],
    [' and ', 'lowercase and add "x" at the start'],
    [' and then ', 'lowercase and then add "x" at the start'],
    [' and also ', 'lowercase and also add "x" at the start'],
    [' then ', 'lowercase then add "x" at the start'],
    [' also ', 'lowercase also add "x" at the start'],
    [' plus ', 'lowercase plus add "x" at the start'],
    [' after that ', 'lowercase after that add "x" at the start'],
    [' next ', 'lowercase next add "x" at the start'],
    [',', 'lowercase,add "x" at the start'],
  ])('puts the steps one after the other when %j is between them', (_between, words) => {
    expect(steps(words)).toEqual([{ op: 'case', to: 'lower' }, ...prefix]);
  });

  it.each([
    ': ',
    '; ',
    ', ',
    '. ',
    '- ',
    'and ',
    'then ',
    'so that ',
    'so ',
    'by ',
    'using ',
    'where ',
    'while ',
    'just ',
    'and then by ',
  ])('begins the steps after %j', (lead) => {
    const words = readRenameWords(`rename my files in downloads ${lead}lowercase`);
    expect(words?.ok && words.steps, lead).toEqual([{ op: 'case', to: 'lower' }]);
  });

  it('takes what is said of the extension for nothing, since a step never changes it', () => {
    expect(steps('add "x" at the end before the extension')).toEqual(suffix);
    expect(steps('add "x" at the end, before the file extension')).toEqual(suffix);
    expect(steps('add "x" at the end, before the extensions')).toEqual(suffix);
  });
});

describe('the ways to begin a request, and what is a request about many files', () => {
  const read = (text: string): string => {
    const words = readRenameWords(text);
    return words === null ? 'none' : words.ok ? 'ok' : words.problem;
  };

  it.each([
    'rename',
    'bulk rename',
    'batch rename',
    'mass rename',
    'please rename',
    'can you rename',
  ])('begins with "%s"', (start) => {
    expect(read(`${start} my files in downloads: lowercase`)).toBe('ok');
  });

  it.each(['files', 'photos', 'images', 'pdfs', 'videos', 'songs', 'music', 'names', 'everything'])(
    'is about many files when it says "%s", and cannot be read without a folder',
    (word) => {
      expect(read(`rename my ${word}`)).toBe('folder');
    },
  );

  it.each(['pictures', 'documents', 'docs', 'download', 'downloads', 'desktop'])(
    'is about many files when it says "%s", and says that it did not understand which files',
    (word) => {
      expect(read(`rename my ${word}`)).toBe('selection');
    },
  );

  it('is not about many files when it says none of those words', () => {
    expect(read('rename the thing')).toBe('none');
    expect(read('rename it to "x"')).toBe('none');
  });

  it.each(['download', 'downloads', 'documents', 'docs', 'pictures', 'desktop'])(
    'says that the files were not understood, and not the folder, when it names "%s"',
    (folder) => {
      expect(read(`rename my frobs in ${folder}: lowercase`)).toBe('selection');
    },
  );

  it('says "everything" for every file', () => {
    const words = readRenameWords('rename everything in downloads: lowercase');
    expect(words?.ok && words.selection).toEqual(EVERY_FILE);
  });

  it('puts what the request says first in front of the names of the files', () => {
    expect(read('add "x" to the start of the names of my files in downloads')).toBe('ok');
    expect(read('replace "a" with "b" in the names of my files in downloads')).toBe('ok');
    // Said first and not understood: not for renaming, so that it is not taken for what it is not.
    expect(read('frobnicate the names of my files in downloads')).toBe('none');
    expect(read('add "x" for the names of my files in downloads')).toBe('none');
    expect(read('add "x" on the names of my files in downloads')).toBe('none');
  });
});
