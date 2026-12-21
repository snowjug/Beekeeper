/**
 * The two channels of the clipboard history that the page of the settings uses, through the real router: the settings window may ask for the status
 * (never a word of what was copied) and may forget everything once it says that it is sure, and no other window may do either.
 */
import { describe, expect, it, vi } from 'vitest';
import { SettingsSchema, type Settings } from '@shared/settings';
import type { ClipboardClearResult, ClipboardStatus } from '@shared/hive/tools/clipboard/status';
import { CLIPBOARD_INVOKE } from '@shared/ipc/areas/clipboard.channels';
import { INVOKE_CHANNELS } from '@shared/ipc/channels';
import { WINDOW_ROLES, type WindowRole } from '@shared/windows';
import { createHiveTools } from '@main/hive/tools/compose';
import type { FileSearchPort } from '@main/hive/tools/ports';
import { createFakeLogger } from '../../../commands/helpers';
import { FakeClipboard, FakeEvery, notepad, SELF_PID } from './support';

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
}

function world(options: { clipboard?: boolean } = {}) {
  electron.handlers.clear();
  let settings: Settings = SettingsSchema.parse({});
  const clipboard = new FakeClipboard();
  const flags = { private: false };
  let serial = 0;
  const tools = createHiveTools({
    files: {} as FileSearchPort,
    settings: () => settings,
    ...(options.clipboard === false
      ? {}
      : {
          clipboard: {
            probe: clipboard,
            text: clipboard,
            foreground: () => Promise.resolve(notepad),
            selfPid: SELF_PID,
            isPrivate: () => flags.private,
            every: new FakeEvery().every,
            newId: () => {
              serial += 1;
              return `id${String(serial)}`;
            },
          },
        }),
  });
  const router = new IpcRouter({
    roleOf: (contents) => (contents as unknown as Sender).role,
    isTrustedSender: () => true,
    logger: createFakeLogger(),
  });
  tools.handle(router);
  const ask = (role: WindowRole, channel: string, input?: unknown): Promise<unknown> => {
    const call = electron.handlers.get(channel);
    if (!call) throw new Error(`no handler for ${channel}`);
    const frame = { url: 'beekeeper://app/x/index.html' };
    return call({ sender: { role, mainFrame: frame }, senderFrame: frame }, input);
  };
  const turnOn = (): void => {
    settings = { ...settings, tools: { ...settings.tools, clipboardHistory: true } };
    tools.refresh();
  };
  return { tools, clipboard, flags, ask, turnOn };
}

/** What a call that was refused says, and a failure if it was not refused. */
async function refusalOf(call: Promise<unknown>): Promise<string> {
  try {
    await call;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error('The call was not refused.');
}

describe('the clipboard history: the channels of the settings window', () => {
  it('says where the history stands, and nothing of what was copied', async () => {
    const w = world();
    expect(await w.ask('settings', 'clipboard:status')).toEqual({
      enabled: false,
      recording: false,
      paused: false,
      count: 0,
      keepOnDisk: false,
      diskProblem: false,
      saveProblem: false,
    } satisfies ClipboardStatus);

    w.turnOn();
    await w.tools.services.clipboard?.poll();
    w.clipboard.copy('my secret meeting notes');
    await w.tools.services.clipboard?.poll();
    const status = (await w.ask('settings', 'clipboard:status')) as ClipboardStatus;
    expect(status).toMatchObject({ enabled: true, recording: true, count: 1 });
    expect(JSON.stringify(status)).not.toContain('secret');

    w.flags.private = true;
    expect(await w.ask('settings', 'clipboard:status')).toMatchObject({
      recording: false,
      paused: true,
    });
  });

  it('forgets everything when the window says that it is sure, and refuses a call that does not say so', async () => {
    const w = world();
    w.turnOn();
    await w.tools.services.clipboard?.poll();
    w.clipboard.copy('one');
    await w.tools.services.clipboard?.poll();
    w.clipboard.copy('two');
    await w.tools.services.clipboard?.poll();
    expect(await w.ask('settings', 'clipboard:status')).toMatchObject({ count: 2 });

    for (const input of [undefined, {}, { confirm: false }, { confirm: true, extra: 1 }]) {
      const message = await refusalOf(w.ask('settings', 'clipboard:clear', input));
      expect(message).not.toBe('Forbidden');
    }
    expect(await w.ask('settings', 'clipboard:status')).toMatchObject({ count: 2 });

    expect(await w.ask('settings', 'clipboard:clear', { confirm: true })).toEqual({
      cleared: 2,
      diskCleared: true,
    } satisfies ClipboardClearResult);
    expect(await w.ask('settings', 'clipboard:status')).toMatchObject({ count: 0 });
  });

  it('is for the settings window only', async () => {
    const w = world();
    w.turnOn();
    for (const role of WINDOW_ROLES.filter((other) => other !== 'settings')) {
      expect(await refusalOf(w.ask(role, 'clipboard:status'))).toBe('Forbidden');
      expect(await refusalOf(w.ask(role, 'clipboard:clear', { confirm: true }))).toBe('Forbidden');
    }
  });

  it('registers nothing when the PC cannot be asked about its clipboard', () => {
    const w = world({ clipboard: false });
    expect(electron.handlers.size).toBe(0);
    expect(w.tools.services.clipboard).toBeUndefined();
  });

  it('has a handler for every channel of its area, and for nothing else', () => {
    world();
    expect([...electron.handlers.keys()].sort()).toEqual(Object.keys(CLIPBOARD_INVOKE).sort());
    for (const channel of Object.keys(CLIPBOARD_INVOKE)) {
      expect(Object.keys(INVOKE_CHANNELS)).toContain(channel);
    }
  });
});
