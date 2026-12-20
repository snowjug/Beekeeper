import { describe, expect, it, vi } from 'vitest';
import type { MemoryResult, MemoryView } from '@shared/memory/types';
import { registerMemoryHandlers } from '../../../../src/main/memory/handlers';

const VIEW: MemoryView = {
  state: 'ready',
  enabled: true,
  private: false,
  items: [
    {
      id: 'memory-aaaa',
      version: 3,
      kind: 'fact',
      text: 'I prefer Edge',
      createdAt: 1,
      updatedAt: 2,
    },
  ],
};

function setup() {
  const handlers = new Map<string, (input: unknown) => unknown>();
  // As the real router: a channel has one handler, and a second one is a fault that is found when the app starts.
  const router = {
    handle: (channel: string, handler: (input: never) => unknown): void => {
      if (handlers.has(channel)) throw new Error(`IPC handler already registered: ${channel}`);
      handlers.set(channel, handler as (input: unknown) => unknown);
    },
  };
  const done: MemoryResult = { ok: true };
  const store = {
    view: vi.fn(() => VIEW),
    forget: vi.fn((_id: string, _version: number) => Promise.resolve<MemoryResult>(done)),
    forgetAll: vi.fn(() => Promise.resolve<MemoryResult>(done)),
    startFresh: vi.fn(() => Promise.resolve<MemoryResult>(done)),
  };
  registerMemoryHandlers({ router: router as never, store });
  const call = (channel: string, input?: unknown): unknown => {
    const handler = handlers.get(channel);
    if (handler === undefined) throw new Error(`no handler for ${channel}`);
    return handler(input);
  };
  return { handlers, store, call };
}

describe('the channels of the memory', () => {
  it('has a handler for each of the four, and for no other', () => {
    const { handlers } = setup();
    expect([...handlers.keys()].sort()).toEqual([
      'memory:forget',
      'memory:forgetAll',
      'memory:startFresh',
      'memory:view',
    ]);
  });

  it('lists the memory as the store says it stands, and writes nothing to do so', () => {
    const { call, store } = setup();
    expect(call('memory:view')).toEqual(VIEW);
    expect(store.forget).not.toHaveBeenCalled();
    expect(store.forgetAll).not.toHaveBeenCalled();
    expect(store.startFresh).not.toHaveBeenCalled();
  });

  it('forgets the one that is named, by its id and the version that was seen', async () => {
    const { call, store } = setup();
    expect(await call('memory:forget', { id: 'memory-aaaa', version: 3 })).toEqual({ ok: true });
    expect(store.forget).toHaveBeenCalledOnce();
    expect(store.forget).toHaveBeenCalledWith('memory-aaaa', 3);
  });

  it('answers the page with what the store refused, and does not turn a refusal into a success', async () => {
    const { call, store } = setup();
    store.forget.mockResolvedValueOnce({ ok: false, reason: 'stale' });
    store.forgetAll.mockResolvedValueOnce({ ok: false, reason: 'private' });
    store.startFresh.mockResolvedValueOnce({ ok: false, reason: 'invalid' });
    expect(await call('memory:forget', { id: 'memory-aaaa', version: 1 })).toEqual({
      ok: false,
      reason: 'stale',
    });
    expect(await call('memory:forgetAll', { confirm: true })).toEqual({
      ok: false,
      reason: 'private',
    });
    expect(await call('memory:startFresh', { confirm: true })).toEqual({
      ok: false,
      reason: 'invalid',
    });
  });

  it('forgets all of it, and starts afresh, each by one call of the store', async () => {
    const { call, store } = setup();
    expect(await call('memory:forgetAll', { confirm: true })).toEqual({ ok: true });
    expect(await call('memory:startFresh', { confirm: true })).toEqual({ ok: true });
    expect(store.forgetAll).toHaveBeenCalledTimes(1);
    expect(store.startFresh).toHaveBeenCalledTimes(1);
  });
});
