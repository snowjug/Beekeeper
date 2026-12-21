import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDiskMemoryFiles } from '@main/memory/diskFiles';
import { MemoryWriteError } from '@main/memory/ports';
import type { KoffiLike, KoffiLoader } from '@main/system/win32';
import {
  bindWin32Move,
  codeOfWin32Error,
  createDurableMove,
  durableMoveOver,
  type Win32Move,
} from '@main/system/win32Move';

const utf8 = (value: string): Uint8Array => new TextEncoder().encode(value);

const MOVE_DEFINITION =
  'int MoveFileExW(str16 lpExistingFileName, str16 lpNewFileName, uint32 dwFlags)';
const ERROR_DEFINITION = 'uint32 GetLastError()';

function raised(action: () => unknown): unknown {
  try {
    action();
  } catch (error) {
    return error;
  }
  throw new Error('It did not throw.');
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('It was not refused.');
}

interface Call {
  from: string;
  to: string;
  flags: number;
}

/**
 * Windows as `MoveFileExW` and `GetLastError` answer: the move is refused with each of the numbers in turn and is made after them. A refusal leaves its number as the last error, and a move that
 * was made leaves what was there, as Windows does, so that a number that is read when it should not be is read wrong. `order` is what was called, in its order.
 */
function windows(refusals: readonly number[] = []) {
  const calls: Call[] = [];
  const order: string[] = [];
  let last = 0;
  const native: Win32Move = {
    moveFileExW: (from, to, flags) => {
      calls.push({ from, to, flags });
      order.push('move');
      const refusal = refusals[calls.length - 1];
      if (refusal === undefined) return 1;
      last = refusal;
      return 0;
    },
    getLastError: () => {
      order.push('error');
      return last;
    },
  };
  return { native, calls, order };
}

/** koffi as the two functions are bound through it: the libraries and the definitions that it was asked for, and the functions that it gives for them. */
function koffiWith(native: Win32Move) {
  const libraries: string[] = [];
  const definitions: string[] = [];
  const koffi: KoffiLike = {
    load: (library) => {
      libraries.push(library);
      return {
        func: (definition) => {
          definitions.push(definition);
          return definition.includes('MoveFileExW') ? native.moveFileExW : native.getLastError;
        },
      };
    },
  };
  return { koffi, libraries, definitions };
}

describe('the codes that Node gives for the error numbers of Windows', () => {
  it.each([
    [2, 'ENOENT', 'the file is not found'],
    [3, 'ENOENT', 'the path is not found'],
    [5, 'EPERM', 'access is denied: a program has the file open'],
    [32, 'EBUSY', 'a sharing violation'],
    [33, 'EBUSY', 'a lock violation'],
    [0, 'EIO', 'no error was left'],
    [1, 'EIO', 'an invalid function'],
    [17, 'EIO', 'not the same device'],
    [80, 'EIO', 'the file exists'],
    [112, 'EIO', 'the disk is full'],
    [183, 'EIO', 'it already exists'],
    [1224, 'EIO', 'a program has the file mapped'],
    [0xffffffff, 'EIO', 'the largest number'],
  ] as const)('%s is %s (%s)', (number, code, _what) => {
    expect(codeOfWin32Error(number)).toBe(code);
  });
});

describe('bindWin32Move', () => {
  it('binds MoveFileExW and GetLastError of kernel32, once each, with a string of two-byte characters for each path and a 32-bit number for the flags', () => {
    const { koffi, libraries, definitions } = koffiWith(windows().native);
    bindWin32Move(koffi);
    expect(libraries).toEqual(['kernel32.dll']);
    expect(definitions).toEqual([MOVE_DEFINITION, ERROR_DEFINITION]);
  });

  it('gives the function that koffi made for each of the two, and calls them as they were made', () => {
    const { native, calls } = windows([5]);
    const bound = bindWin32Move(koffiWith(native).koffi);
    expect(bound.moveFileExW('a', 'b', 9)).toBe(0);
    expect(calls).toEqual([{ from: 'a', to: 'b', flags: 9 }]);
    expect(bound.getLastError()).toBe(5);
  });
});

describe('the move over the calls of Windows', () => {
  const FROM = 'C:\\Users\\me\\AppData\\Roaming\\Beekeeper\\memory\\memory.bin.0123456789ab.tmp';
  const TO = 'C:\\Users\\me\\AppData\\Roaming\\Beekeeper\\memory\\memory.bin';

  it('asks Windows to put the file over the one that is there and to write the move through to the disk, with the paths in their long form', () => {
    const { native, calls } = windows();
    durableMoveOver(native)(FROM, TO);
    expect(calls).toEqual([{ from: `\\\\?\\${FROM}`, to: `\\\\?\\${TO}`, flags: 9 }]);
  });

  it('asks for the two flags, each by itself, and for no other: to replace the file that is there (1), and not to return before it is on the disk (8)', () => {
    const { native, calls } = windows();
    durableMoveOver(native)(FROM, TO);
    const flags = calls[0]?.flags ?? 0;
    expect(flags & 0x1, 'MOVEFILE_REPLACE_EXISTING').toBe(0x1);
    expect(flags & 0x8, 'MOVEFILE_WRITE_THROUGH').toBe(0x8);
    expect(flags & ~0x9, 'no other flag').toBe(0);
  });

  it('names a path on a share, and a path with forward slashes, in the long form that Windows reads', () => {
    const { native, calls } = windows();
    durableMoveOver(native)('\\\\server\\share\\memory\\x.tmp', 'C:/Users/me/memory/memory.bin');
    expect(calls).toEqual([
      {
        from: '\\\\?\\UNC\\server\\share\\memory\\x.tmp',
        to: '\\\\?\\C:\\Users\\me\\memory\\memory.bin',
        flags: 9,
      },
    ]);
  });

  it('returns when Windows made the move, and asks for no error, even when a move before it left one behind', () => {
    const { native, order } = windows([5]);
    const move = durableMoveOver(native);
    expect(() => move(FROM, TO)).toThrow();
    order.length = 0;
    expect(() => move(FROM, TO)).not.toThrow();
    expect(order).toEqual(['move']);
  });

  it.each([
    [5, 'EPERM'],
    [32, 'EBUSY'],
    [33, 'EBUSY'],
    [2, 'ENOENT'],
    [3, 'ENOENT'],
    [112, 'EIO'],
    [0, 'EIO'],
  ] as const)(
    'throws an error that carries the code of Node for the Windows error %s (%s), and reads the error right after the move and not before',
    (number, code) => {
      const { native, order } = windows([number]);
      const failure = raised(() => durableMoveOver(native)(FROM, TO));
      expect(failure).toBeInstanceOf(Error);
      expect(failure).toMatchObject({ code });
      expect(order).toEqual(['move', 'error']);
    },
  );

  it('puts no path in the error: the number of Windows is there, and the folder of the user is not', () => {
    const failure = raised(() => durableMoveOver(windows([5]).native)(FROM, TO));
    const { message } = failure as Error;
    expect(message).toContain('5');
    expect(message).not.toMatch(/Users|memory|Beekeeper|C:/);
  });

  it.each([
    ['the file', 'C:\\a\\x.tmp\0y', 'C:\\a\\x'],
    ['the target', 'C:\\a\\x.tmp', 'C:\\a\\x\0y'],
  ] as const)(
    'moves nothing, and says that it is no path, when the path of %s has a zero in it, which would end it where it is',
    (_what, from, to) => {
      const { native, calls } = windows();
      expect(raised(() => durableMoveOver(native)(from, to))).toMatchObject({ code: 'EINVAL' });
      expect(calls).toEqual([]);
    },
  );
});

describe('createDurableMove', () => {
  function loading(koffi: KoffiLike) {
    const loads = { count: 0 };
    const load: KoffiLoader = () => {
      loads.count += 1;
      return Promise.resolve(koffi);
    };
    return { load, loads };
  }

  it.each(['linux', 'darwin', 'freebsd'])(
    'gives nothing on %s, and never loads the native module',
    (platform) => {
      const { load, loads } = loading(koffiWith(windows().native).koffi);
      expect(createDurableMove({ platform, load })).toBeUndefined();
      expect(loads.count).toBe(0);
    },
  );

  it('gives what gives the move on Windows, and loads nothing before the move is asked for', async () => {
    const { load, loads } = loading(koffiWith(windows().native).koffi);
    const source = createDurableMove({ platform: 'win32', load });
    expect(typeof source).toBe('function');
    expect(loads.count).toBe(0);
    const move = await source?.();
    expect(typeof move).toBe('function');
    expect(loads.count).toBe(1);
  });

  it('loads the native module once, however often and however soon after one another the move is asked for, and gives the same move', async () => {
    const { load, loads } = loading(koffiWith(windows().native).koffi);
    const source = createDurableMove({ platform: 'win32', load });
    const [first, second] = await Promise.all([source?.(), source?.()]);
    const third = await source?.();
    expect(loads.count).toBe(1);
    expect(typeof first).toBe('function');
    expect(second).toBe(first);
    expect(third).toBe(first);
  });

  it('gives a move that goes through MoveFileExW with the flags that write through', async () => {
    const { native, calls } = windows();
    const source = createDurableMove({
      platform: 'win32',
      load: () => Promise.resolve(koffiWith(native).koffi),
    });
    const move = await source?.();
    move?.('C:\\data\\memory\\a.tmp', 'C:\\data\\memory\\a');
    expect(calls).toEqual([
      { from: '\\\\?\\C:\\data\\memory\\a.tmp', to: '\\\\?\\C:\\data\\memory\\a', flags: 9 },
    ]);
  });

  it('gives nothing, and does not load again, when the native module cannot be loaded', async () => {
    let loads = 0;
    const source = createDurableMove({
      platform: 'win32',
      load: () => {
        loads += 1;
        return Promise.reject(new Error('the module is missing'));
      },
    });
    expect(await source?.()).toBeUndefined();
    expect(await source?.()).toBeUndefined();
    expect(loads).toBe(1);
  });

  it.each([
    [
      'the loader throws at once',
      (): Promise<KoffiLike> => {
        throw new Error('the module is blocked');
      },
    ],
    [
      'kernel32 cannot be loaded',
      () =>
        Promise.resolve<KoffiLike>({
          load: () => {
            throw new Error('there is no kernel32');
          },
        }),
    ],
    [
      'a function is not there',
      () =>
        Promise.resolve<KoffiLike>({
          load: () => ({
            func: () => {
              throw new Error('there is no such function');
            },
          }),
        }),
    ],
  ])('gives nothing, and does not throw, when %s', async (_what, load) => {
    const source = createDurableMove({ platform: 'win32', load });
    expect(await source?.()).toBeUndefined();
  });

  it("is this machine's by default: there is something to ask on Windows and nothing elsewhere", () => {
    expect(createDurableMove() === undefined).toBe(process.platform !== 'win32');
  });
});

describe('the memory files over the move of Windows', () => {
  let scratch: string;

  beforeEach(() => {
    const root = join(process.cwd(), 'test-results');
    mkdirSync(root, { recursive: true });
    scratch = mkdtempSync(join(root, 'memory-move-'));
  });

  afterEach(() => {
    rmSync(scratch, { recursive: true, force: true });
  });

  /** A path as this machine reads it: Windows' own long form is the path there, and the paths that are made here have no drive, so that their backslashes are the slashes of them. */
  const here = (path: string): string =>
    process.platform === 'win32' ? path : path.replace(/\\/g, '/');

  /** Windows for this folder: MoveFileExW refuses with each of the numbers in turn and then really moves the file; GetLastError says the number of the last refusal. */
  function koffiOver(refusals: number[], calls: Call[]): KoffiLike {
    let last = 0;
    return {
      load: () => ({
        func: (definition) =>
          definition.includes('MoveFileExW')
            ? (from: string, to: string, flags: number) => {
                calls.push({ from, to, flags });
                const refusal = refusals.shift();
                if (refusal !== undefined) {
                  last = refusal;
                  return 0;
                }
                renameSync(here(from), here(to));
                return 1;
              }
            : () => last,
      }),
    };
  }

  function filesOver(dir: string, refusals: number[], calls: Call[], sleeps: number[] = []) {
    const seen: string[][] = [];
    const files = createDiskMemoryFiles(dir, {
      platform: 'win32',
      sleep: (ms) => {
        sleeps.push(ms);
        seen.push(readdirSync(dir).sort());
        return Promise.resolve();
      },
      durableMove: createDurableMove({
        platform: 'win32',
        load: () => Promise.resolve(koffiOver(refusals, calls)),
      }),
    });
    return { files, seen };
  }

  function seeded(): string {
    const dir = join(scratch, 'memory');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'memory.bin'), 'the old');
    return dir;
  }

  it('waits for a program that refuses the move (the Windows errors 5 and 32), with the waits of the rename and the temporary file where it is meanwhile, and puts the file in place with the flags that write through', async () => {
    const dir = seeded();
    const calls: Call[] = [];
    const sleeps: number[] = [];
    const { files, seen } = filesOver(dir, [5, 32], calls, sleeps);
    await files.write('memory.bin', utf8('the new'));
    expect(calls).toHaveLength(3);
    expect(calls.map((call) => call.flags)).toEqual([9, 9, 9]);
    expect(sleeps).toEqual([20, 40]);
    expect(seen).toHaveLength(2);
    for (const names of seen) {
      expect(names).toHaveLength(2);
      expect(names[0]).toBe('memory.bin');
      expect(names[1]).toMatch(/^memory\.bin\.[0-9a-f]{12}\.tmp$/);
    }
    expect(readFileSync(join(dir, 'memory.bin'), 'utf8')).toBe('the new');
    expect(readdirSync(dir)).toEqual(['memory.bin']);
  });

  it.each([5, 32, 33])(
    'waits once for a program that refuses the move with the Windows error %s, and then puts the file in place',
    async (refusal) => {
      const dir = seeded();
      const calls: Call[] = [];
      const sleeps: number[] = [];
      const { files } = filesOver(dir, [refusal], calls, sleeps);
      await files.write('memory.bin', utf8('the new'));
      expect(calls).toHaveLength(2);
      expect(sleeps).toEqual([20]);
      expect(readFileSync(join(dir, 'memory.bin'), 'utf8')).toBe('the new');
    },
  );

  it('ends the write as an I/O failure at once, with the temporary file removed and the old file as it was, when the move fails for good (the Windows error 112)', async () => {
    const dir = seeded();
    const calls: Call[] = [];
    const sleeps: number[] = [];
    const { files } = filesOver(dir, [112], calls, sleeps);
    const failure = await rejection(files.write('memory.bin', utf8('the new')));
    expect(failure).toBeInstanceOf(MemoryWriteError);
    expect(failure).toMatchObject({ kind: 'io' });
    expect((failure as Error).message).toContain('EIO');
    expect(calls).toHaveLength(1);
    expect(sleeps).toEqual([]);
    expect(readdirSync(dir)).toEqual(['memory.bin']);
    expect(readFileSync(join(dir, 'memory.bin'), 'utf8')).toBe('the old');
  });

  it('gives up after eight tries, when a program keeps the file open for all of the waits, and the temporary file is removed', async () => {
    const dir = seeded();
    const calls: Call[] = [];
    const sleeps: number[] = [];
    const { files } = filesOver(dir, Array<number>(20).fill(32), calls, sleeps);
    const failure = await rejection(files.write('memory.bin', utf8('the new')));
    expect(failure).toMatchObject({ kind: 'io' });
    expect((failure as Error).message).toContain('EBUSY');
    expect(calls).toHaveLength(8);
    expect(sleeps).toEqual([20, 40, 80, 160, 320, 320, 320]);
    expect(readdirSync(dir)).toEqual(['memory.bin']);
    expect(readFileSync(join(dir, 'memory.bin'), 'utf8')).toBe('the old');
  });

  it('stops the move when a private session begins during the waits: the one who writes is asked before every try, and nothing is put in place after a no', async () => {
    const dir = seeded();
    const calls: Call[] = [];
    const { files } = filesOver(dir, [5, 5, 5, 5], calls);
    let asked = 0;
    const failure = await rejection(
      files.write('memory.bin', utf8('the new'), () => {
        asked += 1;
        return asked < 3;
      }),
    );
    expect(failure).toMatchObject({ kind: 'refused' });
    expect(asked).toBe(3);
    expect(calls).toHaveLength(2);
    expect(readdirSync(dir)).toEqual(['memory.bin']);
    expect(readFileSync(join(dir, 'memory.bin'), 'utf8')).toBe('the old');
  });
});
