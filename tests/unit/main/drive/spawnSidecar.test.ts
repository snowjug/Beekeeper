import { afterEach, describe, expect, it } from 'vitest';
import type { SidecarProcess } from '@main/hive/drive/sidecar';
import {
  cleanEnv,
  createSpawnLauncher,
  taskkillTree,
  type ExecFileLike,
} from '@main/drive/spawnSidecar';

const started: SidecarProcess[] = [];

/** Starts the Node that runs this test as the program, with a script of the test's own. */
function start(script: string, options: Parameters<typeof createSpawnLauncher>[0] = {}) {
  const proc = createSpawnLauncher(options).start(process.execPath, ['-e', script]);
  started.push(proc);
  const output: string[] = [];
  const log: string[] = [];
  const exit = new Promise<string>((resolve) => proc.onExit(resolve));
  proc.onOutput((text) => output.push(text));
  proc.onLog((text) => log.push(text));
  return { proc, output, log, exit, text: () => output.join('') };
}

async function until(done: () => boolean, ms = 5000): Promise<void> {
  const limit = Date.now() + ms;
  while (!done()) {
    if (Date.now() > limit) throw new Error('it did not happen in time');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

afterEach(() => {
  for (const proc of started.splice(0)) void proc.kill();
});

describe('the environment a program is given', () => {
  it('holds what it needs to run and to find the screen, in any case on Windows, and nothing else', () => {
    const env = cleanEnv({
      PATH: '/usr/bin',
      Path: 'C:\\Windows',
      SystemRoot: 'C:\\Windows',
      DISPLAY: ':95',
      OPENAI_API_KEY: 'sk-secret',
      GITHUB_TOKEN: 'secret',
      AZURE_OPENAI_KEY: 'secret',
      ELECTRON_RUN_AS_NODE: '1',
      HTTP_PROXY: 'http://proxy',
    });
    expect(env).toEqual({
      PATH: '/usr/bin',
      Path: 'C:\\Windows',
      SystemRoot: 'C:\\Windows',
      DISPLAY: ':95',
    });
  });

  it('adds the variables it is told to, which win over what was there', () => {
    expect(cleanEnv({ DISPLAY: ':1', LANG: 'en' }, { DISPLAY: ':95' })).toEqual({
      DISPLAY: ':95',
      LANG: 'en',
    });
  });
});

describe('a program that is started', () => {
  it('is sent text on its input and says its answers on its output, as text, in the pieces they come in', async () => {
    const { proc, text } = start(
      "process.stdin.setEncoding('utf8');process.stdin.on('data',d=>process.stdout.write('got:'+d))",
    );
    proc.write('hello\n');
    await until(() => text().includes('got:hello'));
    proc.write('again\n');
    await until(() => text().includes('got:again'));
  });

  it('reads multi-byte text that comes in two pieces as the character it is', async () => {
    const { text } = start(
      'process.stdout.write(Buffer.from([0x78,0xe2,0x82]));setTimeout(()=>process.stdout.write(Buffer.from([0xac,0x0a])),80)',
    );
    await until(() => text().includes('\n'));
    expect(text()).toBe('x\u20ac\n');
  });

  it('hands its log to the log, apart from the answers', async () => {
    const { output, log, exit } = start("console.error('capture started');process.exit(0)");
    await exit;
    expect(log.join('')).toContain('capture started');
    expect(output).toEqual([]);
  });

  it('says how it ended, also to a listener that asks late', async () => {
    const { proc, exit } = start('process.exit(3)');
    expect(await exit).toBe('exited with code 3');
    const late = await new Promise<string>((resolve) => proc.onExit(resolve));
    expect(late).toBe('exited with code 3');
  });

  it('says so when there is no such program, and does not throw', async () => {
    const proc = createSpawnLauncher().start('/definitely/not/here/deskdive', ['mcp']);
    const reason = await new Promise<string>((resolve) => proc.onExit(resolve));
    expect(reason).toMatch(/could not run/);
    expect(() => proc.write('x')).toThrow();
  });

  it('is ended by kill, and kill can be said again', async () => {
    const { proc, exit } = start('setInterval(()=>{},1000)');
    await new Promise((resolve) => setTimeout(resolve, 100));
    void proc.kill();
    expect(await exit).toMatch(/ended by SIGTERM|exited with code/);
    void proc.kill();
  });

  it('cannot be written to once it has ended', async () => {
    const { proc, exit } = start('process.exit(0)');
    await exit;
    expect(() => proc.write('late\n')).toThrow();
  });

  it('gets its arguments as they are, with no shell to read them', async () => {
    const odd = ['mcp', '$(echo hacked)', 'a;b', '"quoted"', '--x=y z'];
    const proc = createSpawnLauncher().start(process.execPath, [
      '-e',
      'process.stdout.write(JSON.stringify(process.argv.slice(1)))',
      ...odd,
    ]);
    started.push(proc);
    let said = '';
    proc.onOutput((text) => {
      said += text;
    });
    await new Promise<string>((resolve) => proc.onExit(resolve));
    expect(JSON.parse(said)).toEqual(odd);
  });

  it('is given a clean environment of its own, with the variables it was told to have', async () => {
    process.env['BEEKEEPER_TEST_SECRET'] = 'must-not-travel';
    try {
      const { text, exit } = start(
        'process.stdout.write(JSON.stringify([process.env.BEEKEEPER_TEST_SECRET ?? null, process.env.DISPLAY ?? null, Boolean(process.env.PATH)]))',
        { extraEnv: { DISPLAY: ':97' } },
      );
      await exit;
      expect(JSON.parse(text())).toEqual([null, ':97', true]);
    } finally {
      delete process.env['BEEKEEPER_TEST_SECRET'];
    }
  });
});

describe('ending a program and what it started', () => {
  it('has the way of ending a tree do it, by the id of the process, in place of a signal to the process alone', async () => {
    const ended: number[] = [];
    const endTree = (pid: number): Promise<void> => {
      ended.push(pid);
      process.kill(pid, 'SIGKILL');
      return Promise.resolve();
    };
    const { proc, text, exit } = start('console.log(process.pid);setInterval(()=>{},1000)', {
      endTree,
    });
    await until(() => text().trim() !== '');
    void proc.kill();
    // Windows has no signals: a process that is ended by its id says that it exited with 1, where one that is ended through the handle that its parent holds says which signal it was given.
    expect(await exit).toBe(
      process.platform === 'win32' ? 'exited with code 1' : 'ended by SIGKILL',
    );
    expect(ended).toEqual([Number(text().trim())]);
  });

  it('ends the process as the signal does, and at once, when the tree could not be ended', async () => {
    const { proc, text, exit } = start('console.log(1);setInterval(()=>{},1000)', {
      endTree: () => Promise.reject(new Error('no taskkill')),
    });
    await until(() => text().trim() !== '');
    const asked = Date.now();
    void proc.kill();
    expect(await exit).toBe('ended by SIGKILL');
    // Not after the time that a program that was asked to end is given.
    expect(Date.now() - asked).toBeLessThan(1500);
  });
});

describe('taskkill', () => {
  it('ends a process and what it started, by its id, with no window of its own, from the system folder of Windows', async () => {
    const calls: Array<{ file: string; args: readonly string[]; options: unknown }> = [];
    const run: ExecFileLike = (file, args, options, done) => {
      calls.push({ file, args, options });
      done(null);
    };
    await taskkillTree(1234, run, { SystemRoot: 'D:\\Windows' });
    expect(calls).toEqual([
      {
        file: 'D:\\Windows\\System32\\taskkill.exe',
        args: ['/PID', '1234', '/T', '/F'],
        options: { windowsHide: true, timeout: 10_000 },
      },
    ]);
  });

  it('looks in C:\\Windows when the PC does not say where Windows is', async () => {
    const files: string[] = [];
    const run: ExecFileLike = (file, _args, _options, done) => {
      files.push(file);
      done(null);
    };
    await taskkillTree(1, run, {});
    expect(files).toEqual(['C:\\Windows\\System32\\taskkill.exe']);
  });

  it('says so when it could not, so that the process is ended as a signal ends it', async () => {
    const run: ExecFileLike = (_file, _args, _options, done) => done(new Error('Access denied'));
    await expect(taskkillTree(1, run, { SystemRoot: 'C:\\Windows' })).rejects.toThrow(
      'Access denied',
    );
  });

  it('does not say so when the process was not there to be ended (taskkill ends with 128): it ended by itself, and nothing is left for taskkill', async () => {
    const run: ExecFileLike = (_file, _args, _options, done) =>
      done(Object.assign(new Error('The process "1" not found.'), { code: 128 }));
    await expect(taskkillTree(1, run, { SystemRoot: 'C:\\Windows' })).resolves.toBeUndefined();
  });

  it.each([
    ['taskkill was refused (it ends with 1)', { code: 1 }],
    [
      'taskkill itself was ended for taking too long',
      { code: null, killed: true, signal: 'SIGTERM' },
    ],
  ])('says so when %s', async (_what, fields) => {
    const run: ExecFileLike = (_file, _args, _options, done) =>
      done(Object.assign(new Error('taskkill failed'), fields));
    await expect(taskkillTree(1, run, { SystemRoot: 'C:\\Windows' })).rejects.toThrow(
      'taskkill failed',
    );
  });
});
