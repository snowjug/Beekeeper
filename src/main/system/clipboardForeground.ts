import type { AppRef } from '@shared/hive/tools/clipboard/capture';
import type { WindowProbe } from '../hive/drive/windows';

/**
 * The window in front, as the smart clipboard history names a program: the process, the program, and the caption of the window (with whether it was cut, which a rule for a caption must know). The probe
 * of the windows is asked without a way to stop it, and a probe that cannot tell, or that fails, tells nothing, which the history takes as a program that is not known (and records nothing for).
 */
export function createClipboardForeground(
  probe: Pick<WindowProbe, 'foreground'>,
): () => Promise<AppRef | null> {
  return async () => {
    try {
      const window = await probe.foreground(new AbortController().signal);
      if (window === null) return null;
      return {
        pid: window.pid,
        app: window.app,
        // An empty caption is also what one that cannot be read gives: it is not known, so a rule for a title holds.
        ...(window.title === '' ? {} : { title: window.title }),
        ...(window.titleCut === true ? { titleCut: true } : {}),
      };
    } catch {
      return null;
    }
  };
}
