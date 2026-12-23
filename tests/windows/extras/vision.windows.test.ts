/**
 * The program in front, told to the planner of the Queen (VI-12), on Windows: the real window probe reads the window that has the keys at once, and tells a folder window of File Explorer (by
 * the name of its class) from the desktop and the taskbar, which run in the same program and are no program that the user opened. The folder window that is opened for it is of a temporary folder of
 * its own, closed and removed after. The rest (the switch, Guardian's word, what the card says) is a manual check of the packaged app. Switched on by `npm run verify:windows`.
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, describe, expect, it } from 'vitest';
import type { ProbedWindow } from '@main/hive/drive/windows';
import { programName } from '@main/system/programNames';
import { manualCheck } from '../support/manual';
import { WINDOWS_POWERSHELL, WINDOWS_POWERSHELL_FLAGS } from '../support/powershell';
import { createRealProbe, visibleWindows } from '../support/probe';

const enabled = process.platform === 'win32' && process.env['BEEKEEPER_WINDOWS_VERIFY'] === '1';

describe.skipIf(!enabled)('the program in front, as the probe of this PC tells it', () => {
  const real = createRealProbe();
  const folders: string[] = [];

  /** Closes the windows of File Explorer that show the folder. The path goes to the script in the environment, so that no name of a user can end a string of it. */
  function closeWindowsOf(folder: string): void {
    spawnSync(
      WINDOWS_POWERSHELL,
      [
        ...WINDOWS_POWERSHELL_FLAGS,
        '-Command',
        '(New-Object -ComObject Shell.Application).Windows() | Where-Object { $_.Document.Folder.Self.Path -eq $env:BK_VERIFY_FOLDER } | ForEach-Object { $_.Quit() }',
      ],
      { env: { ...process.env, BK_VERIFY_FOLDER: folder }, timeout: 30_000 },
    );
  }

  afterAll(() => {
    for (const folder of folders.splice(0)) {
      closeWindowsOf(folder);
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('[VI-12] reads the window in front at once, with its program, when the library is loaded', async () => {
    // The first ask loads the library; the read that does not wait tells nothing before it is loaded.
    await visibleWindows(real);
    const front = real.probe.foregroundNow?.() ?? null;
    expect(front, 'a window has the keys on a desktop that is not locked').not.toBeNull();
    expect(front?.app).toMatch(/\.exe$/);
  });

  it('[VI-12] tells a folder window of File Explorer by its class, and not the desktop or the taskbar', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'beekeeper-verify-vision-'));
    folders.push(folder);
    spawn('explorer.exe', [folder], { detached: true, stdio: 'ignore' }).unref();
    let found: ProbedWindow | undefined;
    for (let look = 0; look < 40 && found === undefined; look += 1) {
      await sleep(250);
      const windows = await visibleWindows(real);
      found = windows.find(
        (window) => window.app === 'explorer.exe' && window.title.includes(basename(folder)),
      );
    }
    expect(
      found,
      `a window of File Explorer that shows ${folder} within ten seconds`,
    ).toBeDefined();
    expect(found?.folder, 'its class is that of a folder window').toBe(true);
    expect(programName(found?.app ?? null)).toBe('File Explorer');
    const shell = (await visibleWindows(real)).filter(
      (window) => window.app === 'explorer.exe' && window.folder !== true,
    );
    expect(
      shell.length,
      'the taskbar is a window of File Explorer that shows no folder',
    ).toBeGreaterThan(0);
  });

  manualCheck(
    '[VI-12] the name of the program that was in front is told to a task only when the user switched it on and Guardian always allows the screen',
    {
      steps: [
        'In Settings > AI switch **Plan tasks**, **Let tasks use the screen** and **Tell tasks which program you were in** on, and set Guardian’s **Your screen** to **Always**. Start Beekeeper again and show the bar once.',
        'Click into Notepad, open the bar and ask `check which program I was just in and say it in one word, without looking at the screen`.',
        'Click the empty desktop, open the bar and ask the same.',
        'Click into a Command Prompt, open the bar and ask the same.',
        'Set Guardian’s **Your screen** to **Ask for each task**, click into Notepad and ask again.',
      ],
      expected:
        'From Notepad the answer is "Notepad" and the card of the task says "Told the model which program was in front: Notepad.". From the desktop, from the Command Prompt and with "Ask for each task" the card says nothing of a program, and the answer does not claim one.',
    },
  );
});
