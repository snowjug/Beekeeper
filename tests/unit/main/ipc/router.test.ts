import { describe, expect, it, vi } from 'vitest';
import { SETTINGS_VIEW_INVOKES } from '@shared/ipc/schemas';
import { canInvoke } from '@shared/ipc/channels';
import type { SettingsView } from '@shared/settings';
import { viewFor } from '@shared/settingsViews';
import { WINDOW_ROLES, type WindowRole } from '@shared/windows';
import { refusedChange } from '@main/ipc/settingsChange';
import { createFakeLogger, loggedText } from '../commands/helpers';
import { CHANGEABLE_FIELDS, changeOf, loadedView, NEVER_GIVEN } from '../../support/loadedSettings';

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
  for (const channel of [...SETTINGS_VIEW_INVOKES, 'app:info', 'app:log'] as const) {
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

describe('what the router answers a window on app:info', () => {
  const info = {
    name: 'Beekeeper',
    version: '1.0.0',
    platform: 'win32',
    electron: '40.0.0',
    chrome: '140.0.0',
    isPackaged: true,
    isDev: false,
    portable: false,
    material: 'mica',
    theme: 'dark',
    accent: '#ffb300',
    appearanceSeq: 1,
    role: 'worker',
    osBuild: 26100,
    userDataPath: 'C:\\Users\\sentinel-person\\AppData\\Roaming\\Beekeeper',
  };
  const withoutThePath = Object.fromEntries(
    Object.entries(info).filter(([name]) => name !== 'userDataPath'),
  );

  it.each(WINDOW_ROLES.filter((role) => role !== 'settings'))(
    'does not tell the %s window where the data of the user is kept, and tells it the rest',
    async (role) => {
      const { ask } = setup(() => info);
      const answer = await ask(role, 'app:info');
      expect(answer).toEqual(withoutThePath);
      expect(answer).not.toHaveProperty('userDataPath');
      expect(JSON.stringify(answer)).not.toContain('sentinel-person');
    },
  );

  it('tells the settings window all of it: it shows where the data is kept and can copy the path', async () => {
    const { ask } = setup(() => info);
    expect(await ask('settings', 'app:info')).toEqual(info);
  });

  it('does not change what the handler returned', async () => {
    const whole = { ...info };
    const { ask } = setup(() => whole);
    await ask('worker', 'app:info');
    expect(whole).toEqual(info);
  });

  it('hands over nothing when a handler returns something that is not the information about the app, and says so in the log', async () => {
    const { ask, logger } = setup(() => 'C:\\Users\\sentinel-person');
    await expect(ask('worker', 'app:info')).rejects.toThrow(
      'The information about the app was expected',
    );
    expect(loggedText(logger)).toContain('IPC handler failed: app:info');
  });
});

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
    const answered = { name: 'Beekeeper' };
    const { ask } = setup(() => answered);
    await expect(
      ask('worker', 'app:log', { level: 'info', scope: 'test', message: 'm' }),
    ).resolves.toBe(answered);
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

describe('what the router lets a window change of the settings', () => {
  /** What the page of the onboarding window changes (useSettings.ts). */
  const OF_ONBOARDING = [
    'voice.wakeWord',
    'voice.pushToTalk',
    'voice.ttsEnabled',
    'voice.language',
    'voice.sttEngine',
    'voice.ttsEngine',
    'voice.whisperModel',
  ];

  function withHandler() {
    const handler = vi.fn(() => view);
    return { handler, ...setup(handler) };
  }

  it('lets the settings window change every field that a change can carry, in one change', async () => {
    const { ask, handler } = withHandler();
    await expect(
      ask('settings', 'settings:update', changeOf(CHANGEABLE_FIELDS)),
    ).resolves.toBeDefined();
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('lets the onboarding window change the fields of its page', async () => {
    const { ask, handler } = withHandler();
    await ask('onboarding', 'settings:update', changeOf(OF_ONBOARDING));
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('refuses the onboarding window every other field, each on its own: nothing is changed and the log names the field', async () => {
    const others = CHANGEABLE_FIELDS.filter((path) => !OF_ONBOARDING.includes(path));
    expect(others.length).toBeGreaterThan(OF_ONBOARDING.length);
    for (const path of others) {
      const { ask, handler, logger } = withHandler();
      await expect(ask('onboarding', 'settings:update', changeOf([path])), path).rejects.toThrow(
        'Forbidden',
      );
      expect(handler, path).not.toHaveBeenCalled();
      expect(loggedText(logger), path).toContain(
        `Refused to let onboarding change ${path} with settings:update`,
      );
    }
  });

  it('refuses the whole change when one field of it is not of the page, and changes none of the fields that were', async () => {
    const { ask, handler, logger } = withHandler();
    await expect(
      ask('onboarding', 'settings:update', {
        voice: { wakeWord: true },
        ai: { instructions: 'be brief, sentinel' },
      }),
    ).rejects.toThrow('Forbidden');
    expect(handler).not.toHaveBeenCalled();
    expect(loggedText(logger)).toContain('change ai.instructions with');
    expect(loggedText(logger)).not.toContain('voice.wakeWord');
    expect(loggedText(logger)).not.toContain('sentinel');
  });

  it('refuses a field that is named with no value, which would put it back to its default', async () => {
    const { ask, handler } = withHandler();
    await expect(
      ask('onboarding', 'settings:update', { guardian: { appRules: undefined } }),
    ).rejects.toThrow('Forbidden');
    expect(handler).not.toHaveBeenCalled();
  });

  // The welcome page offers the engines that run on this PC; the engines in the cloud, which send what is said or what is
  // answered to a service, are for the settings window to choose, with their keys and the words that tell what leaves the PC.
  it.each([
    ['to listen with Azure', { voice: { sttEngine: 'azure' } }, 'voice.sttEngine'],
    ['to speak with Azure', { voice: { ttsEngine: 'azure' } }, 'voice.ttsEngine'],
    ['to speak with ElevenLabs', { voice: { ttsEngine: 'elevenlabs' } }, 'voice.ttsEngine'],
  ])(
    'refuses the onboarding window a change %s: nothing is changed, and the log names the field and not the value',
    async (_what, change, path) => {
      const { ask, handler, logger } = withHandler();
      await expect(ask('onboarding', 'settings:update', change)).rejects.toThrow('Forbidden');
      expect(handler).not.toHaveBeenCalled();
      expect(loggedText(logger)).toContain(
        `Refused to let onboarding change ${path} with settings:update`,
      );
      expect(loggedText(logger)).not.toMatch(/azure|elevenlabs/i);
    },
  );

  it('refuses the whole change when one of its fields is an engine in the cloud, and changes none of the others', async () => {
    const { ask, handler } = withHandler();
    await expect(
      ask('onboarding', 'settings:update', {
        voice: { wakeWord: true, language: 'hi', sttEngine: 'offline', ttsEngine: 'azure' },
      }),
    ).rejects.toThrow('Forbidden');
    expect(handler).not.toHaveBeenCalled();
  });

  it('lets the onboarding window choose the engines that run on this PC, and the settings window any engine', async () => {
    const { ask, handler } = withHandler();
    await ask('onboarding', 'settings:update', {
      voice: { sttEngine: 'offline', ttsEngine: 'system' },
    });
    await ask('onboarding', 'settings:update', {
      voice: { sttEngine: 'whisper', ttsEngine: 'natural' },
    });
    await ask('settings', 'settings:update', {
      voice: { sttEngine: 'azure', ttsEngine: 'elevenlabs' },
    });
    expect(handler).toHaveBeenCalledTimes(3);
  });

  it('does not look at what is sent on a channel that changes no setting', async () => {
    const { ask, handler } = withHandler();
    await expect(ask('onboarding', 'app:info')).resolves.toBeDefined();
    expect(handler).toHaveBeenCalledTimes(1);
    expect(refusedChange('app:log', 'worker', 'not a change')).toEqual([]);
  });

  it('refuses what is not a change on the channel of a change, whoever sends it: nothing is let through unchecked', () => {
    for (const role of WINDOW_ROLES) {
      for (const input of ['text', null, undefined, 5, ['voice']]) {
        expect(refusedChange('settings:update', role, input), role).toEqual(['settings']);
      }
    }
  });
});
