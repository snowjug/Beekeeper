import { describe, expect, it } from 'vitest';
import type { ReviewedStep, WorkflowReview } from '@shared/hive/workflowReview';
import {
  CONFIRMATION_LIMITS,
  DATA_MARKER,
  destructiveConfirmation,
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

  it('takes out what cannot be seen, and a tab, so that what is counted is what is shown', () => {
    const pages = pagesOf(
      runConfirmation(
        review([step(1, { said: 'Open\u202e\u200b the\tapp\u0000', detail: '\u2066x\u2069' })]),
      ),
    );
    expect(written(pages)).toEqual(['Start my day', 'Open the app', 'x']);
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
    expect(data.join(' ')).toContain(long);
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
    expect(written(pages).slice(2).join(' ')).toBe(note);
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
      { kind: 'clear', count: 1 } as const,
      'Delete all your workflows?',
      'Delete all',
      ['1 workflow will be deleted from this PC, and this cannot be', 'undone.'],
    ],
    [
      { kind: 'clear', count: 7 } as const,
      'Delete all your workflows?',
      'Delete all',
      ['7 workflows will be deleted from this PC, and this cannot be', 'undone.'],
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
});
