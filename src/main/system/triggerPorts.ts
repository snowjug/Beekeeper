/**
 * What watches for the triggers of the workflows (LE-08) on this PC: the watch of the file system for a folder, the files that are in it, and the windows of the programs as the window probe lists them. An
 * adapter, outside the Hive and without Electron: it reads nothing of a file and no title of a window.
 */
import { watch } from 'node:fs';
import { readdir } from 'node:fs/promises';
import type { WindowProbe } from '../hive/drive/windows';
import type { TriggerWatchDeps } from '../workflows/triggerWatch';

/** How long the probe may take for one look at the windows. */
const LOOK_LIMIT_MS = 5_000;

export function createTriggerPorts(
  probe: Pick<WindowProbe, 'visible' | 'notShown'>,
): Pick<TriggerWatchDeps, 'watchFolder' | 'filesIn' | 'windows'> {
  return {
    watchFolder: (folder, happened, failed) => {
      const watcher = watch(folder, { persistent: false }, () => happened());
      watcher.on('error', () => {
        watcher.close();
        failed();
      });
      return () => watcher.close();
    },
    filesIn: async (folder) =>
      (await readdir(folder, { withFileTypes: true }))
        .filter((entry) => entry.isFile())
        .map((entry) => entry.name),
    windows: async (programs) => {
      const signal = AbortSignal.timeout(LOOK_LIMIT_MS);
      const shown = await probe.visible(signal);
      if (shown === null) return null;
      // A window that was minimised or put in the tray when the watch began is not one that was opened when it comes back.
      const away =
        programs.size === 0
          ? []
          : ((await probe.notShown?.(signal, (app) => programs.has(app))) ?? []);
      return [...shown, ...away]
        .filter((window) => !window.own)
        .map(({ id, app }) => ({ id, app }));
    },
  };
}
