import { describe, expect, it, vi } from 'vitest';
import { DESKDIVE_WINDOWS_X64, type EngineStatus } from '@shared/hive/engine';
import { DRIVE_EVENTS, DRIVE_INVOKE } from '@shared/ipc/areas/drive.channels';
import { canInvoke, canReceive, EVENT_CHANNELS, INVOKE_CHANNELS } from '@shared/ipc/channels';
import { registerDriveHandlers } from '@main/drive/handlers';
import { validateInvoke } from '@main/ipc/validate';

type Handler = (input: unknown, context: { role: string; sender: { id: number } }) => unknown;

const OTHERS = [
  'assistant',
  'circle',
  'edgeGlow',
  'onboarding',
  'worker',
  'studio',
  'pin',
  'dictation',
];

const missing: EngineStatus = {
  state: 'missing',
  supported: true,
  version: DESKDIVE_WINDOWS_X64.version,
  name: 'DeskDive',
  license: 'MIT or Apache-2.0',
  homepage: DESKDIVE_WINDOWS_X64.homepage,
  totalBytes: 5_742_948,
  receivedBytes: 0,
  bytesPerSecond: 0,
  etaSeconds: null,
};

function setup() {
  const handlers = new Map<string, Handler>();
  const router = {
    handle: (channel: string, handler: Handler) => {
      handlers.set(channel, handler);
    },
  };
  const state = { current: missing };
  const order: string[] = [];
  const status = vi.fn(() => state.current);
  const install = vi.fn(() => {
    order.push('install');
    state.current = { ...missing, state: 'downloading' };
    return Promise.resolve();
  });
  const cancel = vi.fn(() => {
    order.push('cancel');
    state.current = missing;
  });
  const remove = vi.fn(async (beforeDelete?: () => Promise<void>) => {
    order.push('remove');
    await beforeDelete?.();
    order.push('deleted');
    state.current = missing;
  });
  const release = vi.fn(() => {
    order.push('release');
    return Promise.resolve();
  });
  registerDriveHandlers({
    router: router as never,
    engines: { status, install, cancel, remove },
    release,
  });
  const call = (channel: string, input?: unknown): unknown => {
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`no handler for ${channel}`);
    return handler(input, { role: 'settings', sender: { id: 1 } });
  };
  return { handlers, status, install, cancel, remove, release, order, call };
}

describe('the IPC of the screen engine', () => {
  it('has a handler for every channel of its area, and for nothing else', () => {
    const { handlers } = setup();
    expect([...handlers.keys()].sort()).toEqual(Object.keys(DRIVE_INVOKE).sort());
    for (const channel of Object.keys(DRIVE_INVOKE)) {
      expect(Object.keys(INVOKE_CHANNELS)).toContain(channel);
    }
    expect(Object.keys(DRIVE_EVENTS)).toEqual(['drive:status']);
    expect(Object.keys(EVENT_CHANNELS)).toContain('drive:status');
  });

  it('is for Settings alone: no other window may download, delete or watch the engine', () => {
    for (const channel of Object.keys(DRIVE_INVOKE)) {
      expect(canInvoke('settings', channel), channel).toBe(true);
      for (const role of OTHERS)
        expect(canInvoke(role as never, channel), `${role} ${channel}`).toBe(false);
    }
    expect(canReceive('settings', 'drive:status')).toBe(true);
    for (const role of OTHERS) expect(canReceive(role as never, 'drive:status'), role).toBe(false);
  });

  it('takes no payload, on any channel', () => {
    for (const channel of Object.keys(DRIVE_INVOKE) as Array<keyof typeof DRIVE_INVOKE>) {
      expect(validateInvoke(channel, undefined).ok, channel).toBe(true);
      expect(validateInvoke(channel, { url: 'https://example.test/x.exe' }).ok, channel).toBe(
        false,
      );
    }
  });

  it('says what it is, starts the download in the background, and says it has begun', () => {
    const { call, install, status } = setup();
    expect(call('drive:status')).toEqual(missing);
    expect(call('drive:install')).toMatchObject({ state: 'downloading' });
    expect(install).toHaveBeenCalledTimes(1);
    expect(status).toHaveBeenCalledTimes(2);
  });

  it('stops a download, and says what is left', () => {
    const { call, cancel } = setup();
    call('drive:install');
    expect(call('drive:cancel')).toEqual(missing);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('ends the program before it deletes the file, which the program would hold open, and with the removal under way', async () => {
    const { call, order } = setup();
    await expect(call('drive:remove')).resolves.toEqual(missing);
    // The removal begins first (nothing starts the program from then on), the program ends, and only then the file goes.
    expect(order).toEqual(['remove', 'release', 'deleted']);
  });

  it('waits until the program is really gone before it deletes the file: ending it takes a moment, and Windows cannot delete a program that still runs', async () => {
    let gone: () => void = () => undefined;
    const slow = new Promise<void>((resolve) => {
      gone = resolve;
    });
    const { call, order, release } = setup();
    release.mockImplementation(() => {
      order.push('release');
      return slow;
    });
    const removing = call('drive:remove') as Promise<unknown>;
    await Promise.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    expect(order).toEqual(['remove', 'release']);
    gone();
    await removing;
    expect(order).toEqual(['remove', 'release', 'deleted']);
  });
});
