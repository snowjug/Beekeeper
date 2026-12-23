import { useCallback, useEffect, useRef, useState } from 'react';
import type { ActivitySnapshot } from '@shared/hive/activity';
import { showToast } from '@renderer/components/Toast';
import { useController } from '../context';

export interface HiveActivityScreen {
  /** What the Hive does and has done, as the main process says it; null until it has answered. */
  snapshot: ActivitySnapshot | null;
  /** The main process could not be asked at all, and nothing is known yet. */
  failed: boolean;
  /** Asks again: when the user presses Try again. */
  refresh: () => Promise<void>;
  /** Forgets the history of the tasks, and says so. */
  clear: () => Promise<void>;
}

/**
 * The activity of the Hive as the main process says it: asked for when the page opens, and taken from every `hive:activityChanged` that follows (at most four a second). The page listens before it asks,
 * and every snapshot has a number that grows, so a snapshot that is not newer than the one that is shown (it came late, or an answer that was on its way when a newer one was told) is not shown.
 */
export function useHiveActivity(): HiveActivityScreen {
  const controller = useController();
  const [snapshot, setSnapshot] = useState<ActivitySnapshot | null>(null);
  const [failed, setFailed] = useState(false);
  /** The number of the snapshot that is shown (they begin at 1): 0 while none is. */
  const shown = useRef(0);

  const take = useCallback((next: ActivitySnapshot): void => {
    if (next.revision <= shown.current) return;
    shown.current = next.revision;
    setSnapshot(next);
    setFailed(false);
  }, []);

  const refresh = useCallback(async (): Promise<void> => {
    try {
      take(await controller.bridge.invoke('hive:activity'));
    } catch (error) {
      controller.report('hive:activity', error);
      if (shown.current === 0) setFailed(true);
    }
  }, [controller, take]);

  const clear = useCallback(async (): Promise<void> => {
    const cleared = await controller.run('Could not clear the record of the tasks', (bridge) =>
      bridge.invoke('hive:clearActivity'),
    );
    if (cleared === undefined) return;
    take(cleared);
    showToast({ title: 'Cleared the record of the tasks', tone: 'success' });
  }, [controller, take]);

  useEffect(() => {
    const off = controller.bridge.on('hive:activityChanged', take);
    void refresh();
    return off;
  }, [controller, refresh, take]);

  return { snapshot, failed, refresh, clear };
}
