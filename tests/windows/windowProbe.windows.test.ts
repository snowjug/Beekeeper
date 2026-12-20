/**
 * The window probe of the app (which window is where: user32, dwmapi and kernel32 through koffi) asked about a window of our
 * own, the throw-away form, on Windows. Switched on by `npm run verify:windows`.
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { win32 } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, describe, expect, it } from 'vitest';
import type { ProbedWindow } from '@main/hive/drive/windows';
import { lazy } from './support/lazy';
import { WINDOWS_POWERSHELL, WINDOWS_POWERSHELL_FLAGS } from './support/powershell';
import { createRealProbe, visibleWindows } from './support/probe';
import { startThrowawayWindow, type ThrowawayWindow } from './support/throwawayWindow';

const enabled = process.platform === 'win32' && process.env['BEEKEEPER_WINDOWS_VERIFY'] === '1';

const describeWindow = (window: ProbedWindow | null): string =>
  window === null
    ? 'no window'
    : `"${window.title}" (handle ${window.id}, process ${String(window.pid)}, ${window.app ?? 'program not known'})`;

describe.skipIf(!enabled)('the real window probe, asked about a throw-away window', () => {
  const form = lazy(() => startThrowawayWindow());
  const real = createRealProbe();
  const signal = new AbortController().signal;

  afterAll(async () => {
    await (await form.made())?.stop();
  });

  async function listed(shown: ThrowawayWindow): Promise<ProbedWindow> {
    const windows = await visibleWindows(real);
    const found = windows.find((window) => window.id === shown.handle);
    if (found === undefined) {
      throw new Error(
        `The probe lists ${String(windows.length)} windows and none of them has the handle ${shown.handle} of the throw-away window (titles: ${windows.map((window) => window.title).join(' | ')}).`,
      );
    }
    return found;
  }

  it('[DR-02] lists the throw-away window with its handle, its process, its program, its title and where it is', async () => {
    const shown = await form.get();
    const found = await listed(shown);
    expect(found.id).toBe(shown.handle);
    expect(found.pid).toBe(shown.pid);
    expect(found.title).toBe(shown.title);
    // The program is the file that Windows runs the process from (powershell.exe), which the probe reads without asking the process.
    expect(found.app?.toLowerCase()).toBe('powershell.exe');
    expect(found.own).toBe(false);
    expect(found.titleCut).toBeUndefined();
    expect(found.bounds.width).toBeGreaterThan(0);
    expect(found.bounds.height).toBeGreaterThan(0);
    const windows = await visibleWindows(real);
    expect(windows.filter((window) => window.id === shown.handle)).toHaveLength(1);
  });

  it('[DR-02] tells the throw-away window at the pixel in the middle of it', async () => {
    const shown = await form.get();
    const { bounds } = await listed(shown);
    const middle = {
      x: Math.floor(bounds.x + bounds.width / 2),
      y: Math.floor(bounds.y + bounds.height / 2),
    };
    let answer = await real.probe.at(middle, signal);
    if (answer?.id !== shown.handle) {
      // Nothing is brought to the front: a moment is given to what moved over it, and it is asked once more.
      await sleep(500, undefined, { ref: false });
      answer = await real.probe.at(middle, signal);
    }
    expect(
      answer?.id,
      `At (${String(middle.x)}, ${String(middle.y)}), the middle of the throw-away window "${shown.title}" (handle ${shown.handle}), the probe says ${describeWindow(answer)}. If a window of another program covers the middle, move it away and run the checks again; if nothing covers it, the call that asks Windows which window is at a pixel (WindowFromPhysicalPoint, through koffi) is wrong.`,
    ).toBe(shown.handle);
    expect(answer?.pid).toBe(shown.pid);
    expect(answer?.title).toBe(shown.title);
    expect(answer?.own).toBe(false);
  });

  it('[DR-02] tells the program that a process runs, by the process alone: the same name that a window of it is told by, and nothing for what is no process', async () => {
    const shown = await form.get();
    const found = await listed(shown);
    // What a window shows that belongs to another process than its own (a web view) is judged by the program of that process,
    // which has no window of its own on the list: it is asked for by its number.
    expect(await real.probe.program?.(shown.pid, signal)).toBe(found.app);
    expect(await real.probe.program?.(process.pid, signal)).toBe(
      win32.basename(process.execPath).toLowerCase(),
    );
    expect(await real.probe.program?.(0, signal)).toBeNull();
  });

  it('[VI-10] tells the program that a process runs when it began before the moment that it is asked since, and nothing when it began after: the number may belong to another program by then', async () => {
    // A throw-away process of our own, whose time of birth is known to within the time that it takes to start it.
    const before = Date.now();
    const child = spawn(
      WINDOWS_POWERSHELL,
      [...WINDOWS_POWERSHELL_FLAGS, '-Command', 'Start-Sleep -Seconds 120'],
      { stdio: 'ignore', windowsHide: true },
    );
    try {
      await once(child, 'spawn');
      const after = Date.now();
      const { pid } = child;
      if (pid === undefined)
        throw new Error('Windows PowerShell was started and has no process number.');
      expect(await real.probe.program?.(pid, signal)).toBe('powershell.exe');
      // The process began between `before` and `after` by the clock of this PC: a moment well before it, and one well after it.
      expect(
        await real.probe.program?.(pid, signal, before - 5_000),
        `The process ${String(pid)} began after ${new Date(before).toISOString()}, so that asked since five seconds before that the probe must say nothing of it. If it says powershell.exe the time that Windows gives for the start of a process (GetProcessTimes, a count of 100 nanoseconds from 1601) is not read right.`,
      ).toBeNull();
      expect(
        await real.probe.program?.(pid, signal, after + 5_000),
        `The process ${String(pid)} began before ${new Date(after).toISOString()}, so that asked since five seconds after that the probe must name its program. If it says nothing, the time that Windows gives for the start of a process is not read right.`,
      ).toBe('powershell.exe');
    } finally {
      child.kill();
    }
  });
});
