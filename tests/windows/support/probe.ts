/**
 * The real window probe of the app (user32, dwmapi and kernel32 through koffi), made the way the app makes it, for the checks
 * that ask Windows where a window is.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import type { ProbedWindow, WindowProbe } from '@main/hive/drive/windows';
import { loadKoffi, type KoffiLoader } from '@main/system/win32';
import { createLazyWindowProbe } from '@main/system/windowProbe';

const DPI_AWARENESS_PER_MONITOR_V2 = -4;

export interface RealProbe {
  probe: WindowProbe;
  /** Why the native module could not be loaded, when it could not be: the probe then tells nothing. */
  loadFailure: () => string | null;
}

export function createRealProbe(): RealProbe {
  let failure: string | null = null;
  const load: KoffiLoader = async () => {
    try {
      const koffi = await loadKoffi();
      try {
        // Electron, which hosts the probe in the app, is aware of the scaling of each monitor, and a plain node.exe is not: Windows
        // would give it the pixels of an old program. The probe asks in the pixels of the screen, as it does in the app.
        const setAwareness = koffi
          .load('user32.dll')
          .func('bool SetProcessDpiAwarenessContext(intptr_t value)') as (value: number) => boolean;
        setAwareness(DPI_AWARENESS_PER_MONITOR_V2);
      } catch {
        // Where this is refused the probe still works, in the pixels that Windows gives a program that is not aware.
      }
      return koffi;
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
      throw error;
    }
  };
  return {
    probe: createLazyWindowProbe({
      selfPid: process.pid,
      ownImages: () => [process.execPath],
      load,
    }),
    loadFailure: () => failure,
  };
}

const ASKS = 3;
const BETWEEN_ASKS_MS = 250;

/**
 * The windows that can be seen. The probe says "cannot tell" (null) when a window that is drawn was gone by the time it was
 * asked about, which on a desktop that changes is no more than a bad moment: it is asked again a few times.
 */
export async function visibleWindows(real: RealProbe): Promise<readonly ProbedWindow[]> {
  const signal = new AbortController().signal;
  for (let ask = 1; ask <= ASKS; ask += 1) {
    const windows = await real.probe.visible(signal);
    if (windows !== null) return windows;
    if (ask < ASKS) await sleep(BETWEEN_ASKS_MS, undefined, { ref: false });
  }
  const why = real.loadFailure();
  throw new Error(
    why === null
      ? `The probe could not tell which windows are on the screen (it answered "cannot tell" ${String(ASKS)} times).`
      : `The native module that the probe needs (koffi) could not be loaded: ${why}`,
  );
}
