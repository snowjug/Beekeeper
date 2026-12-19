/**
 * A window of our own to check the Windows adapters against: a small form, shown by Windows PowerShell 5.1 (the shell the app
 * uses), with a button, boxes of every kind that matters, and a name that hides a character. It is cheap, it needs no program
 * of the user's, and what is in it is known to the last character. It stays open until it is stopped (and closes itself after
 * a quarter of an hour if the run that started it was cut short); stopping it ends that process and no other.
 */
import { spawn } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { WINDOWS_POWERSHELL } from './powershell';

export const WINDOW_TITLE_PREFIX = 'Beekeeper verify window ';

/** What the form holds. The words here are what the checks look for, and what they must never find in what is told. */
export const FIXTURE = {
  button: { name: 'Press me' },
  plainBox: { name: 'Plain box', text: 'hello from the check' },
  password: { name: 'Plain password', text: 'hunter2-check' },
  /** The name has a character that cannot be seen (a variation selector): a person reads it as PIN. */
  pin: { name: 'P\ufe0fIN', text: '4821-check' },
  longBox: {
    name: 'Long box',
    start: 'CONFIDENTIAL-PREFIX-',
    filler: 'x',
    fillerCount: 400,
    end: '-THE-END',
  },
} as const;

/**
 * A text as an expression of PowerShell that has nothing but ASCII in it: what can be written is written, and every other
 * unit of UTF-16 is made with `[char]`. It starts with a string, because `[char]` plus a string is not a string in PowerShell.
 */
export function psString(text: string): string {
  const parts: string[] = [];
  let run = '';
  const flush = (): void => {
    if (run !== '') parts.push(`'${run}'`);
    run = '';
  };
  for (let at = 0; at < text.length; at += 1) {
    const unit = text.charCodeAt(at);
    if (unit >= 0x20 && unit < 0x7f) {
      run += text[at] === "'" ? "''" : (text[at] ?? '');
    } else {
      flush();
      parts.push(`[char]0x${unit.toString(16).toUpperCase().padStart(4, '0')}`);
    }
  }
  flush();
  if (parts.length === 0) return "''";
  const first = parts[0] ?? '';
  return first.startsWith('[') ? `'' + ${parts.join(' + ')}` : parts.join(' + ');
}

/**
 * The script of the form. ASCII only (Windows PowerShell 5.1 reads a file without a byte order mark in the code page of the PC).
 * The form is shown, centred, and not on top. Once it is shown its long box is scrolled to the end, the form is put above the
 * windows that are not on top (a window that is shown by a program that does not have the keys is put behind the one that has
 * them, and the checks ask what is at the middle of it), and one line of JSON is printed: the process, the handle of the
 * window, and the index of the first character that the long box shows.
 */
export function buildWindowScript(title: string): string {
  const long = FIXTURE.longBox;
  return [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.Windows.Forms',
    'Add-Type -AssemblyName System.Drawing',
    '[System.Windows.Forms.Application]::EnableVisualStyles()',
    '',
    '$form = New-Object System.Windows.Forms.Form',
    `$form.Text = ${psString(title)}`,
    '$form.TopMost = $false',
    '$form.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen',
    '$form.Size = New-Object System.Drawing.Size(640, 420)',
    '',
    '$button = New-Object System.Windows.Forms.Button',
    `$button.Text = ${psString(FIXTURE.button.name)}`,
    `$button.AccessibleName = ${psString(FIXTURE.button.name)}`,
    '$button.Location = New-Object System.Drawing.Point(20, 20)',
    '$button.Size = New-Object System.Drawing.Size(120, 30)',
    '$form.Controls.Add($button)',
    '',
    '$plain = New-Object System.Windows.Forms.TextBox',
    `$plain.AccessibleName = ${psString(FIXTURE.plainBox.name)}`,
    `$plain.Text = ${psString(FIXTURE.plainBox.text)}`,
    '$plain.Location = New-Object System.Drawing.Point(20, 70)',
    '$plain.Width = 300',
    '$form.Controls.Add($plain)',
    '',
    '$password = New-Object System.Windows.Forms.TextBox',
    `$password.AccessibleName = ${psString(FIXTURE.password.name)}`,
    '$password.UseSystemPasswordChar = $true',
    `$password.Text = ${psString(FIXTURE.password.text)}`,
    '$password.Location = New-Object System.Drawing.Point(20, 110)',
    '$password.Width = 300',
    '$form.Controls.Add($password)',
    '',
    '$pin = New-Object System.Windows.Forms.TextBox',
    `$pin.AccessibleName = ${psString(FIXTURE.pin.name)}`,
    `$pin.Text = ${psString(FIXTURE.pin.text)}`,
    '$pin.Location = New-Object System.Drawing.Point(20, 150)',
    '$pin.Width = 300',
    '$form.Controls.Add($pin)',
    '',
    '$long = New-Object System.Windows.Forms.TextBox',
    `$long.AccessibleName = ${psString(long.name)}`,
    `$long.Text = ${psString(long.start)} + (${psString(long.filler)} * ${String(long.fillerCount)}) + ${psString(long.end)}`,
    '$long.Location = New-Object System.Drawing.Point(20, 190)',
    '$long.Width = 140',
    '$form.Controls.Add($long)',
    '',
    '$form.Add_Shown({',
    '  try {',
    '    $long.SelectionStart = $long.Text.Length',
    '    $long.ScrollToCaret()',
    '    $form.TopMost = $true',
    '    $form.TopMost = $false',
    '    $first = -1',
    '    try { $first = $long.GetCharIndexFromPosition((New-Object System.Drawing.Point(3, 6))) } catch { }',
    `    [Console]::Out.WriteLine('{"pid":' + $PID + ',"handle":"' + $form.Handle.ToInt64() + '","firstVisible":' + $first + '}')`,
    '    [Console]::Out.Flush()',
    '  } catch {',
    `    [Console]::Error.WriteLine('The form could not be set up: ' + $_.Exception.Message)`,
    '    $form.Close()',
    '  }',
    '})',
    '',
    '$timer = New-Object System.Windows.Forms.Timer',
    '$timer.Interval = 900000',
    '$timer.Add_Tick({ $form.Close() })',
    '$timer.Start()',
    '',
    '[System.Windows.Forms.Application]::Run($form)',
    '',
  ].join('\n');
}

export interface ThrowawayWindow {
  /** The process that owns the window: the PowerShell that was started. */
  readonly pid: number;
  /** The handle of the window, as the window probe writes it: decimal. */
  readonly handle: string;
  readonly title: string;
  /**
   * The index of the first character of the long box that is in view: above 0 when it was scrolled to its end, 0 when it was
   * not, and -1 when it could not be told.
   */
  readonly firstVisible: number;
  /** Ends the process of the window, and no other, and removes the folder of its script. */
  stop: () => Promise<void>;
}

/** Cold PowerShell and Windows Forms take a few seconds to load on a PC that has not run them lately. */
const START_TIMEOUT_MS = 60_000;
const EXIT_TIMEOUT_MS = 10_000;

interface Shown {
  pid: number;
  handle: string;
  firstVisible: number;
}

function shownBy(line: string): Shown | null {
  try {
    const found = JSON.parse(line) as Record<string, unknown>;
    const { pid, handle, firstVisible } = found;
    if (
      typeof pid === 'number' &&
      Number.isSafeInteger(pid) &&
      pid > 0 &&
      typeof handle === 'string' &&
      /^[1-9][0-9]{0,14}$/.test(handle)
    ) {
      return { pid, handle, firstVisible: typeof firstVisible === 'number' ? firstVisible : -1 };
    }
  } catch {
    // A line that is not the JSON that was waited for (a notice of the shell) is not it.
  }
  return null;
}

export interface StartOptions {
  /** The shell that runs the script, and what goes before the script: Windows PowerShell 5.1, started as the checks need it. */
  shell?: { executable: string; flags: readonly string[] };
  /** The script to run, given the title of the window: the script of the form. The unit tests run another one. */
  script?: (title: string) => string;
  /** What to add to the environment of the shell. */
  env?: NodeJS.ProcessEnv;
  /** The folder in which the folder of the script is made: the temporary folder of the PC. */
  tempRoot?: string;
  startTimeoutMs?: number;
}

/** Opens the window and waits until it is shown. Windows only, unless another shell is given. */
export async function startThrowawayWindow(options: StartOptions = {}): Promise<ThrowawayWindow> {
  if (options.shell === undefined && process.platform !== 'win32') {
    throw new Error('A window of PowerShell can be opened only on Windows.');
  }
  const shell = options.shell ?? {
    executable: WINDOWS_POWERSHELL,
    flags: ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass'],
  };
  const timeoutMs = options.startTimeoutMs ?? START_TIMEOUT_MS;
  const folder = mkdtempSync(join(options.tempRoot ?? tmpdir(), 'beekeeper-verify-'));
  const title = `${WINDOW_TITLE_PREFIX}${String(randomInt(100_000, 1_000_000))}`;
  const script = join(folder, 'window.ps1');
  writeFileSync(script, (options.script ?? buildWindowScript)(title), 'utf8');
  const child = spawn(shell.executable, [...shell.flags, '-File', script], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ...options.env },
  });
  const exited = new Promise<void>((resolve) => {
    child.once('exit', () => {
      resolve();
    });
  });
  // Only this process is ended, through the handle that Node keeps of it: never a process that came by its number later.
  const end = async (): Promise<void> => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    // The timer does not keep the process of the test alive once the window is gone.
    await Promise.race([exited, sleep(EXIT_TIMEOUT_MS, undefined, { ref: false })]);
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  };
  try {
    const shown = await new Promise<Shown>((resolve, reject) => {
      let out = '';
      let err = '';
      const timer = setTimeout(() => {
        reject(
          new Error(
            `The window was not shown within ${String(timeoutMs / 1000)} seconds. PowerShell said: ${err}${out}`,
          ),
        );
      }, timeoutMs);
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        out += chunk;
        for (const line of out.split(/\r?\n/)) {
          const found = shownBy(line.trim());
          if (found !== null) {
            clearTimeout(timer);
            resolve(found);
            return;
          }
        }
      });
      child.stderr.on('data', (chunk: string) => {
        err += chunk;
      });
      child.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      // After the last of its output has been read, so that what it printed before it ended is not lost.
      child.once('close', (code) => {
        clearTimeout(timer);
        reject(
          new Error(
            `PowerShell ended with ${String(code)} before the window was shown. It said: ${err}${out}`,
          ),
        );
      });
    });
    if (shown.pid !== child.pid) {
      throw new Error(
        `The window belongs to the process ${String(shown.pid)}, not to the PowerShell that was started (${String(child.pid)}).`,
      );
    }
    return { ...shown, title, stop: end };
  } catch (error) {
    await end();
    throw error;
  }
}
