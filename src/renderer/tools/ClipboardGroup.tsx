import { useEffect, useState } from 'react';
import { SettingRow, SettingsGroup, ToggleRow } from '@renderer/components/forms';
import { showToast } from '@renderer/components/Toast';
import { CLIPBOARD_LIMITS } from '@shared/hive/tools/clipboard/item';
import type { ClipboardStatus } from '@shared/hive/tools/clipboard/status';
import { useController, useView } from '@renderer/settings/context';
import { pluralize } from '@renderer/settings/lib/format';
import { ConfirmButton } from '@renderer/settings/ui/ConfirmButton';
import { InlineNotice } from '@renderer/settings/ui/InlineNotice';
import { useToolsSwitch } from './useToolsSwitch';

/** How often the count is asked again while the history is on and the page is open (what is copied meanwhile is counted). */
const REFRESH_MS = 5000;

/** Where the clipboard history stands: asked when the page opens, when its switch changes, and now and then while it is on. */
function useClipboardStatus(
  on: boolean,
): [ClipboardStatus | null, (change: (status: ClipboardStatus) => ClipboardStatus) => void] {
  const controller = useController();
  const [status, setStatus] = useState<ClipboardStatus | null>(null);

  useEffect(() => {
    let alive = true;
    const ask = (): void => {
      controller.bridge
        .invoke('clipboard:status')
        .then((next) => {
          if (alive) setStatus(next);
        })
        .catch((error: unknown) => controller.report('clipboard:status', error));
    };
    ask();
    const timer = on ? window.setInterval(ask, REFRESH_MS) : undefined;
    return () => {
      alive = false;
      if (timer !== undefined) window.clearInterval(timer);
    };
  }, [controller, on]);

  return [status, (change) => setStatus((current) => (current === null ? null : change(current)))];
}

/** What the page says of the items that the history holds. Never a word of what was copied. */
function holdingWords(status: ClipboardStatus | null, on: boolean): string {
  if (!on) return 'The history is off. Nothing is being recorded.';
  if (status === null) return 'Looking at the history...';
  if (status.paused) return 'A private session is on, so nothing is being recorded or shown.';
  return status.count === 0
    ? 'Nothing is kept yet. What you copy from now on is kept here.'
    : `${pluralize(status.count, 'item')} kept in memory on this PC.`;
}

/** Settings > Tools > Clipboard history (TO-04): the switch, what it holds, and forgetting all of it. */
export function ClipboardGroup() {
  const controller = useController();
  const { tools } = useView();
  const history = useToolsSwitch('clipboardHistory');
  const [status, change] = useClipboardStatus(tools.clipboardHistory);

  const clear = async (): Promise<void> => {
    const result = await controller.run('Could not clear the clipboard history', (bridge) =>
      bridge.invoke('clipboard:clear', { confirm: true }),
    );
    if (result === undefined) return;
    change((current) => ({ ...current, count: 0, diskProblem: !result.diskCleared }));
    showToast({
      title:
        result.cleared === 0 ? 'Nothing to clear' : `Cleared ${pluralize(result.cleared, 'item')}`,
      tone: 'success',
    });
  };

  const count = status?.count ?? 0;
  const problem = status?.diskProblem === true;

  return (
    <SettingsGroup
      title="Clipboard history"
      footer="Off until you turn it on. Beekeeper reads your clipboard only while this is on, and only to keep this list."
    >
      <ToggleRow
        label="Remember what I copy"
        description={
          'Keeps the text you copied lately, so you can find it again and put it back on the clipboard with a few words in the bar ("show my clipboard history", "copy number 2 again"). ' +
          `It keeps up to ${String(CLIPBOARD_LIMITS.items)} items for a day, in memory only, and forgets them when you turn this off or close Beekeeper. ` +
          'It never keeps what looks like a password or a key, what a password manager copied, or what comes from a program that your Guardian rules keep it away from. It all stays on this PC.'
        }
        checked={tools.clipboardHistory}
        onChange={history.change}
        below={history.notice}
      />
      <SettingRow
        label="What it keeps"
        description={holdingWords(status, tools.clipboardHistory)}
        below={
          problem ? (
            <InlineNotice tone="warning">
              Beekeeper could not remove everything that it kept. Press “Clear now” to try again.
            </InlineNotice>
          ) : undefined
        }
      >
        <ConfirmButton
          label="Clear now"
          confirmLabel={`Yes, forget ${pluralize(Math.max(count, 1), 'item')}`}
          icon="trash-can"
          disabled={count === 0 && !problem}
          onConfirm={clear}
        />
      </SettingRow>
    </SettingsGroup>
  );
}
