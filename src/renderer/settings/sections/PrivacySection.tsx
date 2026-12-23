import { useEffect, useState } from 'react';
import { Button } from '@renderer/components/Button';
import { Icon } from '@renderer/components/Icon';
import { SettingRow, SettingsGroup, ToggleRow } from '@renderer/components/forms';
import { More } from '@renderer/components/More';
import { showToast } from '@renderer/components/Toast';
import { isTaskFinished } from '@shared/hive/task';
import { useController, useSetter, useView } from '../context';
import { pluralize } from '../lib/format';
import { ConfirmButton } from '../ui/ConfirmButton';
import { InlineNotice } from '../ui/InlineNotice';
import { SectionPage } from '../ui/SectionPage';
import { NetworkList } from './privacy/NetworkList';

/**
 * What "Clear history" forgets of the Hive besides the conversations, in words: how the tasks went when there are records of them, and otherwise the tasks that ended and are still listed (with the history
 * off there is no record, and the page still shows their requests and steps). Nothing when there is none of either.
 */
function hiveWords(records: number, held: number): string {
  if (records > 0) return `, and how ${pluralize(records, 'task')} went (Settings > Hive)`;
  if (held > 0) return `, and ${pluralize(held, 'ended task')} that Settings > Hive lists`;
  return '';
}

export function PrivacySection() {
  const controller = useController();
  const { privacy } = useView();
  const setPrivacy = useSetter('privacy');
  const [historyCount, setHistoryCount] = useState<number | null>(null);
  // How many records of how the tasks went are kept (Settings > Hive): they are history too, and go with the clear.
  const [recordsKept, setRecordsKept] = useState<number | null>(null);
  // How many tasks that ended are still listed there, with their requests and steps, whether a record of them was made or not (with the history off none is): they go with the clear as well.
  const [tasksHeld, setTasksHeld] = useState<number | null>(null);

  // Whether the last conversation could not be kept: asked when the page is shown, when a switch of it changes, after a clear and when the window is looked at again.
  const [unkept, setUnkept] = useState(false);
  const [asks, setAsks] = useState(0);
  const keeping = privacy.saveHistory && privacy.keepConversation;

  useEffect(() => {
    if (!keeping) return undefined;
    let alive = true;
    controller.bridge
      .invoke('context:status')
      .then((status) => {
        if (alive) setUnkept(status.unkept);
      })
      .catch((error: unknown) => controller.report('context:status', error));
    return () => {
      alive = false;
    };
  }, [controller, keeping, asks]);

  // A switch that changes takes away what was said under the old one.
  useEffect(() => () => setUnkept(false), [keeping]);

  useEffect(() => {
    const look = (): void => setAsks((count) => count + 1);
    window.addEventListener('focus', look);
    return () => window.removeEventListener('focus', look);
  }, []);

  useEffect(() => {
    let alive = true;
    // The newest snapshot of the Hive that was told while this page is open: a task that ends now is held at once, and is not left for the page to be opened again. The answer of the first question is
    // taken only while no snapshot has been told (it is older than any that was).
    let newest = 0;
    const off = controller.bridge.on('hive:activityChanged', (snapshot) => {
      if (!alive || snapshot.revision <= newest) return;
      newest = snapshot.revision;
      setRecordsKept(snapshot.kept);
      setTasksHeld(snapshot.tasks.filter((task) => isTaskFinished(task.state)).length);
    });
    controller.bridge
      .invoke('assistant:history', { limit: 1 })
      .then((list) => {
        if (alive) setHistoryCount(list.total);
      })
      .catch((error: unknown) => controller.report('assistant:history', error));
    controller.bridge
      .invoke('hive:kept')
      .then((counts) => {
        if (!alive || newest > 0) return;
        setRecordsKept(counts.kept);
        setTasksHeld(counts.held);
      })
      .catch((error: unknown) => controller.report('hive:kept', error));
    return () => {
      alive = false;
      off();
    };
  }, [controller]);

  const clearHistory = async (): Promise<void> => {
    const cleared = await controller.run('Could not finish clearing the history', (bridge) =>
      bridge.invoke('assistant:clearHistory'),
    );
    if (cleared === undefined) return;
    setHistoryCount(0);
    setRecordsKept(0);
    setTasksHeld(0);
    setAsks((count) => count + 1);
    showToast({ title: `Cleared ${pluralize(cleared, 'item')}`, tone: 'success' });
  };

  const clearNotes = async (): Promise<void> => {
    const cleared = await controller.run('Could not clear the notes', (bridge) =>
      bridge.invoke('privacy:clearNotes'),
    );
    if (cleared === undefined) return;
    showToast({ title: `Cleared ${pluralize(cleared, 'note')}`, tone: 'success' });
  };

  return (
    <SectionPage section="privacy">
      <div className="bk-glass-card flex items-start gap-3 rounded-card px-4 py-3.5">
        <span className="mt-0.5 text-success">
          <Icon name="shield" size={20} />
        </span>
        <div>
          <p className="text-[14px] leading-5 font-semibold text-fg">
            No telemetry. Nothing about you is collected.
          </p>
          <p className="mt-0.5 text-[12.5px] leading-[18px] text-fg-muted">
            It works offline; everything that can use the internet is listed below.
          </p>
        </div>
      </div>

      <SettingsGroup title="Your data">
        <ToggleRow
          label="Save conversation history"
          description="Your last 200 requests, on this PC."
          more="Keeps your last 200 requests on this PC so the Up arrow can recall them, and, for a request that started a task, whether the task was done and how many steps it took. Turn off to stop saving new ones. It also lets Beekeeper keep the numbers of how each task went, until Beekeeper closes (Settings > Hive)."
          checked={privacy.saveHistory}
          onChange={(on) => setPrivacy('saveHistory', on)}
        />
        <ToggleRow
          label="Keep the last conversation after a restart"
          description="Recent requests go to your AI model with your next one."
          more="After a restart, your last few requests from the past 30 minutes (also ones Beekeeper answered itself) are sent with your next question or task to your AI model, also one in the cloud. Weather follow-ups, and “undo” of a sorting or renaming, work too. Kept sealed on this PC; needs the history to be saved."
          checked={keeping}
          disabled={!privacy.saveHistory}
          onChange={(on) => setPrivacy('keepConversation', on)}
          below={
            unkept ? (
              <InlineNotice tone="danger">
                Beekeeper could not keep the last conversation on this PC.
                <More about="the conversation that was not kept">
                  It will not be there after a restart. The disk may be full, or another program may
                  be using its files.
                </More>
              </InlineNotice>
            ) : undefined
          }
        />
        <SettingRow
          label="Clear history"
          description={
            historyCount === null
              ? 'Deletes every saved conversation on this PC.'
              : `Deletes ${pluralize(historyCount, 'saved conversation')} from this PC${hiveWords(
                  recordsKept ?? 0,
                  tasksHeld ?? 0,
                )}.`
          }
        >
          {/* On when nothing is counted too: a clear also takes away a copy of the file that an earlier one had to leave. */}
          <ConfirmButton
            label="Clear history"
            confirmLabel="Yes, clear it"
            icon="trash-can"
            onConfirm={clearHistory}
          />
        </SettingRow>
        <SettingRow label="Clear notes">
          <ConfirmButton
            label="Clear notes"
            confirmLabel="Yes, clear them"
            icon="trash-can"
            onConfirm={clearNotes}
          />
        </SettingRow>
        <SettingRow label="Logs" description="Keys and tokens are never written to them.">
          <Button
            size="sm"
            icon="external"
            onClick={() =>
              void controller.run('Could not open the logs folder', (bridge) =>
                bridge.invoke('privacy:openLogs'),
              )
            }
          >
            Open logs folder
          </Button>
        </SettingRow>
      </SettingsGroup>

      <NetworkList />
    </SectionPage>
  );
}
