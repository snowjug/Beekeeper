import { useCallback, useEffect, useRef, useState } from 'react';
import { SettingRow, SettingsGroup, ToggleRow } from '@renderer/components/forms';
import { showToast } from '@renderer/components/Toast';
import { CLIPBOARD_LIMITS } from '@shared/hive/tools/clipboard/item';
import type { ClipboardStatus } from '@shared/hive/tools/clipboard/status';
import { useController, useView } from '@renderer/settings/context';
import { pluralize } from '@renderer/settings/lib/format';
import { ConfirmButton } from '@renderer/settings/ui/ConfirmButton';
import { InlineNotice } from '@renderer/settings/ui/InlineNotice';
import { ReadError } from './ReadError';
import { useStillThere } from './useStillThere';
import { useToolsSwitch } from './useToolsSwitch';

/** How often the count is asked again while the history is on and the page is open (what is copied meanwhile is counted). */
const REFRESH_MS = 5000;

/** Where the clipboard history stands: asked when the page opens, when its switch changes, and now and then while it is on. */
function useClipboardStatus(on: boolean) {
  const controller = useController();
  const [status, setStatus] = useState<ClipboardStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const [retrying, setRetrying] = useState(false);
  /** Asks, and answers whether the answer came. */
  const ask = useRef<() => Promise<boolean>>(() => Promise.resolve(false));

  useEffect(() => {
    let alive = true;
    ask.current = (): Promise<boolean> =>
      controller.bridge.invoke('clipboard:status').then(
        (next) => {
          if (!alive) return false;
          setStatus(next);
          return true;
        },
        (error: unknown) => {
          if (!alive) return false;
          setFailed(true);
          setRetrying(false);
          controller.report('clipboard:status', error);
          return false;
        },
      );
    void ask.current();
    const timer = on ? window.setInterval(() => void ask.current(), REFRESH_MS) : undefined;
    return () => {
      alive = false;
      if (timer !== undefined) window.clearInterval(timer);
    };
  }, [controller, on]);

  const retry = useCallback((): Promise<boolean> => {
    setRetrying(true);
    return ask.current();
  }, []);

  return {
    status,
    /** Nothing is known yet, and the last ask failed: an older answer is kept over a later failure. */
    unread: failed && status === null,
    retrying,
    retry,
    change: (change: (current: ClipboardStatus) => ClipboardStatus): void =>
      setStatus((current) => (current === null ? null : change(current))),
  };
}

/** What the page says of the items that the history holds. Never a word of what was copied. */
function holdingWords(status: ClipboardStatus | null, on: boolean, unread: boolean): string {
  if (!on) return 'The history is off. Nothing is being recorded.';
  if (status === null) return unread ? 'Not known at the moment.' : 'Looking at the history...';
  if (status.paused) return 'A private session is on, so nothing is being recorded or shown.';
  if (status.count === 0) return 'Nothing is kept yet. What you copy from now on is kept here.';
  const items = pluralize(status.count, 'item');
  if (!status.keepOnDisk) return `${items} kept in memory on this PC.`;
  // A list that could not be written is not the one on the disk, but a file there may still hold an earlier copy of it (or this one, when one could not be removed): nothing is said to be absent.
  if (status.saveProblem) {
    return `${items} kept in memory on this PC. Saving them failed, and a file on its disk may hold copies.`;
  }
  return `${items} kept on this PC, sealed on its disk.`;
}

/** Settings > Tools > Clipboard history (TO-04): the switch, what it holds, and forgetting all of it. */
export function ClipboardGroup() {
  const controller = useController();
  const { tools } = useView();
  const history = useToolsSwitch('clipboardHistory');
  const keep = useToolsSwitch('clipboardKeepOnDisk');
  const { status, unread, retrying, retry, change } = useClipboardStatus(tools.clipboardHistory);
  const holding = useRef<HTMLDivElement>(null);
  const { watch, stillThere } = useStillThere();
  // Whether the last clear could not remove the files: kept by itself, so that it is said even while the state of the history cannot be asked. Once the state is known, main says it.
  const [clearFailed, setClearFailed] = useState(false);

  // The button of "Try again" is gone when the answer comes: the focus goes to the row that it brought back, unless the person has gone on to something else.
  const tryAgain = (button: HTMLElement): void => {
    watch(button);
    void retry().then((read) => {
      if (read && stillThere()) holding.current?.focus();
    });
  };

  const clear = async (): Promise<void> => {
    const result = await controller.run('Could not clear the clipboard history', (bridge) =>
      bridge.invoke('clipboard:clear', { confirm: true }),
    );
    if (result === undefined) return;
    setClearFailed(!result.diskCleared);
    change((current) => ({ ...current, count: 0, diskProblem: !result.diskCleared }));
    if (unread) void retry();
    // Files that are still there are not said to be done with: the title of the bar's card for the same, as a warning.
    showToast(
      result.diskCleared
        ? {
            title:
              result.cleared === 0
                ? 'Nothing to clear'
                : `Cleared ${pluralize(result.cleared, 'item')}`,
            tone: 'success',
          }
        : { title: 'Cleared, but a file is still there', tone: 'warning', durationMs: 8000 },
    );
  };

  const count = status?.count ?? 0;
  const problem = status?.diskProblem ?? clearFailed;
  const saveProblem = status?.saveProblem === true;

  return (
    <SettingsGroup
      title="Clipboard history"
      more="Off until you turn it on. The history reads your clipboard only while this is on, and only to keep this list (rewriting and translating, above, reads it only when you ask)."
    >
      <ToggleRow
        label="Remember what I copy"
        description="“Show my clipboard history”"
        more={
          'Keeps the text you copied lately, so you can find it again and put it back on the clipboard with a few words in the bar ("show my clipboard history", "copy number 2 again"). ' +
          'Where Guardian lets tasks use your clipboard, a task can list what is there, never its text, and put an item back on the clipboard. ' +
          `It keeps up to ${String(CLIPBOARD_LIMITS.items)} items for a day (and up to ${String(CLIPBOARD_LIMITS.pinned)} pinned items for a week), in memory, and forgets them when you turn this off or close Beekeeper (unless you ask below for them to be kept). ` +
          'It never keeps what looks like a password, a key or a card number, what a password manager copied, or what comes from a program that your Guardian rules keep it away from. It all stays on this PC.'
        }
        checked={tools.clipboardHistory}
        onChange={history.change}
        below={history.notice}
      />
      <ToggleRow
        label="Keep it when Beekeeper closes"
        description="Saved sealed on this PC."
        more={
          'Keeps the list in a file that only you can open on this PC (its key is sealed by Windows for your account), so that it is still there the next time Beekeeper starts. ' +
          'The file is removed when you turn this off, turn the history off or press Clear now.'
        }
        checked={tools.clipboardKeepOnDisk}
        disabled={!tools.clipboardHistory}
        onChange={keep.change}
        below={
          keep.notice === undefined && !saveProblem ? undefined : (
            <>
              {keep.notice}
              {saveProblem ? (
                <InlineNotice tone="warning">
                  {problem
                    ? 'Beekeeper could not save the list on your disk, and a file there may hold copies, the newest or earlier ones.'
                    : 'Beekeeper could not save the list on your disk, and a file there may still hold earlier copies.'}
                </InlineNotice>
              ) : undefined}
            </>
          )
        }
      />
      {unread ? (
        <ReadError
          title="Beekeeper could not ask about the clipboard history just now."
          description="What it keeps is not known until it can."
          retrying={retrying}
          onRetry={tryAgain}
        />
      ) : null}
      <div ref={holding} tabIndex={-1} role="group" aria-label="What the history keeps">
        <SettingRow
          label="What it keeps"
          description={holdingWords(status, tools.clipboardHistory, unread)}
          below={
            problem ? (
              <InlineNotice tone="warning" live>
                Beekeeper could not remove everything that it kept. Press “Clear now” to try again.
              </InlineNotice>
            ) : undefined
          }
        >
          <ConfirmButton
            label="Clear now"
            // A list that is not on the disk as it is may have more there than it counts.
            confirmLabel={
              unread || saveProblem
                ? 'Yes, forget all'
                : `Yes, forget ${pluralize(Math.max(count, 1), 'item')}`
            }
            icon="trash-can"
            disabled={!unread && count === 0 && !problem && !saveProblem}
            onConfirm={clear}
          />
        </SettingRow>
      </div>
    </SettingsGroup>
  );
}
