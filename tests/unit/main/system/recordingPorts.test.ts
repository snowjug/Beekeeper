import { describe, expect, it, vi } from 'vitest';
import type { ProbedWindow } from '@main/hive/drive/windows';
import {
  createRecordingPorts,
  parseAppTheme,
  readAppTheme,
  type RunProgram,
} from '@main/system/recordingPorts';
import type { AppMatch } from '@main/system/types';

// LE-02: what a recording watches, over fake windows and a fake system.

const system = {
  getVolume: () => Promise.resolve({ percent: 30, muted: false }),
  getBrightness: () => Promise.resolve(55),
  findAppsByProgram: vi.fn((program: string) =>
    Promise.resolve(
      program === 'winword.exe' ? [{ app: { name: 'Word' }, score: 1 } as AppMatch] : [],
    ),
  ),
};

describe('what a recording watches', () => {
  it('is the windows on the screen, the volume, the brightness, dark mode and the app of a program', async () => {
    const windows = vi.fn(() => Promise.resolve([{ id: '1', app: 'winword.exe' }]));
    const hidden: ProbedWindow = {
      id: '2',
      pid: 7,
      app: 'spotify.exe',
      title: '',
      bounds: { x: 0, y: 0, width: 1, height: 1 },
      own: false,
    };
    const ports = createRecordingPorts({
      windows,
      probe: { notShown: () => Promise.resolve([hidden]) },
      system,
      theme: () => Promise.resolve('dark'),
    });
    await expect(ports.windows()).resolves.toEqual([{ id: '1', app: 'winword.exe' }]);
    expect(windows).toHaveBeenCalledWith(new Set());
    await expect(ports.putAway()).resolves.toEqual([hidden]);
    await expect(ports.settings()).resolves.toEqual({
      volume: { percent: 30, muted: false },
      brightness: 55,
      theme: 'dark',
    });
    await expect(ports.appName('winword.exe')).resolves.toBe('Word');
    await expect(ports.appName('helper.exe')).resolves.toBeNull();
  });

  it('says nothing of what cannot be read', async () => {
    const ports = createRecordingPorts({
      windows: () => Promise.resolve(null),
      probe: { notShown: () => Promise.resolve(null) },
      system: {
        ...system,
        getVolume: () => Promise.reject(new Error('no audio')),
        getBrightness: () => Promise.reject(new Error('no brightness')),
      },
      theme: () => Promise.reject(new Error('no registry')),
    });
    await expect(ports.settings()).resolves.toEqual({
      volume: null,
      brightness: null,
      theme: null,
    });
    await expect(ports.putAway()).resolves.toBeNull();
  });

  it('runs reg.exe by its full path, and reads its answer (c-win 181814 F5)', async () => {
    const run = vi.fn<RunProgram>((_file, _args, _options, done) =>
      done(null, '    AppsUseLightTheme    REG_DWORD    0x0'),
    );
    await expect(readAppTheme(run, { SystemRoot: 'D:\\Win' })).resolves.toBe('dark');
    expect(run.mock.calls[0]?.[0]).toBe('D:\\Win\\System32\\reg.exe');
  });

  it('reads dark mode of the apps from the answer of the registry', () => {
    const answer = (value: string) =>
      `\r\nHKEY_CURRENT_USER\\...\\Personalize\r\n    AppsUseLightTheme    REG_DWORD    ${value}\r\n`;
    expect(parseAppTheme(answer('0x0'))).toBe('dark');
    expect(parseAppTheme(answer('0x1'))).toBe('light');
    expect(parseAppTheme('ERROR: The system was unable to find the specified registry key.')).toBe(
      null,
    );
  });
});
