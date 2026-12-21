import { describe, expect, it, vi } from 'vitest';
import type { MemoryItem, MemoryResult, MemoryView } from '@shared/memory/types';
import { registerMemoryHandlers } from '../../../../src/main/memory/handlers';

const SNAPSHOT = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';

const VIEW: MemoryView = {
  state: 'ready',
  enabled: true,
  private: false,
  snapshot: SNAPSHOT,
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
  const edited: MemoryItem = {
    id: 'memory-aaaa',
    version: 4,
    kind: 'fact',
    text: 'new words',
    createdAt: 1,
    updatedAt: 3,
  };
  const store = {
    view: vi.fn(() => VIEW),
    edit: vi.fn((_id: string, _version: number, _text: string) =>
      Promise.resolve<MemoryResult<{ item: MemoryItem }>>({ ok: true, item: edited }),
    ),
    forget: vi.fn((_id: string, _version: number) => Promise.resolve<MemoryResult>(done)),
    forgetAll: vi.fn((_snapshot?: string) => Promise.resolve<MemoryResult>(done)),
    startFresh: vi.fn(() => Promise.resolve<MemoryResult>(done)),
  };
  registerMemoryHandlers({ router: router as never, store });
  const call = (channel: string, input?: unknown): unknown => {
    const handler = handlers.get(channel);
    if (handler === undefined) throw new Error(`no handler for ${channel}`);
    return handler(input);
  };
  return { handlers, store, call, edited };
}

describe('the channels of the memory', () => {
  it('has a handler for each of the five, and for no other', () => {
    const { handlers } = setup();
    expect([...handlers.keys()].sort()).toEqual([
      'memory:edit',
      'memory:forget',
      'memory:forgetAll',
      'memory:startFresh',
      'memory:view',
    ]);
  });

  it('lists the memory as the store says it stands, and writes nothing to do so', () => {
    const { call, store } = setup();
    expect(call('memory:view')).toEqual(VIEW);
    expect(store.edit).not.toHaveBeenCalled();
    expect(store.forget).not.toHaveBeenCalled();
    expect(store.forgetAll).not.toHaveBeenCalled();
    expect(store.startFresh).not.toHaveBeenCalled();
  });

  it('changes the words of the one that is named, by its id, the version that was seen and the new words, and answers with the memory as it is now', async () => {
    const { call, store, edited } = setup();
    expect(await call('memory:edit', { id: 'memory-aaaa', version: 3, text: 'new words' })).toEqual(
      {
        ok: true,
        item: edited,
      },
    );
    expect(store.edit).toHaveBeenCalledOnce();
    expect(store.edit).toHaveBeenCalledWith('memory-aaaa', 3, 'new words');
    expect(store.forget).not.toHaveBeenCalled();
  });

  it('hands the words on as they came: the router has checked them, and it is the store that makes them what it keeps', async () => {
    const { call, store } = setup();
    await call('memory:edit', { id: 'memory-aaaa', version: 1, text: ' spaced \u200b words ' });
    expect(store.edit).toHaveBeenCalledWith('memory-aaaa', 1, ' spaced \u200b words ');
  });

  it.each([
    'stale',
    'not-found',
    'invalid',
    'secret',
    'private',
    'locked',
    'write-failed',
  ] as const)(
    'answers the page with what the store refused, and does not turn a refusal into a success: %s',
    async (reason) => {
      const { call, store } = setup();
      store.edit.mockResolvedValueOnce({ ok: false, reason });
      expect(await call('memory:edit', { id: 'memory-aaaa', version: 1, text: 'x' })).toEqual({
        ok: false,
        reason,
      });
    },
  );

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
    expect(await call('memory:forgetAll', { confirm: true, snapshot: SNAPSHOT })).toEqual({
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
    expect(await call('memory:forgetAll', { confirm: true, snapshot: SNAPSHOT })).toEqual({
      ok: true,
    });
    expect(await call('memory:startFresh', { confirm: true })).toEqual({ ok: true });
    expect(store.forgetAll).toHaveBeenCalledTimes(1);
    expect(store.startFresh).toHaveBeenCalledTimes(1);
  });

  it('forgets all of the list that the page confirmed: the snapshot that it sent is what the store is asked to match, and the store is given nothing else', async () => {
    const { call, store } = setup();
    await call('memory:forgetAll', { confirm: true, snapshot: SNAPSHOT });
    expect(store.forgetAll).toHaveBeenCalledWith(SNAPSHOT);
    expect(store.forgetAll.mock.calls[0]).toEqual([SNAPSHOT]);
  });
});
