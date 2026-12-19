import { describe, expect, it } from 'vitest';
import {
  assertWindows,
  defaultExecFile,
  defaultSpawnDetached,
  getEnv,
  LauncherFailed,
  resolveSystemPaths,
  toSystemError,
} from '@main/system/exec';
import { SystemError } from '@main/system/types';
import { childProcessError } from './support';

describe('getEnv', () => {
  it('looks variables up case-insensitively', () => {
    const env = { SystemRoot: 'C:\\Windows', Path: 'x' };
    expect(getEnv(env, 'SystemRoot')).toBe('C:\\Windows');
    expect(getEnv(env, 'SYSTEMROOT')).toBe('C:\\Windows');
    expect(getEnv(env, 'path')).toBe('x');
    expect(getEnv(env, 'missing')).toBeUndefined();
  });
});

describe('resolveSystemPaths', () => {
  it('returns absolute Windows paths below SystemRoot', () => {
    expect(resolveSystemPaths({ SystemRoot: 'D:\\Win' })).toEqual({
      powershell: 'D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      explorer: 'D:\\Win\\explorer.exe',
      cmd: 'D:\\Win\\System32\\cmd.exe',
      rundll32: 'D:\\Win\\System32\\rundll32.exe',
      shutdown: 'D:\\Win\\System32\\shutdown.exe',
      taskkill: 'D:\\Win\\System32\\taskkill.exe',
    });
  });

  it('falls back to windir and then to C:\\Windows', () => {
    expect(resolveSystemPaths({ windir: 'E:\\W' }).cmd).toBe('E:\\W\\System32\\cmd.exe');
    expect(resolveSystemPaths({}).cmd).toBe('C:\\Windows\\System32\\cmd.exe');
  });
});

describe('assertWindows', () => {
  it('only accepts win32', () => {
    expect(() => assertWindows('win32')).not.toThrow();
    expect(() => assertWindows('linux')).toThrow(SystemError);
    expect(() => assertWindows('darwin')).toThrowError(/only available on Windows/);
  });
});

describe('toSystemError', () => {
  it.each([
    [{ code: 'ENOENT' }, 'unsupported', 'Thing is not available on this PC.'],
    [{ killed: true }, 'timeout', 'Thing took too long.'],
    [{ code: 'ETIMEDOUT' }, 'timeout', 'Thing took too long.'],
    [{ code: 1, stderr: '\r\n  Access denied\r\nmore' }, 'failed', 'Thing failed: Access denied'],
    [{ code: 2, stderr: '' }, 'failed', 'Thing failed: Command failed'],
  ] as const)('maps %j to %s', (fields, code, message) => {
    const error = toSystemError(childProcessError(fields), 'Thing');
    expect(error).toBeInstanceOf(SystemError);
    expect(error.code).toBe(code);
    expect(error.message).toBe(message);
  });

  it('keeps the original error as the cause and truncates long details', () => {
    const original = childProcessError({ code: 1, stderr: 'x'.repeat(500) });
    const error = toSystemError(original, 'Thing');
    expect(error.cause).toBe(original);
    expect(error.message.length).toBeLessThan(330);
  });

  it('passes SystemErrors through and copes with non-error values', () => {
    const original = new SystemError('not-found', 'nope');
    expect(toSystemError(original, 'Thing')).toBe(original);
    expect(toSystemError('boom', 'Thing').message).toBe('Thing failed.');
    expect(toSystemError(undefined, 'Thing').code).toBe('failed');
  });
});

describe('defaultExecFile', () => {
  const node = process.execPath;

  it('runs a program with an argument array and returns its output', async () => {
    const result = await defaultExecFile(node, [
      '-e',
      'process.stdout.write("héllo ✓ " + process.argv[1])',
      'a b',
    ]);
    expect(result).toEqual({ stdout: 'héllo ✓ a b', stderr: '' });
  });

  it('rejects with the exit code and the captured output', async () => {
    await expect(
      defaultExecFile(node, ['-e', 'process.stderr.write("bad"); process.exit(3)']),
    ).rejects.toMatchObject({ code: 3, stderr: 'bad' });
  });

  it('kills a program that exceeds the timeout', async () => {
    const failure = await defaultExecFile(node, ['-e', 'setTimeout(() => {}, 20000)'], {
      timeout: 200,
    }).catch((error: unknown) => error);
    expect(failure).toMatchObject({ killed: true });
    expect(toSystemError(failure, 'Thing').code).toBe('timeout');
  });

  it('ends a program when the signal aborts, and rejects as a call that was aborted does', async () => {
    const stop = new AbortController();
    const started = Date.now();
    const running = defaultExecFile(node, ['-e', 'setTimeout(() => {}, 20000)'], {
      signal: stop.signal,
    }).catch((error: unknown) => error);
    setTimeout(() => stop.abort(), 200);
    expect(await running).toMatchObject({ code: 'ABORT_ERR' });
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it('reports a missing program', async () => {
    const failure = await defaultExecFile('C:\\definitely\\missing\\program.exe', []).catch(
      (error: unknown) => error,
    );
    expect(toSystemError(failure, 'Thing').code).toBe('unsupported');
  });
});

describe('defaultSpawnDetached', () => {
  it('resolves once the program has started', async () => {
    await expect(
      defaultSpawnDetached(process.execPath, ['-e', ''], { hidden: true }),
    ).resolves.toBeUndefined();
  });

  it('rejects when the program cannot be started', async () => {
    await expect(
      defaultSpawnDetached('C:\\definitely\\missing\\program.exe', []),
    ).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('does not look at how a program ends unless it is a launcher (Explorer ends with 1 when it worked)', async () => {
    await expect(
      defaultSpawnDetached(process.execPath, ['-e', 'process.exit(1)']),
    ).resolves.toBeUndefined();
  });

  describe('for a launcher, whose start is not the start of what it was to start', () => {
    const node = process.execPath;

    it('rejects when the launcher ends with an error: what it was to start did not start', async () => {
      await expect(
        defaultSpawnDetached(node, ['-e', 'process.exit(3)'], { launcherWaitMs: 10_000 }),
      ).rejects.toBeInstanceOf(LauncherFailed);
      await expect(
        defaultSpawnDetached(node, ['-e', 'process.exit(7)'], { launcherWaitMs: 10_000 }),
      ).rejects.toMatchObject({ exitCode: 7 });
    });

    it('resolves as soon as the launcher has ended without an error, and does not wait out the time', async () => {
      const began = Date.now();
      await expect(
        defaultSpawnDetached(node, ['-e', ''], { launcherWaitMs: 10_000 }),
      ).resolves.toBeUndefined();
      expect(Date.now() - began).toBeLessThan(5000);
    });

    it('takes a launcher that is still going after the time to have started what it was to start', async () => {
      const began = Date.now();
      await expect(
        defaultSpawnDetached(node, ['-e', 'setTimeout(() => {}, 3000)'], { launcherWaitMs: 300 }),
      ).resolves.toBeUndefined();
      expect(Date.now() - began).toBeLessThan(2500);
    });

    it('still rejects when the launcher itself cannot be started', async () => {
      await expect(
        defaultSpawnDetached('C:\\definitely\\missing\\program.exe', [], {
          launcherWaitMs: 10_000,
        }),
      ).rejects.toMatchObject({ code: 'ENOENT' });
    });
  });
});

describe('toSystemError for a launcher that failed', () => {
  it('says that Windows could not start it, and why that may be, with the code kept for the log', () => {
    const failure = new LauncherFailed(9059);
    const mapped = toSystemError(failure, 'Starting Paint');
    expect(mapped.code).toBe('failed');
    expect(mapped.message).toBe(
      'Starting Paint failed: Windows could not start it. It may not be on this PC, or it was not allowed to start.',
    );
    expect(mapped.cause).toBe(failure);
    expect(failure.exitCode).toBe(9059);
  });
});
