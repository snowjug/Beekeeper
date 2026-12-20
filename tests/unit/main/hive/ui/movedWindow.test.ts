/**
 * A window that is dragged somewhere else (c-adv 170334 F2): nothing in it changed but where it lies on the screen, so that
 * nothing is told of it. The reader puts the controls in reading order by where they are in the window, and what two reads of
 * the window say of each other is the same wherever it lay; a focus that really moved, with the window or without, is told all
 * the same. The reads are made by the reader, from what the helper says, as the tools make them.
 */
import { describe, expect, it } from 'vitest';
import type { UiWindow } from '@shared/hive/ui';
import { changesBetween } from '@main/hive/ui/describe';
import { createWindowReader } from '@main/hive/ui/reader';
import { propertyAsync } from '../../../support/property';
import { createFakeLogger } from '../../commands/helpers';

const SIGNAL = new AbortController().signal;
const SIZE = { width: 800, height: 600 };

interface Place {
  x: number;
  y: number;
}

interface Button extends Place {
  name?: string;
  focused?: boolean;
  /** Words that cannot be seen in the name, which the reader hands on to the check for an instruction hidden in them. */
  hidden?: boolean;
}

/**
 * What the app reads of a window that lies at `origin` on the screen and holds these buttons, each of them at its place in
 * the window, give or take `offsets` (the pixel by which a control is off when the window is not where it was).
 */
function read(
  origin: Place,
  buttons: readonly Button[],
  offsets: readonly Place[] = [],
): Promise<UiWindow> {
  const reader = createWindowReader({
    logger: createFakeLogger(),
    run: () =>
      Promise.resolve({
        window: { handle: '1', pid: 7, title: 'Document', ...origin, ...SIZE },
        controls: buttons.map((button, at) => ({
          id: '',
          name: `${button.name ?? 'More'}${button.hidden === true ? '\u200b' : ''}`,
          kind: 'ControlType.Button',
          x: origin.x + button.x + (offsets[at]?.x ?? 0),
          y: origin.y + button.y + (offsets[at]?.y ?? 0),
          width: 80,
          height: 24,
          focused: button.focused ?? false,
        })),
      }),
  });
  return reader.read({ id: '1', pid: 7, bounds: { ...origin, ...SIZE } }, SIGNAL);
}

const MOVED = 'The window was moved.';
const FOCUS = 'The focus moved to button "More".';

describe('two buttons that are called the same, with no id, one pixel apart in height', () => {
  // Where the window lies decides whether the middles of the two are in one band of twelve pixels of the screen or in two.
  const FOCUSED_FIRST: readonly Button[] = [
    { x: 120, y: 0, focused: true },
    { x: 20, y: 1 },
  ];

  it('are not told to have changed the focus when the window is dragged eleven pixels, the focus still on the same button (c-adv 170334 F2)', async () => {
    const before = await read({ x: 0, y: 0 }, FOCUSED_FIRST);
    const after = await read({ x: 0, y: 11 }, FOCUSED_FIRST);
    expect(before.controls.find((one) => one.focused)?.rect.x).toBe(120);
    expect(after.controls.find((one) => one.focused)?.rect.x).toBe(120);
    expect(changesBetween(before, after)).toMatchObject({ strong: [], weak: [MOVED] });
  });

  it('are told to have changed the focus when it moved from one to the other and neither moved', async () => {
    const before = await read({ x: 0, y: 0 }, FOCUSED_FIRST);
    const after = await read({ x: 0, y: 0 }, [
      { x: 120, y: 0 },
      { x: 20, y: 1, focused: true },
    ]);
    expect(changesBetween(before, after)).toMatchObject({ strong: [FOCUS], weak: [] });
  });

  it('are told to have changed the focus when it moved from one to the other as the window was dragged eleven pixels, and that it was dragged', async () => {
    const before = await read({ x: 0, y: 0 }, FOCUSED_FIRST);
    const after = await read({ x: 0, y: 11 }, [
      { x: 120, y: 0 },
      { x: 20, y: 1, focused: true },
    ]);
    expect(changesBetween(before, after)).toMatchObject({ strong: [FOCUS], weak: [MOVED] });
  });

  it('are told to have changed the focus when it moved from the one that stayed to the one that is twenty pixels lower now', async () => {
    const before = await read({ x: 0, y: 0 }, FOCUSED_FIRST);
    const after = await read({ x: 0, y: 0 }, [
      { x: 120, y: 0 },
      { x: 20, y: 21, focused: true },
    ]);
    expect(changesBetween(before, after).strong).toEqual([FOCUS]);
  });

  it('are not told to have changed the focus when the one that has it is the one that is twenty pixels lower now', async () => {
    const before = await read({ x: 0, y: 0 }, [
      { x: 120, y: 0 },
      { x: 20, y: 1, focused: true },
    ]);
    const after = await read({ x: 0, y: 0 }, [
      { x: 120, y: 0 },
      { x: 20, y: 21, focused: true },
    ]);
    expect(changesBetween(before, after).strong).toEqual([]);
  });
});

describe('the order in which the reader puts the controls of a window', () => {
  const BESIDE_EACH_OTHER: readonly Button[] = [
    { name: 'right', x: 120, y: 0 },
    { name: 'left', x: 20, y: 1 },
  ];
  const BELOW_EACH_OTHER: readonly Button[] = [
    { name: 'lower', x: 20, y: 40 },
    { name: 'upper', x: 120, y: 0 },
  ];

  it.each([0, 5, 11, 12, 23, 1000, -1, -13])(
    'is the same for two buttons beside each other, wherever the window lies: %i pixels down',
    async (down) => {
      const window = await read({ x: 40, y: down }, BESIDE_EACH_OTHER);
      expect(window.controls.map((one) => one.name)).toEqual(['left', 'right']);
    },
  );

  it.each([0, 5, 11, 12, 23, 1000, -1, -13])(
    'is the same for two buttons in two rows, wherever the window lies: %i pixels down',
    async (down) => {
      const window = await read({ x: 40, y: down }, BELOW_EACH_OTHER);
      expect(window.controls.map((one) => one.name)).toEqual(['upper', 'lower']);
    },
  );

  it('hands the words that were hidden in the names on in the order that the helper gave them, wherever the window lies', async () => {
    const buttons: readonly Button[] = [
      { name: 'right', x: 120, y: 0, hidden: true },
      { name: 'left', x: 20, y: 1, hidden: true },
    ];
    const here = await read({ x: 0, y: 0 }, buttons);
    const there = await read({ x: 0, y: 11 }, buttons);
    expect(here.concealed).toBe('right\u200b\nleft\u200b');
    expect(there.concealed).toBe(here.concealed);
  });
});

describe('what two reads of a window that was dragged say of each other', () => {
  it('is told by the same words whichever of two places the window was at when the controls that came were read (what a wait compares)', async () => {
    const base = await read({ x: 0, y: 0 }, [{ name: 'Save', x: 300, y: 300 }]);
    const came: readonly Button[] = [
      { name: 'Save', x: 300, y: 300 },
      { name: 'one', x: 120, y: 0 },
      { name: 'two', x: 20, y: 1 },
    ];
    const here = changesBetween(base, await read({ x: 0, y: 0 }, came));
    const there = changesBetween(base, await read({ x: 0, y: 11 }, came));
    expect(here.strong).toEqual(['New: button "two".', 'New: button "one".']);
    expect(there.strong).toEqual(here.strong);
    expect(there.fingerprint).toBe(here.fingerprint);
  });

  propertyAsync(
    'says nothing of the focus when the window is dragged and each control is a pixel off, and says that it moved, once, when it did, in whatever order the reader puts the buttons',
    async (random) => {
      const count = random.int(2, 4);
      // Buttons that are called the same, spread across the window: some of them a pixel or two higher or lower than the next, so that
      // where the window lies decides which of them the reader puts first.
      const buttons = Array.from({ length: count }, (_unused, at) => ({
        x: 20 + at * 150,
        y: random.pick([0, 1, 2, 40, 41]),
      }));
      const holder = random.int(0, count - 1);
      const heldLater = random.chance(0.5) ? holder : (holder + random.int(1, count - 1)) % count;
      const withFocus = (at: number): Button[] =>
        buttons.map((button, one) => ({ ...button, focused: one === at }));
      const off = (): Place[] =>
        buttons.map(() => ({ x: random.int(-1, 1), y: random.int(-1, 1) }));
      const first = { x: random.int(-300, 1500), y: random.int(-300, 1500) };
      const second = { x: first.x + random.int(-80, 80), y: first.y + random.int(-80, 80) };
      const before = await read(first, withFocus(holder), off());
      const after = await read(second, withFocus(heldLater), off());
      expect(changesBetween(before, after).strong).toEqual(holder === heldLater ? [] : [FOCUS]);
    },
  );
});
