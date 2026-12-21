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
 * said on `guardian:state`. The page uses it only while learning is on, or when the user asks to look at what was kept. Each answer replaces the last, and an answer to a question that
 * was asked before a newer view came (one that the main process pushed, or one that was asked for later) is not shown: it is older than what is shown.
 */
export function useLearnedView(): LearnedScreen {
  const controller = useController();
  const [view, setView] = useState<LearnedView | null>(null);
  const [live, setLive] = useState<boolean | null>(null);
  const [failed, setFailed] = useState(false);
  const mounted = useRef(true);
  /** Counts the views that were pushed and the questions that were asked: an answer is shown only when nothing newer came while it was on its way. */
  const newest = useRef(0);

  const take = useCallback((next: LearnedView): void => {
    if (!mounted.current) return;
    newest.current += 1;
    setView(next);
    setFailed(false);
  }, []);

  const refresh = useCallback(async (): Promise<void> => {
    newest.current += 1;
    const asked = newest.current;
    try {
      const next = await controller.bridge.invoke('learned:view');
      if (!mounted.current || newest.current !== asked) return;
      setView(next);
      setFailed(false);
    } catch (error) {
      controller.report('learned:view', error);
      if (mounted.current && newest.current === asked) setFailed(true);
    }
  }, [controller]);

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
