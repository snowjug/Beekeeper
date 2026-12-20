import { describe, expect, it, vi } from 'vitest';
import { SETTINGS_VIEW_INVOKES } from '@shared/ipc/schemas';
import { canInvoke } from '@shared/ipc/channels';
import type { SettingsView } from '@shared/settings';
import { viewFor } from '@shared/settingsViews';
import { WINDOW_ROLES, type WindowRole } from '@shared/windows';
import { createFakeLogger, loggedText } from '../commands/helpers';
import { loadedView, NEVER_GIVEN } from '../../support/loadedSettings';

const electron = vi.hoisted(() => {
  type Call = (event: unknown, raw: unknown) => Promise<unknown>;
  const handlers = new Map<string, Call>();
  return {
    handlers,
    module: { ipcMain: { handle: (channel: string, call: Call) => handlers.set(channel, call) } },
  };
});
vi.mock('electron', () => electron.module);

const { IpcRouter } = await import('@main/ipc/router');

interface Sender {
  role: WindowRole;
  mainFrame: { url: string };
}

const view = loadedView();
/** The windows whose page reads the settings, and the others, whose page reads none of them. */
const READERS: readonly WindowRole[] = ['assistant', 'circle', 'onboarding', 'settings', 'studio'];
const NON_READERS = WINDOW_ROLES.filter((role) => !READERS.includes(role));

/** A router with what a window may ask for answered by handlers that all return the same thing, whoever asks. */
function setup(answer: () => unknown = () => view) {
  electron.handlers.clear();
  const logger = createFakeLogger();
  const router = new IpcRouter({
    roleOf: (contents) => (contents as unknown as Sender).role,
    isTrustedSender: () => true,
    logger,
  });
  for (const channel of [...SETTINGS_VIEW_INVOKES, 'app:info'] as const) {
    router.handle(channel, answer as never);
  }
  const ask = (role: WindowRole, channel: string, input?: unknown): Promise<unknown> => {
    const call = electron.handlers.get(channel);
    if (!call) throw new Error(`no handler for ${channel}`);
    const frame = { url: 'beekeeper://app/x/index.html' };
    const sender: Sender = { role, mainFrame: frame };
    return call({ sender, senderFrame: frame }, input);
  };
  return { ask, logger };
}

describe('what the router answers a window on the channels of the settings', () => {
  it.each(READERS)(
    'gives the %s window, on settings:get, the part of the settings that it is given',
    async (role) => {
      const { ask } = setup();
      const answer = await ask(role, 'settings:get');
      expect(answer).toEqual(viewFor(role, view));
      if (role === 'settings') expect(answer).toEqual(view);
      else {
        const text = JSON.stringify(answer).toLowerCase();
        for (const word of NEVER_GIVEN) expect(text, word).not.toContain(word.toLowerCase());
      }
    },
  );

  it.each(NON_READERS)(
    'does not answer the %s window on settings:get: its page reads none of the settings',
    async (role) => {
      const handler = vi.fn(() => view);
      const { ask, logger } = setup(handler);
      await expect(ask(role, 'settings:get')).rejects.toThrow('Forbidden');
      expect(handler).not.toHaveBeenCalled();
      expect(loggedText(logger)).toContain(`Rejected IPC call settings:get from ${role}`);
    },
  );

  it.each(['onboarding', 'settings'] as const)(
    'gives the %s window, on settings:update, the part of the settings that it is given',
    async (role) => {
      const { ask } = setup();
      expect(await ask(role, 'settings:update', { voice: { pushToTalk: true } })).toEqual(
        viewFor(role, view),
      );
    },
  );

  it('answers a key that is set or cleared with the whole view, to the one window that may do that', async () => {
    const { ask } = setup();
    expect(
      await ask('settings', 'ai:setKey', { name: 'speech', value: 'a key of enough length' }),
    ).toEqual(view);
    expect(await ask('settings', 'ai:clearKey', { name: 'speech' })).toEqual(view);
    for (const role of WINDOW_ROLES.filter((one) => one !== 'settings')) {
      expect(canInvoke(role, 'ai:setKey')).toBe(false);
      await expect(ask(role, 'ai:setKey', { name: 'speech', value: 'a-key' })).rejects.toThrow(
        'Forbidden',
      );
    }
  });

  it('does not touch what it answers on any other channel', async () => {
    const info = { name: 'Beekeeper' };
    const { ask } = setup(() => info);
    await expect(ask('worker', 'app:info')).resolves.toBe(info);
  });

  it('hands over nothing when a handler returns something that is not the whole view, and says so in the log', async () => {
    const part = viewFor('assistant', view);
    const { ask, logger } = setup(() => part);
    await expect(ask('assistant', 'settings:get')).rejects.toThrow(
      'The settings view was expected',
    );
    expect(loggedText(logger)).toContain('IPC handler failed: settings:get');
    await expect(ask('settings', 'settings:update', {})).rejects.toThrow();
  });

  it('does not change what the handler returned', async () => {
    const whole: SettingsView = loadedView();
    const { ask } = setup(() => whole);
    await ask('assistant', 'settings:get');
    expect(whole).toEqual(loadedView());
  });
});
