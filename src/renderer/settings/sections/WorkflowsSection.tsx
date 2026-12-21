import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { WorkflowItem } from '@shared/hive/workflowPage';
import { Button } from '@renderer/components/Button';
import { SettingsGroup, ToggleRow } from '@renderer/components/forms';
import { useController, useSettingsStore, useView } from '../context';
import { useWorkflowsView } from '../hooks/useWorkflowsView';
import { patchOf } from '../lib/patch';
import { RUN_REFUSAL_WORDS, STORE_STATE_WORDS, type valuesOf } from '../lib/workflows';
import { InlineNotice } from '../ui/InlineNotice';
import { SectionPage } from '../ui/SectionPage';
import { WorkflowRow } from './workflows/WorkflowRow';

/**
 * One switch of the workflows. It shows what the app has; when the change could not be saved to the disk it is still what the app has (until Beekeeper is started again), and the page says so
 * next to the switch. The words are kept by the window (see `saveFailures`), so that they are there again when the user comes back from another page.
 */
function useWorkflowsSwitch(key: 'enabled' | 'history'): {
  change: (on: boolean) => void;
  notice: ReactNode;
} {
  const controller = useController();
  const problem = useSettingsStore((state) => state.saveFailures[`workflows.${key}`]);
  return {
    change: (on) => {
      void controller.save(patchOf('workflows', key, on));
    },
    notice:
      problem === undefined ? undefined : <InlineNotice tone="danger">{problem}</InlineNotice>,
  };
}

/** The time, brought up to date every minute so that "2 hours ago" does not stay what it was when the page opened. */
function useNow(everyMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), everyMs);
    return () => window.clearInterval(timer);
  }, [everyMs]);
  return now;
}

/** The workflows that are kept, and Run: asked for when the page is shown, and not before. */
function WorkflowsBody() {
  const controller = useController();
  const { view, failed, refresh } = useWorkflowsView();
  const now = useNow(60_000);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ id: string; text: string } | null>(null);

  const run = useCallback(
    async (item: WorkflowItem, values: ReturnType<typeof valuesOf>): Promise<void> => {
      setBusy(true);
      setSaid(null);
      try {
        const answer = await controller.bridge.invoke('workflows:run', { id: item.id, values });
        if (!answer.ok) {
          const words = RUN_REFUSAL_WORDS[answer.reason];
          if (words !== null) setSaid({ id: item.id, text: words });
        }
      } catch (error) {
        controller.report('workflows:run', error);
        setSaid({ id: item.id, text: RUN_REFUSAL_WORDS.unavailable ?? '' });
      } finally {
        setBusy(false);
      }
    },
    [controller],
  );

  if (view === null) {
    return failed ? (
      <InlineNotice
        tone="danger"
        action={
          <Button size="sm" onClick={() => void refresh()}>
            Try again
          </Button>
        }
      >
        Your workflows could not be asked for.
      </InlineNotice>
    ) : null;
  }

  return (
    <div className="flex flex-col gap-3">
      {view.private ? (
        <InlineNotice icon="lock">
          A private session is on. Nothing is run or kept in it, and the list below is what was kept
          before.
        </InlineNotice>
      ) : null}
      {view.state === 'ready' ? null : (
        <InlineNotice tone="warning">{STORE_STATE_WORDS[view.state]}</InlineNotice>
      )}
      {view.state === 'ready' && view.workflows.length === 0 ? (
        <InlineNotice>
          No workflow is kept yet. When a task goes well, a button on its card keeps it as one: you
          see every step in a window of Windows first, and a workflow never runs without you.
        </InlineNotice>
      ) : null}
      {view.workflows.length > 0 ? (
        <ul
          aria-label="Your workflows"
          className="bk-glass-card divide-y divide-line overflow-hidden rounded-card"
        >
          {view.workflows.map((item) => (
            <WorkflowRow
              key={item.id}
              item={item}
              now={now}
              busy={busy || view.confirming || view.private}
              said={said?.id === item.id ? said.text : null}
              onRun={run}
            />
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** Steps that you kept from a task, and that run only when you confirm them: the switches (off until the user turns them on) and the list. */
export function WorkflowsSection() {
  const { workflows } = useView();
  const keep = useWorkflowsSwitch('enabled');
  const history = useWorkflowsSwitch('history');

  return (
    <SectionPage section="workflows">
      <SettingsGroup>
        <ToggleRow
          label="Keep tasks as workflows, and run them"
          description="Off until you turn it on. When it is on, a button on the card of a task that went well keeps its steps as a workflow, and a workflow runs only after you confirm every step in a window of Windows."
          checked={workflows.enabled}
          onChange={keep.change}
          below={keep.notice}
        />
        <ToggleRow
          label="Keep a history of the runs"
          description="Which workflow ran, when, how long it took and how each step went, and nothing of what a step said. Turn it off and nothing more is kept."
          checked={workflows.history}
          disabled={!workflows.enabled}
          onChange={history.change}
          below={history.notice}
        />
      </SettingsGroup>
      {workflows.enabled ? <WorkflowsBody /> : null}
    </SectionPage>
  );
}
