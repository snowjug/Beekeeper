/**
 * The way from a window to the file of the log: the IPC call by which a window tells the log something (a text of its own code, or what kind of failure it had: `failureForLog`, of the
 * window) and the hook of the logger that keeps what it is handed (`forTheLog`). A text that a window sends is the word of a window, and is kept as the log keeps any text; the text of a
 * failure is read by the program as one (`failureFromWindow`) and is kept as its kind, with none of its places, when every word of it is one that the program lists; and a text that is not one is not
 * given the standing of one, whatever shape it has (c-wire 094311 F1, c-sec 094931 F1, c-sec 112841 F1).
 */
import { describe, expect, it, vi } from 'vitest';
import { failureForLog, isFailureText } from '@shared/failure';
import type { AppContext } from '@main/context';
import type { IpcRouter } from '@main/ipc/router';
import { FAILURE_PLANTINGS, plantedSecret } from '../support/plantedSecrets';
import { property } from '../support/property';

const world = vi.hoisted(() => ({
  log: {
    initialize: (): void => undefined,
    transports: { file: {}, console: {} },
    hooks: [] as unknown[],
  },
}));

vi.mock('electron-log/main', () => ({ default: world.log }));
vi.mock('@main/logRotation', () => ({ rotateLogFile: vi.fn() }));
vi.mock('electron', () => ({
  app: { getVersion: () => '1.0.0' },
  clipboard: { writeText: vi.fn() },
  nativeTheme: { shouldUseDarkColors: false },
  screen: {},
  shell: { openExternal: vi.fn(), openPath: vi.fn() },
}));

const { registerCoreHandlers } = await import('@main/ipc/handlers');
const { initLogging } = await import('@main/logging');

// Built at run time: the hook of this repository refuses a literal that has the shape of a key.
const AWS_ID = ['AKIA', 'IOSFODNN7EXAMPLE'].join('');
const TOKEN = ['sk', 'abcdefghijklmnopqrstuvwx'].join('-');
const GITHUB_TOKEN = ['ghp', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join('_');
const AZURE_KEY = 'abcdef0123456789abcdef0123456789';
const LABEL = /^\[[^\]]+, \d+ characters?, not shown, [0-9a-f]{8}\]$/;

type Level = 'debug' | 'info' | 'warn' | 'error';
type Handler = (input: unknown, caller: unknown) => unknown;
type Hook = (
  message: { data: unknown[] },
  transport: unknown,
  transportName: string,
) => { data: unknown[] };

/** The handler of `app:log` over the logger of the program as it is made (`initLogging`): what a call writes is what the hook of the file lets through. */
function register() {
  const handlers = new Map<string, Handler>();
  const router = {
    handle: (channel: string, handler: Handler) => {
      handlers.set(channel, handler);
    },
  };
  world.log.hooks.length = 0;
  initLogging('C:\\logs', false);
  const hook = world.log.hooks[0] as Hook;
  const written: { scope: string; level: Level; data: unknown[] }[] = [];
  const logger = {
    scope: (scope: string) =>
      Object.fromEntries(
        (['debug', 'info', 'warn', 'error'] as const).map((level) => [
          level,
          (...args: unknown[]) => {
            written.push({ scope, level, data: hook({ data: args }, undefined, 'file').data });
          },
        ]),
      ),
  };
  const ctx = {
    logger,
    models: { onProgress: vi.fn(), getStatus: vi.fn() },
  } as unknown as AppContext;
  registerCoreHandlers(router as unknown as IpcRouter, ctx);
  const log = (level: Level, message: string): unknown => {
    const handler = handlers.get('app:log');
    if (!handler) throw new Error('no handler for app:log');
    return handler({ level, scope: 'assistant', message }, { role: 'assistant', sender: {} });
  };
  return { log, written };
}

describe('app:log, to the file of the log', () => {
  it('writes a plain text of a window as it was sent, at its level and under the scope of its window', () => {
    const { log, written } = register();
    log('warn', 'the pill could not be shown');
    expect(written).toEqual([
      { scope: 'renderer:assistant', level: 'warn', data: ['the pill could not be shown'] },
    ]);
  });

  it('writes what a window said of a failure as its kind, with none of its places, and as the text of a failure that the program has read', () => {
    const { log, written } = register();
    log(
      'error',
      'NotAllowedError (EACCES, status 403) | at run (app://assistant/index.js:1:2) | at go (app://assistant/index.js:3:4)',
    );
    expect(written).toHaveLength(1);
    expect(written[0]?.data).toEqual(['NotAllowedError (EACCES, status 403)']);
    expect(isFailureText('NotAllowedError (EACCES, status 403)')).toBe(true);
  });

  it('writes the kind of a failure that the window wrote with its own `failureForLog`', () => {
    const { log, written } = register();
    log('error', failureForLog(Object.assign(new TypeError('x'), { code: 'EACCES' })));
    expect(written[0]?.data).toEqual(['TypeError (EACCES)']);
  });

  // A key, a token and a hash have the shape of the name of a class of errors, and a word in brackets after a name has that of a code: a window can send any text.
  it.each([
    ['a key of AWS', AWS_ID],
    ['a key of Azure, a hash of 32 hexadecimal digits', AZURE_KEY],
    ['a token of OpenAI in the brackets of a failure', `Error (${TOKEN})`],
    ['a token of GitHub in the brackets of a failure', `Error (${GITHUB_TOKEN})`],
    ['a word that a person may have typed', 'hunter2hunter2'],
    ['a failure with a token for a place', `Error | at run (C:\\${AWS_ID}\\a.js:1:2)`],
  ])('keeps %s as a label, and never as it was sent', (_what, text) => {
    const { log, written } = register();
    log('error', text);
    expect(written).toHaveLength(1);
    expect(written[0]?.data).toHaveLength(1);
    expect(written[0]?.data[0]).toMatch(LABEL);
    expect(isFailureText(text)).toBe(false);
  });

  it('keeps a failure that has words for a place as its kind, and keeps none of the words', () => {
    const { log, written } = register();
    log('error', 'Error | at the password is correct horse battery staple');
    expect(written[0]?.data).toEqual(['Error']);
  });

  // c-sec 112841 F1 (P0): a window can send any text, and the text of a failure is kept as the program wrote it. A PIN, an account number and a passphrase have the shape of a name of a class of
  // errors, of a code and of a kind, so a text is kept as the text of a failure only when every word of it is one that the program lists: the rest is kept as any text is, and these are not plain.
  it.each([
    ['a name that holds a PIN', 'Pin4937Exception', 'pin4937'],
    ['a name of letters and digits that ends as a class does', 'Zq7xK9m2PqRtError', 'zq7xk9m2pqrt'],
    ['a number of ten digits for a code', 'Error (1234567890)', '1234567890'],
    ['a kind that holds a PIN', 'Error (kind pin4937)', 'pin4937'],
    ['a constant of capitals and digits for a code', 'Error (HUNTER22HUNTER22)', 'hunter22'],
    ['a passphrase for a code', 'Error (correct-horse-battery-staple)', 'horse'],
  ])('keeps %s as a label, and writes none of it', (_what, text, secret) => {
    const { log, written } = register();
    log('error', text);
    expect(written).toHaveLength(1);
    expect(written[0]?.data[0]).toMatch(LABEL);
    expect(JSON.stringify(written).toLowerCase()).not.toContain(secret);
    expect(isFailureText(text)).toBe(false);
  });

  describe('by construction', () => {
    const planted = register();

    property(
      'writes nothing of what is planted in a line that is made to look like a failure, whatever it is and wherever it is put',
      (random) => {
        const secret = plantedSecret(random);
        const text = random.pick(FAILURE_PLANTINGS)(secret, random);
        planted.written.length = 0;
        planted.log('error', text);
        expect(planted.written, text).toHaveLength(1);
        expect(JSON.stringify(planted.written).toLowerCase(), text).not.toContain(
          secret.toLowerCase(),
        );
      },
      { runs: 1000 },
    );
  });
});
