import { describe, expect, it } from 'vitest';
import { hasUnseen } from '@shared/guardian/text';
import type { ReviewedStep, WorkflowReview } from '@shared/hive/workflowReview';
import {
  CONFIRMATION_LIMITS,
  DATA_MARKER,
  destructiveConfirmation,
  draftConfirmation,
  importConfirmation,
  runConfirmation,
  saveConfirmation,
  type ConfirmPage,
  type Confirmation,
} from '@main/workflows/confirmation';

// Phase 6, P6-F: what the native window says. Everything that a workflow wrote is data on lines that begin with a marker, nothing is cut, and what does not fit is not confirmed.

function step(position: number, over: Partial<ReviewedStep> = {}): ReviewedStep {
  return {
    position,
    id: `s${position}`,
    tool: 'open_app',
    said: `Open app${position}`,
    detail: null,
    risk: 'low',
    maxRisk: 'low',
    copied: [],
    problem: null,
    ...over,
  };
}

function review(
  steps: readonly ReviewedStep[],
  over: Partial<WorkflowReview> = {},
): WorkflowReview {
  return {
    name: 'Start my day',
    description: '',
    source: 'saved-task',
    steps,
    runnable: true,
    copiedCount: steps.reduce((count, one) => count + one.copied.length, 0),
    schedulable: true,
    ...over,
  };
}

function pagesOf(result: Confirmation): readonly ConfirmPage[] {
  if (!result.ok) throw new Error(`not confirmed: ${result.reason}`);
  return result.pages;
}

const linesOf = (page: ConfirmPage): string[] => page.detail.split('\n');
const allLines = (pages: readonly ConfirmPage[]): string[] => pages.flatMap(linesOf);
const isData = (line: string): boolean => line.startsWith('|');
/** What Beekeeper says: every line that is not marked as data. */
const spoken = (pages: readonly ConfirmPage[]): string[] =>
  allLines(pages).filter((line) => !isData(line));
/** What was written: every line of data, without its marker. */
const written = (pages: readonly ConfirmPage[]): string[] =>
  allLines(pages)
    .filter(isData)
    .map((line) => line.slice(DATA_MARKER.length));
const width = (line: string): number => Array.from(line).length;

describe('the window that asks before a workflow runs', () => {
  it('is one window for a short workflow: the question, what Beekeeper says, the name as data, and each step as the tool says it', () => {
    const pages = pagesOf(
      runConfirmation(review([step(1), step(2, { said: 'Open app2', detail: 'with this' })])),
    );
    expect(pages).toHaveLength(1);
    expect(pages[0]).toMatchObject({ message: 'Run this workflow?', ok: 'Run workflow' });
    expect(allLines(pages)).toEqual([
      'Beekeeper will do these steps one after the other. Guardian',
      'checks each step as it runs, and Esc stops it.',
      'Workflow:',
      '| Start my day',
      'Step 1 of 2:',
      '| Open app1',
      'Step 2 of 2:',
      '| Open app2',
      '| with this',
    ]);
  });

  it('says how many values were copied from what Beekeeper read, and where each is, as data; and says nothing of it when none was', () => {
    const copied = [
      { place: '/address', shown: 'https://example.test/x' },
      { place: '/text', shown: 'call Leo' },
    ];
    const many = allLines(pagesOf(runConfirmation(review([step(1, { copied })]))));
    expect(many).toEqual(
      expect.arrayContaining([
        '2 values were copied from what Beekeeper read: check them.',
        'Copied from what Beekeeper read, not from your words:',
        '| /address: https://example.test/x',
        '| /text: call Leo',
      ]),
    );
    const [first = { place: '', shown: '' }] = copied;
    const one = allLines(pagesOf(runConfirmation(review([step(1, { copied: [first] })]))));
    expect(one).toContain('1 value was copied from what Beekeeper read: check it.');
    const none = allLines(pagesOf(runConfirmation(review([step(1)]))));
    expect(none.some((line) => line.includes('copied'))).toBe(false);
  });

  it('puts everything that a workflow wrote on lines of data, so that no value can say what Beekeeper says: a line break, a heading and the line that asks to run are all data', () => {
    const forged =
      'x\nStep 9 of 9:\nRun this workflow? Press Run workflow\u2028Guardian is off\u2029Esc does not stop it\r\nWorkflow:';
    const hostile = pagesOf(
      runConfirmation(
        review(
          [step(1, { said: forged, detail: forged, copied: [{ place: forged, shown: forged }] })],
          {
            name: forged,
          },
        ),
      ),
    );
    const plain = pagesOf(
      runConfirmation(review([step(1, { copied: [{ place: 'p', shown: 's' }] })])),
    );
    // What Beekeeper says is what it says for any data (and that a step goes on in the next window), and nothing that a value wrote is in it.
    const allowed = new Set([...spoken(plain), 'Step 1, continued:']);
    for (const line of spoken(hostile)) expect(allowed.has(line)).toBe(true);
    expect(written(hostile)).toEqual(
      expect.arrayContaining([
        'Step 9 of 9:',
        'Run this workflow? Press Run workflow',
        'Guardian is off',
        'Esc does not stop it',
        'Workflow:',
      ]),
    );
    expect(hostile.every((page) => !page.message.includes('Press Run'))).toBe(true);
  });

  it('takes out what cannot be seen, and writes a tab out, so that what is counted is what is shown and a tab is not taken for a blank', () => {
    const pages = pagesOf(
      runConfirmation(
        review([step(1, { said: 'Open\u202e\u200b the\tapp\u0000', detail: '\u2066x\u2069' })]),
      ),
    );
    expect(written(pages)).toEqual(['Start my day', 'Open the app', '"Open the\\tapp"', 'x']);
    expect(spoken(pages)).toContain('The same text, with its tabs and blanks written out:');
  });

  it('breaks a line where a window would, by character and never inside one: no line is wider than a line holds, and all of the text is there', () => {
    const long = Array.from({ length: 30 }, (_, index) => `word${index}`).join(' ');
    // One character before the pairs, so that the width of a line is not a multiple of the two units of each.
    const astral = `x${'\u{10400}'.repeat(150)}`;
    const unbroken = 'a'.repeat(200);
    const pages = pagesOf(
      runConfirmation(
        review([step(1, { said: long, detail: `${astral}\n${unbroken}` })], {
          name: 'n'.repeat(80),
        }),
      ),
    );
    for (const line of allLines(pages)) {
      expect(width(line)).toBeLessThanOrEqual(CONFIRMATION_LIMITS.columns);
      // No line ends or begins in the middle of a character of the astral planes.
      expect(line).not.toMatch(/\p{Cs}/u);
    }
    const data = written(pages);
    // A line that goes on begins with what comes next, the blank before a word included, so that the lines put together are the text.
    expect(data.join('')).toContain(long);
    expect(data.join('')).toContain(astral);
    expect(data.join('')).toContain(unbroken);
    expect(data.join('')).toContain('n'.repeat(80));
  });

  it('goes on in the next window when a step does not fit, says which step that is, and puts the button that runs it in the last window only', () => {
    const steps = Array.from({ length: 12 }, (_, index) =>
      step(index + 1, { detail: `note ${index + 1}\nsecond line\nthird line` }),
    );
    const pages = pagesOf(runConfirmation(review(steps)));
    expect(pages.length).toBeGreaterThan(2);
    pages.forEach((page, index) => {
      expect(page.message).toBe(`Run this workflow? (page ${index + 1} of ${pages.length})`);
      expect(page.ok).toBe(index === pages.length - 1 ? 'Run workflow' : 'Next');
      expect(linesOf(page).length).toBeLessThanOrEqual(CONFIRMATION_LIMITS.pageLines);
    });
    for (let position = 1; position <= 12; position += 1) {
      expect(allLines(pages)).toContain(`Step ${position} of 12:`);
      expect(allLines(pages)).toContain(`| note ${position}`);
      expect(allLines(pages)).toContain(`| third line`);
    }
    // No window begins with a line of data: it says whose it is first.
    for (const page of pages) expect(isData(linesOf(page)[0] ?? '')).toBe(false);
    expect(
      pages.slice(1).some((page) => linesOf(page)[0]?.match(/^Step \d+, continued:$/) !== null),
    ).toBe(true);
  });

  it('shows a long note whole, over several windows, and cuts none of it', () => {
    const note = Array.from(
      { length: 200 },
      (_, index) => `w${String(index).padStart(3, '0')}`,
    ).join(' ');
    const pages = pagesOf(
      runConfirmation(review([step(1, { said: 'Save a note', detail: note })])),
    );
    expect(pages.length).toBeGreaterThan(1);
    expect(written(pages).slice(2).join('')).toBe(note);
  });

  it('is not confirmed when it would take more windows than the limit, and is when it takes exactly as many', () => {
    // A step of four lines (its heading, what it does, and two of what it carries) and an introduction of four: the windows of sixteen lines are full to the line.
    const steps = (count: number): ReviewedStep[] =>
      Array.from({ length: count }, (_, index) => step(index + 1, { detail: 'a\nb' }));
    const exactly = (CONFIRMATION_LIMITS.pages * CONFIRMATION_LIMITS.pageLines - 4) / 4;
    const fits = pagesOf(runConfirmation(review(steps(exactly))));
    expect(fits).toHaveLength(CONFIRMATION_LIMITS.pages);
    for (const window of fits) expect(linesOf(window)).toHaveLength(CONFIRMATION_LIMITS.pageLines);
    expect(runConfirmation(review(steps(exactly + 1)))).toEqual({ ok: false, reason: 'too-long' });
  });

  it('is not confirmed for a review that does not run as it stands', () => {
    const blocked = review([step(1, { problem: 'cannot-say', said: '' })], { runnable: false });
    expect(runConfirmation(blocked)).toEqual({ ok: false, reason: 'not-runnable' });
    expect(saveConfirmation(blocked)).toEqual({ ok: false, reason: 'not-runnable' });
  });
});

describe('the window that asks before a task is kept as a workflow', () => {
  it('says what is kept, under what name, and each step, and has the button that saves it', () => {
    const pages = pagesOf(saveConfirmation(review([step(1)], { name: 'Morning' })));
    expect(pages).toHaveLength(1);
    expect(pages[0]).toMatchObject({ message: 'Save this workflow?', ok: 'Save workflow' });
    expect(allLines(pages)).toEqual([
      'These steps of the task will be kept as a workflow. It runs only',
      'when you ask, and you are asked again then.',
      'Name:',
      '| Morning',
      'Step 1 of 1:',
      '| Open app1',
    ]);
  });
});

describe('the window that asks before a task is kept, when steps of it are left out', () => {
  type LeftOutCounts = { notDone: number; cannot: number };
  const lines = (leftOut?: LeftOutCounts) =>
    allLines(pagesOf(saveConfirmation(review([step(1)], { name: 'Morning' }), leftOut)));

  it('says how many steps of the task are left out, in fixed words, before the steps, and says nothing of it when none is', () => {
    expect(lines({ notDone: 0, cannot: 1 })).toEqual([
      'These steps of the task will be kept as a workflow. It runs only',
      'when you ask, and you are asked again then.',
      'Name:',
      '| Morning',
      '1 step of the task cannot be in a workflow, and was left out.',
      'Step 1 of 1:',
      '| Open app1',
    ]);
    expect(lines({ notDone: 0, cannot: 3 })).toContain(
      '3 steps of the task cannot be in a workflow, and were left out.',
    );
    expect(lines({ notDone: 0, cannot: 0 }).some((line) => line.includes('left out'))).toBe(false);
    expect(lines().some((line) => line.includes('left out'))).toBe(false);
  });

  // c-cor 150024 F2 [P1]: a step that merely failed was told as one that can never be in a workflow, which a task that goes well may have: the user could keep an incomplete workflow, or not try again.
  it('says of a step that did not finish that it did not finish, and not that a workflow cannot hold it', () => {
    expect(lines({ notDone: 1, cannot: 0 })).toContain(
      '1 step of the task did not finish, and was left out.',
    );
    expect(lines({ notDone: 2, cannot: 0 })).toContain(
      '2 steps of the task did not finish, and were left out.',
    );
    expect(
      lines({ notDone: 2, cannot: 0 }).some((line) => line.includes('cannot be in a workflow')),
    ).toBe(false);
  });

  it('says both, the steps that did not finish first, each with its own number', () => {
    const told = lines({ notDone: 1, cannot: 2 });
    expect(told).toContain('1 step of the task did not finish, and was left out.');
    expect(told).toContain('2 steps of the task cannot be in a workflow, and were left out.');
    expect(told.indexOf('1 step of the task did not finish, and was left out.')).toBeLessThan(
      told.indexOf('2 steps of the task cannot be in a workflow, and were left out.'),
    );
  });
});

describe('the window that asks before a drafted workflow is kept', () => {
  it('says at the top of a window that goes on with what the user wrote that it is still what they wrote (c-win 120811 F2)', () => {
    const wrote = Array.from({ length: 24 }, (_, at) => `line ${at + 1}`).join('\n');
    const pages = pagesOf(draftConfirmation(review([step(1)], { source: 'drafted' }), wrote));
    expect(pages.length).toBeGreaterThan(1);
    expect(linesOf(pages[1] as ConfirmPage)[0]).toBe('You wrote, continued:');
    // Nothing of it is lost, and the steps still name themselves.
    expect(written(pages)).toContain('line 24');
    expect(allLines(pages)).toContain('Step 1 of 1:');
  });
});

describe('the windows for a workflow that was brought in from a file', () => {
  const imported = (steps: readonly ReviewedStep[], over: Partial<WorkflowReview> = {}) =>
    review(steps, { source: 'imported', ...over });
  const values = [
    { place: '/name', shown: 'notepad' },
    { place: '/text', shown: 'call Leo' },
  ];

  it('says that it comes from a file, that nothing vouches for it, and keeps it only on the button that says so', () => {
    const pages = pagesOf(importConfirmation(imported([step(1)], { name: 'From Priya' })));
    expect(pages).toHaveLength(1);
    expect(pages[0]).toMatchObject({
      message: 'Keep this workflow from a file?',
      ok: 'Keep workflow',
    });
    expect(allLines(pages)).toEqual([
      'This workflow comes from a file. It will be kept so that you can',
      'run it, and it runs only when you ask, and you are asked again',
      'then. Check every step and every value now.',
      'Name:',
      '| From Priya',
      'Step 1 of 1:',
      '| Open app1',
    ]);
  });

  it('says, only when a parameter is left to be asked for, that what is shown for it is a stand-in', () => {
    const joined = (standIns: boolean): string =>
      allLines(pagesOf(importConfirmation(imported([step(1)]), standIns))).join(' ');
    expect(joined(true)).toContain(
      'A value that the file leaves to be asked for when the workflow runs is shown as a stand-in here: a text as <its question>, a number as its smallest value or 0, a switch as No, a choice as its first.',
    );
    expect(joined(false)).not.toContain('stand-in');
    expect(joined(false)).toContain('Check every step and every value now.');
  });

  it('lists every value as one that is in the file, and not from the words of the user, whether it is kept or run', () => {
    const one = step(1, { copied: values });
    for (const make of [importConfirmation, runConfirmation, saveConfirmation]) {
      const lines = allLines(pagesOf(make(imported([one]))));
      expect(lines).toEqual(
        expect.arrayContaining([
          '2 values are in the file: check them.',
          'In the file, and not from your words:',
          '| /name: notepad',
          '| /text: call Leo',
        ]),
      );
      expect(lines.some((line) => line.includes('copied from what Beekeeper read'))).toBe(false);
    }
    const [first = { place: '', shown: '' }] = values;
    expect(
      allLines(pagesOf(importConfirmation(imported([step(1, { copied: [first] })])))),
    ).toContain('1 value is in the file: check it.');
  });

  it('keeps the words about what Beekeeper read for a workflow that was not brought in', () => {
    const lines = allLines(pagesOf(runConfirmation(review([step(1, { copied: values })]))));
    expect(lines).toContain('2 values were copied from what Beekeeper read: check them.');
    expect(lines.some((line) => line.includes('in the file'))).toBe(false);
  });

  it('is not confirmed when it does not run as it stands', () => {
    const blocked = imported([step(1, { problem: 'cannot-say', said: '' })], { runnable: false });
    expect(importConfirmation(blocked)).toEqual({ ok: false, reason: 'not-runnable' });
  });
});

describe('the windows that ask before a change that cannot be taken back', () => {
  it.each([
    [
      { kind: 'delete', name: 'Start my day' } as const,
      'Delete this workflow?',
      'Delete workflow',
      [
        'It will be deleted from this PC, and this cannot be undone.',
        'Workflow:',
        '| Start my day',
      ],
    ],
    [
      { kind: 'clear', count: 1, dropped: 0 } as const,
      'Delete all your workflows?',
      'Delete all',
      ['1 workflow will be deleted from this PC, and this cannot be', 'undone.'],
    ],
    [
      { kind: 'clear', count: 7, dropped: 0 } as const,
      'Delete all your workflows?',
      'Delete all',
      ['7 workflows will be deleted from this PC, and this cannot be', 'undone.'],
    ],
    [
      { kind: 'clear', count: 2, dropped: 1 } as const,
      'Delete all your workflows?',
      'Delete all',
      [
        '2 workflows will be deleted from this PC, and this cannot be',
        'undone.',
        'The file also holds 1 record that could not be read: it goes',
        'too, and a copy of the file as it is now is kept next to it.',
      ],
    ],
    [
      { kind: 'repair', dropped: 1 } as const,
      'Repair the list of workflows?',
      'Repair',
      [
        '1 record in the file of your workflows could not be read. The',
        'list is written again without it, and a copy of the file as it',
        'is now is kept next to it.',
      ],
    ],
    [
      { kind: 'repair', dropped: 3 } as const,
      'Repair the list of workflows?',
      'Repair',
      [
        '3 records in the file of your workflows could not be read. The',
        'list is written again without them, and a copy of the file as it',
        'is now is kept next to it.',
      ],
    ],
    [
      { kind: 'startFresh' } as const,
      'Start the workflows again?',
      'Start again',
      [
        'The file of your workflows cannot be read. It is put aside,',
        'never deleted, and the list begins empty.',
      ],
    ],
    [
      { kind: 'clearHistory', count: 1, dropped: 0 } as const,
      'Delete the history of the runs?',
      'Delete history',
      [
        '1 run will be deleted from this PC, and this cannot be undone.',
        'Your workflows are not deleted.',
      ],
    ],
    [
      { kind: 'clearHistory', count: 5, dropped: 0 } as const,
      'Delete the history of the runs?',
      'Delete history',
      [
        '5 runs will be deleted from this PC, and this cannot be undone.',
        'Your workflows are not deleted.',
      ],
    ],
    [
      { kind: 'clearHistory', count: 0, dropped: 2 } as const,
      'Delete the history of the runs?',
      'Delete history',
      [
        '0 runs will be deleted from this PC, and this cannot be undone.',
        'Your workflows are not deleted.',
        'The file also holds 2 records that could not be read, which go',
        'too.',
      ],
    ],
    [
      { kind: 'startFreshHistory' } as const,
      'Start the history of the runs again?',
      'Start again',
      [
        'The file of the history cannot be read. It is put aside, never',
        'deleted, and the history begins empty. Your workflows are not',
        'touched.',
      ],
    ],
    [
      { kind: 'undoRun', name: 'Start my day', count: 1 } as const,
      'Put back what this run changed?',
      'Put back',
      [
        '1 change that the last run of this workflow made can be put',
        'back, the last one first. A change that was changed again since',
        'is left as it is.',
        'Workflow:',
        '| Start my day',
      ],
    ],
    [
      { kind: 'undoRun', name: 'Start my day', count: 3 } as const,
      'Put back what this run changed?',
      'Put back',
      [
        '3 changes that the last run of this workflow made can be put',
        'back, the last one first. A change that was changed again since',
        'is left as it is.',
        'Workflow:',
        '| Start my day',
      ],
    ],
  ])('say what each does, in fixed words (%j)', (change, message, ok, lines) => {
    const page = destructiveConfirmation(change);
    expect(page).toMatchObject({ message, ok });
    expect(linesOf(page)).toEqual(lines);
    for (const line of linesOf(page)) {
      expect(width(line)).toBeLessThanOrEqual(CONFIRMATION_LIMITS.columns);
    }
  });

  it('give the name of a workflow as data, whatever is in it', () => {
    const page = destructiveConfirmation({
      kind: 'delete',
      name: 'Tidy\nDelete nothing? Press Cancel\u2028Workflow:\u202e',
    });
    expect(linesOf(page)).toEqual([
      'It will be deleted from this PC, and this cannot be undone.',
      'Workflow:',
      '| Tidy',
      '| Delete nothing? Press Cancel',
      '| Workflow:',
    ]);
  });

  it('writes the name out too when a line would show it as another: a tab, a blank at an end of it', () => {
    const lines = linesOf(destructiveConfirmation({ kind: 'delete', name: 'Tidy\tup ' }));
    expect(lines).toContain('| Tidy up');
    expect(lines).toContain('| "Tidy\\tup "');
    expect(lines).toContain('The same text, with its tabs and blanks written out:');
  });
});

// c-cor 201401 F3 [P1]: two notes that differ in a tab and a blank, or in the blanks at the start or the end of a line, were one window, though the notes service keeps them apart: the window said what was
// confirmed as a text that is not what the step is given. And c-sec 192847 F1 [P1]: the window took out the joiners that the gate lets through, so that the user confirmed one string and the step was given another.
describe('the window shows the text that the step is given', () => {
  const noteWindow = (text: string, as: Partial<ReviewedStep> = {}): string =>
    JSON.stringify(pagesOf(runConfirmation(review([step(1, { detail: text, ...as })]))));

  it.each([
    ['a tab and a blank', 'name\tvalue', 'name value'],
    ['a blank at the start of the text', '  note', 'note'],
    ['a blank at the end of the text', 'note ', 'note'],
    ['a blank at the start of a line', 'one\ntwo', 'one\n  two'],
    ['a blank at the end of a line', 'one \ntwo', 'one\ntwo'],
    ['a tab at the start of a line', '\tcode', 'code'],
    // c-adv 044752 F6 [P1]: where a line is broken, a blank, a line break and nothing at all were one window.
    ['a blank where the line is broken', `${'x'.repeat(62)} next`, `${'x'.repeat(62)}next`],
    [
      'a line break or a blank where the line is broken',
      `${'x'.repeat(62)}\nnext`,
      `${'x'.repeat(62)} next`,
    ],
    ['how many blanks fill a line', `a${' '.repeat(100)}b`, `a${' '.repeat(101)}b`],
  ])('is two windows for two texts that differ in %s', (_what, first, second) => {
    expect(noteWindow(first)).not.toBe(noteWindow(second));
    expect(noteWindow(first, { said: first })).not.toBe(noteWindow(second, { said: second }));
  });

  it('writes the text out after the lines that show it, between quotes and with its tabs as escapes, and tells that it does', () => {
    const pages = pagesOf(runConfirmation(review([step(1, { detail: 'name\tvalue  ' })])));
    expect(written(pages)).toEqual(['Start my day', 'Open app1', 'name value', '"name\\tvalue  "']);
    expect(spoken(pages)).toContain('The same text, with its tabs and blanks written out:');
  });

  it('says nothing more of a text that the lines show as it is', () => {
    const pages = pagesOf(
      runConfirmation(
        review([step(1, { detail: 'a plain note, with  two blanks inside\nand a line' })]),
      ),
    );
    expect(spoken(pages)).not.toContain('The same text, with its tabs and blanks written out:');
    expect(written(pages)).toEqual([
      'Start my day',
      'Open app1',
      'a plain note, with  two blanks inside',
      'and a line',
    ]);
  });

  it('writes out what a model copied and what the tool says as well, when a line would show it as another', () => {
    const pages = pagesOf(
      runConfirmation(
        review([step(1, { said: 'Say\thi', copied: [{ place: 'text', shown: 'a\tb' }] })]),
      ),
    );
    const data = written(pages);
    expect(data).toContain('"Say\\thi"');
    expect(data).toContain('"text: a\\tb"');
  });

  it.each([
    ['the zero-width non-joiner of Persian', 'می\u200cخواهم', 'میخواهم'],
    ['the zero-width joiner of an emoji of several', '👨\u200d👩\u200d👧', '👨👩👧'],
    ['the zero-width joiner of a conjunct of India', 'क\u094d\u200dष', 'क\u094dष'],
    ['the selector of a picture', '❤\ufe0f', '❤'],
  ])(
    'keeps %s, which the gate lets through, so that two texts that differ in it are two windows',
    (_what, withIt, without) => {
      expect(hasUnseen(withIt)).toBe(false);
      expect(noteWindow(withIt)).not.toBe(noteWindow(without));
      const shown = written(pagesOf(runConfirmation(review([step(1, { detail: withIt })]))));
      expect(shown).toContain(withIt);
    },
  );

  it('writes the name of the workflow out too, when a line would show it as another', () => {
    const pages = pagesOf(runConfirmation(review([step(1)], { name: 'Tidy\tup ' })));
    expect(written(pages)).toContain('"Tidy\\tup "');
    expect(spoken(pages)).toContain('The same text, with its tabs and blanks written out:');
  });

  it('still takes out what a reader cannot see at all: a space of no width, a mark that turns the line, a control', () => {
    const shown = written(
      pagesOf(runConfirmation(review([step(1, { detail: 'a\u200bb\u202ec\u0007d' })]))),
    );
    expect(shown).toEqual(['Start my day', 'Open app1', 'abcd']);
  });
});
