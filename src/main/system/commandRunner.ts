/**
 * Runs the command of a project as the user would type it (AG-07c), held so that all that it starts can be ended: on Windows in a job object, which the command joins before it starts, and elsewhere in a
 * group of its own. The command waits for a line that it is sent only once it is held. It is given the variables of this program without those that name keys, tokens or passwords, and its output is
 * kept to the end of it. A stop, the time limit and its own end all end what is left of it.
 */
import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { win32 } from 'node:path';
import type { CommandRunner, RunRequest, RunResult } from '../hive/developer/run';
import { loadKoffi, type KoffiLike, type KoffiLoader } from './win32';

/** A started program, held with all that it starts. */
export interface Container {
  /** Ends every member now. */
  end(): void;
  /** Lets go of it, which ends what is left. */
  close(): void;
}

export type Contain = (pid: number) => Container | null;

const JOB_EXTENDED_LIMITS = 9;
const KILL_ON_JOB_CLOSE = 0x2000;
const PROCESS_TERMINATE = 0x0001;
const PROCESS_SET_QUOTA = 0x0100;

/** A job object of kernel32 for each program: it ends its members when it is closed, and none can leave it. */
export function bindJobs(koffi: KoffiLike, arch: string = process.arch): Contain {
  const kernel32 = koffi.load('kernel32.dll');
  const createJob = kernel32.func('void *CreateJobObjectW(void *attributes, str16 name)') as (
    attributes: null,
    name: null,
  ) => unknown;
  const setInformation = kernel32.func(
    'int SetInformationJobObject(void *job, int what, void *information, uint32 length)',
  ) as (job: unknown, what: number, information: Buffer, length: number) => number;
  const openProcess = kernel32.func(
    'void *OpenProcess(uint32 access, int inherit, uint32 pid)',
  ) as (access: number, inherit: number, pid: number) => unknown;
  const assign = kernel32.func('int AssignProcessToJobObject(void *job, void *process)') as (
    job: unknown,
    process: unknown,
  ) => number;
  const terminate = kernel32.func('int TerminateJobObject(void *job, uint32 code)') as (
    job: unknown,
    code: number,
  ) => number;
  const closeHandle = kernel32.func('int CloseHandle(void *handle)') as (handle: unknown) => number;

  return (pid) => {
    const job = createJob(null, null);
    if (job === null) return null;
    // JOBOBJECT_EXTENDED_LIMIT_INFORMATION: the flags of the basic limits are at 16.
    const limits = Buffer.alloc(arch === 'ia32' ? 112 : 144);
    limits.writeUInt32LE(KILL_ON_JOB_CLOSE, 16);
    const handle = openProcess(PROCESS_TERMINATE | PROCESS_SET_QUOTA, 0, pid);
    const held =
      handle !== null &&
      setInformation(job, JOB_EXTENDED_LIMITS, limits, limits.length) !== 0 &&
      assign(job, handle) !== 0;
    if (handle !== null) closeHandle(handle);
    if (!held) {
      closeHandle(job);
      return null;
    }
    let open = true;
    return {
      end: () => {
        if (open) terminate(job, 1);
      },
      close: () => {
        if (!open) return;
        open = false;
        closeHandle(job);
      },
    };
  };
}

/** The group of a program that was started as the leader of one (`detached`). */
export const processGroup: Contain = (pid) => {
  const end = (): void => {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      // Nothing of it is left.
    }
  };
  return { end, close: end };
};

/**
 * Names of variables that hold keys, tokens or passwords (`GITHUB_PAT`, `MYSQL_PWD`, `AWS_ACCESS_KEY_ID`, `npm_config__auth`), and of the variables of this program: none is given to a command,
 * whose output a model is shown.
 */
const WITHHELD =
  /(?:api[_-]?key|token|secret|passw(?:or)?d|credential|conn(?:ection)?_?str(?:ing)?)|(?:^|_)(?:key|pat|pwd|pass|dsn)(?:_|$)|_auth$|^(?:electron|beekeeper|azure_openai|azure_speech)_/i;
/** A value that carries a password itself: an address with a user and a password, or a connection string with one. */
const HOLDS_PASSWORD =
  /:\/\/[^/\s:@]*:[^/\s@]+@|(?:^|;)\s*(?:password|pwd|accountkey|sharedaccesskey)\s*=/i;

/** What a command is started with: no colours and no questions, and Windows does not look for a program in the folder that it runs in (a planted `npm.cmd`). */
const SET: Readonly<Record<string, string>> = {
  CI: '1',
  NO_COLOR: '1',
  FORCE_COLOR: '0',
  NoDefaultCurrentDirectoryInExePath: '1',
};

export function commandEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  // Windows reads a name in any case: the ones that are set here take the place of any spelling of them.
  const taken = new Set(Object.keys(SET).map((name) => name.toLowerCase()));
  const kept = Object.entries(env).filter(
    ([name, value]) =>
      value !== undefined &&
      !WITHHELD.test(name) &&
      !HOLDS_PASSWORD.test(value) &&
      !taken.has(name.toLowerCase()),
  );
  return { ...Object.fromEntries(kept), ...SET };
}

/** The variable that holds the command on Windows, which the first cmd puts in the line of the second. */
const LINE_VAR = 'BK_LINE';

/** Gives the exit status of what ran before it, which a batch file that ends a line does not always give. */
const GIVE_EXIT = 'call exit %^errorlevel%';

/**
 * The line that runs a command once a line that lets it start is sent. On Windows the console is first set to UTF-8, in which what is written is read. cmd reads the code page of the console when
 * it starts, so the command is run by a second cmd that starts after that (its own `echo` would write in the old one). The first puts it in the line of the second by delayed expansion, as it is,
 * special characters and all, from `LINE_VAR`.
 */
export function gated(command: string, platform: string): string {
  return platform === 'win32'
    ? `set /p BK_GO=& %SystemRoot%\\System32\\chcp.com 65001 >nul& %SystemRoot%\\System32\\cmd.exe /d /v:off /s /c "!${LINE_VAR}!"& ${GIVE_EXIT}`
    : `read -r BK_GO; ${command}`;
}

/** How long the pipes are waited for after the program ended, for what it wrote last. */
const PIPES_MS = 2_000;

export type Spawn = (
  command: string,
  args: readonly string[],
  options: SpawnOptions,
) => ChildProcess;

export interface CommandRunnerOptions {
  /** Default: this machine's. */
  platform?: string;
  /** Default: this program's, asked at every run. */
  env?: () => NodeJS.ProcessEnv;
  spawn?: Spawn;
  /** Default: job objects on Windows, process groups elsewhere. */
  contain?: () => Promise<Contain>;
  /** Default: the real koffi. */
  load?: KoffiLoader;
}

export function createCommandRunner(options: CommandRunnerOptions = {}): CommandRunner {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? ((): NodeJS.ProcessEnv => process.env);
  const spawn: Spawn = options.spawn ?? nodeSpawn;
  let jobs: Promise<Contain> | null = null;
  const contain =
    options.contain ??
    (platform === 'win32'
      ? (): Promise<Contain> => {
          jobs ??= (options.load ?? loadKoffi)().then((koffi) => bindJobs(koffi));
          return jobs;
        }
      : (): Promise<Contain> => Promise.resolve(processGroup));
  let running = false;

  async function start(request: RunRequest): Promise<RunResult> {
    const { command, cwd, signal, timeoutMs, maxBytes, proceed } = request;
    const notStarted: RunResult = { ok: false, reason: 'not-started' };
    let hold: Contain;
    try {
      hold = await contain();
    } catch {
      jobs = null;
      return notStarted;
    }
    if (signal.aborted) return { ok: false, reason: 'stopped' };
    if (!proceed()) return { ok: false, reason: 'held' };

    let child: ChildProcess;
    try {
      const options: SpawnOptions = {
        cwd,
        windowsHide: true,
        detached: platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe'],
      };
      const given = commandEnv(env());
      child =
        platform === 'win32'
          ? spawn(
              win32.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'cmd.exe'),
              ['/d', '/v:on', '/s', '/c', `"${gated(command, platform)}"`],
              {
                ...options,
                env: { ...given, [LINE_VAR]: `${command} & ${GIVE_EXIT}` },
                windowsVerbatimArguments: true,
              },
            )
          : spawn(gated(command, platform), [], { ...options, env: given, shell: true });
    } catch {
      return notStarted;
    }

    return new Promise<RunResult>((resolve) => {
      const chunks: Buffer[] = [];
      let size = 0;
      let cut = false;
      const keep = (chunk: Buffer): void => {
        chunks.push(chunk);
        size += chunk.length;
        while (size > maxBytes && chunks.length > 0) {
          const first = chunks[0]!;
          const over = size - maxBytes;
          if (first.length <= over) chunks.shift();
          else chunks[0] = first.subarray(over);
          size -= Math.min(first.length, over);
          cut = true;
        }
      };
      let container: Container | null = null;
      let timedOut = false;
      let stopped = false;
      let done = false;
      /** The time limit of the command, and of its pipes once it ended. */
      const timers: { limit?: NodeJS.Timeout; pipes?: NodeJS.Timeout } = {};
      const stop = (): void => {
        stopped = true;
        container?.end();
      };
      const finish = (result: RunResult): void => {
        if (done) return;
        done = true;
        clearTimeout(timers.limit);
        clearTimeout(timers.pipes);
        signal.removeEventListener('abort', stop);
        container?.close();
        child.stdout?.destroy();
        child.stderr?.destroy();
        resolve(result);
      };
      const ended = (code: number | null): void =>
        finish(
          stopped
            ? { ok: false, reason: 'stopped' }
            : {
                ok: true,
                code,
                output: Buffer.concat(chunks).toString('utf8').replaceAll('\u0000', ''),
                cut,
                timedOut,
              },
        );

      child.stdout?.on('data', keep);
      child.stderr?.on('data', keep);
      child.stdin?.on('error', () => undefined);
      child.on('error', () => finish(notStarted));
      child.on('exit', (code) => {
        // What the command left behind is ended with it: its pipes then close by themselves.
        container?.end();
        timers.pipes = setTimeout(() => ended(code), PIPES_MS);
      });
      child.on('close', (code) => ended(code));

      try {
        if (child.pid !== undefined) container = hold(child.pid);
      } catch {
        container = null;
      }
      if (container === null) {
        child.kill();
        finish(notStarted);
        return;
      }
      signal.addEventListener('abort', stop, { once: true });
      if (signal.aborted || !proceed()) {
        const reason = signal.aborted ? 'stopped' : 'held';
        container.end();
        finish({ ok: false, reason });
        return;
      }
      timers.limit = setTimeout(() => {
        timedOut = true;
        container?.end();
      }, timeoutMs);
      child.stdin?.end('go\r\n');
    });
  }

  return {
    async run(request) {
      if (running) return { ok: false, reason: 'busy' };
      running = true;
      try {
        return await start(request);
      } finally {
        running = false;
      }
    },
  };
}
