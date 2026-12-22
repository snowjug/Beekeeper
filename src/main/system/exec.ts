import { execFile, spawn } from 'node:child_process';
import { win32 } from 'node:path';
import { promisify } from 'node:util';
import { SystemError } from './types';

export interface ExecFileOptions {
  /** Kills the process after this many milliseconds. 0 or undefined: no limit. */
  timeout?: number;
  /** Default true. */
  windowsHide?: boolean;
  /** Ends the process when it aborts: the call rejects as a call that was aborted does (`ABORT_ERR`), and the program does nothing more. */
  signal?: AbortSignal;
}

export interface ExecFileResult {
  stdout: string;
  stderr: string;
}

/**
 * Runs a program with an argument ARRAY (never a shell string) and resolves with its output.
 * Rejects with the Node child-process error (code, killed, stdout, stderr) on failure.
 */
export type ExecFileFn = (
  file: string,
  args: readonly string[],
  options?: ExecFileOptions,
) => Promise<ExecFileResult>;

export interface SpawnDetachedOptions {
  /** Hides the window of the started program (used for console helpers such as cmd.exe). */
  hidden?: boolean;
  /**
   * The program only hands the one that was asked for to Windows and ends (cmd.exe running `start`), so its start says
   * nothing of whether the other started. Such a launcher is waited for, for at most this many milliseconds: one that ends
   * with a code other than 0 rejects with `LauncherFailed`, and one that is still going after that is taken to have
   * started the program (it is slow, or Windows is waiting for an answer). Left out, how the program ends is not looked
   * at: Explorer ends with 1 when it worked.
   */
  launcherWaitMs?: number;
  /**
   * The arguments are the command line as it is written, and are not quoted for the program: for `cmd /s /c "..."`, whose
   * command is read by cmd and not by the program that is started, and which is quoted by whoever writes it. Without it
   * only an argument with a space in it is put in quotes, and one that has `&` in it and no space is left bare for cmd to
   * read as the end of the command.
   */
  verbatimArguments?: boolean;
  /**
   * A stop that comes while a launcher is still pending (see `launcherWaitMs`) ends the launcher, and not the program that
   * it already handed to Windows: the call rejects with the reason of the stop, and what the launcher was still to do is
   * not done. A signal that was aborted before the call starts nothing.
   */
  signal?: AbortSignal;
  /** The current folder of the started program; the one of this process when left out. */
  cwd?: string;
}

/** Starts a program that outlives Beekeeper's interest in it; resolves once it has started. */
export type SpawnDetachedFn = (
  file: string,
  args: readonly string[],
  options?: SpawnDetachedOptions,
) => Promise<void>;

/** A launcher that ended with an error: the program that it was to start did not start. */
export class LauncherFailed extends Error {
  constructor(readonly exitCode: number | null) {
    super('Windows could not start it. It may not be on this PC, or it was not allowed to start.');
    this.name = 'LauncherFailed';
  }
}

const MAX_BUFFER_BYTES = 8 * 1024 * 1024;
const execFileAsync = promisify(execFile);

export const defaultExecFile: ExecFileFn = async (file, args, options = {}) => {
  const { stdout, stderr } = await execFileAsync(file, [...args], {
    encoding: 'utf8',
    windowsHide: options.windowsHide ?? true,
    timeout: options.timeout ?? 0,
    maxBuffer: MAX_BUFFER_BYTES,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  return { stdout, stderr };
};

export const defaultSpawnDetached: SpawnDetachedFn = (file, args, options = {}) =>
  new Promise<void>((resolve, reject) => {
    const { signal, launcherWaitMs } = options;
    // Thrown in the executor, it rejects the call with the reason of the stop, and nothing is started.
    signal?.throwIfAborted();
    const child = spawn(file, [...args], {
      detached: true,
      stdio: 'ignore',
      windowsHide: options.hidden === true,
      windowsVerbatimArguments: options.verbatimArguments === true,
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    });
    let giveUp: NodeJS.Timeout | undefined;
    let over = false;
    const listening = new AbortController();
    /** The call is over, one way or the other: nothing is waited for or listened to any more. */
    const finish = (outcome: () => void): void => {
      if (over) return;
      over = true;
      clearTimeout(giveUp);
      listening.abort();
      outcome();
    };
    const started = (): void =>
      finish(() => {
        child.unref();
        resolve();
      });
    // Only the launcher is ended: what it already handed to Windows is another process, and is no concern of a stop.
    signal?.addEventListener(
      'abort',
      () =>
        finish(() => {
          child.kill();
          // The reason is handed on as it is, so that the caller can tell its own stop.
          reject(signal.reason as Error);
        }),
      { signal: listening.signal, once: true },
    );
    child.on('error', (error) => {
      finish(() => {
        reject(error);
      });
    });
    if (launcherWaitMs === undefined) {
      child.once('spawn', started);
      return;
    }
    child.once('spawn', () => {
      if (!over) giveUp = setTimeout(started, launcherWaitMs);
    });
    child.once('exit', (code) => {
      if (code === 0) started();
      else
        finish(() => {
          reject(new LauncherFailed(code));
        });
    });
  });

// ---------------------------------------------------------------------------
// Environment and well-known programs
// ---------------------------------------------------------------------------

/** Case-insensitive environment lookup (Windows variables are case-insensitive, plain objects are not). */
export function getEnv(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const direct = env[name];
  if (direct !== undefined) return direct;
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === wanted) return value;
  }
  return undefined;
}

/** Where Windows is (C:\Windows as a rule), as the environment says it. */
export function windowsHome(env: NodeJS.ProcessEnv): string {
  return getEnv(env, 'SystemRoot') ?? getEnv(env, 'windir') ?? 'C:\\Windows';
}

export interface SystemPaths {
  powershell: string;
  explorer: string;
  cmd: string;
  rundll32: string;
  shutdown: string;
  taskkill: string;
}

/** The folder of the user (`%USERPROFILE%`, else `%HOMEDRIVE%%HOMEPATH%`), where Windows starts a shell; undefined when it is not told. */
export function userFolder(env: NodeJS.ProcessEnv): string | undefined {
  const profile = getEnv(env, 'USERPROFILE');
  if (profile !== undefined && profile !== '') return profile;
  const drive = getEnv(env, 'HOMEDRIVE') ?? '';
  const path = getEnv(env, 'HOMEPATH') ?? '';
  return drive === '' || path === '' ? undefined : drive + path;
}

/**
 * Absolute paths of the Windows programs Beekeeper starts. Bare names would make CreateProcess look in
 * the application and working directories first, which lets a stray executable shadow a system tool.
 */
export function resolveSystemPaths(env: NodeJS.ProcessEnv): SystemPaths {
  const root = windowsHome(env);
  const system32 = win32.join(root, 'System32');
  return {
    powershell: win32.join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    explorer: win32.join(root, 'explorer.exe'),
    cmd: win32.join(system32, 'cmd.exe'),
    rundll32: win32.join(system32, 'rundll32.exe'),
    shutdown: win32.join(system32, 'shutdown.exe'),
    taskkill: win32.join(system32, 'taskkill.exe'),
  };
}

export function assertWindows(platform: NodeJS.Platform): void {
  if (platform !== 'win32') {
    throw new SystemError('unsupported', 'This feature is only available on Windows.');
  }
}

// ---------------------------------------------------------------------------
// Error mapping
// ---------------------------------------------------------------------------

interface ChildProcessFailure {
  code?: unknown;
  killed?: unknown;
  stderr?: unknown;
  message?: unknown;
}

function firstLine(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const line = value
    .split(/\r?\n/)
    .map((part) => part.trim())
    .find((part) => part.length > 0);
  return line === undefined ? undefined : line.slice(0, 300);
}

/** Maps a child-process failure to a SystemError; `what` names the thing that failed. */
export function toSystemError(error: unknown, what: string): SystemError {
  if (error instanceof SystemError) return error;
  const failure: ChildProcessFailure = typeof error === 'object' && error !== null ? error : {};
  if (failure.code === 'ENOENT') {
    return new SystemError('unsupported', `${what} is not available on this PC.`, { cause: error });
  }
  if (failure.killed === true || failure.code === 'ETIMEDOUT') {
    return new SystemError('timeout', `${what} took too long.`, { cause: error });
  }
  const detail = firstLine(failure.stderr) ?? firstLine(failure.message);
  return new SystemError(
    'failed',
    detail === undefined ? `${what} failed.` : `${what} failed: ${detail}`,
    {
      cause: error,
    },
  );
}
