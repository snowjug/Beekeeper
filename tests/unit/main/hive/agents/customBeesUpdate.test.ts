/**
 * The IPC call that changes the settings, for the bees that the user made (AG-14): what turns a bee off or takes its tools away restricts, so a change of the list is on disk before the page is told that it
 * was made (a write that fails would bring the bee back, at the next start, with the tools that were taken away), and the page is told when it could not be. A change of anything else of the AI section
 * is not waited for. The same as `settingsUpdateMemory.test.ts`, for this list.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CustomBee } from '@shared/hive/agents/custom';
import type { SettingsPatch } from '@shared/settings';
import type { AppContext } from '@main/context';
import type { IpcRouter } from '@main/ipc/router';
import { SettingsStore } from '@main/services/settingsStore';
import { createFakeLogger } from '../../commands/helpers';

vi.mock('electron', () => ({
  app: { getVersion: () => '1.0.0' },
  clipboard: { writeText: vi.fn() },
  nativeTheme: { shouldUseDarkColors: false },
  screen: {},
  shell: { openExternal: vi.fn(), openPath: vi.fn() },
}));

const { registerCoreHandlers } = await import('@main/ipc/handlers');

type Handler = (input: unknown, caller: unknown) => unknown;

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'beekeeper-bees-settings-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const bee = (extra: Partial<CustomBee> = {}): CustomBee => ({
  id: 'bk3j9x',
  name: 'Standup',
  purpose: 'Writes my standup.',
  prompt: '',
  kits: ['calc', 'launch'],
  maxSteps: 4,
  enabled: true,
  ...extra,
});

function register(settings: { update(patch: SettingsPatch): unknown; flush(): Promise<boolean> }) {
  const handlers = new Map<string, Handler>();
  const router = {
    handle: (channel: string, handler: Handler) => {
      handlers.set(channel, handler);
    },
  };
  const view = { view: 'of the settings' };
  const ctx = {
    logger: createFakeLogger(),
    models: { onProgress: vi.fn(), getStatus: vi.fn() },
    settings,
    settingsView: () => view,
  } as unknown as AppContext;
  registerCoreHandlers(router as unknown as IpcRouter, ctx);
  const call = (input: SettingsPatch): Promise<unknown> => {
    const handler = handlers.get('settings:update');
    if (!handler) throw new Error('no handler for settings:update');
    return Promise.resolve(handler(input, { role: 'settings', sender: {} }));
  };
  return { call, view };
}

const onDisk = (filePath: string): CustomBee[] =>
  (JSON.parse(readFileSync(filePath, 'utf8')) as { ai: { customBees: CustomBee[] } }).ai.customBees;

describe('settings:update for what a task may read', () => {
  it.each([
    ['the reading of pages switched off', { ai: { agentReadPages: false } }],
    ['the reading of the project switched off', { ai: { agentDeveloper: false } }],
    ['the project folder taken away', { ai: { developerFolder: '' } }],
    ['the changes of the project switched off', { ai: { agentDeveloperEdits: false } }],
    ['the test command taken away', { ai: { developerTestCommand: '' } }],
    ['the plug-ins switched off', { ai: { agentPlugins: false } }],
    ['the Guardian Bee switched on', { ai: { guardianReview: 'every' as const } }],
    ['the Guardian Bee made required', { ai: { guardianReviewRequired: true } }],
  ])('is on disk before the page is told: %s', async (_label, patch: SettingsPatch) => {
    const settings = { update: vi.fn(), flush: vi.fn(() => Promise.resolve(false)) };

    await expect(register(settings).call(patch)).rejects.toThrow(/could not save that setting/);

    expect(settings.update).toHaveBeenCalledWith(patch);
    expect(settings.flush).toHaveBeenCalledTimes(1);
  });
});

describe('settings:update for the bees of the user', () => {
  it('writes the settings to disk before it answers a change of the list, and not for any other change of the AI section', async () => {
    const order: string[] = [];
    let written: (saved: boolean) => void = () => undefined;
    const settings = {
      update: vi.fn(() => {
        order.push('update');
      }),
      flush: vi.fn(() => {
        order.push('flush');
        return new Promise<boolean>((resolve) => {
          written = resolve;
        });
      }),
    };
    const { call, view } = register(settings);
    let answered = false;
    const answer = call({ ai: { customBees: [] } }).then((result) => {
      answered = true;
      return result;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(order).toEqual(['update', 'flush']);
    expect(answered).toBe(false);
    written(true);
    expect(await answer).toBe(view);

    const quiet = { update: vi.fn(), flush: vi.fn(() => Promise.resolve(true)) };
    expect(await register(quiet).call({ ai: { agentMaxSteps: 12 } })).toEqual(view);
    expect(quiet.flush).not.toHaveBeenCalled();
  });

  it('says so, and keeps the bee as it is for now, when the disk does not take the change that turns it off', async () => {
    writeFileSync(join(dir, 'a-file-in-the-way'), 'x', 'utf8');
    const filePath = join(dir, 'a-file-in-the-way', 'settings.json');
    const settings = new SettingsStore({
      filePath,
      logger: createFakeLogger(),
      retryMs: 3_600_000,
    });
    settings.update({ ai: { customBees: [bee()] } });
    const { call } = register(settings);

    await expect(call({ ai: { customBees: [bee({ enabled: false })] } })).rejects.toThrow(
      /could not save that setting/,
    );

    // The restriction holds in this session: the bee is off, though it may come back at the next start.
    expect(settings.get().ai.customBees[0]?.enabled).toBe(false);
  });

  it('writes what the disk did not take when the same change is sent again and the disk takes it now: the second request is the one that makes it safe', async () => {
    const blocker = join(dir, 'a-file-in-the-way');
    writeFileSync(blocker, 'x', 'utf8');
    const filePath = join(blocker, 'settings.json');
    const settings = new SettingsStore({
      filePath,
      logger: createFakeLogger(),
      retryMs: 3_600_000,
    });
    settings.update({ ai: { customBees: [bee()] } });
    const { call, view } = register(settings);
    await expect(call({ ai: { customBees: [bee({ enabled: false })] } })).rejects.toThrow(
      /could not save that setting/,
    );

    rmSync(blocker);
    expect(await call({ ai: { customBees: [bee({ enabled: false })] } })).toBe(view);

    expect(onDisk(filePath)).toEqual([bee({ enabled: false })]);
  });

  it('writes the list without the bee that was taken away through the real store of the settings', async () => {
    const filePath = join(dir, 'settings.json');
    const settings = new SettingsStore({ filePath, retryMs: 3_600_000 });
    settings.update({ ai: { customBees: [bee(), bee({ id: 'bk3j9y', name: 'Second' })] } });
    await settings.flush();
    expect(onDisk(filePath)).toHaveLength(2);
    const { call, view } = register(settings);

    expect(await call({ ai: { customBees: [bee({ kits: ['calc'] })] } })).toBe(view);

    expect(onDisk(filePath)).toEqual([bee({ kits: ['calc'] })]);
  });
});
