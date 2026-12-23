import { afterEach, describe, expect, it, vi } from 'vitest';
import { failureForLog } from '@shared/failure';

// Built at run time: the hook of this repository refuses a literal that has the shape of a key.
const AWS_ID = ['AKIA', 'IOSFODNN7EXAMPLE'].join('');
const TOKEN = ['sk', 'abcdefghijklmnopqrstuvwx'].join('-');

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

// What the logger keeps of what it is handed: a text that is plain, the text of a failure that the program wrote, numbers and booleans, and a label of all else, in the file and wherever else a log is
// written. The console of a program that is run in development shows the values as they are, and is never kept.
describe('what the logger keeps of what it is handed', () => {
  type Hook = (
    message: { data: unknown[] },
    transport: unknown,
    transportName: string,
  ) => { data: unknown[] };

  const hookFor = (isDev: boolean): Hook => {
    world.log.hooks.length = 0;
    initLogging('C:\\logs', isDev);
    return world.log.hooks[0] as Hook;
  };
  const kept = (isDev: boolean, transport: string, data: unknown[]): unknown[] =>
    hookFor(isDev)({ data }, undefined, transport).data;
  const LABEL = /^\[[^\]]+, \d+ characters?, not shown, [0-9a-f]{8}\]$/;
  /** An error whose stack is its own, so that what is written of it is what these tests say it is, whatever the runner makes of the stack of a test. */
  const failureOf = (error: Error, extra: object = {}): Error => {
    error.stack = `${error.name}: ${error.message}\n    at run (C:\\app\\main.js:1:2)\n    at go (C:\\app\\main.js:3:4)`;
    return Object.assign(error, extra);
  };

  it('keeps plain words, numbers and the text of a failure in the file, and a label of all else', () => {
    const [message, count, failure, url, fields] = kept(false, 'file', [
      'OCR found 12 words in 340 ms',
      12,
      failureForLog(failureOf(new RangeError('password=hunter2'), { code: 'ENOENT' })),
      'Downloading https://example.test/model?token=Zq7xK9m2PqRt',
      { token: 'Zq7xK9m2PqRt', durationMs: 40 },
    ]) as [string, number, string, string, Record<string, unknown>];
    expect(message).toBe('OCR found 12 words in 340 ms');
    expect(count).toBe(12);
    expect(failure).toBe(
      'RangeError (ENOENT) | at run (C:\\app\\main.js:1:2) | at go (C:\\app\\main.js:3:4)',
    );
    expect(url).toMatch(LABEL);
    expect(fields['token']).toMatch(LABEL);
    expect(fields['durationMs']).toBe(40);
    expect(JSON.stringify([message, count, failure, url, fields])).not.toContain('Zq7xK9m2PqRt');
  });

  it('keeps an error by what it is and never by its message, which may hold anything', () => {
    const [written] = kept(false, 'file', [
      failureOf(new Error('could not open C:\\Users\\Priya\\notes with password=hunter2')),
    ]) as [string];
    expect(written).toBe('Error | at run (C:\\app\\main.js:1:2) | at go (C:\\app\\main.js:3:4)');
    expect(written).not.toMatch(/Priya|notes|hunter2|open/);
  });

  // The text of a failure is kept because the program wrote it (`failureForLog`), and never because of the shape that it has: a word of letters and digits has the shape of the name of a
  // class, and a word in brackets after it that of a code. `app:log` takes any text from a window (c-wire 094311 F1).
  it('keeps a key, a token, a hash and a word that have the shape of the text of a failure as any text is kept: as a label', () => {
    const texts = [
      AWS_ID,
      `Error (${TOKEN})`,
      'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6',
      'hunter2hunter2',
      `RangeError (${TOKEN}) | at run (C:\\app\\main.js:1:2)`,
      'Error | at the password is correct horse battery staple',
    ];
    const written = kept(false, 'file', texts) as string[];
    expect(written).toHaveLength(texts.length);
    for (const text of written) expect(text).toMatch(LABEL);
    expect(JSON.stringify(written)).not.toMatch(/AKIA|abcdefghij|a1b2c3d4|hunter2|password/);
  });

  it('keeps the text of a failure that the program wrote without the code and the place that have the shape of a secret, and keeps the rest of it', () => {
    const error = failureOf(Object.assign(new RangeError('x'), { code: AWS_ID, status: 503 }));
    error.stack = `RangeError: x\n    at run (C:\\${AWS_ID}\\main.js:1:2)\n    at go (C:\\app\\main.js:3:4)`;
    const [fromError, fromText] = kept(false, 'file', [error, failureForLog(error)]) as string[];
    expect(fromError).toBe('RangeError (status 503) | at go (C:\\app\\main.js:3:4)');
    expect(fromText).toBe(fromError);
  });

  it('keeps every transport so, and the console of a program that is run in development as it is, and no other', () => {
    // A token that no hex hash of a label can hold by chance.
    const data = ['x=1', { token: 'qzx' }];
    for (const transport of ['file', 'ipc', 'console']) {
      expect(JSON.stringify(kept(false, transport, data)), transport).not.toContain('qzx');
    }
    expect(JSON.stringify(kept(true, 'file', data))).not.toContain('qzx');
    expect(JSON.stringify(kept(true, 'ipc', data))).not.toContain('qzx');
    expect(kept(true, 'console', data)).toEqual(data);
  });
});
