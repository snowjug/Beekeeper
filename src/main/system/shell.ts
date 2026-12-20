import { failureForLog } from '@shared/failure';
import type { Logger } from '@shared/logger';
import {
  assertWindows,
  toSystemError,
  type ExecFileFn,
  type SpawnDetachedFn,
  type SystemPaths,
} from './exec';
import type { PowerShellRunner } from './powershell';
import { SystemError, type SettingsPage, type SystemApi } from './types';

export type ShellApi = Pick<
  SystemApi,
  'openSettingsPage' | 'lockWorkstation' | 'emptyRecycleBin' | 'power' | 'setDarkMode'
>;

export const SETTINGS_URIS: Readonly<Record<SettingsPage, string>> = {
  wifi: 'ms-settings:network-wifi',
  bluetooth: 'ms-settings:bluetooth',
  display: 'ms-settings:display',
  sound: 'ms-settings:sound',
};

const COMMAND_TIMEOUT_MS = 10_000;
const THEME_MODES: ReadonlySet<string> = new Set(['dark', 'light', 'toggle']);

export interface ShellApiOptions {
  runner: PowerShellRunner;
  exec: ExecFileFn;
  spawnDetached: SpawnDetachedFn;
  paths: SystemPaths;
  platform: NodeJS.Platform;
  logger: Logger;
}

/** Validates the reply of theme.ps1. */
export function parseTheme(data: unknown): 'dark' | 'light' {
  if (typeof data === 'object' && data !== null && 'mode' in data) {
    if (data.mode === 'dark' || data.mode === 'light') return data.mode;
  }
  throw new SystemError('failed', 'The theme helper returned an unexpected reply.');
}

/** Lock, settings pages, recycle bin, power and theme: small shell actions with fixed arguments. */
export function createShellApi(options: ShellApiOptions): ShellApi {
  const { runner, exec, spawnDetached, paths, platform, logger } = options;

  async function runProgram(
    file: string,
    args: readonly string[],
    what: string,
    signal?: AbortSignal,
  ): Promise<void> {
    assertWindows(platform);
    // The last look before a program is started; and a program that is running is ended when the signal aborts.
    signal?.throwIfAborted();
    try {
      await exec(file, args, {
        timeout: COMMAND_TIMEOUT_MS,
        windowsHide: true,
        ...(signal === undefined ? {} : { signal }),
      });
    } catch (error) {
      // A stop that ended the program is no failure of it: the caller is told what stopped it.
      signal?.throwIfAborted();
      const failure = toSystemError(error, what);
      logger.warn(`${what} failed`, failureForLog(failure));
      throw failure;
    }
  }

  /** The options of a helper that is told to end when the signal aborts; none for a call that has no signal. */
  const ending = (signal: AbortSignal | undefined): { signal?: AbortSignal } =>
    signal === undefined ? {} : { signal };

  return {
    async openSettingsPage(page, signal) {
      assertWindows(platform);
      const uri = SETTINGS_URIS[page] as string | undefined;
      if (uri === undefined) {
        throw new SystemError('invalid-argument', `Unknown settings page "${String(page)}".`);
      }
      // The last look before the page is handed to Windows.
      signal?.throwIfAborted();
      try {
        await spawnDetached(paths.explorer, [uri]);
      } catch (error) {
        throw toSystemError(error, 'Opening Settings');
      }
    },

    async lockWorkstation(signal) {
      await runProgram(paths.rundll32, ['user32.dll,LockWorkStation'], 'Locking the PC', signal);
    },

    async emptyRecycleBin(signal) {
      await runner.run('recycle-bin', {}, ending(signal));
    },

    async power(action, signal) {
      switch (action) {
        case 'shutdown':
          await runProgram(paths.shutdown, ['/s', '/t', '0'], 'Shutting down', signal);
          return;
        case 'restart':
          await runProgram(paths.shutdown, ['/r', '/t', '0'], 'Restarting', signal);
          return;
        case 'sleep':
          // SetSuspendState only returns after the PC woke up again, so no timeout applies.
          await runner.run('sleep', {}, { timeoutMs: 0, ...ending(signal) });
          return;
        default:
          throw new SystemError('invalid-argument', `Unknown power action "${String(action)}".`);
      }
    },

    async setDarkMode(mode, signal) {
      if (!THEME_MODES.has(mode)) {
        throw new SystemError('invalid-argument', `Unknown theme mode "${String(mode)}".`);
      }
      return parseTheme(await runner.run('theme', { Mode: mode }, ending(signal)));
    },
  };
}
