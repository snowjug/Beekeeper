import type { ReactNode } from 'react';
import type { Settings } from '@shared/settings';
import { useController, useSettingsStore } from '../../context';
import { patchOf } from '../../lib/patch';
import { InlineNotice } from '../../ui/InlineNotice';

/**
 * A setting of tasks that holds them back (`restricts` in the main process): it is kept once it is on the disk, so the page says next to it when it was not, and a change of it while it says so is sent
 * again (c-wire 145740 F1, c-cor 162212 F5).
 */
export function useRestrictiveSetting<K extends keyof Settings['ai']>(
  key: K,
): { change: (value: Settings['ai'][K]) => void; notice: ReactNode } {
  const controller = useController();
  const problem = useSettingsStore((state) => state.saveFailures[`ai.${key}`]);
  return {
    change: (value) => {
      void controller.save(patchOf('ai', key, value), { again: problem !== undefined });
    },
    notice:
      problem === undefined ? undefined : <InlineNotice tone="danger">{problem}</InlineNotice>,
  };
}
