import { describe, expect, it } from 'vitest';
import type { Card, StatusCard, TextCard } from '@shared/cards';
import { RULES_GROUP_TITLE } from '@shared/hive/tools/downloadRules';
import type {
  ApplyOutcome,
  HoldReason,
  PlanOutcome,
  UndoOutcome,
} from '@main/hive/tools/files/changes/engine';
import {
  appliedCard,
  heldCard,
  leftWords,
  planLines,
  planRefusalCard,
  previewCards,
  questionWords,
  undoneCard,
} from '@main/hive/tools/files/changes/present';
import type { FilePlan, PlanMove } from '@main/hive/tools/files/changes/types';
import { codeSpan, shownText } from '@main/hive/tools/files/present';
import { runContext } from '../../../../commands/helpers';
import { DOWNLOADS, NOW } from '../../support/changesHarness';
import { SAMPLE_PLAN } from '../../support/fakeChanges';

const ctx = runContext();

const status = (card: Card | undefined): StatusCard => {
  if (card?.kind !== 'status') throw new Error('not a status card');
  return card;
};

/** A plan that sends these many files to each folder, under these names. */
function planOf(
  folders: readonly { name: string; count: number; exists?: boolean }[],
  over: Partial<FilePlan> = {},
): FilePlan {
  const moves: PlanMove[] = folders.flatMap((folder) =>
    Array.from({ length: folder.count }, (_, n) => {
      const file = `${folder.name.toLowerCase()}-${String(n + 1)}.dat`;
      return {
        from: `${DOWNLOADS}\\${file}`,
        to: `${DOWNLOADS}\\${folder.name}\\${file}`,
        folder: folder.name,
        was: { id: `v:${folder.name}${String(n)}`, sizeBytes: 1, modifiedAt: NOW },
      };
    }),
  );
  return {
    ...SAMPLE_PLAN,
    moves,
    folders: folders.map((folder) => ({
      name: folder.name,
      exists: folder.exists ?? false,
      count: folder.count,
    })),
    skipped: [],
    skippedCount: {},
    ...over,
  };
}

describe('the lines that say what a plan would do', () => {
  it('has a line for each folder, the folder with the most files first and the names of folders with as many in order, with four names at the most and the number of the others', () => {
    const plan = planOf([
      { name: 'Other', count: 1 },
      { name: 'Images', count: 6, exists: true },
      { name: 'Archives', count: 1 },
      { name: 'Documents', count: 2 },
    ]);
    expect(planLines(plan).split('\n')).toEqual([
      '- **Images** · 6 files: `images-1.dat`, `images-2.dat`, `images-3.dat`, `images-4.dat` and 2 more',
      '- **Documents** · 2 files · new folder: `documents-1.dat`, `documents-2.dat`',
      '- **Archives** · 1 file · new folder: `archives-1.dat`',
      '- **Other** · 1 file · new folder: `other-1.dat`',
    ]);
  });

  it('says nothing of "more" for four names or fewer, and for five says one more', () => {
    expect(planLines(planOf([{ name: 'Images', count: 4 }]))).not.toContain('more');
    expect(planLines(planOf([{ name: 'Images', count: 5 }]))).toMatch(/images-4\.dat` and 1 more$/);
  });

  it('shows fourteen folders and counts the rest, so that a card stays short', () => {
    const many = Array.from({ length: 16 }, (_, n) => ({
      name: `F${String(n + 1).padStart(2, '0')}`,
      count: 1,
    }));
    const lines = planLines(planOf(many)).split('\n');
    expect(lines).toHaveLength(15);
    expect(lines[0]).toMatch(/^- \*\*F01\*\*/);
    expect(lines[13]).toMatch(/^- \*\*F14\*\*/);
    expect(lines[14]).toBe('- and 2 more folders');
    expect(
      planLines(planOf(many.slice(0, 15)))
        .split('\n')
        .at(-1),
    ).toBe('- and 1 more folder');
    expect(planLines(planOf(many.slice(0, 14))).split('\n')).toHaveLength(14);
  });

  it('shows a name that is too long cut, and as code, so that it is never markup', () => {
    const long = `${'x'.repeat(100)}.pdf`;
    const plan = planOf([{ name: 'Documents', count: 0 }]);
    plan.moves.push({
      from: `${DOWNLOADS}\\${long}`,
      to: `${DOWNLOADS}\\Documents\\${long}`,
      folder: 'Documents',
      was: { id: 'v:1', sizeBytes: 1, modifiedAt: NOW },
    });
    plan.folders[0] = { name: 'Documents', exists: false, count: 1 };
    expect(planLines(plan)).toBe(
      `- **Documents** · 1 file · new folder: ${codeSpan(shownText(long, 60))}`,
    );
    expect(shownText(long, 60).length).toBeLessThan(long.length);
  });

  it.each([
    '![](x)',
    '[Invoices](Tax)',
    '`ticks`',
    '``',
    'www.example.com',
    '# heading',
    '1. item',
    '+ item',
    '_under_score_',
    '~~gone~~',
    '&lt;b&gt;x&lt;b&gt;',
    '**loud**',
    '[x](y)'.repeat(20),
    '',
  ])('shows the folder %j of a rule as text, in a code span, and not as markup', (name) => {
    const plan = planOf([{ name, count: 1 }]);
    expect(planLines(plan)).toBe(
      `- ${codeSpan(shownText(name, 60))} · 1 file · new folder: ${codeSpan(shownText(`${name.toLowerCase()}-1.dat`, 60))}`,
    );
  });

  it('keeps the folders that the engine makes bold: the kinds, the months, and a kind that is named for the sorted folder', () => {
    const lines = planLines(
      planOf([
        { name: 'Documents', count: 3 },
        { name: '2026-11', count: 2 },
        { name: 'Downloads (sorted)', count: 1 },
        { name: 'Zażółć gęślą', count: 1 },
      ]),
    ).split('\n');
    expect(lines.map((line) => line.slice(0, line.indexOf(' ·')))).toEqual([
      '- **Documents**',
      '- **2026-11**',
      '- **Downloads (sorted)**',
      '- **Zażółć gęślą**',
    ]);
  });

  it('cuts the name of a folder that is long, and shows it as text', () => {
    const name = 'x'.repeat(80);
    const shown = planLines(planOf([{ name, count: 1 }])).split(' ·')[0];
    expect(shown).toBe(`- **${shownText(name, 60)}**`);
    expect(shownText(name, 60).length).toBeLessThan(name.length);
  });
});

describe('what is left where it is, in words', () => {
  it('says each reason with its count, in the order of the reasons', () => {
    expect(
      leftWords({
        folder: 2,
        link: 1,
        hidden: 3,
        placeholder: 1,
        downloading: 1,
        recent: 4,
        linked: 2,
        name: 1,
        place: 1,
        unreadable: 1,
      }),
    ).toBe(
      '2 folders, 1 link, 3 hidden files, 1 file that is only in the cloud, 1 file that is still downloading, 4 files changed a moment ago, 2 files with more than one name, 1 file whose name Windows would refuse, 1 file whose folder is taken by something else, 1 thing that could not be read',
    );
    expect(leftWords({})).toBe('');
    expect(leftWords({ hidden: 0, folder: 1 })).toBe('1 folder');
  });
});

describe('the cards that show a plan before anything is done', () => {
  it('say what it comes to and what is left, and list what would be done', () => {
    const [summary, list] = previewCards(ctx, SAMPLE_PLAN);
    expect(status(summary)).toMatchObject({
      tone: 'neutral',
      icon: 'app',
      title: 'Sort Downloads by kind of file',
      detail: '7 files into 6 folders. Left where they are: 1 folder, 1 hidden file.',
    });
    const text = list as TextCard;
    expect(text.kind).toBe('text');
    expect(text.markdown).toBe(planLines(SAMPLE_PLAN));
    expect(JSON.stringify(summary)).not.toContain('Q3 report');
  });

  it('say that it is the first part of a folder when there is more, and only then', () => {
    const capped = status(previewCards(ctx, { ...SAMPLE_PLAN, capped: true })[0]).detail;
    expect(capped).toBe(
      '7 files into 6 folders. Left where they are: 1 folder, 1 hidden file. This is the first part of the folder: ask again for the rest.',
    );
    expect(status(previewCards(ctx, SAMPLE_PLAN)[0]).detail).not.toContain('first part');
    expect(
      status(previewCards(ctx, { ...SAMPLE_PLAN, skippedCount: {}, skipped: [] })[0]).detail,
    ).toBe('7 files into 6 folders.');
  });

  it('ask in words of their own, with the right number', () => {
    expect(questionWords(SAMPLE_PLAN)).toEqual({
      title: 'Move 7 files into 6 folders in Downloads?',
      detail: 'Nothing is replaced or deleted. Say "undo" afterwards to put them back.',
    });
    expect(questionWords(planOf([{ name: 'Images', count: 1 }])).title).toBe(
      'Move 1 file into 1 folder in Downloads?',
    );
  });
});

const applied = (
  over: Partial<Extract<ApplyOutcome, { ok: true }>> = {},
): Extract<ApplyOutcome, { ok: true }> => ({
  ok: true,
  batchId: 'b',
  moved: 7,
  skipped: 0,
  failed: 0,
  stoppedBy: null,
  folders: [],
  undoable: true,
  ...over,
});

describe('what is said of a change that was made', () => {
  it('says how many files were moved, and that they can be put back, with a button for it', () => {
    const card = status(appliedCard(ctx, applied({ moved: 3 }), 3));
    expect(card).toMatchObject({
      tone: 'success',
      icon: 'check',
      title: 'Moved 3 files',
      detail: 'Say "undo" to put them back.',
      actions: [{ type: 'command', label: 'Undo', text: 'undo the sorting' }],
    });
    expect(status(appliedCard(ctx, applied({ moved: 1 }), 1)).title).toBe('Moved 1 file');
  });

  it('says that the change cannot be undone, with no button for it, when the record of it was dropped', () => {
    const card = status(appliedCard(ctx, applied({ moved: 3, undoable: false }), 3));
    expect(card).toMatchObject({ tone: 'warning', icon: 'check', title: 'Moved 3 files' });
    expect(card.detail).toBe(
      'The private session ended while they were being moved, so nothing was kept to put them back: they cannot be undone.',
    );
    expect(card.actions).toBeUndefined();
    // Nothing was moved: there is nothing to undo, and nothing is said of it.
    expect(
      status(appliedCard(ctx, applied({ moved: 0, undoable: false }), 3)).detail,
    ).toBeUndefined();
  });

  it('says what changed since the preview, and what a program held, in numbers', () => {
    expect(status(appliedCard(ctx, applied({ moved: 5, skipped: 2 }), 7)).detail).toBe(
      'Say "undo" to put them back. 2 files changed since the preview and stayed where they were.',
    );
    expect(status(appliedCard(ctx, applied({ moved: 6, skipped: 1 }), 7)).detail).toContain(
      '1 file changed since the preview and stayed where it was.',
    );
    expect(status(appliedCard(ctx, applied({ moved: 6, failed: 1 }), 7)).detail).toBe(
      'Say "undo" to put them back. 1 file could not be moved (a program has it open, perhaps).',
    );
    expect(status(appliedCard(ctx, applied({ moved: 5, failed: 2 }), 7)).detail).toContain(
      '2 files could not be moved (a program has them open, perhaps).',
    );
    expect(status(appliedCard(ctx, applied({ moved: 7 }), 7)).detail).toBe(
      'Say "undo" to put them back.',
    );
  });

  it('says how far a change got when it was stopped, and does not call the rest changed', () => {
    expect(
      status(appliedCard(ctx, applied({ moved: 3, skipped: 4, stoppedBy: 'stop' }), 7)).detail,
    ).toBe('Say "undo" to put them back. I was stopped after 3 of 7.');
    expect(
      status(appliedCard(ctx, applied({ moved: 3, skipped: 4, stoppedBy: 'hold' }), 7)).detail,
    ).toBe('Say "undo" to put them back. Changes were turned off, so I stopped after 3 of 7.');
  });

  it('says that no file was moved when none was, with nothing to undo', () => {
    const card = status(appliedCard(ctx, applied({ moved: 0, skipped: 7 }), 7));
    expect(card).toMatchObject({ tone: 'warning', title: 'No file was moved' });
    expect(card).not.toHaveProperty('actions');
    expect(card.detail).toBe('7 files changed since the preview and stayed where they were.');
    expect(status(appliedCard(ctx, applied({ moved: 0, skipped: 0 }), 7))).not.toHaveProperty(
      'detail',
    );
  });

  it.each([
    ['missing', 'warning', 'info', 'That plan is out of date'],
    ['expired', 'warning', 'info', 'That plan is out of date'],
    ['not-yours', 'warning', 'info', 'That plan is out of date'],
    ['no-record', 'error', 'error', 'I changed nothing'],
    ['stopped', 'neutral', 'stop', 'Stopped'],
    ['protected', 'warning', 'warning', 'That folder is not as it was'],
    ['not-local', 'warning', 'warning', 'That folder is not as it was'],
    ['not-a-folder', 'warning', 'warning', 'That folder is not as it was'],
    ['moved', 'warning', 'warning', 'That folder is not as it was'],
    ['failed', 'error', 'error', 'Something went wrong'],
  ] as const)('says why nothing was done, when it is %s', (reason, tone, icon, title) => {
    const card = status(appliedCard(ctx, { ok: false, reason }, 7));
    expect(card).toMatchObject({ tone, icon, title });
  });

  it('says in the words of its own that nothing was moved when it was stopped before it began, and has a button to put back what was when it went wrong', () => {
    expect(status(appliedCard(ctx, { ok: false, reason: 'stopped' }, 7)).detail).toBe(
      'Nothing was moved.',
    );
    expect(status(appliedCard(ctx, { ok: false, reason: 'failed' }, 7)).actions).toEqual([
      { type: 'command', label: 'Undo', text: 'undo the sorting' },
    ]);
    expect(status(appliedCard(ctx, { ok: false, reason: 'missing' }, 7))).not.toHaveProperty(
      'actions',
    );
  });

  it('never shows what the disk said', () => {
    const card = appliedCard(
      ctx,
      { ok: false, reason: 'failed', message: 'EPERM: C:\\Users\\me\\secret.txt' },
      7,
    );
    expect(JSON.stringify(card)).not.toContain('secret');
  });
});

const undone = (
  over: Partial<Extract<UndoOutcome, { ok: true }>> = {},
): Extract<UndoOutcome, { ok: true }> => ({
  ok: true,
  restored: 7,
  left: 0,
  stoppedBy: null,
  ...over,
});

describe('what is said of a change that was taken back', () => {
  it('says how many files were put back, and what stayed', () => {
    expect(status(undoneCard(ctx, undone()))).toMatchObject({
      tone: 'success',
      icon: 'check',
      title: 'Put back 7 files',
    });
    expect(status(undoneCard(ctx, undone())).detail).toBeUndefined();
    expect(status(undoneCard(ctx, undone({ restored: 1 }))).title).toBe('Put back 1 file');
    expect(status(undoneCard(ctx, undone({ restored: 5, left: 2 }))).detail).toBe(
      '2 files stayed where they are: changed since, not there any more, or the old place is taken.',
    );
    expect(status(undoneCard(ctx, undone({ restored: 6, left: 1 }))).detail).toBe(
      '1 file stayed where it is: changed since, not there any more, or the old place is taken.',
    );
  });

  it('says that nothing needed to be moved when every file was where it was already', () => {
    expect(status(undoneCard(ctx, undone({ restored: 0, left: 0 })))).toMatchObject({
      tone: 'neutral',
      title: 'The files are where they were',
      detail: 'Nothing needed to be moved.',
    });
    // A stop that came before anything was done is not that: the rest is still to be put back.
    expect(status(undoneCard(ctx, undone({ restored: 0, left: 0, stoppedBy: 'stop' }))).title).toBe(
      'No file was put back',
    );
  });

  it('says that it stopped early, and that no file was put back when none was', () => {
    expect(status(undoneCard(ctx, undone({ restored: 3, stoppedBy: 'stop' }))).detail).toBe(
      'I stopped early: say "undo" again to put back the rest.',
    );
    const none = status(undoneCard(ctx, undone({ restored: 0, left: 7 })));
    expect(none).toMatchObject({ tone: 'warning', title: 'No file was put back' });
  });

  it.each([
    ['nothing', 'neutral', 'info', 'There is nothing to undo'],
    ['not-the-last', 'warning', 'info', 'That is not the last change any more'],
    ['stopped', 'neutral', 'stop', 'Stopped'],
    ['no-record', 'error', 'error', 'I changed nothing'],
    ['failed', 'error', 'error', 'Something went wrong'],
    ['protected', 'warning', 'warning', 'That folder is not as it was'],
    ['not-local', 'warning', 'warning', 'That folder is not as it was'],
    ['not-a-folder', 'warning', 'warning', 'That folder is not as it was'],
    ['moved', 'warning', 'warning', 'That folder is not as it was'],
  ] as const)('says why nothing was put back, when it is %s', (reason, tone, icon, title) => {
    expect(status(undoneCard(ctx, { ok: false, reason }))).toMatchObject({ tone, icon, title });
  });
});

describe('what is said when something holds changes back or there is no plan', () => {
  it.each([
    ['off', 'neutral', 'settings', 'Organizing files is off'],
    ['denied', 'warning', 'lock', 'Using your files is off'],
    ['read-only', 'warning', 'lock', 'Read-only mode is on'],
  ] as const)('says so when it is %s', (held: HoldReason, tone, icon, title) => {
    expect(status(heldCard(ctx, held))).toMatchObject({ tone, icon, title });
    expect(status(appliedCard(ctx, { ok: false, reason: 'held', held }, 7)).title).toBe(title);
    expect(status(undoneCard(ctx, { ok: false, reason: 'held', held })).title).toBe(title);
  });

  it.each([
    [{ ok: false, reason: 'no-such-folder' }, 'neutral', 'search', "I don't sort that folder"],
    [{ ok: false, reason: 'no-rules' }, 'neutral', 'settings', 'You have no rules yet'],
    [{ ok: false, reason: 'rules-elsewhere' }, 'neutral', 'info', 'Your rules are for Downloads'],
    [{ ok: false, reason: 'protected' }, 'warning', 'lock', 'That folder is protected'],
    [{ ok: false, reason: 'not-local' }, 'warning', 'warning', 'That folder is not on this PC'],
    [{ ok: false, reason: 'stopped' }, 'neutral', 'stop', 'Stopped'],
    [{ ok: false, reason: 'session-ended' }, 'neutral', 'lock', 'The private session ended'],
    [{ ok: false, reason: 'unreadable' }, 'warning', 'warning', 'I could not read that folder'],
    [{ ok: false, reason: 'held', held: 'read-only' }, 'warning', 'lock', 'Read-only mode is on'],
  ] as const)('says why there is no plan: %j', (refused, tone, icon, title) => {
    const outcome: Extract<PlanOutcome, { ok: false }> = refused;
    expect(status(planRefusalCard(ctx, outcome, ['Documents', 'Downloads']))).toMatchObject({
      tone,
      icon,
      title,
    });
  });

  it('says that what was asked for in a private session that ended was not kept, and that nothing was changed', () => {
    const said = status(
      planRefusalCard(ctx, { ok: false, reason: 'session-ended' }, ['Downloads']),
    );
    expect(said.detail).toBe(
      'What you asked for in it was not kept, and nothing was changed. Ask again if you still want it.',
    );
    expect(JSON.stringify(said)).not.toMatch(/\.(?:pdf|docx|png)/);
  });

  it('says what to do about the rules, when there are none and when they are asked for another folder', () => {
    const none = status(planRefusalCard(ctx, { ok: false, reason: 'no-rules' }, ['Downloads']));
    expect(none.detail).toBe(
      'They sort your Downloads folder. Add them in Settings > Tools > Rules for Downloads: a folder, and the kinds of file or the words in a name that go to it.',
    );
    // The name of the group on the page of the settings, and nothing else, is what the words send the user to.
    expect(none.detail).toContain(`Settings > Tools > ${RULES_GROUP_TITLE}:`);
    expect(
      status(planRefusalCard(ctx, { ok: false, reason: 'rules-elsewhere' }, ['Downloads'])).detail,
    ).toBe(
      'The rules that you wrote sort your Downloads folder. Say "organize my downloads by my rules".',
    );
  });

  it('names the folders that it does sort, when it is asked for one that it does not', () => {
    const refused = { ok: false, reason: 'no-such-folder' } as const;
    expect(status(planRefusalCard(ctx, refused, ['Documents', 'Downloads'])).detail).toBe(
      'I sort Documents, Downloads.',
    );
    expect(status(planRefusalCard(ctx, refused, [])).detail).toBe(
      'I sort the folders of your documents.',
    );
  });
});
