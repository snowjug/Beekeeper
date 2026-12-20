import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EngineManager } from '@main/drive/engineManager';
import { createSpawnLauncher, taskkillTree, type ExecFileLike } from '@main/drive/spawnSidecar';
import { DeskDiveEngine } from '@main/hive/drive/engine';
import { createFakeLogger, loggedText } from '../commands/helpers';
import { FakeDeskDive } from '../hive/drive/fakeDeskDive';
import { FakeSidecar } from '../hive/drive/fakeSidecar';

/**
 * Ending a program on Windows is two things: the program, and everything that it started, which taskkill ends on its own
 * time. A program that has gone is not an end that is over while taskkill is still at work, and nothing is done to the program
 * that would make it go before taskkill has looked at what it started: that is what these hold, with a child process that the
 * test holds and the clock that it winds.
 */
const native = vi.hoisted(() => ({ spawn: vi.fn(), execFile: vi.fn() }));
vi.mock('node:child_process', () => native);

/** The parts of a child process that the launcher uses; `kill` is what the tests look at. */
interface FakeChild extends EventEmitter {
  stdin: PassThrough;
  stdout: PassThrough;
  stderr: PassThrough;
  pid: number;
  kill: ReturnType<typeof vi.fn>;
}

const children: FakeChild[] = [];

function fakeChild(): FakeChild {
  const child: FakeChild = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    pid: 1234,
    kill: vi.fn(),
  });
  children.push(child);
  return child;
}

/** A child process whose pipes are those of a program that speaks DeskDive's protocol. */
function connectedChild() {
  const child = fakeChild();
  const protocol = new FakeSidecar();
  new FakeDeskDive().attach(protocol);
  child.stdin.on('data', (text: Buffer | string) => protocol.write(String(text)));
  protocol.onOutput((text) => child.stdout.write(text));
  native.spawn.mockReturnValue(child);
  return child;
}

afterEach(() => {
  vi.useRealTimers();
  native.spawn.mockReset();
  for (const child of children.splice(0)) {
    child.stdin.destroy();
    child.stdout.destroy();
    child.stderr.destroy();
  }
});

/** An end of the tree that the test finishes, or fails, when it says so. */
function endOfTree() {
  let finish: () => void = () => undefined;
  let fail: (error: Error) => void = () => undefined;
  const tree = new Promise<void>((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });
  return { endTree: vi.fn(() => tree), finish, fail };
}

/** The real way of ending a tree, over a taskkill that says what it did when the test says so. */
function taskkillThatWaits() {
  let answer: (error: Error | null) => void = () => undefined;
  const run: ExecFileLike = (_file, _args, _options, done) => {
    answer = done;
  };
  return {
    endTree: (pid: number) => taskkillTree(pid, run, { SystemRoot: 'C:\\Windows' }),
    ended: () => answer(null),
    notThere: () =>
      answer(Object.assign(new Error('The process "1234" not found.'), { code: 128 })),
  };
}

/**
 * What Windows keeps of the processes, as far as taskkill is concerned: for a process that is there it ends that process and
 * everything that the process started, and for one that is gone it says that it was not found (128), whatever that process
 * left running: there is no way for it to find that.
 */
class Processes {
  private readonly parents = new Map<number, number>();

  start(pid: number, parent: number): void {
    this.parents.set(pid, parent);
  }

  alive(pid: number): boolean {
    return this.parents.has(pid);
  }

  /** The process is gone, and what it started stays. */
  end(pid: number): void {
    this.parents.delete(pid);
  }

  /** `taskkill /PID <pid> /T /F`: its exit code. */
  taskkill(pid: number): 0 | 128 {
    if (!this.alive(pid)) return 128;
    const doomed = new Set([pid]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const [started, parent] of this.parents) {
        if (doomed.has(parent) && !doomed.has(started)) {
          doomed.add(started);
          grew = true;
        }
      }
    }
    for (const gone of doomed) this.parents.delete(gone);
    return 0;
  }
}

describe('a program that is ended with what it started', () => {
  it('is told to be gone as soon as it is, and is ended for good only when taskkill is done with what it started', async () => {
    vi.useFakeTimers();
    const child = fakeChild();
    native.spawn.mockReturnValue(child);
    const { endTree, finish } = endOfTree();
    const proc = createSpawnLauncher({ endTree }).start('deskdive', []);
    const exits: string[] = [];
    proc.onExit((reason) => exits.push(reason));
    let ended = false;

    const ending = proc.kill();
    void Promise.resolve(ending).then(() => {
      ended = true;
    });
    expect(endTree).toHaveBeenCalledTimes(1);
    expect(endTree).toHaveBeenCalledWith(1234);
    // Asked again, it is the same end: taskkill is not run twice.
    expect(proc.kill()).toBe(ending);
    expect(endTree).toHaveBeenCalledTimes(1);

    // Taskkill is slow, and ends the program when it comes to it: what the program started is told to be gone only when
    // taskkill says so.
    await vi.advanceTimersByTimeAsync(2400);
    child.emit('exit', null, 'SIGKILL');
    expect(exits).toEqual(['ended by SIGKILL']);
    await vi.advanceTimersByTimeAsync(0);
    expect(ended).toBe(false);

    finish();
    await ending;
    expect(ended).toBe(true);
    // Nothing but taskkill ended it.
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('is not ended alone while taskkill is at work, however slow it is: it is taskkill that ends it, and what it started', async () => {
    vi.useFakeTimers();
    const child = fakeChild();
    native.spawn.mockReturnValue(child);
    const taskkill = taskkillThatWaits();
    const proc = createSpawnLauncher({ endTree: taskkill.endTree }).start('deskdive', []);
    let settled = false;
    const ending = Promise.resolve(proc.kill()).then(() => {
      settled = true;
    });

    // Twice the time that a program that is asked to end is given, and taskkill is still at it: the program alone would
    // leave what it started to a taskkill that finds no program to begin with, and says that there is nothing to end.
    await vi.advanceTimersByTimeAsync(4000);
    expect(child.kill).not.toHaveBeenCalled();
    expect(settled).toBe(false);

    taskkill.ended();
    await ending;
    expect(settled).toBe(true);
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('leaves the input of the program open while taskkill is on its way: a program that ends with its input would leave what it started to a taskkill that finds no program, and have it told to be gone', async () => {
    vi.useFakeTimers();
    const SERVER = 1234;
    const HELPER = 5678;
    const processes = new Processes();
    processes.start(SERVER, 1);
    processes.start(HELPER, SERVER);
    const child = fakeChild();
    // DeskDive serves its input as an MCP server does: it ends when the input does, and what it started stays.
    child.stdin.once('close', () => {
      processes.end(SERVER);
      child.emit('exit', 0, null);
    });
    native.spawn.mockReturnValue(child);
    // Taskkill takes a moment to start and to look at the processes, as any program does.
    const run: ExecFileLike = (_file, args, _options, done) => {
      setTimeout(() => {
        const code = processes.taskkill(Number(args[1]));
        if (code === 0) {
          child.emit('exit', null, 'SIGKILL');
          done(null);
        } else {
          done(Object.assign(new Error(`The process "${args[1]}" not found.`), { code }));
        }
      }, 100);
    };
    const proc = createSpawnLauncher({
      endTree: (pid) => taskkillTree(pid, run, { SystemRoot: 'C:\\Windows' }),
    }).start('deskdive', []);

    const ended = Promise.resolve(proc.kill()).then(
      () => 'done',
      () => 'failed',
    );
    await vi.advanceTimersByTimeAsync(500);

    // That the end is done is said when what the program started is gone, and not before.
    expect(await ended).toBe('done');
    expect(processes.alive(HELPER)).toBe(false);
  });

  it('is not written to once its end was asked for, though its input is left open', () => {
    const child = fakeChild();
    native.spawn.mockReturnValue(child);
    const { endTree } = endOfTree();
    const proc = createSpawnLauncher({ endTree }).start('deskdive', []);

    void proc.kill();
    expect(() => proc.write('late\n')).toThrow('The program is not running.');
  });

  it('takes "not there" from a taskkill that was slow for what it says when the program ended by itself while taskkill was on its way', async () => {
    vi.useFakeTimers();
    const child = fakeChild();
    native.spawn.mockReturnValue(child);
    const taskkill = taskkillThatWaits();
    const proc = createSpawnLauncher({ endTree: taskkill.endTree }).start('deskdive', []);
    const ending = Promise.resolve(proc.kill());

    // It ended by itself, as a program does that crashes: Beekeeper closed nothing of it, and what taskkill answers is all that
    // is known. What it started may run still, which takes a job object that ends it with the program.
    await vi.advanceTimersByTimeAsync(2200);
    child.emit('exit', 0, null);
    await vi.advanceTimersByTimeAsync(300);
    taskkill.notThere();

    await expect(ending).resolves.toBeUndefined();
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('is ended alone at once when taskkill cannot end what it started, and the end fails: what is left is not told to be gone', async () => {
    const child = fakeChild();
    native.spawn.mockReturnValue(child);
    const proc = createSpawnLauncher({
      endTree: () => Promise.reject(new Error('Access denied')),
    }).start('deskdive', []);

    await expect(Promise.resolve(proc.kill())).rejects.toThrow('Access denied');
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
  });
});

// Where there is no taskkill a program is asked to end by a signal, and is made to when it does not in the time that it is given.
describe.skipIf(process.platform === 'win32')('a program that is ended by a signal alone', () => {
  it('is asked to end, and made to when it has not ended by the time that it is given', async () => {
    vi.useFakeTimers();
    const child = fakeChild();
    native.spawn.mockReturnValue(child);
    const proc = createSpawnLauncher().start('deskdive', []);

    await Promise.resolve(proc.kill());
    expect(child.kill).toHaveBeenCalledTimes(1);
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
    await vi.advanceTimersByTimeAsync(1999);
    expect(child.kill).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(child.kill).toHaveBeenCalledTimes(2);
    expect(child.kill).toHaveBeenLastCalledWith('SIGKILL');
  });

  it('is not made to when it has ended by itself in the time that it is given', async () => {
    vi.useFakeTimers();
    const child = fakeChild();
    native.spawn.mockReturnValue(child);
    const proc = createSpawnLauncher().start('deskdive', []);

    await Promise.resolve(proc.kill());
    child.emit('exit', null, 'SIGTERM');
    await vi.advanceTimersByTimeAsync(5000);
    expect(child.kill).toHaveBeenCalledTimes(1);
  });

  it('closes its input as it signals it, for a program that serves its input and ends with it: there is no tree that this could leave to a taskkill', async () => {
    const child = fakeChild();
    native.spawn.mockReturnValue(child);
    const proc = createSpawnLauncher().start('deskdive', []);

    await Promise.resolve(proc.kill());
    expect(child.stdin.destroyed).toBe(true);
    expect(() => proc.write('late\n')).toThrow('The program is not running.');
  });
});

describe('the screen engine, ended while taskkill still has what its program started to end', () => {
  function engineOver(endTree: () => Promise<void>, logger = createFakeLogger()) {
    return new DeskDiveEngine({
      launcher: createSpawnLauncher({ endTree }),
      binary: () => 'deskdive',
      logger,
    });
  }

  it('is not over when the program has gone: terminate waits for taskkill, and goes on when it is done', async () => {
    vi.useFakeTimers();
    const child = connectedChild();
    const { endTree, finish } = endOfTree();
    const engine = engineOver(endTree);
    await engine.observe(new AbortController().signal);
    let terminated = false;

    const terminating = engine.terminate(3000).then(() => {
      terminated = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(endTree).toHaveBeenCalledTimes(1);
    // Taskkill takes longer than the time that a program that is asked to end is given, and is still within the time that
    // terminate has: it is taskkill that ends the program, and nothing else does while it is at work.
    await vi.advanceTimersByTimeAsync(2500);
    expect(child.kill).not.toHaveBeenCalled();
    child.emit('exit', null, 'SIGKILL');
    await vi.advanceTimersByTimeAsync(0);
    expect(terminated).toBe(false);
    expect(engine.ending).toBe(true);

    finish();
    await terminating;
    expect(terminated).toBe(true);
    expect(engine.ending).toBe(false);
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('fails to be over when taskkill could not end what the program started, once the program is gone, and the log says so; asked again it is not over, and the engine is not removed', async () => {
    vi.useFakeTimers();
    const child = connectedChild();
    const { endTree, fail } = endOfTree();
    const logger = createFakeLogger();
    const engine = engineOver(endTree, logger);
    await engine.observe(new AbortController().signal);

    const terminating = expect(engine.terminate(3000)).rejects.toThrow(
      'The screen engine could not end everything that it started.',
    );
    await vi.advanceTimersByTimeAsync(0);
    fail(new Error('Access denied'));
    await vi.advanceTimersByTimeAsync(0);
    // The program alone is ended at once when its tree could not be.
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
    child.emit('exit', null, 'SIGKILL');
    await terminating;
    expect(loggedText(logger)).toContain('What DeskDive started could not be ended');
    expect(loggedText(logger)).not.toContain('Access denied');

    // What could not be ended is not forgotten: it is still ending for the quit of the app, and is not over when it is asked again.
    expect(engine.ending).toBe(true);
    await expect(engine.terminate(3000)).rejects.toThrow(
      'The screen engine could not end everything that it started.',
    );
    // The end of the tree is asked for once: the program is gone, and a taskkill that is run for it now would find no program to
    // begin with, and say that there is nothing to end.
    expect(endTree).toHaveBeenCalledTimes(1);
    expect(engine.ending).toBe(true);

    // And the engine is not deleted from under what the program started: its removal is refused.
    const removeFolder = vi.fn(() => Promise.resolve());
    const engines = new EngineManager({
      rootDir: 'engine',
      fetch: vi.fn(),
      logger,
      spec: null,
      removeFolder,
    });
    await expect(engines.remove(() => engine.terminate(3000))).rejects.toThrow(
      'The screen engine could not end everything that it started.',
    );
    expect(removeFolder).not.toHaveBeenCalled();
  });

  it('is not run again by a stop that ends again what could not be ended: the number of the process is asked about once, so that one that another program was given since is never ended by it (c-wire 191041 F2)', async () => {
    vi.useFakeTimers();
    const child = connectedChild();
    const { endTree, fail } = endOfTree();
    const engine = engineOver(endTree);
    await engine.observe(new AbortController().signal);
    const terminating = expect(engine.terminate(3000)).rejects.toThrow('could not end everything');
    await vi.advanceTimersByTimeAsync(0);
    fail(new Error('Access denied'));
    await vi.advanceTimersByTimeAsync(0);
    child.emit('exit', null, 'SIGKILL');
    await terminating;
    expect(engine.stranded).toBe(1);

    await engine.stop();
    await vi.advanceTimersByTimeAsync(0);

    // The program is ended again, and finds the answer that it found before: nothing is sent to a process that is gone, by its number.
    expect(endTree).toHaveBeenCalledTimes(1);
    expect(child.kill).toHaveBeenCalledTimes(1);
    expect(engine.stranded).toBe(1);
  });

  it('fails to be over in the time that terminate has when taskkill never finishes, though the program is gone', async () => {
    vi.useFakeTimers();
    const child = connectedChild();
    const { endTree } = endOfTree();
    const engine = engineOver(endTree);
    await engine.observe(new AbortController().signal);
    let outcome: string | null = null;
    void engine.terminate(3000).then(
      () => {
        outcome = 'over';
      },
      (error: unknown) => {
        outcome = error instanceof Error ? error.message : 'not an error';
      },
    );

    await vi.advanceTimersByTimeAsync(2000);
    child.emit('exit', null, 'SIGKILL');
    await vi.advanceTimersByTimeAsync(999);
    expect(outcome).toBeNull();

    await vi.advanceTimersByTimeAsync(1);
    expect(outcome).toBe('The screen engine did not end in time.');
  });
});
