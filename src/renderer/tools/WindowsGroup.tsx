import { SettingsGroup, ToggleRow } from '@renderer/components/forms';
import { WINDOWS_SWITCH_LABEL } from '@shared/hive/tools/windows/words';
import { useView } from '@renderer/settings/context';
import { useToolsSwitch } from './useToolsSwitch';

/** Settings > Tools > Windows (TO-10): the switch for arranging windows. */
export function WindowsGroup() {
  const { tools } = useView();
  const windows = useToolsSwitch('windows');

  return (
    <SettingsGroup
      title="Windows"
      more="Off until you turn it on. Beekeeper looks at which windows are open only when you ask it to arrange them, or to keep the windows that are open as a workspace, or to put the windows of a workspace in their places."
    >
      <ToggleRow
        label={WINDOWS_SWITCH_LABEL}
        description="“Snap this window left”, “tile my windows”"
        more={
          'Say "snap this window left", "maximize this window", "move this window to my other monitor", "tile my windows" or "put chrome and notepad side by side" in the bar. ' +
          '"This window" is the one that was in front when you opened the bar. Beekeeper notes which that was each time, in memory, for ten minutes, also while this is off, for "close this window". ' +
          'Arranging only moves, sizes and minimizes windows (it never closes one), says what it did, and "put my windows back" undoes it. A window of a program that runs as administrator cannot be moved. ' +
          'In a task, the names of the programs whose windows are arranged and what came of it are given to the AI model that plans the task (a model on this PC, or the one in the cloud that you chose under AI).'
        }
        checked={tools.windows}
        onChange={windows.change}
        below={windows.notice}
      />
    </SettingsGroup>
  );
}
