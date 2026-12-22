import { describe, expect, it } from 'vitest';
import { GateRequestSchema } from '@shared/guardian/policy';
import type { RenameStep } from '@shared/hive/tools/fileRename';
import { taskQuestionWords } from '@main/hive/tools/files/changes/present';
import type { FilePlan } from '@main/hive/tools/files/changes/types';
import { DOWNLOADS, NOW } from '../../support/changesHarness';
import { RENAME_PLAN, SAMPLE_PLAN } from '../../support/fakeChanges';

const WAS = { id: 'v:1', sizeBytes: 1000, modifiedAt: NOW - 86_400_000 };

/** A plan that sorts files: `groups` has the names of the files that go into each folder. */
function sorting(
  groups: Record<string, readonly string[]>,
  over: Partial<FilePlan> = {},
): FilePlan {
  const entries = Object.entries(groups);
  return {
    ...SAMPLE_PLAN,
    moves: entries.flatMap(([folder, names]) =>
      names.map((name) => ({
        from: `${DOWNLOADS}\\${name}`,
        to: `${DOWNLOADS}\\${folder}\\${name}`,
        folder,
        was: WAS,
      })),
    ),
    folders: entries.map(([name, names]) => ({ name, exists: false, count: names.length })),
    skipped: [],
    skippedCount: {},
    ...over,
  };
}

/** A plan that renames files: `pairs` are the old and the new names. */
function renaming(
  pairs: readonly (readonly [string, string])[],
  over: Partial<FilePlan> = {},
): FilePlan {
  return {
    ...RENAME_PLAN,
    moves: pairs.map(([from, to]) => ({
      from: `${DOWNLOADS}\\${from}`,
      to: `${DOWNLOADS}\\${to}`,
      folder: '',
      was: WAS,
    })),
    ...over,
  };
}

const folders = (count: number): Record<string, readonly string[]> =>
  Object.fromEntries(
    Array.from({ length: count }, (_, n) => [
      `Folder ${String.fromCharCode(65 + n)}`,
      [`f${String(n)}.txt`],
    ]),
  );

const numbered = (count: number): (readonly [string, string])[] =>
  Array.from({ length: count }, (_, n) => [`IMG_${String(n)}.jpg`, `Holiday_${String(n)}.jpg`]);

describe('the question that a task puts about a plan that sorts files', () => {
  it('names the folders, the biggest first, two files of each, what is new, and what is left', () => {
    const question = taskQuestionWords(SAMPLE_PLAN);
    expect(question.summary).toBe('Move 7 files into 6 folders of Downloads by kind of file');
    expect(question.detail).toBe(
      [
        'Images: 2 files, for example holiday.jpg, cat.png',
        'Archives: 1 file (a new folder), for example backup.zip',
        'Documents: 1 file (a new folder), for example Q3 report.docx',
        'Installers: 1 file (a new folder), for example setup.exe',
        'Other: 1 file (a new folder), for example mystery.xyz',
        'Spreadsheets: 1 file (a new folder), for example budget.xlsx',
        'Left where they are: 1 folder, 1 hidden file.',
        'Nothing is replaced or deleted. Saying "undo the sorting" afterwards puts them back.',
      ].join('\n'),
    );
  });

  it('gives two examples of a folder and no more, and the name that the file has now, not the one it is given', () => {
    const plan = sorting({ Documents: ['a.pdf', 'b.pdf', 'c.pdf'] });
    const [first] = plan.moves;
    if (first === undefined) throw new Error('no move');
    first.to = `${DOWNLOADS}\\Documents\\a (2).pdf`;
    const line = taskQuestionWords(plan).detail.split('\n')[0];
    expect(line).toBe('Documents: 3 files (a new folder), for example a.pdf, b.pdf');
  });

  it('names eight folders at most, and says how many more there are only when there are more', () => {
    const lines = (count: number): string[] =>
      taskQuestionWords(sorting(folders(count))).detail.split('\n');
    const ten = lines(10);
    expect(ten.filter((line) => line.startsWith('Folder '))).toHaveLength(8);
    expect(ten).toContain('and 2 more folders');
    expect(lines(9)).toContain('and 1 more folder');
    const eight = lines(8);
    expect(eight.filter((line) => line.startsWith('Folder '))).toHaveLength(8);
    expect(eight.some((line) => line.startsWith('and '))).toBe(false);
  });

  it('writes what cannot be seen in the name of a folder or of the sorted folder as its code', () => {
    const named = taskQuestionWords(
      sorting({ 'Te\u202Ext': ['a.txt'] }, { root: 'C:\\Users\\me\\Down\u200Bloads' }),
    );
    expect(named.detail).toContain('Te\\u{202E}xt: 1 file');
    expect(named.summary).toContain('of Down\\u{200B}loads ');
  });

  it('is a line of at most 290 characters, and the gate takes what it says', () => {
    const plan = sorting(folders(1), {
      strategy: `by ${'very long words '.repeat(30)}`,
      root: `C:\\${'d'.repeat(200)}`,
    });
    const question = taskQuestionWords(plan);
    expect(question.summary.length).toBeLessThanOrEqual(290);
    expect(question.summary.length).toBeGreaterThan(280);
    expect(
      GateRequestSchema.safeParse({
        kind: 'file.move',
        summary: question.summary,
        detail: question.detail,
      }).success,
    ).toBe(true);
  });

  it('names fewer folders when their files have long names, and says how many more there are: the gate takes no more than 2000 characters', () => {
    const long = (letter: string, n: number): string => `${String(n)}${letter.repeat(250)}.dat`;
    const plan = sorting(
      Object.fromEntries(
        Array.from({ length: 8 }, (_, n) => [`Folder ${String(n)}`, [long('a', n), long('b', n)]]),
      ),
    );
    const { summary, detail } = taskQuestionWords(plan);
    expect(detail.length).toBeLessThanOrEqual(2000);
    expect(GateRequestSchema.safeParse({ kind: 'file.move', summary, detail }).success).toBe(true);
    const shown = detail.split('\n').filter((line) => line.startsWith('Folder '));
    const more = /\nand (\d+) more folders\n/.exec(detail);
    expect(shown.length).toBeGreaterThan(0);
    expect(shown.length + Number(more?.[1])).toBe(8);
    // What is named is named whole.
    for (const line of shown) expect(line).toContain(`${'a'.repeat(250)}.dat, `);
  });
  it('names the first folders that fit and none after them, so that what is left out is the end of the list', () => {
    const long = (n: number): string => `${String(n)}${'a'.repeat(250)}.dat`;
    const plan = sorting({
      ...Object.fromEntries(
        Array.from({ length: 4 }, (_, n) => [`Big ${String(n)}`, [long(n), long(n + 10)]]),
      ),
      'Small 1': ['s1.txt'],
      'Small 2': ['s2.txt'],
    });
    const { detail } = taskQuestionWords(plan);
    const big = detail.split('\n').filter((line) => line.startsWith('Big '));
    expect(big.length).toBeGreaterThan(0);
    expect(big.length).toBeLessThan(4);
    expect(detail).not.toContain('Small 1:');
    expect(detail).not.toContain('Small 2:');
    expect(detail).toContain(`\nand ${String(6 - big.length)} more folders\n`);
  });
});

describe('the question that a task puts about a plan that renames files', () => {
  it('says the steps whole, and the old and the new names of the first files', () => {
    const question = taskQuestionWords(RENAME_PLAN);
    expect(question.summary).toBe('Rename 3 files in Downloads: replace "IMG" with "Holiday"');
    expect(question.detail).toBe(
      [
        'Steps: replace "IMG" with "Holiday".',
        'IMG_1.jpg -> Holiday_1.jpg',
        'IMG_2.jpg -> Holiday_2.jpg',
        'IMG_3.jpg -> Holiday_3.jpg',
        'The ends of the names (.pdf) stay as they are, and nothing is replaced or deleted. Saying "undo the renaming" afterwards puts the old names back.',
      ].join('\n'),
    );
  });

  it('says what is left where it is, after the names', () => {
    const question = taskQuestionWords({ ...RENAME_PLAN, skippedCount: { unchanged: 2 } });
    expect(question.detail).toContain(
      'Holiday_3.jpg\nLeft where they are: 2 files that the steps leave as they are.\nThe ends of the names',
    );
  });

  it('names eight files at most, and says how many more there are only when there are more', () => {
    const detail = (count: number): string[] =>
      taskQuestionWords(renaming(numbered(count), { skippedCount: { unchanged: 1 } })).detail.split(
        '\n',
      );
    const eleven = detail(11);
    expect(eleven.filter((line) => line.includes(' -> '))).toHaveLength(8);
    expect(eleven).toContain('and 3 more files');
    expect(eleven.indexOf('and 3 more files')).toBe(
      eleven.indexOf('Left where they are: 1 file that the steps leave as it is.') - 1,
    );
    expect(detail(9)).toContain('and 1 more file');
    const eight = detail(8);
    expect(eight.filter((line) => line.includes(' -> '))).toHaveLength(8);
    expect(eight.some((line) => line.startsWith('and '))).toBe(false);
  });

  it('writes what cannot be seen in a step or a name as its code, and names the files and not their places', () => {
    const plan = renaming([['in\u202Evoice.pdf', 'x.pdf']], {
      steps: [{ op: 'prefix', text: 'a\u200Bb' }],
    });
    const question = taskQuestionWords(plan);
    expect(question.summary).toBe('Rename 1 file in Downloads: put "a\\u{200B}b" at the start');
    expect(question.detail).toContain('\nin\\u{202E}voice.pdf -> x.pdf\n');
    expect(question.detail).not.toContain('Users');
  });

  it('is a line of at most 290 characters whatever the steps are, and never cuts a letter that has two units in two', () => {
    for (const pad of [0, 1, 2, 3]) {
      const steps: RenameStep[] = Array.from({ length: 8 }, () => ({
        op: 'prefix',
        text: `${'x'.repeat(pad)}${'\u{1F600}'.repeat(25)}`,
      }));
      const { summary, detail } = taskQuestionWords({ ...RENAME_PLAN, steps });
      expect(summary.length).toBeLessThanOrEqual(290);
      expect(summary.length).toBeGreaterThan(280);
      expect(summary).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
      expect(GateRequestSchema.safeParse({ kind: 'file.move', summary, detail }).success).toBe(
        true,
      );
    }
  });

  it('names fewer files when their names are long, and says how many more there are: the gate takes no more than 2000 characters', () => {
    const long = (letter: string, n: number): string => `${String(n)}${letter.repeat(250)}.jpg`;
    const plan = renaming(
      Array.from({ length: 8 }, (_, n) => [long('a', n), long('b', n)] as const),
    );
    const { summary, detail } = taskQuestionWords(plan);
    expect(detail.length).toBeLessThanOrEqual(2000);
    expect(GateRequestSchema.safeParse({ kind: 'file.move', summary, detail }).success).toBe(true);
    const shown = detail.split('\n').filter((line) => line.includes(' -> '));
    const more = /\nand (\d+) more files\n/.exec(detail);
    expect(shown.length).toBeGreaterThan(0);
    expect(shown.length + Number(more?.[1])).toBe(8);
    // The steps are said whole whatever else gives way, and what is named is named whole.
    expect(detail.startsWith('Steps: replace "IMG" with "Holiday".\n')).toBe(true);
    for (const line of shown)
      expect(line).toMatch(
        new RegExp(`^\\d${'a'.repeat(250)}\\.jpg -> \\d${'b'.repeat(250)}\\.jpg$`),
      );
  });

  it('shows a name that just fits in the room that is left for the names, and none that is one character too long', () => {
    // What the question says whatever the names are, from a plan with one short name: the names have what is left of the 1900 characters that a question gives them.
    const short = ['a.jpg', 'b.jpg'] as const;
    const fixed =
      taskQuestionWords(renaming([short])).detail.length - `${short[0]} -> ${short[1]}\n`.length;
    // Three lines of 512 characters, and a fourth that takes what is left to the last character.
    const three = [0, 1, 2].map(
      (n) => [`${String(n)}${'a'.repeat(253)}`, `${String(n)}${'b'.repeat(253)}`] as const,
    );
    const left = 1900 - fixed - 3 * 512;
    const fits = renaming([...three, ['c'.repeat(left - 5), 'd'], short]);
    const over = renaming([...three, ['c'.repeat(left - 4), 'd'], short]);
    const shown = (plan: FilePlan): number =>
      taskQuestionWords(plan)
        .detail.split('\n')
        .filter((line) => line.includes(' -> ')).length;
    expect(shown(fits)).toBe(4);
    expect(taskQuestionWords(fits).detail).toContain('\nand 1 more file\n');
    expect(shown(over)).toBe(3);
    expect(taskQuestionWords(over).detail).toContain('\nand 2 more files\n');
  });

  it('leaves less room for the names when the steps take much of it, and says the steps whole all the same', () => {
    const steps: RenameStep[] = Array.from({ length: 8 }, (_, n) => ({
      op: 'replace',
      find: String(n).repeat(60),
      with: 'w'.repeat(60),
    }));
    const long = (letter: string, n: number): string => `${String(n)}${letter.repeat(250)}.jpg`;
    const plan = renaming(
      Array.from({ length: 8 }, (_, n) => [long('a', n), long('b', n)] as const),
      { steps },
    );
    const { summary, detail } = taskQuestionWords(plan);
    expect(detail.length).toBeLessThanOrEqual(2000);
    expect(GateRequestSchema.safeParse({ kind: 'file.move', summary, detail }).success).toBe(true);
    for (const step of steps) {
      if (step.op === 'replace') {
        expect(detail).toContain(`replace "${step.find}" with "${step.with}"`);
      }
    }
  });
});
