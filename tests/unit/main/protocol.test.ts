import { describe, expect, it, vi } from 'vitest';
import { createFakeLogger, loggedText } from './commands/helpers';

type Handler = (request: { url: string }) => Promise<Response>;

const electron = vi.hoisted(() => ({
  handler: null as Handler | null,
  fetch: vi.fn((_url: string): Promise<Response> => Promise.reject(new Error('not set'))),
}));

vi.mock('electron', () => ({
  net: { fetch: (url: string): Promise<Response> => electron.fetch(url) },
  protocol: {
    handle: (_scheme: string, run: Handler): void => {
      electron.handler = run;
    },
    registerSchemesAsPrivileged: (): void => undefined,
  },
}));

const { registerAppProtocol } = await import('@main/protocol');

describe('what the app protocol writes to the log', () => {
  it('writes which page or file could not be served and what kind of failure it was, but not its words, which hold a path', async () => {
    const logger = createFakeLogger();
    registerAppProtocol({
      dev: false,
      captures: { get: () => undefined },
      logger,
      rendererRoot: 'C:\\app\\renderer',
      modelsDir: 'C:\\models',
    });
    electron.fetch.mockRejectedValueOnce(
      new RangeError('Cannot open C:\\Users\\Priya\\quietly\\tango.tar.gz'),
    );

    const response = await electron.handler?.({ url: 'beekeeper://app/models/voice.tar.gz' });

    expect(response?.status).toBe(404);
    expect(logger.warn).toHaveBeenCalledWith(
      'app protocol request failed',
      '/models/voice.tar.gz',
      expect.stringMatching(/^RangeError(?: \||$)/),
    );
    expect(loggedText(logger)).not.toMatch(/Priya|quietly|tango/);
  });
});
