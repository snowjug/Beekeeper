/**
 * What runs the command of a project (AG-07c): the line that holds a command back until it is held, what it is given of the environment, what is kept of its output, and how it is ended. The runs of
 * real commands are those of a POSIX shell; `tests/windows/commandRunner.windows.test.ts` runs them in cmd with a job object.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { readable, tailOf, type RunRequest } from '@main/hive/developer/run';
import {
  commandEnv,
  createCommandRunner,
  gated,
  type Contain,
  type Spawn,
} from '@main/system/commandRunner';

const folder = mkdtempSync(join(tmpdir(), 'bk-run-'));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const POSIX = process.platform !== 'win32';

const request = (command: string, over: Partial<RunRequest> = {}): RunRequest => ({
  command,
  cwd: folder,
  signal: new AbortController().signal,
  timeoutMs: 30_000,
  maxBytes: 64 * 1024,
  proceed: () => true,
  ...over,
});

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** A process that is ended takes a moment to be gone. */
const gone = async (pid: number): Promise<boolean> => {
  for (let tries = 0; tries < 100 && alive(pid); tries += 1) {
    await new Promise((done) => setTimeout(done, 50));
  }
  return !alive(pid);
};

describe('the line of a command', () => {
  it('waits for a line before it runs, and on Windows runs a second cmd with the console in UTF-8 and gives its exit status', () => {
    expect(gated('npm test', 'win32')).toBe(
      'set /p BK_GO=& %SystemRoot%\\System32\\chcp.com 65001 >nul& %SystemRoot%\\System32\\cmd.exe /d /v:off /s /c "!BK_LINE!"& call exit %^errorlevel%',
    );
    expect(gated('npm test', 'linux')).toBe('read -r BK_GO; npm test');
  });
});

describe('the variables a command is given', () => {
  it('are the ones of the program without keys, tokens and passwords and its own, with the ones for a run in place of any spelling of them', () => {
    const env = commandEnv({
      PATH: '/bin',
      HOME: '/home/a',
      AZURE_OPENAI_KEY: 'k',
      AZURE_OPENAI_ENDPOINT: 'https://x',
      azure_speech_region: 'r',
      GITHUB_TOKEN: 't',
      NPM_AUTH_TOKEN: 't',
      CLIENT_SECRET: 's',
      DB_PASSWORD: 'p',
      SOME_API_KEY: 'k',
      AWS_ACCESS_KEY: 'k',
      // c-cor 192853 F4, c-sec 192605 F1: names that say key, token or password in other ways, and values that carry one.
      AWS_ACCESS_KEY_ID: 'k',
      GITHUB_PAT: 't',
      GH_PAT: 't',
      MYSQL_PWD: 'p',
      npm_config__auth: 'dXNlcjpwYXNz',
      AZURE_STORAGE_CONNECTION_STRING: 'x',
      DATABASE_URL: 'postgres://ann:hunter2@db/shop',
      SHOP_DB: 'Server=db;User=ann;Password=hunter2;',
      PATHEXT: '.EXE',
      ELECTRON_RENDERER_URL: 'u',
      BEEKEEPER_E2E: '1',
      Ci: '0',
      NODEFAULTCURRENTDIRECTORYINEXEPATH: '0',
    });
    expect(env).toEqual({
      PATH: '/bin',
      HOME: '/home/a',
      PATHEXT: '.EXE',
      CI: '1',
      NO_COLOR: '1',
      FORCE_COLOR: '0',
      NoDefaultCurrentDirectoryInExePath: '1',
    });
  });
});

describe('what a command wrote', () => {
  it('is read without colours and controls, a line that was written over as it ended up', () => {
    expect(readable('\u001b[32m✓\u001b[0m ok\r\n\u001b]0;title\u0007 10%\r 100%\u0008\n\n')).toBe(
      '✓ ok\n 100%',
    );
  });

  it('keeps whole lines of its end', () => {
    expect(tailOf('one\ntwo\nthree', 9)).toEqual({ text: 'three', cut: true });
    expect(tailOf('one', 9)).toEqual({ text: 'one', cut: false });
  });
});

describe('a run that cannot be held', () => {
  const child = () => {
    const sent: string[] = [];
    const killed: number[] = [];
    const fake = {
      pid: 7,
      stdin: { on: () => undefined, end: (text: string) => sent.push(text) },
      stdout: { on: () => undefined, destroy: () => undefined },
      stderr: { on: () => undefined, destroy: () => undefined },
      on: () => undefined,
      kill: () => killed.push(1),
    };
    const spawn = vi.fn(() => fake) as unknown as Spawn;
    return { spawn, sent, killed };
  };

  it.each([
    ['the job cannot be made', (): Promise<Contain> => Promise.resolve(() => null)],
    ['the calls of Windows cannot be loaded', () => Promise.reject(new Error('no koffi'))],
  ])('is not started when %s: nothing is sent to it', async (_what, contain) => {
    const { spawn, sent, killed } = child();
    const runner = createCommandRunner({ platform: 'win32', spawn, contain, env: () => ({}) });
    await expect(runner.run(request('npm test'))).resolves.toEqual({
      ok: false,
      reason: 'not-started',
    });
    expect(sent).toEqual([]);
    expect(killed.length).toBeLessThanOrEqual(1);
  });

  // Windows run of 2db8920: cmd's own `echo` wrote in the old code page, which it had read before `chcp` changed it.
  it('hands the command on Windows to a second cmd that starts after the console was set to UTF-8', async () => {
    const { spawn } = child();
    const contain = (): Promise<Contain> => Promise.resolve(() => null);
    const runner = createCommandRunner({ platform: 'win32', spawn, contain, env: () => ({}) });
    await runner.run(request('echo é & node x.js'));
    const [file, args, options] = vi.mocked(spawn).mock.calls[0]!;
    expect(file).toBe('C:\\Windows\\System32\\cmd.exe');
    expect(args).toEqual(['/d', '/v:on', '/s', '/c', `"${gated('echo é & node x.js', 'win32')}"`]);
    expect(options.windowsVerbatimArguments).toBe(true);
    expect(options.env?.['BK_LINE']).toBe('echo é & node x.js & call exit %^errorlevel%');
  });

  it('is not started, and nothing runs, when the last word says no once it is held', async () => {
    const { spawn, sent } = child();
    const end = vi.fn();
    const runner = createCommandRunner({
      platform: 'win32',
      spawn,
      contain: () => Promise.resolve(() => ({ end, close: () => undefined })),
      env: () => ({}),
    });
    const proceed = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(false);
    await expect(runner.run(request('npm test', { proceed }))).resolves.toEqual({
      ok: false,
      reason: 'held',
    });
    expect(end).toHaveBeenCalled();
    expect(sent).toEqual([]);
  });
});

describe.skipIf(!POSIX)('a command that runs', () => {
  const runner = createCommandRunner();

  it('gives what it wrote on both outputs, and its exit status', async () => {
    const result = await runner.run(request('echo out; echo err >&2; exit 3'));
    expect(result).toMatchObject({ ok: true, code: 3, cut: false, timedOut: false });
    expect(result.ok && result.output.split('\n').sort()).toEqual(['', 'err', 'out']);
  });

  it('has nothing to read, so that one that asks does not wait', async () => {
    await expect(runner.run(request('cat; echo done'))).resolves.toMatchObject({
      ok: true,
      code: 0,
      output: 'done\n',
    });
  });

  it('keeps the end of a long output only', async () => {
    const result = await runner.run(
      request('i=0; while [ $i -lt 2000 ]; do echo "line $i"; i=$((i+1)); done', { maxBytes: 100 }),
    );
    expect(result).toMatchObject({ ok: true, cut: true });
    expect(result.ok && result.output.length).toBeLessThanOrEqual(100);
    expect(result.ok && result.output.endsWith('line 1999\n')).toBe(true);
  });

  it('is ended with all that it started when the time is up', async () => {
    const result = await runner.run(request('sleep 30 & echo $!; wait', { timeoutMs: 1_000 }));
    expect(result).toMatchObject({ ok: true, timedOut: true });
    const pid = Number(result.ok ? result.output.trim() : Number.NaN);
    expect(pid).toBeGreaterThan(0);
    expect(await gone(pid)).toBe(true);
  });

  it('is ended with all that it started at a stop, and says that it was stopped', async () => {
    const stop = new AbortController();
    const marker = join(folder, 'started');
    const running = runner.run(
      request(`sleep 30 & echo $! > ${marker}; wait`, { signal: stop.signal }),
    );
    await vi.waitFor(() => expect(existsSync(marker)).toBe(true), { timeout: 10_000 });
    await vi.waitFor(() => expect(readFileSync(marker, 'utf8').trim()).not.toBe(''));
    const pid = Number(readFileSync(marker, 'utf8').trim());
    stop.abort();
    await expect(running).resolves.toEqual({ ok: false, reason: 'stopped' });
    expect(await gone(pid)).toBe(true);
  });

  it('ends what it left running behind', async () => {
    const result = await runner.run(request('sleep 30 >/dev/null 2>&1 & echo $!'));
    expect(result).toMatchObject({ ok: true, code: 0 });
    expect(await gone(Number(result.ok ? result.output.trim() : Number.NaN))).toBe(true);
  });

  it('runs one at a time, and runs nothing that the last word does not allow', async () => {
    const marker = join(folder, 'never');
    const first = runner.run(request('sleep 1'));
    await expect(runner.run(request('true'))).resolves.toEqual({ ok: false, reason: 'busy' });
    await first;
    await expect(runner.run(request(`touch ${marker}`, { proceed: () => false }))).resolves.toEqual(
      { ok: false, reason: 'held' },
    );
    expect(existsSync(marker)).toBe(false);
  });
});
