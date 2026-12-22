/**
 * What TO-18 (pasting what was copied into another app) asks of Windows: the class of a window, by which a console is never pasted into whatever program runs in it, and whether a program runs as administrator.
 * A console window of our own is opened (and closed again), and no key is sent to it. Switched on by `npm run verify:windows`.
 */
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { checkPasteTarget } from '@shared/hive/tools/clipboard/transfer';
import type { ProbedWindow } from '@main/hive/drive/windows';
import { createLazyPasteTarget } from '@main/system/pasteTarget';
import { createLazyWindowProbe } from '@main/system/windowProbe';
import { manualCheck } from '../support/manual';

const enabled = process.platform === 'win32' && process.env['BEEKEEPER_WINDOWS_VERIFY'] === '1';
const TITLE = 'beekeeper verify paste console';

describe.skipIf(!enabled)('pasting into another app, over the real windows of Windows', () => {
  it('[TO-18] tells a console window by its class, which is never pasted into, and reads the elevation of its own process', async () => {
    const probe = createLazyWindowProbe({ selfPid: process.pid, ownImages: () => [] });
    const target = createLazyPasteTarget();
    await target.ready();
    expect(target.blocksInput({ pid: process.pid }), 'its own process').toBe(false);

    // A detached console application gets a console window of its own.
    const console = spawn('cmd.exe', ['/k', `title ${TITLE}`], { detached: true, stdio: 'ignore' });
    try {
      let window: ProbedWindow | undefined;
      for (let tries = 0; tries < 100 && window === undefined; tries += 1) {
        await sleep(200);
        const windows = await probe.visible(new AbortController().signal);
        window = windows?.find((candidate) => candidate.title.includes(TITLE));
      }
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
      spawn('taskkill', ['/pid', String(console.pid), '/t', '/f'], { windowsHide: true });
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
