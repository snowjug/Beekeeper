/**
 * Files that a program has open (an antivirus, OneDrive, a backup), for the tests of the documents that the program keeps. A call that a lock keeps out fails as Windows fails it (`EBUSY`) and goes
 * on to the file when no lock keeps it out, at every step that a store takes: reading the file, writing it (whole, or to a temporary file), putting a file in place by a rename, and taking one away.
 *
 * A test mocks `node:fs` and `node:fs/promises` with `faultyFs` and `faultyFsPromises` (`vi.mock` is hoisted, so the module is loaded inside the factory), and `hold`s and `release`s the locks of the
 * one `locks` that the factory and the test share. This file never imports `node:fs` itself, or the mock would be the file system that it wraps.
 */
import type * as NodeFs from 'node:fs';
import type * as NodeFsPromises from 'node:fs/promises';

export type Call = 'read' | 'write' | 'rename' | 'remove';

export const EVERY_CALL: readonly Call[] = ['read', 'write', 'rename', 'remove'];

interface Lock {
  ending: string;
  calls: readonly Call[];
  left: number;
  code: string;
}

/** A call that reached the file system: what it was, for which path, and whether a lock kept it out. */
export interface Attempt {
  call: Call;
  path: string;
  refused: boolean;
  /** `Date.now()` when it was made: a test that fakes the clock reads the moment from here. */
  at: number;
}

export class LockedFiles {
  private locks: Lock[] = [];
  private hidden: string[] = [];
  attempts: Attempt[] = [];

  /**
   * A program has the files whose path ends with `ending` open from now on: `calls` of them fail, for as many times as `times` says (for ever by default), with the `code` that Windows gives
   * for it (`EBUSY` for a file that is open; any code but `ENOENT` and `ENOTDIR` says as much to a store: `EPERM`, `EACCES`, `UNKNOWN`, `EIO`).
   */
  hold(
    ending: string,
    calls: readonly Call[] = EVERY_CALL,
    times: number = Number.POSITIVE_INFINITY,
    code = 'EBUSY',
  ): void {
    this.locks.push({ ending, calls, left: times, code });
  }

  /**
   * A program has the files whose path ends with `ending` open so that even a look at them is refused (`stat` fails, with `EBUSY`): `existsSync` says that they are not there, though they are, and
   * the calls that `hold` keeps out are kept out.
   */
  hide(ending: string): void {
    this.hidden.push(ending);
  }

  /** Whether `existsSync` says that a file is not there, for the files that `hide` has hidden. */
  isHidden(path: unknown): boolean {
    return typeof path === 'string' && this.hidden.some((ending) => path.endsWith(ending));
  }

  /** The program lets go of the files whose path ends with `ending`, or of every file. */
  release(ending?: string): void {
    this.locks = ending === undefined ? [] : this.locks.filter((lock) => lock.ending !== ending);
    this.hidden = ending === undefined ? [] : this.hidden.filter((hidden) => hidden !== ending);
  }

  /** Lets go of everything and forgets what was attempted. */
  reset(): void {
    this.locks = [];
    this.hidden = [];
    this.attempts = [];
  }

  /** The calls of `call` that reached a file whose path ends with `ending`, whether a lock kept them out or not. */
  attemptsOn(ending: string, call: Call): Attempt[] {
    return this.attempts.filter(
      (attempt) => attempt.call === call && attempt.path.endsWith(ending),
    );
  }

  /**
   * Throws what Windows throws when a program has the file open, when a lock keeps this call out. A file that is not there is not held by anyone: a call that finds it missing says so
   * (`present` is false), as the system does, and no lock keeps it out.
   */
  check(path: unknown, call: Call, present = true): void {
    const text = typeof path === 'string' ? path : '';
    const lock =
      text === '' || !present
        ? undefined
        : this.locks.find(
            (candidate) =>
              candidate.left > 0 &&
              candidate.calls.includes(call) &&
              text.endsWith(candidate.ending),
          );
    if (lock !== undefined) lock.left -= 1;
    this.attempts.push({ call, path: text, refused: lock !== undefined, at: Date.now() });
    if (lock !== undefined) {
      throw Object.assign(
        new Error('the process cannot access the file because it is being used by another process'),
        { code: lock.code },
      );
    }
  }
}

/** The one set of locks that the mocks of a test file and the test share. */
export const locks = new LockedFiles();

export function faultyFs(fs: typeof NodeFs, held: LockedFiles = locks) {
  const present = (path: unknown): boolean => typeof path === 'string' && fs.existsSync(path);
  return {
    ...fs,
    existsSync: (...args: Parameters<typeof fs.existsSync>) =>
      held.isHidden(args[0]) ? false : fs.existsSync(...args),
    readFileSync: (...args: Parameters<typeof fs.readFileSync>) => {
      held.check(args[0], 'read', present(args[0]));
      return fs.readFileSync(...args);
    },
    writeFileSync: (...args: Parameters<typeof fs.writeFileSync>) => {
      held.check(args[0], 'write', present(args[0]));
      return fs.writeFileSync(...args);
    },
    renameSync: (...args: Parameters<typeof fs.renameSync>) => {
      held.check(args[0], 'rename', present(args[0]));
      held.check(args[1], 'rename', present(args[1]));
      return fs.renameSync(...args);
    },
    rmSync: (...args: Parameters<typeof fs.rmSync>) => {
      held.check(args[0], 'remove', present(args[0]));
      return fs.rmSync(...args);
    },
  };
}

export function faultyFsPromises(fs: typeof NodeFsPromises, held: LockedFiles = locks) {
  const present = async (path: unknown): Promise<boolean> =>
    typeof path === 'string' &&
    (await fs.access(path).then(
      () => true,
      () => false,
    ));
  return {
    ...fs,
    writeFile: async (...args: Parameters<typeof fs.writeFile>) => {
      held.check(args[0], 'write', await present(args[0]));
      return fs.writeFile(...args);
    },
    rename: async (...args: Parameters<typeof fs.rename>) => {
      held.check(args[0], 'rename', await present(args[0]));
      held.check(args[1], 'rename', await present(args[1]));
      return fs.rename(...args);
    },
  };
}
