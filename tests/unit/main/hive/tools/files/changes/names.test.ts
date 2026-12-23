import { describe, expect, it } from 'vitest';
import {
  childPath,
  isTemporaryName,
  MAX_PATH_CHARS,
  nameProblem,
  pathFits,
  splitName,
  uniqueName,
} from '@main/hive/tools/files/changes/names';

describe('which names a disk takes', () => {
  it.each([
    'report.pdf',
    'Q3 report (final).docx',
    'café.txt',
    '日本語.txt',
    'a',
    '.gitignore',
    'a.b.c',
  ])('takes "%s"', (name) => {
    expect(nameProblem(name)).toBeNull();
  });

  it.each(['<', '>', ':', '"', '/', '\\', '|', '?', '*'])(
    'refuses a name with %s in it, which Windows does not allow',
    (character) => {
      expect(nameProblem(`a${character}b`)).toBe('illegal-character');
    },
  );

  it('refuses a name with a control character, a stream, or nothing', () => {
    expect(nameProblem('a\u0000b')).toBe('illegal-character');
    expect(nameProblem('a\tb')).toBe('illegal-character');
    expect(nameProblem('file.txt:stream')).toBe('illegal-character');
    expect(nameProblem('')).toBe('empty');
    expect(nameProblem('.')).toBe('empty');
    expect(nameProblem('..')).toBe('empty');
  });

  it('refuses a name that ends in a dot or a space, which Explorer cannot show', () => {
    expect(nameProblem('report.')).toBe('ends-with-dot-or-space');
    expect(nameProblem('report ')).toBe('ends-with-dot-or-space');
    expect(nameProblem('report .')).toBe('ends-with-dot-or-space');
  });

  it.each([
    'CON',
    'con',
    'PRN',
    'Aux',
    'NUL',
    'COM1',
    'com9',
    'LPT1',
    'lpt9',
    'COM\u00b9',
    'LPT\u00b2',
    'COM\u00b3',
    'CONIN$',
    'CONOUT$',
    'CON.txt',
    'nul.tar.gz',
    'com1 .txt',
    'AUX .log',
  ])('refuses "%s", which is a device', (name) => {
    expect(nameProblem(name)).toBe('reserved');
  });

  it.each(['CONSOLE', 'COM10', 'LPT', 'communication.txt', 'my.CON', 'nullable', 'aux1', 'prn-1'])(
    'takes "%s", which only looks like a device',
    (name) => {
      expect(nameProblem(name)).toBeNull();
    },
  );

  it('refuses a name of more than 255 characters, and takes one of 255', () => {
    expect(nameProblem('a'.repeat(255))).toBeNull();
    expect(nameProblem('a'.repeat(256))).toBe('too-long');
  });

  it('keeps a whole path under the limit that every program takes', () => {
    expect(pathFits('C:\\' + 'a'.repeat(MAX_PATH_CHARS - 3))).toBe(true);
    expect(pathFits('C:\\' + 'a'.repeat(MAX_PATH_CHARS - 2))).toBe(false);
  });
});

describe('the parts of a name', () => {
  it('splits a name at its last dot, and takes a dot at the start for part of the name', () => {
    expect(splitName('report.pdf')).toEqual({ stem: 'report', extension: '.pdf' });
    expect(splitName('archive.tar.gz')).toEqual({ stem: 'archive.tar', extension: '.gz' });
    expect(splitName('.gitignore')).toEqual({ stem: '.gitignore', extension: '' });
    expect(splitName('notes')).toEqual({ stem: 'notes', extension: '' });
    expect(splitName('trailing.')).toEqual({ stem: 'trailing.', extension: '' });
  });

  it('finds a name that is free by counting from 2, before the extension, and does not tell cases apart', () => {
    expect(uniqueName('a.txt', new Set())).toBe('a.txt');
    expect(uniqueName('a.txt', new Set(['a.txt']))).toBe('a (2).txt');
    expect(uniqueName('A.TXT', new Set(['a.txt', 'a (2).txt']))).toBe('A (3).TXT');
    expect(uniqueName('notes', new Set(['notes']))).toBe('notes (2)');
  });

  it('gives up when no name is free, and when the name that would be is not one', () => {
    const taken = new Set([
      'a.txt',
      ...Array.from({ length: 998 }, (_, n) => `a (${String(n + 2)}).txt`),
    ]);
    expect(uniqueName('a.txt', taken)).toBeNull();
    expect(uniqueName(`${'a'.repeat(250)}.txt`, new Set([`${'a'.repeat(250)}.txt`]))).toBeNull();
  });

  it('counts up to 999 and no further', () => {
    const taken = new Set([
      'a.txt',
      ...Array.from({ length: 997 }, (_, n) => `a (${String(n + 2)}).txt`),
    ]);
    expect(uniqueName('a.txt', taken)).toBe('a (999).txt');
  });
});

describe('what is left alone because it is not finished or not in sight', () => {
  it.each([
    'movie.mp4.crdownload',
    'setup.exe.PART',
    'a.tmp',
    'a.download',
    'a.opdownload',
    'a.partial',
    '~$Report.docx',
    '.hidden',
    '.gitignore',
  ])('"%s"', (name) => {
    expect(isTemporaryName(name)).toBe(true);
  });

  it.each(['movie.mp4', 'report.docx', 'my.tmp.notes.txt', 'temporary notes.txt', 'a.part1.txt'])(
    'does not take "%s" for one',
    (name) => {
      expect(isTemporaryName(name)).toBe(false);
    },
  );
});

describe('a path to a child of a folder', () => {
  it('is the folder and the name, when the name is one', () => {
    expect(childPath('C:\\Users\\me\\Downloads', 'a.pdf')).toBe('C:\\Users\\me\\Downloads\\a.pdf');
  });

  it('is nothing for a name that says where else to go, or that is no name', () => {
    expect(childPath('C:\\Users\\me', '..\\other')).toBeNull();
    expect(childPath('C:\\Users\\me', 'a\\b')).toBeNull();
    expect(childPath('C:\\Users\\me', 'C:\\Windows')).toBeNull();
    expect(childPath('C:\\Users\\me', 'nul')).toBeNull();
    expect(childPath('C:\\Users\\me', '..')).toBeNull();
  });

  it('is nothing when the path would be too long', () => {
    const parent = `C:\\${'a'.repeat(240)}`;
    expect(childPath(parent, 'b'.repeat(15))).toBe(`${parent}\\${'b'.repeat(15)}`);
    expect(childPath(parent, 'b'.repeat(16))).toBeNull();
  });
});
