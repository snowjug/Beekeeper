import type { ReactNode } from 'react';
import type { ToolsSettings } from '@shared/hive/tools/settings';
import { useController, useSettingsStore } from '@renderer/settings/context';
import { patchOf } from '@renderer/settings/lib/patch';
import { InlineNotice } from '@renderer/settings/ui/InlineNotice';

/**
 * One switch of Settings > Tools. The main process applies a change at once and writes it to the disk before it answers (what is turned off is on the disk
 * before the page says so), and refuses when the write fails: the change then holds until Beekeeper is started again. The switch shows what the app has
 * (`controller.save` asks for it), and the page says why next to the switch, in place of a toast, for as long as the user does not change it again.
 */
export function useToolsSwitch(key: keyof ToolsSettings): {
  change: (on: boolean) => void;
  notice: ReactNode;
} {
  const controller = useController();
  const problem = useSettingsStore((state) => state.saveFailures[`tools.${key}`]);

  return {
    change: (on) => {
      void controller.save(patchOf('tools', key, on));
    },
    notice:
      problem === undefined ? undefined : <InlineNotice tone="danger">{problem}</InlineNotice>,
  };
}
