/**
 * What watches for the triggers of the workflows (LE-08) on this PC: the watch of the file system for a folder, the files that are in it, and the windows of the programs as the window probe lists them. An
 * adapter, outside the Hive and without Electron: it reads nothing of a file and no title of a window.
 */
import { realpathSync, watch } from 'node:fs';
import { lstat, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { WindowProbe } from '../hive/drive/windows';
import type { TriggerWatchDeps } from '../workflows/triggerWatch';

/** How long the probe may take for one look at the windows. */
const LOOK_LIMIT_MS = 5_000;

/** What of the file system the folder of a trigger is watched and listed with; a test gives its own. */
export interface TriggerFs {
  readdir: (
    folder: string,
  ) => Promise<readonly { name: string; isFile(): boolean; isSymbolicLink(): boolean }[]>;
  lstat: (path: string) => Promise<{ isFile(): boolean }>;
  /** The numbers that tell a folder from another one, whole (a number of Windows passes what a double holds), and when it was made. */
  stat: (path: string) => Promise<{ dev: bigint; ino: bigint; birthtimeNs: bigint }>;
  /** The long name of a folder, as Windows keeps it. */
  realpath: (path: string) => string;
}

const NODE_FS: TriggerFs = {
  readdir: (folder) => readdir(folder, { withFileTypes: true }),
  lstat,
  stat: (path) => stat(path, { bigint: true }),
  realpath: (path) => realpathSync.native(path),
};

/** What a short name of Windows holds (`RUNNER~1`). */
const SHORT_NAME = /~\d/;

/**
 * The names of the files of a folder, its folders left out. Node calls every reparse point of Windows a link, a file of OneDrive that is not downloaded among them: each is asked about without following
 * it, so that such a file counts and a real link, which may lead to a share, does not. One that cannot be asked about now is given to `unsure`: it is not known to be a file, nor not to be one.
 */
async function filesOf(
  fs: TriggerFs,
  folder: string,
  unsure: (name: string) => void,
): Promise<readonly string[]> {
  const names = await Promise.all(
    (await fs.readdir(folder)).map(async (entry) => {
      if (entry.isFile()) return entry.name;
      if (!entry.isSymbolicLink()) return null;
      try {
        return (await fs.lstat(join(folder, entry.name))).isFile() ? entry.name : null;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') unsure(entry.name);
        return null;
      }
    }),
  );
  return names.filter((name): name is string => name !== null);
}

export function createTriggerPorts(
  probe: Pick<WindowProbe, 'visible' | 'notShown'>,
  fs: TriggerFs = NODE_FS,
): Pick<TriggerWatchDeps, 'watchFolder' | 'filesIn' | 'windows'> &
  Required<Pick<TriggerWatchDeps, 'folderAt'>> {
  /** How many times a folder that cannot be told from another was asked about. */
  let unnumbered = 0;
  return {
    watchFolder: (folder, happened, failed) => {
      // libuv aborts the whole process when something changes under a folder that is watched by a short name (libuv 5010), so the long name is watched.
      const watched = SHORT_NAME.test(folder) ? fs.realpath(folder) : folder;
      const watcher = watch(watched, { persistent: false }, () => happened());
      watcher.on('error', () => {
        watcher.close();
        failed();
      });
      return () => watcher.close();
    },
    filesIn: (folder, unsure = () => undefined) => filesOf(fs, folder, unsure),
    folderAt: async (folder) => {
      try {
        const { dev, ino, birthtimeNs } = await fs.stat(folder);
        // A drive of FAT or a server may number no folder, and keep no time of its making either: then it is said to be another at each asking, and is watched anew.
        if (ino === 0n && birthtimeNs === 0n) return `${dev}:${(unnumbered += 1)}`;
        return `${dev}:${ino}:${birthtimeNs}`;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      }
    },
    windows: async (programs) => {
      const signal = AbortSignal.timeout(LOOK_LIMIT_MS);
      const shown = await probe.visible(signal);
      if (shown === null) return null;
      // A window that was minimised or put in the tray when the watch began is not one that was opened when it comes back.
      const away =
        programs.size === 0 || probe.notShown === undefined
          ? []
          : await probe.notShown(signal, (app) => programs.has(app));
      // When what was put away cannot be told, a window that comes back would be taken for a new one: the look is of no use.
      if (away === null) return null;
      return [...shown, ...away]
        .filter((window) => !window.own)
        .map(({ id, app, folder }) => ({ id, app, ...(folder === true ? { folder } : {}) }));
    },
  };
}
