/**
 * What a recording watches on this PC (LE-01, LE-02): the windows of the programs as the window probe lists them, the volume and the brightness, and whether Windows shows apps in dark mode; and the
 * name of the installed app that starts a program. An adapter, outside the Hive and without Electron: it reads nothing of a window but its program, and changes nothing.
 */
import { execFile } from 'node:child_process';
import { win32 } from 'node:path';
import type { WindowProbe } from '../hive/drive/windows';
import type { RecorderPorts, SeenSettings } from '../workflows/recorder';
import type { TriggerWatchDeps } from '../workflows/triggerWatch';
import { windowsHome } from './exec';
import type { SystemApi } from './types';

/** How long the probe may take to list the windows that are put away. */
const AWAY_LIMIT_MS = 5_000;

export const APP_THEME_QUERY_ARGS = [
  'query',
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize',
  '/v',
  'AppsUseLightTheme',
] as const;

/** Parses `reg query ... /v AppsUseLightTheme` output; null when it does not say. */
export function parseAppTheme(regOutput: string): 'light' | 'dark' | null {
  const match = /AppsUseLightTheme\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(regOutput);
  if (!match?.[1]) return null;
  return Number.parseInt(match[1], 16) === 0 ? 'dark' : 'light';
}

/** Runs a program and gives what it printed; a test gives its own. */
export type RunProgram = (
  file: string,
  args: string[],
  options: { windowsHide: boolean; timeout: number },
  done: (error: unknown, stdout: string) => void,
) => void;

const runProgram: RunProgram = (file, args, options, done) => {
  execFile(file, args, options, done);
};

/** Whether Windows shows apps in dark mode, or null when that cannot be read. */
export function readAppTheme(
  run: RunProgram = runProgram,
  env: NodeJS.ProcessEnv = process.env,
): Promise<'light' | 'dark' | null> {
  // By its full path: a bare name is looked for in the folder of the app and the working folder before Windows' own.
  const reg = win32.join(windowsHome(env), 'System32', 'reg.exe');
  return new Promise((resolve) => {
    run(reg, [...APP_THEME_QUERY_ARGS], { windowsHide: true, timeout: 4000 }, (error, stdout) =>
      resolve(error ? null : parseAppTheme(stdout)),
    );
  });
}

export interface RecordingPortsDeps {
  windows: TriggerWatchDeps['windows'];
  probe: Pick<WindowProbe, 'notShown'>;
  system: Pick<SystemApi, 'getVolume' | 'getBrightness' | 'findAppsByProgram'>;
  theme?: () => Promise<'light' | 'dark' | null>;
}

export function createRecordingPorts({
  windows,
  probe,
  system,
  theme = readAppTheme,
}: RecordingPortsDeps): RecorderPorts {
  return {
    windows: () => windows(new Set()),
    putAway: async () =>
      probe.notShown === undefined ? [] : probe.notShown(AbortSignal.timeout(AWAY_LIMIT_MS)),
    settings: async (): Promise<SeenSettings> => {
      const [volume, brightness, seen] = await Promise.all([
        system.getVolume().then(
          ({ percent, muted }) => ({ percent, muted }),
          () => null,
        ),
        system.getBrightness().catch(() => null),
        theme().catch(() => null),
      ]);
      return { volume, brightness, theme: seen };
    },
    appName: async (program) => (await system.findAppsByProgram(program, 1))[0]?.app.name ?? null,
  };
}
