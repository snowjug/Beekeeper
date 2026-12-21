import { useCallback, useEffect, useRef, useState } from 'react';
import type { WorkflowsView } from '@shared/hive/workflowPage';
import { useController } from '../context';

export interface WorkflowsScreen {
  /** What the workflows hold and where they stand; null until the main process has answered. */
  view: WorkflowsView | null;
  /** The workflows could not be asked at all (the request failed), and nothing is known of them yet. */
  failed: boolean;
  /** Asks again: after a request of the page, or when the user presses Try again. */
  refresh: () => Promise<void>;
}

/**
 * The workflows as the main process says them: asked for when this is first used, and taken from every `workflows:changed` that follows (a workflow kept from a card, one deleted, the mode
 * changed, a window of confirmation opened or closed). Each answer replaces the last: they reach the page in the order that the main process sent them.
 */
export function useWorkflowsView(): WorkflowsScreen {
  const controller = useController();
  const [view, setView] = useState<WorkflowsView | null>(null);
  const [failed, setFailed] = useState(false);
  const mounted = useRef(true);

  const take = useCallback((next: WorkflowsView): void => {
    if (!mounted.current) return;
    setView(next);
    setFailed(false);
  }, []);

  const refresh = useCallback(async (): Promise<void> => {
    try {
      take(await controller.bridge.invoke('workflows:view'));
    } catch (error) {
      controller.report('workflows:view', error);
      if (mounted.current) setFailed(true);
    }
  }, [controller, take]);

  useEffect(() => {
    mounted.current = true;
    const off = controller.bridge.on('workflows:changed', take);
    void refresh();
    return () => {
      mounted.current = false;
      off();
    };
  }, [controller, refresh, take]);

  return { view, failed, refresh };
}
