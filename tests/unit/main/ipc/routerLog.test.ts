import { describe, expect, it, vi } from 'vitest';
import { IpcRouter } from '@main/ipc/router';
import { createFakeLogger, loggedText } from '../commands/helpers';

const registered = vi.hoisted(
  () => new Map<string, (event: unknown, raw: unknown) => Promise<unknown>>(),
);
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, run: (event: unknown, raw: unknown) => Promise<unknown>) => {
      registered.set(channel, run);
    },
  },
}));

// A confirmed file, an app, a typed text: what a request was about may be in the message of a failure of its handler.
const SECRET = 'C:\\Users\\Priya\\Documents\\divorce-papers.docx';

function setup() {
  registered.clear();
  const logger = createFakeLogger();
  const router = new IpcRouter({
    roleOf: () => 'settings',
    isTrustedSender: () => true,
    logger,
  });
  const frame = { url: 'app://settings/index.html' };
  const event = { sender: { mainFrame: frame }, senderFrame: frame };
  const call = (channel: string, raw?: unknown): Promise<unknown> | undefined =>
    registered.get(channel)?.(event, raw);
  return { router, logger, call };
}

describe('what the IPC router writes to the log', () => {
  it('writes that a handler failed and which channel, and what kind of failure it was, but no word of why', async () => {
    const { router, logger, call } = setup();
    router.handle('guardian:clearAudit', () => {
      throw new Error(`cannot remove ${SECRET}`);
    });
    // The window that asked is still told what happened, as it was.
    await expect(call('guardian:clearAudit')).rejects.toThrow(`cannot remove ${SECRET}`);
    expect(logger.error).toHaveBeenCalledWith(
      'IPC handler failed: guardian:clearAudit',
      expect.stringMatching(/^Error(?: \||$)/),
    );
    const written = loggedText(logger);
    expect(written).not.toContain('divorce');
    expect(written).not.toContain('Priya');
  });

  it('writes that a request was not valid and for which channel and window, and nothing of the request', async () => {
    const { router, logger, call } = setup();
    router.handle('guardian:setPrivate', () => ({ privateSession: true }));
    // The window that asked is still told which field it was, as it was.
    await expect(call('guardian:setPrivate', { on: SECRET })).rejects.toThrow(
      'Invalid request for guardian:setPrivate (on)',
    );
    expect(logger.warn).toHaveBeenCalledWith(
      'Invalid request for guardian:setPrivate',
      'from settings',
    );
    const written = loggedText(logger);
    expect(written).not.toContain('(on)');
    expect(written).not.toContain('divorce');
  });
});
