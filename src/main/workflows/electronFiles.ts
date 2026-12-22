/**
 * The windows of Windows in which the user names a file for a workflow, and the file itself, through Electron and Node. The windows are the operating system's (`dialog.showSaveDialog`, which asks before it
 * replaces a file, and `dialog.showOpenDialog`), over the window that asked, so the path is the user's and no page chooses it. What is read is a regular file of at most the size of a file of a workflow, read
 * as far as that and no further (a file that is larger is not read into memory); what is written is the text that the main process made, in one piece, to a file of its own in the folder of the path that the
 * user chose, which is flushed and then put in place over the old file as a write of the workflows is (`diskFiles.ts`: by Windows' move that is on the disk when it returns), so that a write that fails before
 * that move leaves the file that the user agreed to replace as it was, and a write that is not known to be on the disk is not said to be done.
 */
import { randomBytes } from 'node:crypto';
import { chmod, lstat, open, rename, stat, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { dialog, type BrowserWindow } from 'electron';
import { createDurableMove, MovedButNotFlushed, type DurableMove } from '../system/win32Move';
import { flushName, whileBusy } from './diskFiles';
import type { TransferPorts } from './transfer';

/** The part of the file system that the ports use, which a test replaces. */
export interface TransferFs {
  isFile(path: string): Promise<boolean>;
  /** At most `max` bytes from the start of the file, and whether there were more. */
  readUpTo(path: string, max: number): Promise<{ bytes: Uint8Array; more: boolean }>;
  write(path: string, text: string, stopped?: () => boolean): Promise<void>;
}

/** What the write of the text is made with; a test gives its own. */
export interface TransferWriteDeps {
  /** What gives the move that is on the disk when it returns. Default: Windows' (`createDurableMove`). Undefined where there is none to ask for (off Windows). */
  durableMove?: (() => Promise<DurableMove | undefined>) | undefined;
  /** What the tries of the move wait with. */
  sleep?: (ms: number) => Promise<void>;
}

/** What Windows refuses a move with when the file that is to be replaced is read-only (and for other reasons). */
const REFUSED = new Set(['EPERM', 'EACCES']);

const noop = (): void => undefined;

/** The mode of the file at `path` when it is read-only, and null for anything else (nothing there, a folder, a link). */
async function readOnlyMode(path: string): Promise<number | null> {
  const info = await lstat(path).catch(() => null);
  return info?.isFile() === true && (info.mode & 0o200) === 0 ? info.mode & 0o7777 : null;
}

/**
 * Puts `own` over `path`, trying again while a program holds a file open. The save window asked before a file is replaced, so a yes replaces a read-only one too: Windows refuses that until the attribute is
 * cleared, which is done once and followed by one more try at once. A file that is still not replaced gets its attribute back.
 */
async function putOver(
  own: string,
  path: string,
  move: (from: string, to: string) => Promise<void>,
  sleep: (ms: number) => Promise<void>,
): Promise<void> {
  let readOnly: number | null = null;
  try {
    await whileBusy(async () => {
      try {
        await move(own, path);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code ?? '';
        const mode = readOnly === null && REFUSED.has(code) ? await readOnlyMode(path) : null;
        if (mode === null) throw error;
        await chmod(path, mode | 0o200);
        readOnly = mode;
        await move(own, path);
      }
    }, sleep);
  } catch (error) {
    // After a move that was made, `path` is the new file.
    if (readOnly !== null && !(error instanceof MovedButNotFlushed)) {
      await chmod(path, readOnly).catch(noop);
    }
    throw error;
  }
}

/**
 * The text, whole and flushed, to a file of its own in the folder of `path` (with a short name of its own, so that a file with a name of any length that a file may have can be written), which is then put
 * in place over the old file by the move that is on the disk when it returns, and off Windows by a rename and a flush of the folder. Where Windows' move cannot be had, nothing is written: a rename is no
 * promise that it is on the disk. Whatever fails takes the file of its own away, and a move that was made but is not known to be on the disk fails too. `stopped` is asked right before every try to move:
 * after it says yes, the old file is not replaced.
 */
async function writeWhole(
  path: string,
  text: string,
  durableMove: TransferWriteDeps['durableMove'],
  sleep: (ms: number) => Promise<void>,
  stopped: () => boolean,
): Promise<void> {
  const move = await durableMove?.();
  if (durableMove !== undefined && move === undefined) {
    throw new Error('there is no move that is on the disk when it returns');
  }
  const own = join(dirname(path), `beekeeper-${randomBytes(6).toString('hex')}.tmp`);
  const handle = await open(own, 'wx');
  try {
    try {
      await handle.writeFile(text, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await putOver(
      own,
      path,
      async (from, to) => {
        if (stopped()) throw new Error('the write was stopped before the file was replaced');
        return move === undefined ? rename(from, to) : move(from, to);
      },
      sleep,
    );
    if (move === undefined) await flushName(path, process.platform, sleep);
  } catch (error) {
    await unlink(own).catch(noop);
    throw error;
  }
}

/** The file system of this PC, as the ports use it. */
export function createNodeTransferFs(deps: TransferWriteDeps = {}): TransferFs {
  const { durableMove, sleep } = {
    durableMove: createDurableMove(),
    sleep: (ms: number) => new Promise<void>((done) => setTimeout(done, ms)),
    ...deps,
  };
  return {
    isFile: async (path) => (await stat(path)).isFile(),
    readUpTo: async (path, max) => {
      const handle = await open(path, 'r');
      try {
        const buffer = Buffer.alloc(max + 1);
        const { bytesRead } = await handle.read(buffer, 0, max + 1, 0);
        return { bytes: buffer.subarray(0, Math.min(bytesRead, max)), more: bytesRead > max };
      } finally {
        await handle.close();
      }
    },
    write: (path, text, stopped = () => false) =>
      writeWhole(path, text, durableMove, sleep, stopped),
  };
}

const FILTERS = [{ name: 'Beekeeper workflow', extensions: ['json'] }];

export function createElectronTransferPorts(
  windowOf: () => BrowserWindow | undefined,
  fs: TransferFs = createNodeTransferFs(),
): TransferPorts {
  const parent = (): BrowserWindow | undefined => {
    const window = windowOf();
    return window !== undefined && !window.isDestroyed() ? window : undefined;
  };
  return {
    // Electron cannot close a window of this kind from outside: when the signal ended meanwhile, what the user chose is not used. A window that fails is no Cancel: the failure is thrown, and the transfer says it.
    async chooseToSave(proposed, signal) {
      if (signal.aborted) return null;
      const options = {
        title: 'Export a workflow',
        defaultPath: proposed,
        filters: FILTERS,
        properties: ['showOverwriteConfirmation' as const],
      };
      const owner = parent();
      const result =
        owner === undefined
          ? await dialog.showSaveDialog(options)
          : await dialog.showSaveDialog(owner, options);
      return result.canceled || signal.aborted ? null : (result.filePath ?? null);
    },
    async chooseToOpen(signal) {
      if (signal.aborted) return null;
      const options = {
        title: 'Import a workflow',
        filters: FILTERS,
        properties: ['openFile' as const],
      };
      const owner = parent();
      const result =
        owner === undefined
          ? await dialog.showOpenDialog(options)
          : await dialog.showOpenDialog(owner, options);
      return result.canceled || signal.aborted ? null : (result.filePaths[0] ?? null);
    },
    async read(path, maxBytes) {
      try {
        if (!(await fs.isFile(path))) return { ok: false, reason: 'unreadable' };
        const { bytes, more } = await fs.readUpTo(path, maxBytes);
        if (more) return { ok: false, reason: 'too-large' };
        // A byte order mark (a file that Notepad saved) is not part of the text.
        return { ok: true, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
      } catch {
        return { ok: false, reason: 'unreadable' };
      }
    },
    async write(path, text, stopped) {
      try {
        await fs.write(path, text, stopped);
        return true;
      } catch {
        return false;
      }
    },
  };
}
