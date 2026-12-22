/**
 * The windows of Windows in which the user names a file for a workflow, and the file itself, through Electron and Node. The windows are the operating system's (`dialog.showSaveDialog`, which asks before it
 * replaces a file, and `dialog.showOpenDialog`), over the window that asked, so the path is the user's and no page chooses it. What is read is a regular file of at most the size of a file of a workflow, read
 * as far as that and no further (a file that is larger is not read into memory); what is written is the text that the main process made, in one piece, to a file of its own beside the path that the user chose and put in
 * place by a rename, so that a write that fails leaves the file that the user agreed to replace as it was.
 */
import { randomBytes } from 'node:crypto';
import { open, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { dialog, type BrowserWindow } from 'electron';
import type { TransferPorts } from './transfer';

/** The part of the file system that the ports use, which a test replaces. */
export interface TransferFs {
  isFile(path: string): Promise<boolean>;
  /** At most `max` bytes from the start of the file, and whether there were more. */
  readUpTo(path: string, max: number): Promise<{ bytes: Uint8Array; more: boolean }>;
  write(path: string, text: string): Promise<void>;
}

/** What a rename that Windows refuses for a moment (an antivirus, the indexer or a backup has a file open) is tried again for. */
const RETRYABLE = new Set(['EBUSY', 'EPERM', 'EACCES']);

/**
 * The text, whole, to a file of its own beside `path`, which is then put in place by a rename over the old file: a write that fails (a full disk, a stick that was pulled out) leaves the file that the user agreed to
 * replace as it was, and the file of its own is taken away.
 */
async function writeWhole(path: string, text: string): Promise<void> {
  const own = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await writeFile(own, text, { encoding: 'utf8', flag: 'wx' });
    for (let attempt = 0; ; attempt += 1) {
      try {
        await rename(own, path);
        return;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code ?? '';
        if (!RETRYABLE.has(code) || attempt >= 5) throw error;
        await new Promise((resolve) => setTimeout(resolve, 20 * (attempt + 1)));
      }
    }
  } catch (error) {
    await unlink(own).catch(() => undefined);
    throw error;
  }
}

const nodeFs: TransferFs = {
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
  write: writeWhole,
};

const FILTERS = [{ name: 'Beekeeper workflow', extensions: ['json'] }];

export function createElectronTransferPorts(
  windowOf: () => BrowserWindow | undefined,
  fs: TransferFs = nodeFs,
): TransferPorts {
  const parent = (): BrowserWindow | undefined => {
    const window = windowOf();
    return window !== undefined && !window.isDestroyed() ? window : undefined;
  };
  return {
    // Electron cannot close a window of this kind from outside: when the signal ended meanwhile, what the user chose is not used.
    async chooseToSave(proposed, signal) {
      if (signal.aborted) return null;
      const options = {
        title: 'Export a workflow',
        defaultPath: proposed,
        filters: FILTERS,
        properties: ['showOverwriteConfirmation' as const],
      };
      try {
        const owner = parent();
        const result =
          owner === undefined
            ? await dialog.showSaveDialog(options)
            : await dialog.showSaveDialog(owner, options);
        return result.canceled || signal.aborted ? null : (result.filePath ?? null);
      } catch {
        return null;
      }
    },
    async chooseToOpen(signal) {
      if (signal.aborted) return null;
      const options = {
        title: 'Import a workflow',
        filters: FILTERS,
        properties: ['openFile' as const],
      };
      try {
        const owner = parent();
        const result =
          owner === undefined
            ? await dialog.showOpenDialog(options)
            : await dialog.showOpenDialog(owner, options);
        return result.canceled || signal.aborted ? null : (result.filePaths[0] ?? null);
      } catch {
        return null;
      }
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
    async write(path, text) {
      try {
        await fs.write(path, text);
        return true;
      } catch {
        return false;
      }
    },
  };
}
