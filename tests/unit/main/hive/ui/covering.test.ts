/**
 * Whether another window lies over a box of words or a control, and what a read keeps of what is in the boxes that are
 * covered. UI Automation says that a box is on the screen (not scrolled away, not hidden) and says nothing of the windows
 * that lie over it: a pinned window over a document hides words that a person does not see, so they are not given as in
 * view, and neither is the name of a label, which is the words that it shows. What is known of a window that lies over is
 * where it is (the probe lists the windows from the top down), and what is known of a box is where it is: a box that is
 * wholly covered is left out, and one that is covered in part is given and said so.
 */
import { describe, expect, it } from 'vitest';
import type { UiControl, UiRect, UiText, UiWindow } from '@shared/hive/ui';
import { coverOf, leaveOutCovered } from '@main/hive/ui/covering';

const at = (x: number, y: number, width: number, height: number): UiRect => ({
  x,
  y,
  width,
  height,
});

/** A box of words, from 100,100 to 500,400. */
const BOX = at(100, 100, 400, 300);

describe('how much of a box other windows lie over', () => {
  it('is none of it when no window lies over the window that holds it', () => {
    expect(coverOf(BOX, [])).toBe('none');
  });

  it.each([
    ['to its right', at(500, 0, 300, 600)],
    ['to its left', at(0, 0, 100, 600)],
    ['below it', at(0, 400, 800, 200)],
    ['above it', at(0, 0, 800, 100)],
    ['far from it', at(2000, 2000, 100, 100)],
  ])('is none of it for a window that touches it, or lies %s', (_where, window) => {
    expect(coverOf(BOX, [window])).toBe('none');
  });

  it('is none of it for a window that is no more than the border of a frame over its edge, and part of it for one that is more', () => {
    expect(coverOf(BOX, [at(497, 0, 300, 600)])).toBe('none');
    expect(coverOf(BOX, [at(496, 0, 300, 600)])).toBe('none');
    expect(coverOf(BOX, [at(495, 0, 300, 600)])).toBe('part');
    expect(coverOf(BOX, [at(0, 0, 105, 600)])).toBe('part');
    expect(coverOf(BOX, [at(0, 0, 104, 600)])).toBe('none');
    expect(coverOf(BOX, [at(0, 396, 800, 200)])).toBe('none');
    expect(coverOf(BOX, [at(0, 395, 800, 200)])).toBe('part');
    expect(coverOf(BOX, [at(0, 0, 800, 104)])).toBe('none');
    expect(coverOf(BOX, [at(0, 0, 800, 105)])).toBe('part');
  });

  it.each([
    ['a corner of it', at(400, 300, 300, 300)],
    ['its right side', at(300, 0, 500, 600)],
    ['its middle, with its edges free', at(200, 200, 100, 100)],
    ['a strip across it', at(0, 200, 800, 50)],
  ])('is part of it for a window over %s', (_what, window) => {
    expect(coverOf(BOX, [window])).toBe('part');
  });

  it('is all of it for a window that lies over all of it, or over all but the border of a frame at its edge', () => {
    expect(coverOf(BOX, [at(0, 0, 1280, 720)])).toBe('whole');
    expect(coverOf(BOX, [at(100, 100, 400, 300)])).toBe('whole');
    expect(coverOf(BOX, [at(104, 104, 392, 292)])).toBe('whole');
    expect(coverOf(BOX, [at(105, 104, 392, 292)])).toBe('part');
    expect(coverOf(BOX, [at(104, 105, 392, 292)])).toBe('part');
    expect(coverOf(BOX, [at(104, 104, 391, 292)])).toBe('part');
    expect(coverOf(BOX, [at(104, 104, 392, 291)])).toBe('part');
  });

  it('is all of it when windows that lie side by side cover it between them, though none does alone', () => {
    expect(coverOf(BOX, [at(0, 0, 300, 720), at(300, 0, 300, 720)])).toBe('whole');
    expect(coverOf(BOX, [at(0, 0, 1280, 250), at(0, 250, 1280, 250)])).toBe('whole');
    expect(coverOf(BOX, [at(0, 0, 300, 250), at(300, 0, 300, 250), at(0, 250, 600, 250)])).toBe(
      'whole',
    );
  });

  it('is all of it when a window lies over a part of the box that another covers already, and the windows between them cover it', () => {
    expect(coverOf(BOX, [at(0, 0, 300, 720), at(150, 0, 100, 720), at(300, 0, 300, 720)])).toBe(
      'whole',
    );
    expect(coverOf(BOX, [at(0, 0, 300, 720), at(150, 0, 100, 720), at(300, 0, 150, 720)])).toBe(
      'part',
    );
  });

  it('is part of it when the windows that cover it leave a gap between them', () => {
    expect(coverOf(BOX, [at(0, 0, 290, 720), at(310, 0, 300, 720)])).toBe('part');
    expect(coverOf(BOX, [at(0, 0, 300, 250), at(300, 0, 300, 250), at(0, 260, 600, 250)])).toBe(
      'part',
    );
  });

  it('is judged by the middle of a box that is a line high or wide: a window over its middle covers it', () => {
    const line = at(100, 100, 400, 6);
    expect(coverOf(line, [at(0, 90, 800, 13)])).toBe('none');
    expect(coverOf(line, [at(0, 90, 800, 14)])).toBe('whole');
    const column = at(100, 100, 6, 300);
    expect(coverOf(column, [at(90, 0, 13, 800)])).toBe('none');
    expect(coverOf(column, [at(90, 0, 14, 800)])).toBe('whole');
  });

  it('is judged by the middle of a box that is just as thick as two borders, too', () => {
    const thin = at(100, 100, 400, 8);
    expect(coverOf(thin, [at(0, 90, 800, 14)])).toBe('none');
    expect(coverOf(thin, [at(0, 90, 800, 15)])).toBe('whole');
    expect(coverOf(thin, [at(0, 104, 800, 20)])).toBe('whole');
  });
});

describe('leaving out the words and the controls that another window covers', () => {
  const text = (control: string, rect: UiRect, extra: Partial<UiText> = {}): UiText => ({
    control,
    text: `the words of ${control}`,
    rect,
    ...extra,
  });
  const body = text('Body', BOX);
  const note = text('Note', at(600, 100, 300, 300));
  const readOf = (texts: UiText[], extra: Partial<UiWindow> = {}): UiWindow => ({
    handle: '197432',
    pid: 4242,
    title: 'Untitled - Notepad',
    app: 'notepad.exe',
    rect: at(0, 0, 1000, 700),
    controls: [],
    texts,
    concealed: '',
    truncated: false,
    failed: false,
    textCut: false,
    unreadable: false,
    ...extra,
  });

  it('leaves out the words of a box that a window lies wholly over, keeps the others, and says that words were left out', () => {
    const got = leaveOutCovered(readOf([body, note]), [at(50, 50, 500, 400)]);
    expect(got.texts).toEqual([note]);
    expect(got.textCut).toBe(true);
    expect(got.textCovered).toBe(true);
  });

  it('gives the words of a box that a window lies over in part, and marks that box and no other', () => {
    const got = leaveOutCovered(readOf([body, note]), [at(400, 0, 100, 700)]);
    expect(got.texts).toEqual([{ ...body, partlyCovered: true }, note]);
    expect(got.textCut).toBe(false);
    expect(got.textCovered).toBeUndefined();
  });

  it('counts the windows that lie over together: two that lie side by side leave out the words that they cover between them', () => {
    const got = leaveOutCovered(readOf([body, note]), [at(0, 0, 300, 700), at(300, 0, 300, 700)]);
    expect(got.texts).toEqual([note]);
    expect(got.textCovered).toBe(true);
  });

  it('is the read as it was when no window lies over a box', () => {
    const read = readOf([body, note], { textCut: true });
    expect(leaveOutCovered(read, [])).toEqual(read);
    expect(leaveOutCovered(read, [at(0, 650, 1000, 50)])).toEqual(read);
  });

  it('leaves the rest of the flags and the words that were left out before as they were', () => {
    const read = readOf([body, note], { truncated: true, failed: true, textCut: true });
    const got = leaveOutCovered(read, [at(50, 50, 500, 400)]);
    expect(got).toMatchObject({
      controls: [],
      truncated: true,
      failed: true,
      textCut: true,
      unreadable: false,
      title: 'Untitled - Notepad',
    });
  });

  it('does not touch a read that holds neither words nor controls', () => {
    const read = readOf([]);
    expect(leaveOutCovered(read, [at(0, 0, 1280, 720)])).toEqual(read);
  });

  describe('for the controls, whether the read holds words or not', () => {
    // UI Automation gives the words that a label shows as the name of its control, and often as much of them again as the
    // whole name: nothing of either may stay when the label is out of view.
    const PHRASE = 'recovery phrase lima-0042-delta';
    const control = (name: string, rect: UiRect, extra: Partial<UiControl> = {}): UiControl => ({
      id: '',
      name,
      kind: 'text',
      rect,
      enabled: true,
      focused: false,
      state: '',
      ...extra,
    });
    const label = control(`Your ${PHRASE}`, at(600, 100, 300, 20), {
      id: '42.1311.4',
      fullName: `Your ${PHRASE}, written down once`,
    });
    const save = control('Save', at(100, 500, 80, 24), { kind: 'button', id: '7.1' });
    const withControls = (controls: UiControl[], extra: Partial<UiWindow> = {}): UiWindow =>
      readOf([], { controls, ...extra });

    it('leaves out a control that a window lies wholly over, with its names, though the read holds no words, and says that controls were left out', () => {
      const got = leaveOutCovered(withControls([label, save]), [at(550, 50, 400, 100)]);
      expect(got.controls).toEqual([save]);
      expect(JSON.stringify(got)).not.toContain(PHRASE);
      expect(got.controlsCovered).toBe(true);
      expect(got.failed).toBe(true);
    });

    it('leaves the words and what is said of them as they were when only a control is covered', () => {
      const got = leaveOutCovered(withControls([label, save], { texts: [body] }), [
        at(550, 50, 400, 100),
      ]);
      expect(got.texts).toEqual([body]);
      expect(got.textCut).toBe(false);
      expect(got.textCovered).toBeUndefined();
    });

    it('leaves the controls and what is said of them as they were when only the words are covered', () => {
      const got = leaveOutCovered(withControls([label, save], { texts: [body] }), [
        at(50, 50, 500, 400),
      ]);
      expect(got.texts).toEqual([]);
      expect(got.textCovered).toBe(true);
      expect(got.controls).toEqual([label, save]);
      expect(got.failed).toBe(false);
      expect(got.controlsCovered).toBeUndefined();
    });

    it('gives a control that a window lies over in part, with its names, and marks that control and no other', () => {
      const got = leaveOutCovered(withControls([label, save]), [at(800, 0, 200, 700)]);
      expect(got.controls).toEqual([{ ...label, partlyCovered: true }, save]);
      expect(got.failed).toBe(false);
      expect(got.controlsCovered).toBeUndefined();
    });

    it('counts the windows that lie over together: two that lie side by side leave out the control that they cover between them', () => {
      const got = leaveOutCovered(withControls([label, save]), [
        at(500, 0, 300, 700),
        at(800, 0, 300, 700),
      ]);
      expect(got.controls).toEqual([save]);
      expect(got.controlsCovered).toBe(true);
    });

    it('keeps the order of the controls that are left, and what the read said of itself before', () => {
      const other = control('Cancel', at(200, 500, 80, 24), { kind: 'button' });
      const got = leaveOutCovered(
        withControls([save, label, other], { truncated: true, failed: true }),
        [at(550, 50, 400, 100)],
      );
      expect(got.controls).toEqual([save, other]);
      expect(got.truncated).toBe(true);
      expect(got.failed).toBe(true);
    });

    it('is the read as it was when no window lies over a control, or none is given (the windows of Beekeeper’s own are not)', () => {
      const read = withControls([label, save], { texts: [body] });
      expect(leaveOutCovered(read, [])).toEqual(read);
      expect(leaveOutCovered(read, [at(0, 650, 1000, 50)])).toEqual(read);
    });
  });
});
