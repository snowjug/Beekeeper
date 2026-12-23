/**
 * The questions that the smart clipboard history (TO-04) puts to Windows about the clipboard, asked of the real user32 through koffi: the number that counts the changes of the clipboard, who owns it, and whether a copy
 * names one of the formats that say that it is not to be recorded (what a password manager sets). The clipboard is set by Windows PowerShell 5.1, the shell that the app uses, in its own process, so that the one that asks
 * is not the one that copies. What the clipboard holds is never read here: the history never opens the clipboard for these questions, and neither does this check. Switched on by `npm run verify:windows`.
 */
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import type { ClipboardProbe } from '@main/hive/tools/clipboard/ports';
import { createLazyClipboardProbe } from '@main/system/clipboardProbe';
import { manualCheck } from '../support/manual';
import { WINDOWS_POWERSHELL, WINDOWS_POWERSHELL_FLAGS } from '../support/powershell';

const enabled = process.platform === 'win32' && process.env['BEEKEEPER_WINDOWS_VERIFY'] === '1';

/** What a password manager does: the text, and a format that says that the copy is not to be recorded. The shell must be a single-threaded apartment one (`-STA`) for the clipboard. */
const COPY_THAT_IS_NOT_TO_BE_RECORDED = [
  'Add-Type -AssemblyName System.Windows.Forms',
  '$data = New-Object System.Windows.Forms.DataObject',
  "$data.SetText('a copy that is not for the history')",
  "$data.SetData('ExcludeClipboardContentFromMonitorProcessing', (New-Object System.IO.MemoryStream (,[byte[]](1,0,0,0))))",
  '[System.Windows.Forms.Clipboard]::SetDataObject($data, $true)',
].join('; ');

/** The same copy that holds on to the clipboard for a while, so that the program that owns it is still there to be asked about. */
const COPY_THAT_IS_HELD = [
  'Add-Type -AssemblyName System.Windows.Forms',
  '$data = New-Object System.Windows.Forms.DataObject',
  "$data.SetText('a copy that is held')",
  '[System.Windows.Forms.Clipboard]::SetDataObject($data, $false)',
  'Start-Sleep -Seconds 20',
].join('; ');

const shellArguments = (script: string): string[] => [
  '-STA',
  ...WINDOWS_POWERSHELL_FLAGS,
  '-Command',
  script,
];

/** Runs a script in a shell of its own, and says what it said if it did not end well. */
function runShell(script: string): void {
  const result = spawnSync(WINDOWS_POWERSHELL, shellArguments(script), {
    windowsHide: true,
    encoding: 'utf8',
    timeout: 30_000,
  });
  if (result.status !== 0) {
    throw new Error(
      `The shell ended with ${String(result.status)} for "${script}": ${result.stderr || result.stdout || 'it said nothing'}`,
    );
  }
}

/** Asks again until the answer is what is wanted, for a few seconds: the probe loads its native module at the first question and tells nothing until then. */
async function until<T>(ask: () => T, wanted: (answer: T) => boolean): Promise<T> {
  let answer = ask();
  for (let tries = 0; tries < 50 && !wanted(answer); tries += 1) {
    await sleep(200, undefined, { ref: false });
    answer = ask();
  }
  return answer;
}

describe.skipIf(!enabled)('the clipboard history, over the real clipboard of Windows', () => {
  const probe: ClipboardProbe = createLazyClipboardProbe();

  it('[TO-04] counts every change of the clipboard, and says the same number while nothing changes', async () => {
    // A session in which nothing was copied yet has no number to tell (0): a copy is made first.
    runShell("Set-Clipboard -Value 'a copy before the check'");
    const first = await until(
      () => probe.sequence(),
      (number) => number !== null,
    );
    expect(
      first,
      'the number that Windows counts the changes with, read without opening the clipboard',
    ).not.toBeNull();
    runShell("Set-Clipboard -Value 'first copy of the check'");
    const second = probe.sequence();
    expect(second).not.toBeNull();
    expect(second ?? 0).toBeGreaterThan(first ?? 0);
    expect(probe.sequence(), 'nothing was copied since').toBe(second);
    runShell("Set-Clipboard -Value 'second copy of the check'");
    expect(probe.sequence() ?? 0).toBeGreaterThan(second ?? 0);
  });

  it('[TO-04] tells a copy that says that it is not to be recorded from one that does not, by the formats that it names', async () => {
    await until(
      () => probe.excluded(),
      (answer) => answer !== null,
    );
    runShell("Set-Clipboard -Value 'a plain copy of the check'");
    expect(probe.excluded(), 'a plain copy').toBe(false);
    runShell(COPY_THAT_IS_NOT_TO_BE_RECORDED);
    expect(probe.excluded(), 'a copy that names ExcludeClipboardContentFromMonitorProcessing').toBe(
      true,
    );
    runShell("Set-Clipboard -Value 'a plain copy again'");
    expect(probe.excluded(), 'a plain copy after it').toBe(false);
  });

  it('[TO-04] says which process and which program own the clipboard while the program that copied is still there', async () => {
    const holder = spawn(WINDOWS_POWERSHELL, shellArguments(COPY_THAT_IS_HELD), {
      windowsHide: true,
      stdio: 'ignore',
    });
    try {
      const owner = await until(
        () => probe.owner(),
        (answer) => answer !== null && answer.pid === holder.pid,
      );
      expect(owner?.pid, 'the process of the shell that copied').toBe(holder.pid);
      expect(owner?.app, 'the file of its program, in lower case').toBe('powershell.exe');
    } finally {
      holder.kill();
    }
  });

  manualCheck(
    '[TO-04] the history keeps what is copied while it is on, and puts it back on the clipboard',
    {
      steps: [
        'Settings > Tools: switch on "Remember what I copy". Copy a sentence in Notepad, a web address in the browser and a line of code in an editor.',
        'In the bar type `show my clipboard history`, then `copy number 2 again`, and paste in Notepad.',
        'Type `clipboard history search for http`, then `pin number 1`, then `delete number 1`.',
      ],
      expected:
        'The list shows the three copies, the newest first, each with the program it came from; "copy number 2 again" puts that copy on the clipboard and the paste is exactly it; the search lists only the address; a pinned copy stays at the top; a deleted one is gone from the list and cannot be put back.',
    },
  );

  manualCheck('[TO-04] a password manager, a secret and a program on your list are never kept', {
    steps: [
      'With "Remember what I copy" on, copy a password with the copy button of your password manager (KeePass, Bitwarden, 1Password), and copy a text that looks like a key (`sk-` followed by 32 letters and digits).',
      'Settings > Guardian > Rules for apps: add Notepad with "Never"; copy a sentence in Notepad. Copy a sentence in another program.',
      'Type `show my clipboard history`.',
    ],
    expected:
      'Only the sentence from the other program is listed: not the password, not the text that looks like a key, and nothing that Notepad copied; the list never shows the words of a copy that it left out.',
  });

  manualCheck(
    '[TO-04] a private session pauses the history, and turning it off forgets what it kept',
    {
      steps: [
        'With "Remember what I copy" on and two copies kept, start a private session (Guardian > Private session) and copy a new sentence.',
        'Type `show my clipboard history` in the private session, then end the session and ask again.',
        'Settings > Tools: switch "Remember what I copy" off and on again, then ask again.',
      ],
      expected:
        'In the private session the bar says that the history is paused and shows nothing; after it ends, the two copies are listed and the sentence copied in the session is not; after switching off and on again the list is empty, and what was on the clipboard when it was switched on is not in it.',
    },
  );
});
