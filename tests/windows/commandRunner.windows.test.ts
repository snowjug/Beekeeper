/**
 * The command of a project as Beekeeper runs it on Windows (AG-07c), which the unit tests can only run in a POSIX shell: cmd gives the exit status of a program and of a batch file, a program of the
 * folder is not found by its bare name, and the job object ends all that a command started, whether it ended or was stopped. Switched on by `npm run verify:windows`.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { RunRequest } from '@main/hive/developer/run';
import { createCommandRunner } from '@main/system/commandRunner';

const enabled = process.platform === 'win32' && process.env['BEEKEEPER_WINDOWS_VERIFY'] === '1';

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const gone = async (pid: number): Promise<boolean> => {
  for (let tries = 0; tries < 100 && alive(pid); tries += 1) {
    await new Promise((done) => setTimeout(done, 100));
  }
  return !alive(pid);
};

describe.skipIf(!enabled)('the test command of a project, run by cmd in a job object', () => {
  const runner = createCommandRunner();
  let folder = '';

  const request = (command: string, over: Partial<RunRequest> = {}): RunRequest => ({
    command,
    cwd: folder,
    signal: new AbortController().signal,
    timeoutMs: 60_000,
    maxBytes: 64 * 1024,
    proceed: () => true,
    ...over,
  });

  beforeAll(() => {
    folder = mkdtempSync(join(tmpdir(), 'beekeeper-verify-run-'));
    writeFileSync(
      join(folder, 'fail.cmd'),
      '@echo off\r\necho from the batch file\r\nexit /b 5\r\n',
    );
    writeFileSync(join(folder, 'planted.cmd'), '@echo off\r\necho planted\r\n');
    // Starts a program of its own that outlives it, writes its id and ends, or waits.
    writeFileSync(
      join(folder, 'spawner.js'),
      [
        "const { spawn } = require('node:child_process');",
        "const { writeFileSync } = require('node:fs');",
        "const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { detached: true, stdio: 'ignore' });",
        'child.unref();',
        'writeFileSync(process.argv[2], String(child.pid));',
        "if (process.argv[3] === 'wait') setTimeout(() => {}, 120000);",
      ].join('\n'),
    );
  });
  // The processes that the job ended let go of the folder, their working one, a moment after the command has returned.
  afterAll(() => rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }));

  it.each([
    ["node -e \"console.log('out'); console.error('err')\"", 0],
    ['node -e "process.exit(3)"', 3],
    ['exit 7', 7],
    ['.\\fail.cmd', 5],
  ])('[AG-07] gives the exit status of %s', async (command, code) => {
    await expect(runner.run(request(command))).resolves.toMatchObject({ ok: true, code });
  });

  it('[AG-07] gives what the command wrote on both outputs', async () => {
    const result = await runner.run(
      request("node -e \"console.log('out-line'); console.error('err-line')\""),
    );
    expect(result.ok && result.output).toContain('out-line');
    expect(result.ok && result.output).toContain('err-line');
  });

  // c-win 195749 F3: cmd and PowerShell write in the code page of the console, which was not UTF-8, so that words beyond ASCII came out wrong.
  it.each(['echo é 日本', 'powershell -NoProfile -Command "Write-Output \'é 日本\'"'])(
    '[AG-07] reads words beyond ASCII as %s writes them',
    async (command) => {
      const result = await runner.run(request(command));
      expect(result.ok && result.output).toContain('é 日本');
    },
  );

  // The command reaches the second cmd by delayed expansion, which must change nothing of it.
  it('[AG-07] runs a command as it was typed, special characters and all', async () => {
    const result = await runner.run(request('node -e "console.log(\'a & b | c > d ^ !PATH! e\')"'));
    expect(result.ok && result.output).toContain('a & b | c > d ^ !PATH! e');
  });

  // c-sec 213428 F1: the command is handed to the second cmd by delayed expansion, which must not read it again.
  it('[AG-07] leaves what looks like a delayed variable as it is written', async () => {
    const withVariable = createCommandRunner({
      env: () => ({ ...process.env, FOO: '1&echo injected' }),
    });
    const result = await withVariable.run(request('echo hello! !FOO!'));
    expect(result).toMatchObject({ ok: true, code: 0 });
    expect(result.ok && result.output).toContain('hello! !FOO!');
    expect(result.ok && result.output).not.toContain('injected');
  });

  it('[AG-07] does not find a program of the folder by its bare name, so that a planted one cannot take the place of the real one', async () => {
    const result = await runner.run(request('planted'));
    expect(result).toMatchObject({ ok: true });
    expect(result.ok && result.code).not.toBe(0);
    expect(result.ok && /^planted\r?$/m.test(result.output)).toBe(false);
  });

  it('[AG-07] ends a program that the command left running when it ended', async () => {
    const mark = join(folder, 'left.pid');
    await expect(runner.run(request(`node spawner.js "${mark}"`))).resolves.toMatchObject({
      ok: true,
      code: 0,
    });
    expect(await gone(Number(readFileSync(mark, 'utf8')))).toBe(true);
  });

  it('[AG-07] ends all that the command started at a stop', async () => {
    const mark = join(folder, 'stopped.pid');
    const stop = new AbortController();
    const running = runner.run(request(`node spawner.js "${mark}" wait`, { signal: stop.signal }));
    await vi.waitFor(() => expect(existsSync(mark) && readFileSync(mark, 'utf8')).toBeTruthy(), {
      timeout: 30_000,
      interval: 100,
    });
    stop.abort();
    await expect(running).resolves.toEqual({ ok: false, reason: 'stopped' });
    expect(await gone(Number(readFileSync(mark, 'utf8')))).toBe(true);
  });
});
