import { describe, expect, it } from 'vitest';
import { GateRequestSchema } from '@shared/guardian/policy';
import { onOneLine } from '@shared/guardian/text';
import { SettingsSchema } from '@shared/settings';
import type { RenameStep } from '@shared/hive/tools/fileRename';
import { AuditLog } from '@main/guardian/audit';
import { Guardian } from '@main/guardian/gate';
import { EmergencyStop } from '@main/guardian/stop';
import { taskQuestionWords } from '@main/hive/tools/files/changes/present';
import type { FilePlan } from '@main/hive/tools/files/changes/types';
import { FakeApprovals } from '../../../../guardian/fakeApprovals';
import { MemoryAuditStorage } from '../../../../guardian/support';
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

/** The question about a plan, which has to be one. */
function asked(plan: FilePlan): { summary: string; detail: string } {
  const question = taskQuestionWords(plan);
  if (question === null) throw new Error('no question');
  return question;
}

/** The characters that the detail takes in Guardian's question, which writes it on one line. */
const taken = (detail: string): number => Array.from(onOneLine(detail)).length;

const SORT_HINT = 'Nothing is replaced or deleted; "undo the sorting" puts them back.';
const RENAME_HINT = 'Nothing is replaced or deleted; "undo the renaming" puts the old names back.';

/** A plan whose steps and closing words take exactly `length` characters of the question, by putting words at the start of the names. */
function ofLength(length: number): FilePlan {
  for (let count = 1; count <= 8; count += 1) {
    for (let total = count; total <= 60 * count; total += 1) {
      let left = total;
      const steps: RenameStep[] = Array.from({ length: count }, (_, n) => {
        const size = Math.min(60, left - (count - 1 - n));
        left -= size;
        return { op: 'prefix', text: 'a'.repeat(size) };
      });
      const plan = { ...RENAME_PLAN, moves: [], steps };
      const question = taskQuestionWords(plan);
      if (question !== null && taken(question.detail) === length) return plan;
    }
  }
  throw new Error(`no steps take ${String(length)} characters`);
}

/** A question of Guardian for a task that has read orders, which leaves the tool the least room, answered yes. */
async function guarded(question: { summary: string; detail: string }) {
  const approvals = new FakeApprovals();
  approvals.autoAnswer = 'approved';
  const guardian = new Guardian({
    settings: () => SettingsSchema.parse({}).guardian,
    audit: new AuditLog({ storage: new MemoryAuditStorage(), now: () => NOW }),
    stop: new EmergencyStop(),
    approvals,
    privateMode: () => false,
    protectedPaths: () => [],
    newNonce: () => 'abcdef123456',
  });
  const task = guardian.beginTask({ taskId: 't', actor: 'queen' });
  task.taint('Something that was read asked for a change.');
  const outcome = await task.authorize({
    kind: 'file.move',
    ...question,
    detailIsWhole: true,
    target: { path: DOWNLOADS },
  });
  task.end();
  return { outcome, shown: approvals.asked[0]?.prompt.detail ?? '' };
}

describe('the question that a task puts about a plan that sorts files', () => {
  it('names the folders, the biggest first, two files of each, what is new, and what is left', () => {
    const question = asked(SAMPLE_PLAN);
    expect(question.summary).toBe('Move 7 files into 6 folders of Downloads by kind of file');
    expect(question.detail).toBe(
      [
        'Images: 2 files ("holiday.jpg", "cat.png"); Archives (new folder): 1 file ("backup.zip"); Documents (new folder): 1 file ("Q3 report.docx"); Installers (new folder): 1 file ("setup.exe"); Other (new folder): 1 file ("mystery.xyz"); Spreadsheets (new folder): 1 file ("budget.xlsx").',
        'Left where they are: 1 folder, 1 hidden file.',
        SORT_HINT,
      ].join('\n'),
    );
  });

  it('gives two examples of a folder and no more, and the name that the file has now, not the one it is given', () => {
    const plan = sorting({ Documents: ['a.pdf', 'b.pdf', 'c.pdf'] });
    const [first] = plan.moves;
    if (first === undefined) throw new Error('no move');
    first.to = `${DOWNLOADS}\\Documents\\a (2).pdf`;
    const line = asked(plan).detail.split('\n')[0];
    expect(line).toBe('Documents (new folder): 3 files ("a.pdf", "b.pdf").');
  });

  it('names eight folders at most, and says how many more there are only when there are more', () => {
    const line = (count: number): string =>
      asked(sorting(folders(count))).detail.split('\n')[0] ?? '';
    const ten = line(10);
    expect(ten.match(/Folder /g)).toHaveLength(8);
    expect(ten.endsWith('; and 2 more folders.')).toBe(true);
    expect(line(9).endsWith('; and 1 more folder.')).toBe(true);
    const eight = line(8);
    expect(eight.match(/Folder /g)).toHaveLength(8);
    expect(eight).not.toContain(' more folder');
  });

  it('names every folder before it gives examples, and gives them to the biggest folders first', () => {
    const long = (n: number): string => `${String(n)}${'n'.repeat(60)}.dat`;
    const plan = sorting({
      'Big 1': [long(1), long(2), long(3)],
      'Big 2': [long(4), long(5)],
      'Small 1': ['s1.txt'],
      'Small 2': ['s2.txt'],
    });
    const { detail } = asked(plan);
    const line = detail.split('\n')[0] ?? '';
    for (const folder of ['Big 1', 'Big 2', 'Small 1', 'Small 2']) expect(line).toContain(folder);
    expect(line).toContain(`Big 1 (new folder): 3 files ("${long(1)}", "${long(2)}")`);
    // The second has names that no longer fit, and the small ones after it still do.
    expect(line).toContain('Big 2 (new folder): 2 files; ');
    expect(line).toContain('Small 1 (new folder): 1 file ("s1.txt")');
    expect(taken(detail)).toBeLessThanOrEqual(440);
  });

  it('names fewer folders when their names are long, and says how many more there are', () => {
    const plan = sorting(
      Object.fromEntries(
        Array.from({ length: 8 }, (_, n) => [`${String(n)}${'f'.repeat(59)}`, ['a.txt']]),
      ),
    );
    const { detail } = asked(plan);
    const line = detail.split('\n')[0] ?? '';
    const named = line.match(/f{59}/g)?.length ?? 0;
    const more = /; and (\d+) more folders\.$/.exec(line);
    expect(named).toBeGreaterThan(0);
    expect(named + Number(more?.[1])).toBe(8);
    expect(taken(detail)).toBeLessThanOrEqual(440);
    expect(detail.endsWith(SORT_HINT)).toBe(true);
  });

  it('writes what cannot be seen in the name of a folder or of the sorted folder as its code', () => {
    const named = asked(
      sorting({ 'Te\u202Ext': ['a.txt'] }, { root: 'C:\\Users\\me\\Down\u200Bloads' }),
    );
    expect(named.detail).toContain('Te\\u{202E}xt (new folder): 1 file');
    expect(named.summary).toContain('of Down\\u{200B}loads ');
  });

  it('is a line of at most 290 characters, never cuts a letter that has two units in two, and the gate takes what it says', () => {
    for (const pad of [0, 1]) {
      const plan = sorting(folders(1), {
        strategy: `by ${'x'.repeat(pad)}${'\u{1F600}'.repeat(300)}`,
      });
      const { summary, detail } = asked(plan);
      expect(summary.length).toBeLessThanOrEqual(290);
      expect(summary.length).toBeGreaterThan(280);
      expect(summary).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
      expect(GateRequestSchema.safeParse({ kind: 'file.move', summary, detail }).success).toBe(
        true,
      );
    }
  });
});

describe('the question that a task puts about a plan that renames files', () => {
  it('says the steps whole, and the old and the new names of the first files', () => {
    const question = asked(RENAME_PLAN);
    expect(question.summary).toBe('Rename 3 files in Downloads: replace "IMG" with "Holiday"');
    expect(question.detail).toBe(
      [
        'Steps: replace "IMG" with "Holiday".',
        'For example: "IMG_1.jpg" -> "Holiday_1.jpg"; "IMG_2.jpg" -> "Holiday_2.jpg"; "IMG_3.jpg" -> "Holiday_3.jpg".',
        RENAME_HINT,
      ].join('\n'),
    );
  });

  it('says what is left where it is, after the names', () => {
    const question = asked({ ...RENAME_PLAN, skippedCount: { unchanged: 2 } });
    expect(question.detail).toContain(
      '"Holiday_3.jpg".\nLeft where they are: 2 files that the steps leave as they are.\nNothing is',
    );
  });

  it('names eight files at most, and says how many more there are only when there are more', () => {
    const line = (count: number): string =>
      asked(renaming(numbered(count))).detail.split('\n')[1] ?? '';
    const eleven = line(11);
    expect(eleven.match(/ -> /g)?.length).toBeLessThanOrEqual(8);
    const shown = eleven.match(/ -> /g)?.length ?? 0;
    expect(eleven.endsWith(` (and ${String(11 - shown)} more files).`)).toBe(true);
    const two = line(2);
    expect(two.match(/ -> /g)).toHaveLength(2);
    expect(two).not.toContain('more file');
  });

  it('puts the steps in the line of the title only when all of them fit in it', () => {
    const long: RenameStep = { op: 'prefix', text: 'x'.repeat(60) };
    const short = asked({ ...RENAME_PLAN, steps: [long] });
    expect(short.summary).toBe(`Rename 3 files in Downloads: put "${'x'.repeat(60)}" at the start`);
    const two = asked({ ...RENAME_PLAN, steps: [long, long] });
    expect(two.summary).toBe('Rename 3 files in Downloads');
    expect(two.detail).toContain(`Steps: put "${long.text}" at the start; then put "${long.text}"`);
  });

  it('asks no question when the steps are too long to be said whole', () => {
    const steps: RenameStep[] = Array.from({ length: 8 }, (_, n) => ({
      op: 'replace',
      find: String(n).repeat(60),
      with: 'w'.repeat(60),
    }));
    expect(taskQuestionWords({ ...RENAME_PLAN, steps })).toBeNull();
  });

  it('takes steps that just fit in the room that Guardian leaves, and none that are one character longer', () => {
    expect(taken(asked(ofLength(440)).detail)).toBe(440);
    const steps = ofLength(440).steps ?? [];
    const short = steps.findIndex((step) => step.op === 'prefix' && step.text.length < 60);
    const longer = steps.map((step, at) =>
      at === short && step.op === 'prefix' ? { ...step, text: `${step.text}b` } : step,
    );
    expect(short).toBeGreaterThanOrEqual(0);
    expect(taskQuestionWords({ ...RENAME_PLAN, moves: [], steps: longer })).toBeNull();
  });

  it('gives fewer examples when the names are long, and none that does not fit', () => {
    const long = (letter: string, n: number): string => `${String(n)}${letter.repeat(80)}.jpg`;
    const plan = renaming(
      Array.from({ length: 8 }, (_, n) => [long('a', n), long('b', n)] as const),
    );
    const { detail } = asked(plan);
    const shown = detail.match(/ -> /g)?.length ?? 0;
    expect(shown).toBe(1);
    expect(detail).toContain(`"${long('a', 0)}" -> "${long('b', 0)}" (and 7 more files).`);
    const none = asked(
      renaming([[`${'a'.repeat(200)}.jpg`, `${'b'.repeat(200)}.jpg`]] as const),
    ).detail;
    expect(none).toBe(['Steps: replace "IMG" with "Holiday".', RENAME_HINT].join('\n'));
  });

  it('writes what cannot be seen, quotation marks, other blanks and runs of spaces so that they show, and names files without their places', () => {
    const plan = renaming([['in\u202Evoice  1.pdf', 'x.pdf']], {
      steps: [
        { op: 'prefix', text: 'a\u200Bb' },
        { op: 'replace', find: '" then take out "', with: 'a\u00A0b' },
      ],
    });
    const question = asked(plan);
    expect(question.summary).toBe(
      'Rename 1 file in Downloads: put "a\\u{200B}b" at the start; then replace "\\u{22} then take out \\u{22}" with "a\\u{A0}b"',
    );
    expect(question.detail).toContain('"in\\u{202E}voice\u2423\u24231.pdf" -> "x.pdf"');
    expect(question.detail).not.toContain('Users');
  });
});

describe('the question as Guardian shows it, to a task that has read orders', () => {
  it('shows all of it, at the longest that it can be, and the step is asked about', async () => {
    for (const plan of [ofLength(440), SAMPLE_PLAN, RENAME_PLAN]) {
      const question = asked(plan);
      const { outcome, shown } = await guarded(question);
      expect(outcome.status).toBe('allowed');
      expect(shown).toContain('Something Beekeeper read on screen or on the web');
      expect(shown.endsWith(onOneLine(question.detail))).toBe(true);
    }
  });
});
