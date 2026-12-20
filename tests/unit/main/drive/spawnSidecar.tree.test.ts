import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSpawnLauncher } from '@main/drive/spawnSidecar';
import { DeskDiveEngine } from '@main/hive/drive/engine';
import { createFakeLogger, loggedText } from '../commands/helpers';
import { FakeDeskDive } from '../hive/drive/fakeDeskDive';
import { FakeSidecar } from '../hive/drive/fakeSidecar';

/**
 * Ending a program on Windows is two things: the program, and everything that it started, which taskkill ends on its own
 * time. A program that has gone is not an end that is over while taskkill is still at work: that is what these hold, with a
 * child process that the test holds and the clock that it winds.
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

    await vi.advanceTimersByTimeAsync(2000);
    // Taskkill is slow: the program alone is ended in the end, and says so, and the end of what it started is not over.
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
    child.emit('exit', null, 'SIGKILL');
    expect(exits).toEqual(['ended by SIGKILL']);
    await vi.advanceTimersByTimeAsync(0);
    expect(ended).toBe(false);

    finish();
    await ending;
    expect(ended).toBe(true);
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
    await vi.advanceTimersByTimeAsync(2000);
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
    child.emit('exit', null, 'SIGKILL');
    await vi.advanceTimersByTimeAsync(0);
    expect(terminated).toBe(false);
    expect(engine.ending).toBe(true);

    finish();
    await terminating;
    expect(terminated).toBe(true);
    expect(engine.ending).toBe(false);
  });

  it('fails to be over when taskkill could not end what the program started, once the program is gone, and the log says so', async () => {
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
