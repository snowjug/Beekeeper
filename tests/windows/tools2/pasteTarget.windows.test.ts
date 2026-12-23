/**
 * What TO-18 (pasting what was copied or selected into another app) asks of Windows: the class of a window, by which a console is never pasted into whatever program runs in it, whether a program runs as
 * administrator, and Ctrl+C in the window in front, which copies what is selected there. A console window and a form of our own are opened (and closed again). Switched on by `npm run verify:windows`.
 */
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { checkPasteTarget } from '@shared/hive/tools/clipboard/transfer';
import type { ProbedWindow, WindowProbe } from '@main/hive/drive/windows';
import { createLazyPasteTarget } from '@main/system/pasteTarget';
import { createLazyWindowProbe } from '@main/system/windowProbe';
import { manualCheck } from '../support/manual';
import { WINDOWS_POWERSHELL, WINDOWS_POWERSHELL_FLAGS } from '../support/powershell';

const enabled = process.platform === 'win32' && process.env['BEEKEEPER_WINDOWS_VERIFY'] === '1';
const TITLE = 'beekeeper verify paste console';
const COPY_TITLE = 'beekeeper verify copy form';

function runShell(script: string): string {
  const result = spawnSync(
    WINDOWS_POWERSHELL,
    ['-STA', ...WINDOWS_POWERSHELL_FLAGS, '-Command', script],
    {
      windowsHide: true,
      encoding: 'utf8',
      timeout: 30_000,
    },
  );
  if (result.status !== 0) throw new Error(result.stderr || `The shell did not run: ${script}`);
  return result.stdout;
}

/** Looks for a window by its title for a while: the program that shows it takes a moment to start. */
async function windowTitled(probe: WindowProbe, title: string): Promise<ProbedWindow | undefined> {
  let window: ProbedWindow | undefined;
  for (let tries = 0; tries < 100 && window === undefined; tries += 1) {
    await sleep(200);
    const windows = await probe.visible(new AbortController().signal);
    window = windows?.find((candidate) => candidate.title.includes(title));
  }
  return window;
}

describe.skipIf(!enabled)('pasting into another app, over the real windows of Windows', () => {
  it('[TO-18] tells a console window by its class, which is never pasted into, and reads the elevation of its own process', async () => {
    const probe = createLazyWindowProbe({ selfPid: process.pid, ownImages: () => [] });
    const target = createLazyPasteTarget();
    await target.ready();
    expect(target.blocksInput({ pid: process.pid }), 'its own process').toBe(false);

    // A console window of its own: `Start-Process` gives one (a detached child of Node has none at all).
    const started = runShell(
      `(Start-Process -FilePath cmd.exe -ArgumentList '/k','title ${TITLE}' -PassThru).Id`,
    ).trim();
    try {
      const window = await windowTitled(probe, TITLE);
      expect(window, 'the console window is on the screen').toBeDefined();
      if (window === undefined) return;
      const windowClass = target.classOf(window);
      expect(windowClass, 'the class of the console window').not.toBeNull();
      expect(
        checkPasteTarget({ app: 'python.exe', windowClass, own: false }, 'one line'),
        `a console is told by its class (${String(windowClass)})`,
      ).toBe('terminal');
    } finally {
      // `taskkill /t` ends the console and what it started.
      spawnSync('taskkill', ['/pid', started, '/t', '/f'], { windowsHide: true });
    }
  });

  it('[TO-18] presses Ctrl+C in the window in front, which copies what is selected there', async (context) => {
    const probe = createLazyWindowProbe({ selfPid: process.pid, ownImages: () => [] });
    const target = createLazyPasteTarget();
    await target.ready();
    const script = [
      'Add-Type -AssemblyName System.Windows.Forms',
      '$form = New-Object System.Windows.Forms.Form',
      `$form.Text = '${COPY_TITLE}'`,
      '$box = New-Object System.Windows.Forms.TextBox',
      "$box.Text = 'copy me across'",
      '$form.Controls.Add($box)',
      '$form.Add_Shown({ $form.Activate(); $box.Focus(); $box.SelectAll() })',
      '[System.Windows.Forms.Application]::Run($form)',
    ].join('; ');
    runShell("Set-Clipboard -Value 'something else'");
    // Not hidden: a shell that is started hidden shows its first window, which is the form, hidden too.
    const form = spawn(
      WINDOWS_POWERSHELL,
      ['-STA', ...WINDOWS_POWERSHELL_FLAGS, '-Command', script],
      {
        stdio: 'ignore',
      },
    );
    try {
      const window = await windowTitled(probe, COPY_TITLE);
      expect(window, 'the form is on the screen').toBeDefined();
      if (window === undefined) return;
      if (probe.foregroundNow?.()?.id !== window.id) {
        await probe.activate(window, new AbortController().signal);
        await sleep(500);
      }
      // Windows may keep the keys where they were from a process that does not have them: nothing is proved then.
      if (probe.foregroundNow?.()?.id !== window.id)
        context.skip('The form did not come to the front.');
      const outcome = await target.copyKeys(() => probe.foregroundNow?.()?.id === window.id);
      expect(outcome).toEqual({ status: 'ok' });
      let copied = '';
      for (let tries = 0; tries < 20 && copied !== 'copy me across'; tries += 1) {
        await sleep(200);
        copied = runShell('Get-Clipboard -Raw').replace(/\r?\n$/u, '');
      }
      expect(copied, 'what was selected in the form').toBe('copy me across');
    } finally {
      form.kill();
    }
  });

  manualCheck('[TO-18] what was copied is pasted into the app that you name, after your yes', {
    steps: [
      'Settings > Tools: switch on "Paste into other apps". Open Notepad and an empty Word document, and copy a sentence in Notepad.',
      'Click in the Word document, open the bar and type `paste what I copied into Word`, then press Paste.',
      'Ask to paste into a Command Prompt, into File Explorer and into your password manager.',
    ],
    expected:
      'The card names Word and shows the sentence; after Paste the sentence is in the document where the cursor was and the bar says "Sent to winword"; the other three are refused and nothing is typed anywhere.',
  });
});
