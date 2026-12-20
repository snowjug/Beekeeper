import { afterEach, describe, expect, it, vi } from 'vitest';

type ArchiveLogFn = (file: { path: string }) => void;

const world = vi.hoisted(() => {
  const file: { archiveLogFn?: ArchiveLogFn } = {};
  const terminal: { level?: string } = {};
  return {
    log: {
      initialize: (): void => undefined,
      transports: { file, console: terminal },
      hooks: [] as unknown[],
    },
    rotate: vi.fn((_file: string, _maxFiles: number): void => undefined),
  };
});

vi.mock('electron-log/main', () => ({ default: world.log }));
vi.mock('@main/logRotation', () => ({ rotateLogFile: world.rotate }));

const { initLogging } = await import('@main/logging');

afterEach(() => {
  vi.restoreAllMocks();
});

describe('what the logger says when it cannot rotate the log', () => {
  it('writes what kind of failure the rotation had, and not its words, which hold the path of the log', () => {
    world.rotate.mockImplementationOnce(() => {
      throw new RangeError('Cannot rename C:\\Users\\Priya\\quietly\\tango\\main.log');
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    initLogging('C:\\Users\\Priya\\logs', false);
    world.log.transports.file.archiveLogFn?.({ path: 'C:\\Users\\Priya\\logs\\main.log' });

    expect(warn).toHaveBeenCalledWith(
      'log rotation failed',
      expect.stringMatching(/^RangeError(?: \||$)/),
    );
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/Priya|quietly|tango/);
  });
});
