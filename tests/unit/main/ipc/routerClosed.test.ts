import { describe, expect, it, vi } from 'vitest';
import type { WindowRole } from '@shared/windows';
import { closedMessageFor } from '@main/ipc/closedErrors';
import { createFakeLogger, loggedText } from '../commands/helpers';

// Phase 6, P6-F: what a window is told of a failure in the area of the workflows is one fixed sentence, whatever was sent and whatever was thrown.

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

const CLOSED = 'The workflows could not do that.';

function setup() {
  electron.handlers.clear();
  const logger = createFakeLogger();
  const router = new IpcRouter({
    roleOf: (contents) => (contents as unknown as Sender).role,
    isTrustedSender: () => true,
    logger,
  });
  const ask = (role: WindowRole, channel: string, input?: unknown): Promise<unknown> => {
    const call = electron.handlers.get(channel);
    if (!call) throw new Error(`no handler for ${channel}`);
    const frame = { url: 'beekeeper://app/x/index.html' };
    const sender: Sender = { role, mainFrame: frame };
    return call({ sender, senderFrame: frame }, input);
  };
  return { router, ask, logger };
}

const ID = 'wf-000001';

describe('the channels of the workflows, when the payload is refused', () => {
  it.each([
    [
      'a name of a value that no parameter has the form of',
      { id: ID, values: { 'SECRET-NAME': 'x' } },
    ],
    ['an id that is not one', { id: '../SECRET-ID', values: {} }],
    [
      'more values than a workflow has parameters',
      {
        id: ID,
        values: Object.fromEntries(Array.from({ length: 13 }, (_, index) => [`p${index}`, 'x'])),
      },
    ],
    ['a value that is too long', { id: ID, values: { who: 'x'.repeat(2001) } }],
    ['a value of another type', { id: ID, values: { who: { nested: 'SECRET-VALUE' } } }],
    ['a word that the channel does not take', { id: ID, values: {}, extra: 'SECRET-EXTRA' }],
    ['nothing', undefined],
  ])('answers one fixed sentence for %s, and none of what was sent', async (_what, payload) => {
    const { router, ask, logger } = setup();
    const handler = vi.fn(() => ({ ok: true, taskId: 't' }));
    router.handle('workflows:run', handler as never);
    const error = await ask('settings', 'workflows:run', payload).catch(
      (thrown: unknown) => thrown,
    );
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(CLOSED);
    expect(handler).not.toHaveBeenCalled();
    expect(loggedText(logger)).toContain('Invalid request for workflows:run');
    expect(loggedText(logger)).not.toContain('SECRET');
  });

  it('answers the same sentence for the other channels of the area', async () => {
    const { router, ask } = setup();
    router.handle('workflows:saveTask', (() => ({ ok: true })) as never);
    await expect(ask('assistant', 'workflows:saveTask', { taskId: '' })).rejects.toThrow(CLOSED);
    await expect(ask('assistant', 'workflows:saveTask', { taskId: 't', id: 'x' })).rejects.toThrow(
      CLOSED,
    );
  });
});

describe('the channels of the workflows, when the handler throws', () => {
  it('answers one fixed sentence, and logs the failure by its kind and not by its words', async () => {
    const { router, ask, logger } = setup();
    router.handle('workflows:view', () => {
      throw new Error('could not read C:\\Users\\Priya\\workflows.json');
    });
    const error = await ask('settings', 'workflows:view').catch((thrown: unknown) => thrown);
    expect((error as Error).message).toBe(CLOSED);
    expect(loggedText(logger)).toContain('IPC handler failed: workflows:view');
    expect(loggedText(logger)).not.toContain('Priya');
  });

  it('answers the same sentence for a handler that throws what is not an error', async () => {
    const { router, ask } = setup();
    router.handle('workflows:view', () => {
      // eslint-disable-next-line @typescript-eslint/only-throw-error
      throw 'SECRET-STRING';
    });
    await expect(ask('settings', 'workflows:view')).rejects.toThrow(CLOSED);
  });

  it('is answered as always for the windows that may not ask, and says nothing more of why', async () => {
    const { router, ask } = setup();
    router.handle('workflows:view', () => ({ ok: true }) as never);
    router.handle('workflows:run', () => ({ ok: true }) as never);
    await expect(ask('assistant', 'workflows:view')).rejects.toThrow('Forbidden');
    await expect(ask('worker', 'workflows:run', { id: ID, values: {} })).rejects.toThrow(
      'Forbidden',
    );
  });
});

describe('the channels of the other areas', () => {
  it('tell what went wrong as they always did: the validator’s line for a payload, the message of the handler for a failure', async () => {
    const { router, ask } = setup();
    router.handle('hive:control', () => {
      throw new Error('the task is gone');
    });
    await expect(
      ask('assistant', 'hive:control', { taskId: 't1', action: 'delete' }),
    ).rejects.toThrow('Invalid request for hive:control (action)');
    await expect(
      ask('assistant', 'hive:control', { taskId: 't1', action: 'pause' }),
    ).rejects.toThrow('the task is gone');
  });
});

describe('which channels are closed', () => {
  it('is every channel of the workflows, and no other', () => {
    expect(closedMessageFor('workflows:run')).toBe(CLOSED);
    expect(closedMessageFor('workflows:view')).toBe(CLOSED);
    expect(closedMessageFor('workflows:anything')).toBe(CLOSED);
    expect(closedMessageFor('memory:view')).toBeNull();
    expect(closedMessageFor('hive:control')).toBeNull();
    expect(closedMessageFor('app:log')).toBeNull();
    expect(closedMessageFor('myworkflows:run')).toBeNull();
    expect(closedMessageFor('')).toBeNull();
  });
});
