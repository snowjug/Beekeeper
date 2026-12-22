/**
 * A file put at a new place on the same volume without replacing anything and without copying (kernel32's MoveFileExW with no flag at all, through koffi). Node's own rename is
 * the same call with MOVEFILE_REPLACE_EXISTING (libuv's `fs__rename`), which would put the file over one that is at the new place, and `win32Move.ts` asks for that on purpose;
 * the engine that sorts the files of the user must never do it, and a move that would have to copy (another volume: MOVEFILE_COPY_ALLOWED) is not made either. So what the call says
 * is one of: it was made, something is at the new place, there is nothing at the old one, a program has the file, or it was not made for another reason. A file that is only given the
 * letters of another case is moved by the same call, and by a name of its own in its folder when Windows refuses that (see `noReplaceMoveOver`).
 *
 * The last error of Windows is read with GetLastError right after the call, bound through koffi as `win32Move.ts` binds it, and not with `koffi.errno()`.
 * Where there is no such move (off Windows, or where the native module cannot be loaded) nothing is moved: the answer is that it was not made.
 */
import { win32 } from 'node:path';
import { waitingPathOf } from '@shared/hive/tools/waitingName';
import { bindWin32Move, type Win32Move } from './win32Move';
import { loadKoffi, type KoffiLoader } from './win32';

/**
 * What the call came to. `not-found` is either that the file is gone or that a folder on the way is: the caller looks at which. `held` is that the last word of the caller said no and the call was
 * not made. `stranded` is that a file that is only given the letters of another case was taken to the name that it waits under (`waitingPathOf`), and could be put neither at the new letters nor
 * back: it is in its folder under that name, and nowhere else.
 */
export type NativeMoveResult =
  'moved' | 'exists' | 'not-found' | 'busy' | 'held' | 'failed' | 'stranded';

export interface NoReplaceMove {
  /** Never rejects. `proceed` is asked right before the native call (after the module is loaded, with nothing awaited in between), and when it says no the call is not made. */
  move(from: string, to: string, proceed?: () => boolean): Promise<NativeMoveResult>;
}

const ERROR_FILE_NOT_FOUND = 2;
const ERROR_PATH_NOT_FOUND = 3;
const ERROR_ACCESS_DENIED = 5;
const ERROR_SHARING_VIOLATION = 32;
const ERROR_LOCK_VIOLATION = 33;
const ERROR_FILE_EXISTS = 80;
const ERROR_ALREADY_EXISTS = 183;

/** What an error number of Windows says of a move. */
export function resultOfWin32Error(error: number): NativeMoveResult {
  switch (error) {
    case ERROR_FILE_EXISTS:
    case ERROR_ALREADY_EXISTS:
      return 'exists';
    case ERROR_FILE_NOT_FOUND:
    case ERROR_PATH_NOT_FOUND:
      return 'not-found';
    case ERROR_SHARING_VIOLATION:
    case ERROR_LOCK_VIOLATION:
      return 'busy';
    default:
      return 'failed';
  }
}

/** No flag: not MOVEFILE_REPLACE_EXISTING, not MOVEFILE_COPY_ALLOWED. */
const NO_FLAGS = 0;

/**
 * How long the way back of a file that waits under its name is paused between its tries, in milliseconds: a program that scans a file that was just given another name holds it for a moment, and
 * lets go of it. There is one try more than there are pauses, and none is paused for when the last word says no (a stop is not waited for).
 */
const PUT_BACK_PAUSES_MS: readonly number[] = [50, 150, 450];

/** Whether two paths are one place under the letters of another case: Windows does not tell the case of a letter, so such a move may be taken for one onto a name that is taken. */
function onlyCase(from: string, to: string): boolean {
  const a = win32.normalize(from);
  const b = win32.normalize(to);
  return a !== b && a.toLowerCase() === b.toLowerCase();
}

export interface NoReplaceMoveOptions {
  /** Waits that long. Default: a timer. */
  sleep?: (milliseconds: number) => Promise<void>;
}

/**
 * The port over the raw calls. The paths go in their long form (`\\?\`), as Node's own calls send them. A file that is only given the letters of another case is moved by the one call, like any
 * other; when Windows refuses that as a name that is taken (183, 80) or as no access (5), which is how a rename onto the same name in other letters is said to be answered on a call with no
 * flag, the file goes to the name that it waits under (`waitingPathOf`: in its folder, with a dot, and from its place) and from there to the new letters, each call with no flag as well, and
 * the last word is asked before each. When the second call is not made, the file is put back under the name that it had, whatever the last word says (a file is not left under a name of the
 * wait): the way back is tried again after a moment when a program has the file, and when it cannot be made at all the answer is `stranded`, which says that the file is where it waits and
 * nowhere else, and not that it is where it was.
 */
export function noReplaceMoveOver(
  native: Win32Move,
  options: NoReplaceMoveOptions = {},
): NoReplaceMove {
  const sleep =
    options.sleep ??
    ((milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));
  /** One call with no flag: that it was made, or what Windows said of it (read at once: anything that is called before it may change it). A call that throws is one that was not made. */
  const call = (from: string, to: string): { made: true } | { made: false; error: number } =>
    native.moveFileExW(win32.toNamespacedPath(from), win32.toNamespacedPath(to), NO_FLAGS) !== 0
      ? { made: true }
      : { made: false, error: native.getLastError() };

  /** Whether the file that waits is put back under the name that it had: `back`, `gone` (it is not where it waits, so nothing is left to put back) or `stuck` (it is, and it will not go). */
  const putBack = async (
    waiting: string,
    from: string,
    proceed: (() => boolean) | undefined,
  ): Promise<'back' | 'gone' | 'stuck'> => {
    for (let attempt = 0; ; attempt += 1) {
      let result: NativeMoveResult = 'failed';
      try {
        const back = call(waiting, from);
        if (back.made) return 'back';
        result = resultOfWin32Error(back.error);
      } catch {
        // A call that threw is one that was not made: it is tried again like one that was refused.
      }
      if (result === 'not-found') return 'gone';
      const pause = PUT_BACK_PAUSES_MS[attempt];
      // A name that is taken again is not free for a moment's waiting.
      if (result === 'exists' || pause === undefined) return 'stuck';
      if (proceed === undefined || proceed()) await sleep(pause);
    }
  };

  const viaWaitingName = async (
    from: string,
    to: string,
    proceed: (() => boolean) | undefined,
  ): Promise<NativeMoveResult> => {
    const waiting = waitingPathOf(from);
    if (proceed !== undefined && !proceed()) return 'held';
    const away = call(from, waiting);
    if (!away.made) {
      const result = resultOfWin32Error(away.error);
      // That name is taken, by a file that an earlier try left there or by another: the file stays as it is, and nothing else is tried (a name that is not the one of the place could not be found again).
      return result === 'exists' ? 'failed' : result;
    }
    let placed: ReturnType<typeof call> | null = null;
    let threw = false;
    try {
      if (proceed === undefined || proceed()) placed = call(waiting, to);
    } catch {
      threw = true;
    }
    if (placed?.made === true) return 'moved';
    const back = await putBack(waiting, from, proceed);
    if (back === 'stuck') return 'stranded';
    if (back === 'gone') return 'not-found';
    if (threw) return 'failed';
    return placed === null ? 'held' : resultOfWin32Error(placed.error);
  };

  return {
    move: async (from, to, proceed) => {
      if (from.includes('\0') || to.includes('\0')) return 'failed';
      try {
        // The last word, and the call right after it: nothing is awaited in between.
        if (proceed !== undefined && !proceed()) return 'held';
        const first = call(from, to);
        if (first.made) return 'moved';
        const result = resultOfWin32Error(first.error);
        if ((result === 'exists' || first.error === ERROR_ACCESS_DENIED) && onlyCase(from, to)) {
          return await viaWaitingName(from, to, proceed);
        }
        return result;
      } catch {
        return 'failed';
      }
    },
  };
}

export interface LazyNoReplaceMoveOptions {
  /** Default: this machine's. */
  platform?: string;
  /** Default: the real koffi. */
  load?: KoffiLoader;
}

/** The move of this PC. The native module is loaded at the first move; where it cannot be, or off Windows, no file is moved. */
export function createLazyNoReplaceMove(options: LazyNoReplaceMoveOptions = {}): NoReplaceMove {
  const none: NoReplaceMove = { move: () => Promise.resolve('failed') };
  if ((options.platform ?? process.platform) !== 'win32') return none;
  let loading: Promise<NoReplaceMove> | null = null;
  const port = (): Promise<NoReplaceMove> => {
    loading ??= (options.load ?? loadKoffi)()
      .then((koffi) => noReplaceMoveOver(bindWin32Move(koffi)))
      .catch(() => none);
    return loading;
  };
  return { move: async (from, to, proceed) => (await port()).move(from, to, proceed) };
}
