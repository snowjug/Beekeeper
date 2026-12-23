/**
 * What the settings say, while their file cannot be read (a program has it open), of what Beekeeper does by itself on the network (c-cor aa44e55 F5, P1): the snapshot that stands for the file kept the
 * default `updates.autoUpdate: true`, so that an installation whose saved settings said that it does not update itself checked for updates 20 seconds after it started, and downloaded them. Nothing that the
 * user chose is known while the file cannot be read, so what the program does by itself on the network is off, and the saved settings are the ones that apply as soon as the file can be read.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as NodeFs from 'node:fs';
import type * as NodeFsPromises from 'node:fs/promises';
import type { UpdateState } from '@shared/ipc/types';
import type { Logger } from '@shared/logger';
import { DEFAULT_SETTINGS, type SettingsPatch } from '@shared/settings';
import { locks } from './services/lockedFiles';

const updater = vi.hoisted(() => ({ checks: 0 }));

vi.mock('electron-updater', () => ({
  autoUpdater: {
    on: (): void => undefined,
    checkForUpdates: (): Promise<{ isUpdateAvailable: boolean }> => {
      updater.checks += 1;
      return Promise.resolve({ isUpdateAvailable: false });
    },
    quitAndInstall: (): void => undefined,
  },
}));
vi.mock('node:fs', async (original) => {
  const { faultyFs } = await import('./services/lockedFiles');
  return faultyFs(await original<typeof NodeFs>());
});
vi.mock('node:fs/promises', async (original) => {
  const { faultyFsPromises } = await import('./services/lockedFiles');
  return faultyFsPromises(await original<typeof NodeFsPromises>());
});

const { UpdateController } = await import('@main/updater');
const { lockedSettings, SettingsStore } = await import('@main/services/settingsStore');

const FIRST_CHECK_MS = 20_000;
const SIX_HOURS_MS = 6 * 60 * 60 * 1000;

let dir: string;

const quiet = (): Logger => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'beekeeper-updates-locked-'));
  locks.reset();
  updater.checks = 0;
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 21, 12));
  // A file that is held when the store starts is waited for, half a second in all: no test waits for it.
  vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out');
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  locks.reset();
  rmSync(dir, { recursive: true, force: true });
});

/** The file of the settings of a user who chose, written by a store that is let go of. */
function kept(patch: SettingsPatch): string {
  const filePath = join(dir, 'settings.json');
  const first = new SettingsStore({ filePath, debounceMs: 1, logger: quiet() });
  first.update(patch);
  first.flushSync();
  return filePath;
}

/** The updater as the program makes it: it asks the settings, as `app.ts` does, whenever it is about to check by itself. */
function updaterOver(settings: InstanceType<typeof SettingsStore>) {
  const states: UpdateState[] = [];
  const controller = new UpdateController({
    enabled: true,
    disabledReason: 'off',
    autoUpdate: () => settings.get().updates.autoUpdate,
    logger: quiet(),
    onState: (state) => states.push(state),
  });
  return { controller, states };
}

describe('the updater, while the file of the settings cannot be read', () => {
  it('does not check for updates, as the settings that the user kept say, not at the first check, not after six hours, and not after the file can be read', async () => {
    const filePath = kept({ updates: { autoUpdate: false }, general: { theme: 'dark' } });
    locks.hold('settings.json', ['read']);
    const settings = new SettingsStore({ filePath, logger: quiet() });
    const { controller, states } = updaterOver(settings);
    controller.start();

    await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS);
    expect(updater.checks).toBe(0);
    await vi.advanceTimersByTimeAsync(SIX_HOURS_MS);
    expect(updater.checks).toBe(0);

    locks.release();
    await vi.advanceTimersByTimeAsync(SIX_HOURS_MS);
    // What the user kept is back, and it says that the program does not update itself.
    expect(settings.get().general.theme).toBe('dark');
    expect(settings.get().updates.autoUpdate).toBe(false);
    expect(updater.checks).toBe(0);
    expect(states).toEqual([]);
    controller.stop();
  });

  it('does not check at the first check, whatever the user kept, and checks at the first check after the file can be read when the user kept the choice to update', async () => {
    const filePath = kept({ updates: { autoUpdate: true }, general: { theme: 'dark' } });
    locks.hold('settings.json', ['read']);
    const settings = new SettingsStore({ filePath, logger: quiet() });
    const { controller } = updaterOver(settings);
    controller.start();

    await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS);
    expect(updater.checks).toBe(0);
    expect(settings.get().updates.autoUpdate).toBe(false);

    locks.release();
    await vi.advanceTimersByTimeAsync(SIX_HOURS_MS);

    expect(settings.get().general.theme).toBe('dark');
    expect(settings.get().updates.autoUpdate).toBe(true);
    expect(updater.checks).toBe(1);
    controller.stop();
  });

  it('still checks when the user asks it to: a check that is asked for is not one that the program makes by itself', async () => {
    const filePath = kept({ updates: { autoUpdate: false }, general: { theme: 'dark' } });
    locks.hold('settings.json', ['read']);
    const settings = new SettingsStore({ filePath, logger: quiet() });
    const { controller } = updaterOver(settings);

    await controller.check(true);

    expect(updater.checks).toBe(1);
  });
});

/** The paths ("section.name") of the settings that are switched on, as the settings are before anything is chosen. */
function switchedOn(value: unknown, path = ''): string[] {
  if (value === true) return [path];
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return [];
  return Object.entries(value as Record<string, unknown>).flatMap(([name, inner]) =>
    switchedOn(inner, path === '' ? name : `${path}.${name}`),
  );
}

function valueAt(settings: unknown, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (value, name) =>
        typeof value === 'object' && value !== null
          ? (value as Record<string, unknown>)[name]
          : undefined,
      settings,
    );
}

describe('the settings that stand for a file that cannot be read', () => {
  /**
   * Switched on by default, and off while nothing is known of what the user chose: what the program does by itself on the network or on the disk, and a permission that the user may have
   * taken back (the microphone, GU-01).
   */
  const OFF_WHILE_LOCKED = ['privacy.saveHistory', 'updates.autoUpdate', 'voice.microphoneAllowed'];
  /**
   * Switched on by default and kept on: a convenience of this PC that does nothing on the network and nothing by itself (the voice that speaks an answer is the one of this PC, since the engines
   * of the cloud are off by default; the studio shows a capture that the user took; dictation types what the user dictates on its hotkey).
   */
  const KEPT_ON = [
    'voice.ttsEnabled',
    'voice.wakeWordPauseOnBatterySaver',
    'voice.earcons',
    'capture.openStudio',
    'capture.glowFrame',
    'capture.autoSave',
    'capture.shutterSound',
    'dictation.enabled',
    'dictation.spokenPunctuation',
    'ai.azureVision',
  ];

  it('have every setting that is on by default sorted: a setting that is switched on from now on is to be said to be off while the file cannot be read, or to be a convenience that stays', () => {
    expect(switchedOn(DEFAULT_SETTINGS).sort()).toEqual([...OFF_WHILE_LOCKED, ...KEPT_ON].sort());
  });

  it.each(OFF_WHILE_LOCKED)('have %s off, whatever it is by default', (path) => {
    expect(valueAt(DEFAULT_SETTINGS, path)).toBe(true);
    expect(valueAt(lockedSettings(), path)).toBe(false);
  });

  it.each(KEPT_ON)('keep %s on: it is a convenience of this PC', (path) => {
    expect(valueAt(lockedSettings(), path)).toBe(true);
  });

  // GU-06, GU-07: what hides things from models and pictures is a restriction.
  it('have the hiding of secrets and the black-out of sensitive programs on', () => {
    expect(lockedSettings().guardian).toMatchObject({ hideSecrets: true, coverInCaptures: true });
  });

  it('keep every cloud service and every agent off, and the engines of the voice on this PC, and the questions to a language model on this PC', () => {
    const settings = lockedSettings();

    expect(settings.updates.autoUpdate).toBe(false);
    expect(settings.ai.localOnly).toBe(true);
    expect(settings.ai.useAzureSpeech).toBe(false);
    expect(settings.ai.useAzureOpenAi).toBe(false);
    expect(settings.ai.llmProviders).toEqual([]);
    expect(settings.ai.agentEnabled).toBe(false);
    expect(settings.ai.driveEnabled).toBe(false);
    expect(['natural', 'system']).toContain(settings.voice.ttsEngine);
    expect(['whisper', 'offline']).toContain(settings.voice.sttEngine);
    expect(settings.voice.wakeWord).toBe(false);
    expect(settings.memory.enabled).toBe(false);
    expect(settings.memory.useWithCloud).toBe(false);
    expect(settings.workflows).toEqual({ enabled: false, history: false, offers: false });
    expect(settings.guardian.readOnly).toBe(true);
    expect(settings.privacy.saveHistory).toBe(false);
  });

  it('are made again at each call, and changing one does not change the defaults or the next', () => {
    const first = lockedSettings();
    first.updates.autoUpdate = true;
    first.voice.earcons = false;
    first.ai.localOnly = false;

    expect(lockedSettings().updates.autoUpdate).toBe(false);
    expect(lockedSettings().voice.earcons).toBe(true);
    expect(lockedSettings().ai.localOnly).toBe(true);
    expect(DEFAULT_SETTINGS.updates.autoUpdate).toBe(true);
    expect(DEFAULT_SETTINGS.voice.earcons).toBe(true);
    expect(DEFAULT_SETTINGS.ai.localOnly).toBe(false);
  });
});
