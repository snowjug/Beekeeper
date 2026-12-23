import { describe, expect, it } from 'vitest';
import type { Card, StatusCard, TextCard } from '@shared/cards';
import type { RenameStep } from '@shared/hive/tools/fileRename';
import type { ApplyOutcome } from '@main/hive/tools/files/changes/engine';
import {
  appliedCard,
  leftWords,
  planRefusalCard,
  previewCards,
  questionWords,
  renameLines,
  stepWords,
} from '@main/hive/tools/files/changes/present';
import type { FilePlan, PlanMove } from '@main/hive/tools/files/changes/types';
import { runContext } from '../../../../commands/helpers';
import { DOWNLOADS, NOW } from '../../support/changesHarness';
import { RENAME_PLAN } from '../../support/fakeChanges';

const ctx = runContext();

const status = (card: Card | undefined): StatusCard => {
  if (card?.kind !== 'status') throw new Error('not a status card');
  return card;
};

/** A plan that renames files, from the names to the names. */
function renaming(
  pairs: readonly (readonly [string, string])[],
  over: Partial<FilePlan> = {},
): FilePlan {
  const moves: PlanMove[] = pairs.map(([from, to], index) => ({
    from: `${DOWNLOADS}\\${from}`,
    to: `${DOWNLOADS}\\${to}`,
    folder: '',
    was: { id: `v:${String(index)}`, sizeBytes: 1, modifiedAt: NOW },
  }));
  return { ...RENAME_PLAN, moves, skipped: [], skippedCount: {}, ...over };
}

describe('the steps, in words', () => {
  it.each<[RenameStep, string]>([
    [{ op: 'replace', find: 'IMG', with: 'Holiday' }, 'replace `IMG` with `Holiday`'],
    [{ op: 'replace', find: 'copy of ', with: '' }, 'take out `copy of `'],
    [{ op: 'prefix', text: '2026-' }, 'put `2026-` at the start'],
    [{ op: 'suffix', text: '_final' }, 'put `_final` at the end, before the extension'],
    [
      { op: 'number', start: 1, digits: 3, name: null, order: 'name' },
      'put a number at the end of each name (from 1, with at least 3 digits; in the order of the names)',
    ],
    [
      { op: 'number', start: 5, digits: 1, name: 'Holiday', order: 'date' },
      'name each file `Holiday` and a number (from 5, with at least 1 digit; the oldest first)',
    ],
    [{ op: 'case', to: 'lower' }, 'make the letters small'],
    [{ op: 'case', to: 'upper' }, 'make the letters capital'],
    [{ op: 'case', to: 'title' }, 'give each word a capital letter'],
    [{ op: 'spaces', to: 'underscore' }, 'replace the spaces with underscores'],
    [{ op: 'spaces', to: 'hyphen' }, 'replace the spaces with hyphens'],
    [{ op: 'spaces', to: 'none' }, 'take out the spaces'],
    [{ op: 'date', at: 'start' }, 'put the day that the file was last changed at the start'],
    [{ op: 'date', at: 'end' }, 'put the day that the file was last changed at the end'],
  ])('%j says "%s"', (step, words) => {
    expect(stepWords(step)).toBe(words);
  });

  it('shows the words of the user as code, so that they are never markup nor a link', () => {
    expect(stepWords({ op: 'replace', find: '[a](http://x)', with: '**b**' })).toBe(
      'replace `[a](http://x)` with `**b**`',
    );
    expect(stepWords({ op: 'prefix', text: 'a`b' })).toBe('put ``a`b`` at the start');
  });
});

describe('the lines that say what the names would become', () => {
  it('says the steps, then the old name and the new name of each of the first files', () => {
    const plan = renaming(
      [
        ['IMG_1.jpg', 'Holiday_1.jpg'],
        ['IMG_2.jpg', 'Holiday_2.jpg'],
      ],
      {
        steps: [
          { op: 'replace', find: 'IMG', with: 'Holiday' },
          { op: 'case', to: 'title' },
        ],
      },
    );
    expect(renameLines(plan)).toBe(
      [
        'Steps: replace `IMG` with `Holiday`; then give each word a capital letter.',
        '',
        '- `IMG_1.jpg` \u2192 `Holiday_1.jpg`',
        '- `IMG_2.jpg` \u2192 `Holiday_2.jpg`',
      ].join('\n'),
    );
  });

  it('shows twelve files and counts the rest, so that a card stays short', () => {
    const pairs = Array.from({ length: 15 }, (_, n): readonly [string, string] => [
      `a${String(n)}.txt`,
      `b${String(n)}.txt`,
    ]);
    const lines = renameLines(renaming(pairs)).split('\n');
    expect(lines).toHaveLength(2 + 12 + 1);
    expect(lines.at(-1)).toBe('- and 3 more files');
    expect(
      renameLines(renaming(pairs.slice(0, 13)))
        .split('\n')
        .at(-1),
    ).toBe('- and 1 more file');
    expect(
      renameLines(renaming(pairs.slice(0, 12)))
        .split('\n')
        .at(-1),
    ).toBe('- `a11.txt` \u2192 `b11.txt`');
  });

  it('shows a name whole, however long, and as code, so that it is never markup', () => {
    const long = `${'a'.repeat(200)}.txt`;
    const lines = renameLines(renaming([[long, `**${long}`]]));
    expect(lines).toContain(`\`${long}\``);
    expect(lines).toContain(`\`**${long}\``);
    expect(lines).not.toContain('\u2026');
  });

  it('writes what cannot be seen in a name as its code, so that the name that is shown is the name that the file has', () => {
    const lines = renameLines(renaming([['re\u200bport\u202e.pdf', 'x.pdf']]));
    expect(lines).toContain('`re\\u{200B}port\\u{202E}.pdf`');
    expect(lines).not.toContain('\u200b');
    expect(lines).not.toContain('\u202e');
  });

  it('writes a character that formats text without being ignored, a control character, and a filler that draws nothing, as its code as well', () => {
    // U+0600 formats (Cf) and is drawn by some programs; U+0085 is a control of the second block of controls (Cc); U+3164 is a letter that is drawn as nothing (it is left out of drawing by default).
    const lines = renameLines(renaming([['a\u0600b\u0085c\u3164d.txt', 'x.txt']]));
    expect(lines).toContain('`a\\u{600}b\\u{85}c\\u{3164}d.txt`');
    expect(lines).not.toContain('\u0600');
    expect(lines).not.toContain('\u0085');
    expect(lines).not.toContain('\u3164');
  });

  it('keeps a name that has a space or two as it is', () => {
    expect(renameLines(renaming([['my  file.txt', 'my_file.txt']]))).toContain(
      '`my  file.txt` \u2192 `my_file.txt`',
    );
  });
});

describe('the cards that show a renaming before anything is done', () => {
  it('say how many files, what is left, and show the steps and the names in a card of their own, with no name in the first', () => {
    const plan = renaming([['IMG_1.jpg', 'Holiday_1.jpg']], {
      skippedCount: { unchanged: 2, taken: 1, name: 1, extension: 1 },
    });
    const [summary, list] = previewCards(ctx, plan);
    expect(status(summary)).toMatchObject({
      tone: 'neutral',
      icon: 'app',
      title: 'Rename files in Downloads',
      detail:
        '1 file would get another name. Left as they are: 1 file whose new name Windows would refuse, 2 files that the steps leave as they are, 1 file whose new name is taken, 1 file whose extension would change.',
    });
    expect(JSON.stringify(summary)).not.toContain('IMG_1');
    expect((list as TextCard).markdown).toBe(renameLines(plan));
  });

  it('say that it is the first part of the files only when there is more, and that asking again goes on with the rest', () => {
    const [summary] = previewCards(ctx, renaming([['a.txt', 'b.txt']], { capped: true }));
    expect(status(summary).detail).toBe(
      '1 file would get another name. This is only the first part of the files: when this is done, ask for the same again for the rest (what is renamed by then is left as it is).',
    );
    const [whole] = previewCards(ctx, renaming([['a.txt', 'b.txt']]));
    expect(status(whole).detail).not.toContain('first part');
  });

  it('ask in words of their own, with the right number', () => {
    expect(questionWords(renaming([['a.txt', 'b.txt']]))).toEqual({
      title: 'Rename 1 file in Downloads?',
      detail:
        'The ends of the names (.pdf) stay as they are, and nothing is replaced or deleted. Say "undo" afterwards to put the old names back.',
    });
    expect(questionWords(RENAME_PLAN).title).toBe('Rename 3 files in Downloads?');
  });
});

describe('what is said of a renaming that was made', () => {
  const done = (over: Partial<Extract<ApplyOutcome, { ok: true }>> = {}): ApplyOutcome => ({
    ok: true,
    batchId: 'b',
    moved: 3,
    skipped: 0,
    failed: 0,
    stoppedBy: null,
    folders: [],
    undoable: true,
    ...over,
  });

  it('says how many files were renamed, and that the names can be put back, with a button for it', () => {
    const said = status(appliedCard(ctx, done(), 3, 'rename'));
    expect(said).toMatchObject({ tone: 'success', title: 'Renamed 3 files' });
    expect(said.detail).toBe('Say "undo" to put the old names back.');
    expect(said.actions).toEqual([{ type: 'command', label: 'Undo', text: 'undo the renaming' }]);
    expect(status(appliedCard(ctx, done({ moved: 1 }), 1, 'rename')).title).toBe('Renamed 1 file');
  });

  it('says that the renaming cannot be undone, with no button for it, when the record of it was dropped', () => {
    const said = status(appliedCard(ctx, done({ undoable: false }), 3, 'rename'));
    expect(said).toMatchObject({ tone: 'warning', title: 'Renamed 3 files' });
    expect(said.detail).toBe(
      'The private session ended while they were being renamed, so nothing was kept to put the old names back: they cannot be undone.',
    );
    expect(said.actions).toBeUndefined();
  });

  it('says what changed since the preview, and what a program held, in the words of a renaming', () => {
    const said = status(appliedCard(ctx, done({ moved: 1, skipped: 2, failed: 1 }), 4, 'rename'));
    expect(said.detail).toBe(
      'Say "undo" to put the old names back. 2 files changed since the preview and kept their names. 1 file could not be renamed (a program has it open, perhaps).',
    );
    expect(status(appliedCard(ctx, done({ moved: 2, skipped: 1 }), 3, 'rename')).detail).toContain(
      '1 file changed since the preview and kept its name.',
    );
  });

  it('says that no file was renamed when none was, with nothing to undo', () => {
    const said = status(appliedCard(ctx, done({ moved: 0, skipped: 3 }), 3, 'rename'));
    expect(said).toMatchObject({ tone: 'warning', title: 'No file was renamed' });
    expect(said.actions).toBeUndefined();
  });

  it('says how far a renaming got when it was stopped, and in the words of a renaming when nothing was done', () => {
    expect(
      status(appliedCard(ctx, done({ moved: 1, stoppedBy: 'stop' }), 3, 'rename')).detail,
    ).toContain('I was stopped after 1 of 3.');
    expect(status(appliedCard(ctx, { ok: false, reason: 'stopped' }, 3, 'rename')).detail).toBe(
      'Nothing was renamed.',
    );
    expect(status(appliedCard(ctx, { ok: false, reason: 'failed' }, 3, 'rename')).detail).toBe(
      'Some files may have been renamed: say "undo" to put back what was.',
    );
  });

  it('says it in the words of a sorting when no kind is given, as before', () => {
    expect(status(appliedCard(ctx, done({ moved: 7 }), 7)).title).toBe('Moved 7 files');
    expect(status(appliedCard(ctx, done({ moved: 0 }), 7)).title).toBe('No file was moved');
  });
});

describe('what is left as it is, in the words of a renaming', () => {
  it('says that it is the new name that Windows would refuse, and each reason of a renaming', () => {
    expect(leftWords({ name: 2 }, 'rename')).toBe('2 files whose new names Windows would refuse');
    expect(leftWords({ name: 2 })).toBe('2 files whose names Windows would refuse');
    expect(leftWords({ unchanged: 1, taken: 1, extension: 2 })).toBe(
      '1 file that the steps leave as it is, 1 file whose new name is taken, 2 files whose extensions would change',
    );
  });

  it('says why there is no plan when the request is not one that is taken', () => {
    expect(
      status(planRefusalCard(ctx, { ok: false, reason: 'bad-request' }, ['Downloads'])),
    ).toMatchObject({ tone: 'warning', icon: 'warning', title: 'I could not make sense of that' });
  });
});
