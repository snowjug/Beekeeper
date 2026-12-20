/**
 * Starts a program as a child process with its standard input and output as pipes, for the screen engine. This is
 * the one place that starts DeskDive: no shell, the arguments as a list, and an environment that holds only what a
 * program needs to run (nothing of Beekeeper's own, so no key or token can reach a program that was downloaded).
 */
import { execFile, spawn, type ChildProcess, type ExecFileException } from 'node:child_process';
import { win32 } from 'node:path';
import type { SidecarLauncher, SidecarProcess } from '../hive/drive/sidecar';

/** What a program needs of the environment to run and to find the screen; everything else is left out. */
const ENV_ALLOW: readonly string[] = [
  'PATH',
  'PATHEXT',
  'SystemRoot',
  'windir',
  'SystemDrive',
  'ComSpec',
  'USERNAME',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'APPDATA',
  'LOCALAPPDATA',
  'ProgramData',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'TEMP',
  'TMP',
  'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE',
  'OS',
  'HOME',
  'USER',
  'LANG',
  'LC_ALL',
  'DISPLAY',
  'XAUTHORITY',
  'WAYLAND_DISPLAY',
  'XDG_RUNTIME_DIR',
  'XDG_SESSION_TYPE',
];

/** How long a program that was asked to end by a signal (where there is no taskkill) gets before it is made to. */
const KILL_AFTER_MS = 2000;
/** The longest that taskkill is waited for. */
const END_TREE_TIMEOUT_MS = 10_000;

/** What `execFile` is to the one place that runs taskkill: the file, its arguments, how, and what is told when it ended. */
export type ExecFileLike = (
  file: string,
  args: readonly string[],
  options: { windowsHide: boolean; timeout: number },
  done: (error: Error | null) => void,
) => unknown;

/**
 * taskkill ends with 128 when the process is not there (any more): it ended by itself first, and there is nothing left to
 * end. Beekeeper neither ends the program alone nor closes its input while taskkill is at work (see `kill`), so it is never
 * what made it so. What a program that ended by itself had started may run still: that takes a job object, which ends it with
 * the program.
 */
const TASKKILL_NO_SUCH_PROCESS = 128;

function nothingLeftToEnd(error: Error): boolean {
  return (error as ExecFileException).code === TASKKILL_NO_SUCH_PROCESS;
}

/**
 * Ends a process and everything that it started, by the id of the process: the signal that Node sends on Windows ends that
 * one process alone, and what it started stays, holding its files. Rejects when taskkill could not do it.
 */
export function taskkillTree(
  pid: number,
  run: ExecFileLike = execFile,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const taskkill = win32.join(env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'taskkill.exe');
  return new Promise((resolve, reject) => {
    run(
      taskkill,
      ['/PID', String(pid), '/T', '/F'],
      { windowsHide: true, timeout: END_TREE_TIMEOUT_MS },
      (error) => (error === null || nothingLeftToEnd(error) ? resolve() : reject(error)),
    );
  });
}

export function cleanEnv(
  source: NodeJS.ProcessEnv,
  extra: Readonly<Record<string, string>> = {},
): NodeJS.ProcessEnv {
  const kept: NodeJS.ProcessEnv = {};
  // Windows spells variables in any case, and a set of names that is looked up by name must do the same.
  const wanted = new Set(ENV_ALLOW.map((name) => name.toLowerCase()));
  for (const [name, value] of Object.entries(source)) {
    if (value !== undefined && wanted.has(name.toLowerCase())) kept[name] = value;
  }
  return { ...kept, ...extra };
}

export interface SpawnLauncherOptions {
  /** Where the variables come from. Default: this process. */
  env?: NodeJS.ProcessEnv;
  /** Variables to add on top, such as the display of a test. */
  extraEnv?: Readonly<Record<string, string>>;
  /**
   * Ends a process and everything it started, by the id of the process, or rejects when that could not be done. Default: on
   * Windows, taskkill; elsewhere none, and a signal to the process is all.
   */
  endTree?: (pid: number) => Promise<void>;
}

function describeEnd(code: number | null, signal: NodeJS.Signals | null): string {
  if (signal !== null) return `ended by ${signal}`;
  return `exited with code ${code ?? 'unknown'}`;
}

export function createSpawnLauncher(options: SpawnLauncherOptions = {}): SidecarLauncher {
  const endTree =
    options.endTree ??
    (process.platform === 'win32' ? (pid: number) => taskkillTree(pid) : undefined);
  return {
    start(binary, args): SidecarProcess {
      const outputs: Array<(text: string) => void> = [];
      const logs: Array<(text: string) => void> = [];
      const exits: Array<(reason: string) => void> = [];
      let exited: string | null = null;
      /** The end of the tree, once it was asked for: what `kill` settles with. */
      let teardown: Promise<void> | null = null;
      const finish = (reason: string): void => {
        if (exited !== null) return;
        exited = reason;
        for (const listener of exits) listener(reason);
      };

      let child: ChildProcess | null = null;
      try {
        child = spawn(binary, [...args], {
          shell: false,
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
          env: cleanEnv(options.env ?? process.env, options.extraEnv),
        });
      } catch (error) {
        const why = error instanceof Error ? error.message : 'unknown';
        queueMicrotask(() => finish(`could not start (${why})`));
      }

      if (child !== null) {
        const running = child;
        running.stdout?.setEncoding('utf8');
        running.stderr?.setEncoding('utf8');
        running.stdout?.on('data', (text: string) => {
          for (const listener of outputs) listener(text);
        });
        running.stderr?.on('data', (text: string) => {
          for (const listener of logs) listener(text);
        });
        // A pipe that closes under a write is told by the write that follows; the event itself has no one to tell.
        running.stdin?.on('error', () => undefined);
        running.on('error', (error) => finish(`could not run (${error.message})`));
        running.on('exit', (code, signal) => finish(describeEnd(code, signal)));
      }

      return {
        write(text) {
          const stdin = child?.stdin;
          // A program whose end was asked for is not written to, though its input is not closed to end it (see `kill`).
          if (
            teardown !== null ||
            exited !== null ||
            stdin === undefined ||
            stdin === null ||
            !stdin.writable
          ) {
            throw new Error('The program is not running.');
          }
          stdin.write(text);
        },
        onOutput(listener) {
          outputs.push(listener);
        },
        onLog(listener) {
          logs.push(listener);
        },
        onExit(listener) {
          exits.push(listener);
          if (exited !== null) listener(exited);
        },
        kill() {
          // Asked again while it is being done: it is the same end, and taskkill is not run twice.
          if (teardown !== null) return teardown;
          const running = child;
          if (running === null || exited !== null) return undefined;
          const { pid } = running;
          if (endTree !== undefined && pid !== undefined) {
            // Nothing is done to the program but what taskkill does to it, while taskkill is at work: not a signal, which ends this
            // process alone on Windows, and not its input closed either. DeskDive serves its input and ends when the input does,
            // and taskkill takes a moment to look at the processes: a process that has gone by then leaves taskkill none to begin
            // with (it ends with 128), which ends nothing of what the process started, and is taken for what it says, that there
            // is nothing left to end. Starting taskkill before the input is closed would not change that: taskkill is a program of
            // its own, and looks after it has started. Taskkill ends the process and what it started, and has its own time
            // (END_TREE_TIMEOUT_MS). A tree that could not be ended is ended as the process alone is, at once; and the end of it
            // fails, for whoever waits.
            teardown = new Promise<void>((resolve) => resolve(endTree(pid))).catch(
              (error: unknown) => {
                if (exited === null) running.kill('SIGKILL');
                throw error;
              },
            );
          } else {
            // Where nothing ends what a program started there is no tree to leave to a taskkill that finds no program: the input
            // is closed, which a program that serves its input takes as a request to end, and the signal follows.
            running.stdin?.destroy();
            // On Windows this is an unconditional end, not a signal that the program can catch: nothing of it runs after it.
            running.kill('SIGTERM');
            teardown = Promise.resolve();
            // A program that can catch it is made to end when it has not, in the time that it is given.
            setTimeout(() => {
              if (exited === null) running.kill('SIGKILL');
            }, KILL_AFTER_MS).unref();
          }
          // Whoever does not wait for it is not troubled by a failure of it.
          teardown.catch(() => undefined);
          return teardown;
        },
      };
    },
  };
}
