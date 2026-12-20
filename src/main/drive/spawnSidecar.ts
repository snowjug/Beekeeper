/**
 * Starts a program as a child process with its standard input and output as pipes, for the screen engine. This is
 * the one place that starts DeskDive: no shell, the arguments as a list, and an environment that holds only what a
 * program needs to run (nothing of Beekeeper's own, so no key or token can reach a program that was downloaded).
 */
import { spawn, type ChildProcess } from 'node:child_process';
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

/** How long a program that was asked to end gets before it is made to. */
const KILL_AFTER_MS = 2000;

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
}

function describeEnd(code: number | null, signal: NodeJS.Signals | null): string {
  if (signal !== null) return `ended by ${signal}`;
  return `exited with code ${code ?? 'unknown'}`;
}

export function createSpawnLauncher(options: SpawnLauncherOptions = {}): SidecarLauncher {
  return {
    start(binary, args): SidecarProcess {
      const outputs: Array<(text: string) => void> = [];
      const logs: Array<(text: string) => void> = [];
      const exits: Array<(reason: string) => void> = [];
      let exited: string | null = null;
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
          if (exited !== null || stdin === undefined || stdin === null || !stdin.writable) {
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
          const running = child;
          if (running === null || exited !== null) return;
          running.stdin?.destroy();
          // On Windows this is an unconditional end, not a signal that the program can catch: nothing of it runs after it.
          running.kill('SIGTERM');
          setTimeout(() => {
            if (exited === null) running.kill('SIGKILL');
          }, KILL_AFTER_MS).unref();
        },
      };
    },
  };
}
