/**
 * What rewriting and translating what was copied (TO-05) asks of Windows before it reads a copy: the probe of the clipboard is waited for, so that the very first question is answered; a copy whose program is still
 * there is read, and one that its program marked as private is not. Windows PowerShell 5.1 holds the clipboard in a process of its own and answers its messages, as an application does; the text is read by another
 * one. The model is a stand-in. Switched on by `npm run verify:windows`.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import type { ProviderInfo } from '@shared/ai/providers';
import { createClipboardWriting } from '@main/hive/tools/clipboard/writing';
import { createLazyClipboardProbe } from '@main/system/clipboardProbe';
import { manualCheck } from '../support/manual';
import { WINDOWS_POWERSHELL, WINDOWS_POWERSHELL_FLAGS } from '../support/powershell';

const enabled = process.platform === 'win32' && process.env['BEEKEEPER_WINDOWS_VERIFY'] === '1';

const TEXT = 'The meeting is moved to Friday. Please tell the team.';
const MODEL: ProviderInfo = {
  id: 'pc',
  label: 'A model on this PC',
  kind: 'openai-compatible',
  model: 'stand-in',
  local: true,
  tier: 'fast',
  capabilities: [],
  price: null,
};

const shellArguments = (script: string): string[] => [
  '-STA',
  ...WINDOWS_POWERSHELL_FLAGS,
  '-Command',
  script,
];

/** Puts a copy on the clipboard and holds it for half a minute, rendering it when it is asked for. */
function holdCopy(extra: string[] = []): ChildProcess {
  const script = [
    'Add-Type -AssemblyName System.Windows.Forms',
    '$data = New-Object System.Windows.Forms.DataObject',
    `$data.SetText('${TEXT}')`,
    ...extra,
    '[System.Windows.Forms.Clipboard]::SetDataObject($data, $false)',
    'for ($i = 0; $i -lt 300; $i++) { [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 100 }',
  ].join('; ');
  return spawn(WINDOWS_POWERSHELL, shellArguments(script), { windowsHide: true, stdio: 'ignore' });
}

const PRIVATE = [
  "$data.SetData('ExcludeClipboardContentFromMonitorProcessing', (New-Object System.IO.MemoryStream (,[byte[]](1,0,0,0))))",
];

function readText(): string {
  const result = spawnSync(WINDOWS_POWERSHELL, shellArguments('Get-Clipboard -Raw'), {
    windowsHide: true,
    encoding: 'utf8',
    timeout: 30_000,
  });
  if (result.status !== 0) throw new Error(result.stderr || 'The shell did not read the clipboard');
  return result.stdout.replace(/\r?\n$/u, '');
}

describe.skipIf(!enabled)('rewriting what was copied, over the real clipboard of Windows', () => {
  it('[TO-05] reads a copy whose program is still there, at the first question, and not one that is marked as private', async () => {
    const probe = createLazyClipboardProbe();
    let reads = 0;
    const writing = createClipboardWriting({
      probe,
      text: {
        read: () => {
          reads += 1;
          return Promise.resolve(readText());
        },
      },
      selfPid: process.pid,
      models: { choose: () => MODEL, run: async function* () {} },
      enabled: () => true,
      cloudAllowed: () => false,
      readOnly: () => false,
      isPrivate: () => false,
      audit: () => true,
    });
    const holders: ChildProcess[] = [];
    const held = async (holder: ChildProcess) => {
      holders.push(holder);
      for (let tries = 0; tries < 100 && probe.owner()?.pid !== holder.pid; tries += 1) {
        await sleep(200);
      }
      expect(probe.owner()?.pid, 'the program that copied holds the clipboard').toBe(holder.pid);
    };
    try {
      // A session in which nothing was copied yet has no number to tell (0): a copy is made first.
      spawnSync(WINDOWS_POWERSHELL, shellArguments("Set-Clipboard -Value 'before the check'"), {
        windowsHide: true,
        timeout: 30_000,
      });
      await probe.ready?.();
      expect(probe.sequence(), 'answered as soon as it is ready').not.toBeNull();

      await held(holdCopy());
      expect(await writing.prepare({ kind: 'summarize' }, { kind: 'current' })).toMatchObject({
        ok: true,
        prepared: { text: TEXT },
      });

      await held(holdCopy(PRIVATE));
      reads = 0;
      expect(await writing.prepare({ kind: 'summarize' }, { kind: 'current' })).toEqual({
        ok: false,
        reason: 'excluded',
      });
      expect(reads, 'a private copy is not read').toBe(0);
    } finally {
      for (const holder of holders) holder.kill();
    }
  });

  manualCheck('[TO-05] a model rewrites, translates and summarizes what you copied', {
    steps: [
      'Settings > AI: add a model on this PC (for example Ollama). Settings > Tools: switch on "Rewrite and translate what I copied".',
      'Copy a paragraph in Notepad, keep Notepad open and type `make what I copied more polite`, then `translate my clipboard into Hindi`, then `summarize my clipboard`.',
      'Press Copy on one answer and paste in Notepad.',
      'Copy a password with the copy button of your password manager, then type `summarize my clipboard`.',
    ],
    expected:
      'Each answer is a card that says which model wrote it and that the clipboard is unchanged; the paste after Copy is exactly the answer; for the password the bar says that the copy is left alone and no model is asked.',
  });
});
