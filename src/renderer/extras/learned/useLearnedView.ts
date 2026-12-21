import { useCallback, useEffect, useRef, useState } from 'react';
import type { LearnedView } from '@shared/hive/extras/learned';
import { useController } from '@renderer/settings/context';

export interface LearnedScreen {
  /** What was learned and where it stands; null until the main process has answered. */
  view: LearnedView | null;
  /** Whether a private session is on, as `guardian:state` says it, and until it says anything, as the view does. */
  privateSession: boolean;
  /** The main process could not be asked at all, and nothing is known yet. */
  failed: boolean;
  /** Asks again: after a request of the page, or when the user presses Try again. */
  refresh: () => Promise<void>;
}

/**
 * What was learned, as the main process says it: asked for when this is first used, and taken from every `learned:changed` that follows, and the private session as it is
 * said on `guardian:state`. The page uses it only while learning is on, or when the user asks to look at what was kept. Each answer replaces the last.
 */
export function useLearnedView(): LearnedScreen {
  const controller = useController();
  const [view, setView] = useState<LearnedView | null>(null);
  const [live, setLive] = useState<boolean | null>(null);
  const [failed, setFailed] = useState(false);
  const mounted = useRef(true);

  const take = useCallback((next: LearnedView): void => {
    if (!mounted.current) return;
    setView(next);
    setFailed(false);
  }, []);

  const refresh = useCallback(async (): Promise<void> => {
    try {
      take(await controller.bridge.invoke('learned:view'));
    } catch (error) {
      controller.report('learned:view', error);
      if (mounted.current) setFailed(true);
    }
  }, [controller, take]);

  useEffect(() => {
    mounted.current = true;
    const off = controller.bridge.on('learned:changed', take);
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
