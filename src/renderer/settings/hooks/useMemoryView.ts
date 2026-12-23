import { useCallback, useEffect, useRef, useState } from 'react';
import type { MemoryView } from '@shared/memory/types';
import { useController } from '../context';

export interface MemoryScreen {
  /** What the memory holds and where it stands; null until the main process has answered. */
  view: MemoryView | null;
  /**
   * Whether a private session is on. A session begins and ends on `guardian:state`, which is where the main process publishes it (the
   * memory publishes nothing at that moment): what that said last is what counts. Until it has said anything, it is what the view of
   * the memory said.
   */
  privateSession: boolean;
  /** The memory could not be asked at all (the request failed), and nothing is known of it yet. */
  failed: boolean;
  /** Asks again: after a request of the page, or when the user presses Try again. */
  refresh: () => Promise<void>;
}

/**
 * The memory as the main process says it: asked for when this is first used, and taken from every `memory:changed` that follows, and
 * the private session as it is said on `guardian:state`. The page uses it only while the memory is on, or when the user asks to look
 * at what is kept. Each answer replaces the last: they reach the page in the order that the main process sent them.
 */
export function useMemoryView(): MemoryScreen {
  const controller = useController();
  const [view, setView] = useState<MemoryView | null>(null);
  const [live, setLive] = useState<boolean | null>(null);
  const [failed, setFailed] = useState(false);
  const mounted = useRef(true);

  const take = useCallback((next: MemoryView): void => {
    if (!mounted.current) return;
    setView(next);
    setFailed(false);
  }, []);

  const refresh = useCallback(async (): Promise<void> => {
    try {
      take(await controller.bridge.invoke('memory:view'));
    } catch (error) {
      controller.report('memory:view', error);
      if (mounted.current) setFailed(true);
    }
  }, [controller, take]);

  useEffect(() => {
    mounted.current = true;
    const off = controller.bridge.on('memory:changed', take);
    const offSession = controller.bridge.on('guardian:state', (state) => {
      if (mounted.current) setLive(state.privateSession);
    });
    void refresh();
    return () => {
      mounted.current = false;
      off();
      offSession();
    };
  }, [controller, refresh, take]);

  return { view, privateSession: live ?? view?.private ?? false, failed, refresh };
}
