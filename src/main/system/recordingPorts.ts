/**
 * What a recording watches on this PC (LE-01, LE-02): the windows of the programs as the window probe lists them, the volume and the brightness, and whether Windows shows apps in dark mode; and the
 * name of the installed app that starts a program. An adapter, outside the Hive and without Electron: it reads nothing of a window but its program, and changes nothing.
 */
import { execFile } from 'node:child_process';
import type { WindowProbe } from '../hive/drive/windows';
import type { RecorderPorts, SeenSettings } from '../workflows/recorder';
import type { TriggerWatchDeps } from '../workflows/triggerWatch';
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

/** Whether Windows shows apps in dark mode, or null when that cannot be read. */
export function readAppTheme(): Promise<'light' | 'dark' | null> {
  return new Promise((resolve) => {
    execFile(
      'reg.exe',
      [...APP_THEME_QUERY_ARGS],
      { windowsHide: true, timeout: 4000 },
      (error, stdout) => resolve(error ? null : parseAppTheme(stdout)),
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
    putAway: async () => (await probe.notShown?.(AbortSignal.timeout(AWAY_LIMIT_MS))) ?? [],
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
