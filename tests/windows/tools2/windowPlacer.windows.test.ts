/**
 * The window placer of the app (user32 and dwmapi through koffi), which arranges windows (TO-10), asked to move a window of our own, the throw-away form, on a real desktop: that the frame that is seen lands where it was asked (and not the
 * rectangle of the window, which holds borders that are not seen), that the state of a window is told and changed, and that a window is put back by its token. No window of another program is touched. Switched on by
 * `npm run verify:windows`.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, describe, expect, it } from 'vitest';
import type { ProbedWindow } from '@main/hive/drive/windows';
import type { PlaceOutcome, WindowKey } from '@main/hive/tools/windows/ports';
import { loadKoffi } from '@main/system/win32';
import { bindWin32Placer, createLazyWindowPlacer } from '@main/system/windowPlacer';
import type { Rect } from '@shared/hive/tools/windows/types';
import { lazy } from '../support/lazy';
import { manualCheck } from '../support/manual';
import { createRealProbe, visibleWindows } from '../support/probe';
import { startThrowawayWindow, type ThrowawayWindow } from '../support/throwawayWindow';

const enabled = process.platform === 'win32' && process.env['BEEKEEPER_WINDOWS_VERIFY'] === '1';

/** How far the frame that is seen may be from where it was asked, on each side: Windows keeps whole pixels, and a program that is not aware of the scaling of its monitor is given its own, rounded. */
const WITHIN_PX = 2;
const MONITOR_DEFAULTTONEAREST = 2;
/** A MONITORINFO is its size, the rectangle of the monitor, the rectangle that is free of the taskbar and the flags: 4 + 16 + 16 + 4 bytes. */
const MONITORINFO_BYTES = 40;
/** How long a window has to stand unchanged before its place is taken, and how long it is given to get there. */
const STILL_MS = 500;
const STILL_WITHIN_MS = 10_000;
const LOOK_EVERY_MS = 100;

/** The part of the monitor of a window that is free of the taskbar, in the pixels of the screen: where a window is arranged. Asked of Windows for the window, and not guessed. */
async function workAreaOf(handle: string): Promise<Rect> {
  const koffi = await loadKoffi();
  const user32 = koffi.load('user32.dll');
  const monitorFromWindow = user32.func(
    'intptr_t MonitorFromWindow(intptr_t hwnd, uint32 dwFlags)',
  ) as (hwnd: number, flags: number) => number;
  const getMonitorInfo = user32.func('int GetMonitorInfoW(intptr_t hMonitor, void *lpmi)') as (
    monitor: number,
    info: Buffer,
  ) => number;
  const monitor = monitorFromWindow(Number(handle), MONITOR_DEFAULTTONEAREST);
  const info = Buffer.alloc(MONITORINFO_BYTES);
  info.writeUInt32LE(MONITORINFO_BYTES, 0);
  if (monitor === 0 || getMonitorInfo(monitor, info) === 0) {
    throw new Error(
      `Windows could not say which monitor the window ${handle} is on, or the part of it that is free of the taskbar.`,
    );
  }
  const left = info.readInt32LE(20);
  const top = info.readInt32LE(24);
  return {
    x: left,
    y: top,
    width: info.readInt32LE(28) - left,
    height: info.readInt32LE(32) - top,
  };
}

const rightOf = (rect: Rect): number => rect.x + rect.width;
const bottomOf = (rect: Rect): number => rect.y + rect.height;

/** Whether every edge of a frame is within `WITHIN_PX` of the same edge of the place that it was asked to be in. */
const edgesWithin = (frame: Rect, place: Rect): boolean =>
  [
    frame.x - place.x,
    frame.y - place.y,
    rightOf(frame) - rightOf(place),
    bottomOf(frame) - bottomOf(place),
  ].every((gap) => Math.abs(gap) <= WITHIN_PX);

const describeRect = (rect: Rect | undefined): string =>
  rect === undefined
    ? 'no frame'
    : `x ${String(rect.x)}, y ${String(rect.y)}, ${String(rect.width)} x ${String(rect.height)}`;

/** The rectangle of a window, borders that are not drawn and all, for the message of a check that failed. */
async function windowRectOf(handle: string): Promise<Rect> {
  const koffi = await loadKoffi();
  const getWindowRect = koffi
    .load('user32.dll')
    .func('int GetWindowRect(intptr_t hWnd, void *lpRect)') as (
    window: number,
    rect: Buffer,
  ) => number;
  const rect = Buffer.alloc(16);
  if (getWindowRect(Number(handle), rect) === 0) {
    throw new Error(`Windows could not say where the window ${handle} is.`);
  }
  const left = rect.readInt32LE(0);
  const top = rect.readInt32LE(4);
  return { x: left, y: top, width: rect.readInt32LE(8) - left, height: rect.readInt32LE(12) - top };
}

/** What the placer said, for the message of a check that did not get what it asked for. */
const said = (outcome: PlaceOutcome): string => JSON.stringify(outcome);

describe.skipIf(!enabled)('the window placer, asked to arrange a throw-away window', () => {
  const form = lazy(() => startThrowawayWindow());
  const real = createRealProbe();
  const placer = createLazyWindowPlacer();
  const signal = new AbortController().signal;
  /** The probe loads koffi the way the app has it, aware of the scaling of each monitor: it is asked once before anything is asked of Windows below, so that all of it is in the pixels of the screen. */
  const aware = lazy(() => visibleWindows(real));

  afterAll(async () => {
    await (await form.made())?.stop();
  });

  async function listed(shown: ThrowawayWindow): Promise<ProbedWindow> {
    const windows = await visibleWindows(real);
    const found = windows.find((window) => window.id === shown.handle);
    if (found === undefined) {
      throw new Error(
        `The probe lists ${String(windows.length)} windows and none of them has the handle ${shown.handle} of the throw-away window (titles: ${windows.map((window) => window.title).join(' | ')}). A window that is minimized is not listed.`,
      );
    }
    return found;
  }

  /**
   * How the window stands once it has stopped changing, with its rectangle. Windows draws a change after the call that asked for it has returned: on GitHub's Windows Server a frame read right after a restore was once
   * 7 px taller at the bottom than the placement that was read at the same moment.
   */
  async function stillStanding(key: WindowKey) {
    let seen = await placer.read(key);
    let still = 0;
    for (let waited = 0; waited < STILL_WITHIN_MS && still < STILL_MS; waited += LOOK_EVERY_MS) {
      await sleep(LOOK_EVERY_MS);
      const now = await placer.read(key);
      still =
        now !== null &&
        seen?.token === now.token &&
        describeRect(seen.frame) === describeRect(now.frame)
          ? still + LOOK_EVERY_MS
          : 0;
      seen = now;
    }
    return seen === null ? null : { ...seen, rect: await windowRectOf(key.id) };
  }

  /** The throw-away window, named as the placer is asked about it, once the native module of the placer is loaded (the app warms it when it starts). */
  async function subject(): Promise<{ shown: ThrowawayWindow; key: WindowKey }> {
    const shown = await form.get();
    await aware.get();
    await placer.warm();
    return { shown, key: { id: shown.handle, pid: shown.pid } };
  }

  it('[TO-10] binds every Win32 function that the placer needs, and finds a window by the class of its name as it looks for the window inside the frame of a program of the Store', async () => {
    // Binding asks user32 and dwmapi for each function by its name and its types, and koffi says so when one is not there or its definition is not one.
    const native = bindWin32Placer(await loadKoffi());
    // The taskbar is a window of the class Shell_TrayWnd that is a child of the desktop. It is asked for as the placer asks for the window of a program of the Store: the name of the class in UTF-16 ended by a zero, and no title.
    const taskbar = native.findWindowExW(0, 0, Buffer.from('Shell_TrayWnd\0', 'utf16le'), null);
    expect(
      taskbar,
      'FindWindowExW found no window of the class Shell_TrayWnd: if the taskbar is there, the call (the name of the class as UTF-16, or the null that stands for no title) is made wrong.',
    ).not.toBe(0);
    // The throw-away window is no frame of the Store: it has no window of a program inside it, and is told by its own process.
    const { key } = await subject();
    const inside = native.findWindowExW(
      Number(key.id),
      0,
      Buffer.from('Windows.UI.Core.CoreWindow\0', 'utf16le'),
      null,
    );
    expect(inside, 'the window of a program of the Store inside the throw-away window').toBe(0);
    const standing = await placer.read(key);
    expect(
      standing,
      'how the placer reads a window that has no window of a program of the Store inside it',
    ).not.toBeNull();
    // TO-16: focus mode keeps minimized only a window that has a button in the taskbar, which is told by GetWindow(GW_OWNER) and the extended style. The form is a window that nothing owns and that is no tool window.
    expect(
      standing?.recoverable,
      'a window that nothing owns and that is no tool window has a button in the taskbar: GetWindow with GW_OWNER says 0 for it, and its extended style has no WS_EX_TOOLWINDOW',
    ).toBe(true);
  });

  it('[TO-10] puts the throw-away window on the left half of its monitor and the visible frame lands where it was asked (within 2 px)', async () => {
    const { shown, key } = await subject();
    const area = await workAreaOf(key.id);
    const target: Rect = {
      x: area.x,
      y: area.y,
      width: Math.floor(area.width / 2),
      height: area.height,
    };
    const outcome = await placer.place(key, { rect: target }, signal);
    expect(
      outcome.ok,
      `The placer says ${said(outcome)}. If it says "failed" at once, the native module (koffi) could not be loaded; if it says "refused", Windows would not move the window.`,
    ).toBe(true);
    const standing = await placer.read(key);
    expect(standing?.state, 'how the placer reads the window after it was put').toBe('normal');
    expect(
      standing !== null && edgesWithin(standing.frame, target),
      `The placer reads the visible frame of the window at ${describeRect(standing?.frame)}, and the left half of its monitor is ${describeRect(target)}. If it is a few pixels off on the left, at the bottom or on the right, the borders that Windows keeps and does not draw (DWMWA_EXTENDED_FRAME_BOUNDS against the rectangle of the window) were not taken into account.`,
    ).toBe(true);
    // The window probe reads the frame by itself, and no more of the placer than its own call: it sees the window where the placer says.
    const found = await listed(shown);
    expect(
      edgesWithin(found.bounds, target),
      `The window probe sees the window at ${describeRect(found.bounds)}, and the left half of its monitor is ${describeRect(target)}.`,
    ).toBe(true);
  });

  it('[TO-10] maximizes, minimizes and restores the throw-away window and reads each state', async () => {
    const { key } = await subject();
    // The checks before this one may have left it in any state: it starts from its normal one.
    const brought = await placer.place(key, { state: 'restore' }, signal);
    expect(brought.ok, `Restoring it first: the placer says ${said(brought)}`).toBe(true);
    expect((await placer.read(key))?.state, 'the window before anything is asked of it').toBe(
      'normal',
    );
    // Each of the two is undone before the next: a window that was maximized comes back maximized when it is restored from the taskbar.
    const steps = [
      { ask: 'maximize', state: 'maximized' },
      { ask: 'restore', state: 'normal' },
      { ask: 'minimize', state: 'minimized' },
      { ask: 'restore', state: 'normal' },
    ] as const;
    for (const step of steps) {
      const outcome = await placer.place(key, { state: step.ask }, signal);
      expect(outcome.ok, `"${step.ask}": the placer says ${said(outcome)}`).toBe(true);
      expect(outcome.standing?.state, `the standing that "${step.ask}" comes back with`).toBe(
        step.state,
      );
      expect((await placer.read(key))?.state, `what the placer reads after "${step.ask}"`).toBe(
        step.state,
      );
    }
  });

  it('[TO-16] marks the throw-away window with a property, tells it by the mark and takes the mark off', async () => {
    const { key } = await subject();
    const marked = placer.mark(key);
    expect(marked.mark, 'SetPropW puts a property on a window of another process').toBeDefined();
    expect(placer.isThere(marked), 'GetPropW reads it back').toBe(true);
    expect(placer.isThere({ ...key, mark: (marked.mark ?? 0) + 1 }), 'another mark').toBe(false);
    placer.unmark(marked);
    expect(placer.isThere(marked), 'RemovePropW took it off').toBe(false);
    expect(placer.isThere(key), 'the window is there all the same').toBe(true);
  });

  it('[TO-16] minimizes the throw-away window quietly: the window in front stays in front, and one that is minimized while it has the keys hands them on', async () => {
    const { key } = await subject();
    const brought = await placer.place(key, { state: 'restore' }, signal);
    expect(brought.ok, `Restoring it first: the placer says ${said(brought)}`).toBe(true);
    const front = placer.foregroundNow();
    const outcome = await placer.place(key, { state: 'minimize', quietly: true }, signal);
    expect(outcome.ok, `Minimizing it quietly: the placer says ${said(outcome)}`).toBe(true);
    expect((await placer.read(key))?.state, 'how it stands then').toBe('minimized');
    if (front?.id === key.id) {
      expect(placer.foregroundNow()?.id, 'it had the keys, and another has them now').not.toBe(
        key.id,
      );
    } else {
      expect(placer.foregroundNow(), 'the window that was in front is in front still').toEqual(
        front,
      );
    }
  });

  it('[TO-10] puts the window back by its token after it was moved', async () => {
    const { key } = await subject();
    const brought = await placer.place(key, { state: 'restore' }, signal);
    expect(brought.ok, `Restoring it first: the placer says ${said(brought)}`).toBe(true);
    const before = await stillStanding(key);
    if (before === null) {
      throw new Error(
        'The placer cannot read the throw-away window: there is no token to put it back by.',
      );
    }
    expect(before.state, 'the window before it is moved').toBe('normal');
    // A place and a size that are not the ones that it has: what is put back is the size as well as the place.
    const elsewhere: Rect = {
      x: before.frame.x + 120,
      y: before.frame.y + 80,
      width: before.frame.width - 100,
      height: before.frame.height - 60,
    };
    const moved = await placer.place(key, { rect: elsewhere }, signal);
    expect(moved.ok, `Moving it: the placer says ${said(moved)}`).toBe(true);
    expect(
      moved.ok && !edgesWithin(moved.standing.frame, before.frame),
      'the window has to have left its place for the token to have something to put back',
    ).toBe(true);
    const back = await placer.restore(key, before.token, signal);
    expect(
      back.ok,
      `Putting it back by its token: the placer says ${said(back)}. If it says "failed", the call that puts a window back (SetWindowPlacement, made by koffi on a worker thread) did not answer within a second and a half, or ended with an error.`,
    ).toBe(true);
    const after = await stillStanding(key);
    expect(after?.state, 'how the window stands after it was put back').toBe(before.state);
    expect(
      after !== null && edgesWithin(after.frame, before.frame),
      `After the token the window is at ${describeRect(after?.frame)} (its rectangle: ${describeRect(after?.rect)}), and it was at ${describeRect(before.frame)} (${describeRect(before.rect)}).`,
    ).toBe(true);
  });

  it('[TO-10] puts a window that was maximized and then minimized in a place: it is brought back to its normal state first, and lands where it was asked (within 2 px)', async () => {
    const { key } = await subject();
    const brought = await placer.place(key, { state: 'restore' }, signal);
    expect(brought.ok, `Restoring it first: the placer says ${said(brought)}`).toBe(true);
    // The monitor is asked while the window is on it, and not minimized.
    const area = await workAreaOf(key.id);
    const target: Rect = {
      x: area.x + Math.floor(area.width / 2),
      y: area.y,
      width: Math.floor(area.width / 2),
      height: area.height,
    };
    for (const state of ['maximize', 'minimize'] as const) {
      const outcome = await placer.place(key, { state }, signal);
      expect(outcome.ok, `"${state}": the placer says ${said(outcome)}`).toBe(true);
    }
    expect((await placer.read(key))?.state, 'the window after it was maximized and minimized').toBe(
      'minimized',
    );
    // Restored from the taskbar it comes back maximized, which is not the state that a place can be given to: it is restored once more.
    const outcome = await placer.place(key, { rect: target }, signal);
    expect(outcome.ok, `Putting it on the right half: the placer says ${said(outcome)}`).toBe(true);
    const standing = await placer.read(key);
    expect(standing?.state, 'how the window stands after it was put').toBe('normal');
    expect(
      standing !== null && edgesWithin(standing.frame, target),
      `The window is at ${describeRect(standing?.frame)}, and the right half of its monitor is ${describeRect(target)}.`,
    ).toBe(true);
  });

  manualCheck(
    '[TO-10] a window of a program that runs as administrator is reported as refused and not moved',
    {
      steps: [
        'Start Notepad as administrator (in the Start menu: right-click Notepad > Run as administrator) and put it somewhere that is not the left half of the screen. Leave File Explorer open as an ordinary window.',
        'Click the Notepad that runs as administrator, open the bar with its hotkey and type `snap this window left`.',
        'Click File Explorer, open the bar and type `tile my windows`.',
      ],
      expected:
        'To the first request the card says that Windows refused (a program that runs as administrator cannot be moved) and the window of Notepad has not moved. To the second the card says it again for Notepad, and File Explorer is arranged all the same.',
    },
  );

  manualCheck(
    '[TO-10] a window on a monitor with other scaling lands where it was asked after being moved from the other monitor',
    {
      steps: [
        'On a PC with two monitors at different scaling (for example 100% and 150%: Settings > System > Display), open Notepad on the monitor at 100%.',
        'Click it, open the bar and type `move this window to my other monitor`; measure where the visible frame of Notepad is on the monitor at 150% (a screenshot, or the ruler of Snipping Tool).',
        'Type `snap this window left` and measure again. Drag Notepad by hand back to the monitor at 100% and type `snap this window right`, and measure.',
      ],
      expected:
        'After each request the visible frame is where the words say on the monitor that the window is on, to the pixel (on the edge of the monitor and on its middle line), at both scalings. The window is not left larger or smaller than the place by the change of scaling, and the card says that it was snapped, and not that the window did not end up where it was put.',
    },
  );

  manualCheck(
    '[TO-16] focus mode does not minimize a window that has no button in the taskbar (a dialog that its program owns, a tool window)',
    {
      steps: [
        'Switch on Settings > Tools > Focus mode and Arrange my windows, and name `notepad` in Settings > Tools > Focus.',
        'Open Notepad, choose File > Open (the dialog that Notepad owns), and leave the dialog open. Open the bar and say `focus for 5 minutes`.',
        'Wait ten seconds, then look at the taskbar and at the screen.',
        'Close the dialog, and wait ten more seconds.',
      ],
      expected:
        'While the dialog is open it is not minimized and Notepad is not left blocked behind a window that cannot be found (Notepad is minimized only when the dialog is closed, or not at all while the dialog is the one that is in front). The dialog has no button in the taskbar, and nothing that focus mode does leaves a window that cannot be brought back.',
    },
  );
});
