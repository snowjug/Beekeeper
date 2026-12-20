/**
 * Looking for a control by what it is called, from what the helper says of it to what a model is told. The name of a control is
 * shown cut short (a model reads at most so many characters of it), and the reader keeps the whole of it, as far as the helper
 * kept it, for what a name is told apart by: a control is looked for by that whole name, so that the words that a model looks
 * for at the end of a long label (the name of a file) find it, and what is told of the control is what is shown of its name and
 * never the rest.
 */
import { describe, expect, it } from 'vitest';
import { MAX_UI_NAME_CHARS } from '@shared/hive/ui';
import { describeWindow, matchControls } from '@main/hive/ui/describe';
import { createWindowReader } from '@main/hive/ui/reader';
import { createFakeLogger } from '../../commands/helpers';

const RECT = { x: 0, y: 0, width: 800, height: 600 };

/** A name that is shown cut short, with the words that a model looks for at its end. */
const LONG = `${'a'.repeat(MAX_UI_NAME_CHARS + 10)} invoice.pdf`;

/** What the app makes of a window that the helper says holds a button for each name, one under the other. */
async function readOf(names: readonly string[], extra: Record<string, unknown> = {}) {
  const reader = createWindowReader({
    logger: createFakeLogger(),
    run: () =>
      Promise.resolve({
        window: { handle: '1234', pid: 100, title: 'Files', ...RECT },
        controls: names.map((name, at) => ({
          id: `1.${String(at + 1)}`,
          name,
          kind: 'ControlType.Button',
          x: 20,
          y: 20 + at * 40,
          width: 80,
          height: 24,
          ...extra,
        })),
        texts: [],
      }),
  });
  return reader.read({ id: '1234', pid: 100, bounds: RECT }, new AbortController().signal);
}

const indexes = (found: readonly { index: number }[]): number[] => found.map((one) => one.index);

describe('looking for a control whose name is shown cut short', () => {
  it('finds a control by the words that lie past what is shown of its name, as the reader keeps the whole of it', async () => {
    const window = await readOf([LONG, 'Close']);
    expect(window.controls[0]?.fullName).toBe(LONG);
    expect(window.controls[0]?.name).not.toContain('invoice.pdf');
    expect(indexes(matchControls(window.controls, 'invoice.pdf'))).toEqual([1]);
  });

  it('takes the kind of the control as part of the whole of its name', async () => {
    const window = await readOf([LONG]);
    expect(matchControls(window.controls, 'invoice.pdf button')).toHaveLength(1);
    expect(matchControls(window.controls, 'invoice.pdf check box')).toEqual([]);
  });

  it('finds a control that is shown cut short by the first words of its name, in the order that it did before', async () => {
    const shown = `report ${'x'.repeat(MAX_UI_NAME_CHARS + 10)}`;
    const window = await readOf([shown, 'Report', 'Report draft', 'Annual report']);
    expect(window.controls[0]?.name).not.toBe(shown);
    // The one called exactly so first, then those whose name begins with it, then the rest, each in the order of the window.
    expect(indexes(matchControls(window.controls, 'report'))).toEqual([2, 1, 3, 4]);
  });

  it('puts a control whose whole name is what was asked for before one whose name only begins with it, though both are shown alike', async () => {
    const whole = `${'b'.repeat(MAX_UI_NAME_CHARS + 5)} invoice.pdf`;
    const window = await readOf([`${whole} copy`, whole]);
    expect(window.controls[1]?.name).toBe(window.controls[0]?.name);
    expect(indexes(matchControls(window.controls, whole))).toEqual([2, 1]);
  });

  it('tells what is shown of the name of the control that the words past the cut found, and never the rest of it', async () => {
    const window = await readOf([LONG, 'Close']);
    const found = describeWindow(window, 1, { text: true, find: 'invoice.pdf' }).text;
    expect(found).toContain('1 of 2 controls match "invoice.pdf":');
    const listed = found.split('\n').filter((line) => /^r1\.\d+ /.test(line));
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatch(/^r1\.1 button "a+/);
    expect(listed[0]).not.toContain('invoice');
    expect(found).not.toContain('a'.repeat(MAX_UI_NAME_CHARS + 1));
    // Nor is the rest of the name told when nothing is looked for.
    const everything = describeWindow(window, 1, { text: true }).text;
    expect(everything).not.toContain('invoice.pdf');
    expect(everything).not.toContain('a'.repeat(MAX_UI_NAME_CHARS + 1));
  });

  it('does not find words past what the helper kept of the name, and finds what it kept', async () => {
    const window = await readOf([`${'c'.repeat(310)} tail.pdf`], { nameCut: true });
    expect(window.controls[0]?.nameCut).toBe(true);
    expect(matchControls(window.controls, 'tail.pdf')).toEqual([]);
    expect(matchControls(window.controls, 'cccc')).toHaveLength(1);
  });
});
