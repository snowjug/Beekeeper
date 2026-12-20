/**
 * What a read holds that belongs to a program other than the window's: a frame, a web view, a window that was put inside
 * another. UI Automation says which process owns each node, and the helper tells it for every node of a process other than the
 * window's, and for everything that lies under such a node, whatever its own process. The window was judged by the program of its
 * own process, so what belongs to another program is judged by that program: what belongs to one that may not be looked at, or
 * that cannot be told, and what lies under it, is left out of the read, and the read says so.
 */
import { describe, expect, it } from 'vitest';
import type { UiControl, UiText, UiWindow } from '@shared/hive/ui';
import { leaveOutOthers, othersOf } from '@main/hive/ui/others';

const control = (name: string, pids?: readonly number[]): UiControl => ({
  id: '',
  name,
  kind: 'button',
  rect: { x: 10, y: 10, width: 80, height: 24 },
  enabled: true,
  focused: false,
  state: '',
  ...(pids === undefined ? {} : { pids }),
});

const words = (name: string, pids?: readonly number[]): UiText => ({
  control: name,
  text: `words of ${name}`,
  rect: { x: 10, y: 100, width: 400, height: 200 },
  ...(pids === undefined ? {} : { pids }),
});

const read = (
  controls: UiControl[],
  texts: UiText[] = [],
  more: Partial<UiWindow> = {},
): UiWindow => ({
  handle: '1234',
  pid: 5678,
  title: 'A window',
  app: 'app.exe',
  rect: { x: 0, y: 0, width: 800, height: 600 },
  controls,
  texts,
  concealed: '',
  truncated: false,
  failed: false,
  textCut: false,
  unreadable: false,
  ...more,
});

describe('the programs that a read holds parts of', () => {
  it("are the processes, other than the window's, that its controls and its words belong to or lie under, once each, in the order that they come", () => {
    const window = read(
      [control('Own'), control('Frame', [9001]), control('Deep', [9001, 9002])],
      [words('Page', [9003]), words('Notes'), words('Again', [9002, 9004])],
    );
    expect(othersOf(window)).toEqual([9001, 9002, 9003, 9004]);
  });

  it('are none when nothing of the read belongs to another process', () => {
    expect(othersOf(read([control('Own')], [words('Notes')]))).toEqual([]);
  });
});

describe('leaving out what belongs to programs that may not be looked at', () => {
  it('leaves the read as it is when every program of it may be looked at', () => {
    const window = read([control('Own'), control('Frame', [9001])], [words('Page', [9001])]);
    expect(leaveOutOthers(window, new Set([9001]))).toBe(window);
  });

  it('leaves the read as it is when nothing of it belongs to another program, whatever is allowed', () => {
    const window = read([control('Own')], [words('Notes')]);
    expect(leaveOutOthers(window, new Set())).toBe(window);
  });

  it('leaves out the controls and the words of a program that is not allowed, and keeps what lies beside them', () => {
    const window = read(
      [control('Own'), control('Frame', [9001]), control('Other', [9002]), control('Beside')],
      [words('Page', [9001]), words('Notes'), words('Allowed', [9002])],
    );
    const left = leaveOutOthers(window, new Set([9002]));
    expect(left.controls.map((one) => one.name)).toEqual(['Own', 'Other', 'Beside']);
    expect(left.texts.map((one) => one.control)).toEqual(['Notes', 'Allowed']);
  });

  it('leaves out what lies under a program that is not allowed, whichever program owns it: one that holds the work of another is not told apart by it', () => {
    const window = read(
      [control('Frame', [9001]), control('Inside', [9001, 9002]), control('Own')],
      [words('Page', [9001, 9002])],
    );
    const left = leaveOutOthers(window, new Set([9002]));
    expect(left.controls.map((one) => one.name)).toEqual(['Own']);
    expect(left.texts).toEqual([]);
  });

  it('leaves out what lies under a program that is allowed too when another program under it is not', () => {
    const window = read([control('Frame', [9001]), control('Inside', [9001, 9002])]);
    const left = leaveOutOthers(window, new Set([9001]));
    expect(left.controls.map((one) => one.name)).toEqual(['Frame']);
  });

  it('says that controls were left out: the read is one that may lack controls anywhere, and the reason is told', () => {
    const left = leaveOutOthers(read([control('Own'), control('Frame', [9001])]), new Set());
    expect(left.failed).toBe(true);
    expect(left.othersLeftOut).toBe(true);
    expect(left.textCut).toBe(false);
  });

  it('says that words were left out, and not that controls were, when only the words of a box were left out', () => {
    const left = leaveOutOthers(read([control('Own')], [words('Page', [9001])]), new Set());
    expect(left.textCut).toBe(true);
    expect(left.failed).toBe(false);
    expect(left.othersLeftOut).toBe(true);
  });

  it('keeps what the read said of itself: a limit that was reached, a step that failed, a secret that was held back', () => {
    const left = leaveOutOthers(
      read([control('Frame', [9001])], [], {
        truncated: true,
        failed: true,
        textCut: true,
        withheld: true,
      }),
      new Set(),
    );
    expect(left).toMatchObject({ truncated: true, failed: true, textCut: true, withheld: true });
  });

  it('leaves out everything that belongs to a program when none is allowed', () => {
    const window = read(
      [control('A', [1]), control('B', [2]), control('C', [3])],
      [words('D', [1]), words('E', [4])],
    );
    const left = leaveOutOthers(window, new Set());
    expect(left.controls).toEqual([]);
    expect(left.texts).toEqual([]);
  });
});
