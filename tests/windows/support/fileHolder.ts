/**
 * Another program that holds a file, so that Windows refuses what the app does to the file for as long as it is held: a throw-away
 * Windows PowerShell 5.1 that opens the file the way a program does that lets nobody else read, write or delete it
 * (`FileShare.None`, which is what a scan of an antivirus or a backup may do for a moment), says so, keeps it for a time, lets go and
 * ends. Stopping it ends that process and no other.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { WINDOWS_POWERSHELL, WINDOWS_POWERSHELL_FLAGS } from './powershell';

/**
 * ASCII only (Windows PowerShell 5.1 reads a file without a byte order mark in the code page of the PC). `held` is said once the
 * file is open and nobody else can open it, `released` once it is closed again.
 */
export const HOLDER_SCRIPT = [
  "param([string]$Path, [int]$HoldMs, [string]$Share = 'None')",
  "$ErrorActionPreference = 'Stop'",
  'try {',
  "  $stream = [System.IO.File]::Open($Path, 'Open', 'Read', $Share)",
  '} catch {',
  "  [Console]::Error.WriteLine('The file could not be held: ' + $_.Exception.Message)",
  '  exit 3',
  '}',
  "[Console]::Out.WriteLine('held')",
  '[Console]::Out.Flush()',
  'Start-Sleep -Milliseconds $HoldMs',
  '$stream.Close()',
  "[Console]::Out.WriteLine('released')",
  '[Console]::Out.Flush()',
  '',
].join('\n');

export interface FileHolder {
  /** The process that holds the file: the PowerShell that was started. */
  readonly pid: number;
  /** Settles once the file is let go (the process said so) or the process ended: it never rejects. */
  readonly released: Promise<void>;
  /** Ends the process, and no other, if it is still there, and removes the folder of its script. */
  stop: () => Promise<void>;
}

export interface HoldOptions {
  /** The shell that runs the script, and what goes before the script: Windows PowerShell 5.1. The unit tests run another one. */
  shell?: { executable: string; flags: readonly string[] };
  /** What to add to the environment of the shell. */
  env?: NodeJS.ProcessEnv;
  /** The folder in which the folder of the script is made: the temporary folder of the PC. */
  tempRoot?: string;
  /** Cold PowerShell takes a few seconds to load on a PC that has not run it lately. */
  startTimeoutMs?: number;
  /** What others may still do with the file: nothing by default; 'ReadWrite' lets them read and write it, and not delete it. */
  share?: 'None' | 'ReadWrite';
}

const START_TIMEOUT_MS = 60_000;
const EXIT_TIMEOUT_MS = 10_000;

/** Opens the file in another process and waits until it is held, for `holdMs` from then on. Windows only, unless another shell is given. */
export async function holdFile(
  path: string,
  holdMs: number,
  options: HoldOptions = {},
): Promise<FileHolder> {
  if (options.shell === undefined && process.platform !== 'win32') {
    throw new Error('A file can be held by Windows PowerShell only on Windows.');
  }
  const shell = options.shell ?? {
    executable: WINDOWS_POWERSHELL,
    flags: WINDOWS_POWERSHELL_FLAGS,
  };
  const timeoutMs = options.startTimeoutMs ?? START_TIMEOUT_MS;
  const folder = mkdtempSync(join(options.tempRoot ?? tmpdir(), 'beekeeper-verify-hold-'));
  const script = join(folder, 'hold.ps1');
  writeFileSync(script, HOLDER_SCRIPT, 'utf8');
  const child = spawn(
    shell.executable,
    [
      ...shell.flags,
      '-File',
      script,
      '-Path',
      path,
      '-HoldMs',
      String(Math.round(holdMs)),
      '-Share',
      options.share ?? 'None',
    ],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env: { ...process.env, ...options.env },
    },
  );
  const exited = new Promise<void>((resolve) => {
    child.once('close', () => {
      resolve();
    });
  });
  const lines = createInterface({ input: child.stdout });
  let err = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    err += chunk;
  });
  const released = new Promise<void>((resolve) => {
    lines.on('line', (line) => {
      if (line.trim() === 'released') resolve();
    });
    void exited.then(resolve);
  });
  // Only this process is ended, through the handle that Node keeps of it: never a process that came by its number later.
  const end = async (): Promise<void> => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    // The timer does not keep the process of the test alive once the process is gone.
    await Promise.race([exited, sleep(EXIT_TIMEOUT_MS, undefined, { ref: false })]);
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  };
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(
          new Error(
            `The file was not held within ${String(timeoutMs / 1000)} seconds. PowerShell said: ${err}`,
          ),
        );
      }, timeoutMs);
      lines.on('line', (line) => {
        if (line.trim() === 'held') {
          clearTimeout(timer);
          resolve();
        }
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
            `PowerShell ended with ${String(code)} before the file was held. It said: ${err}`,
          ),
        );
      });
    });
    if (child.pid === undefined) {
      throw new Error('PowerShell was started and has no process number.');
    }
    return { pid: child.pid, released, stop: end };
  } catch (error) {
    await end();
    throw error;
  }
}
