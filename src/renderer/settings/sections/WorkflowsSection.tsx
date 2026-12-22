import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { WorkflowChangeAnswer, WorkflowItem } from '@shared/hive/workflowPage';
import { Button } from '@renderer/components/Button';
import { SettingsGroup, ToggleRow } from '@renderer/components/forms';
import { useController, useSettingsStore, useView } from '../context';
import { useWorkflowsView } from '../hooks/useWorkflowsView';
import { pluralize } from '../lib/format';
import { patchOf } from '../lib/patch';
import {
  changeRefusalWords,
  droppedWords,
  RUN_REFUSAL_WORDS,
  STORE_STATE_WORDS,
  type valuesOf,
  type WorkflowChange,
} from '../lib/workflows';
import { InlineNotice } from '../ui/InlineNotice';
import { SectionPage } from '../ui/SectionPage';
import { WorkflowHistory } from './workflows/WorkflowHistory';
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

/**
 * The workflows that are kept, Run, the changes that cannot be taken back (delete one, delete all, repair the list, start it again), and the history of the runs with its own two (delete it, start it
 * again): asked for when the page is shown, and not before. What the page presses asks for a change, with the revision of the list (or the stamp of the history) that it is showing, and the user confirms
 * it in a window of Windows that this page cannot press; every control is disabled while one is asked about, so that a press is never dropped without a word, and what came of a press is told next to
 * the control that was pressed, where it can be seen.
 */
function WorkflowsBody() {
  const controller = useController();
  const { view, failed, refresh } = useWorkflowsView();
  const now = useNow(60_000);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ key: string; text: string } | null>(null);
  /** The change of the whole list, or of the history, that is waiting for the user in the window of Windows. */
  const [waitingFor, setWaitingFor] = useState<WorkflowChange | null>(null);
  const deletes = useRef(new Map<string, HTMLButtonElement>());
  const deleteAll = useRef<HTMLButtonElement | null>(null);
  const repairButton = useRef<HTMLButtonElement | null>(null);
  const freshButton = useRef<HTMLButtonElement | null>(null);
  const historyClear = useRef<HTMLButtonElement | null>(null);
  const historyFresh = useRef<HTMLButtonElement | null>(null);
  const historyEmpty = useRef<HTMLDivElement | null>(null);
  const historySection = useRef<HTMLElement | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const empty = useRef<HTMLDivElement>(null);
  const focusAfter = useRef<(() => HTMLElement | null | undefined) | null>(null);

  // What was pressed has been answered and the list is drawn again: the focus goes where the change leaves it (the button that was pressed while it is there, and after that the next workflow, the
  // list, or the notice that there is none). A window of Windows had it while it was open, and a disabled button cannot keep it.
  useEffect(() => {
    if (busy || focusAfter.current === null) return;
    const target = focusAfter.current();
    focusAfter.current = null;
    target?.focus();
  }, [busy, view]);

  const run = useCallback(
    async (item: WorkflowItem, values: ReturnType<typeof valuesOf>): Promise<void> => {
      setBusy(true);
      setSaid(null);
      try {
        const answer = await controller.bridge.invoke('workflows:run', { id: item.id, values });
        if (!answer.ok) {
          const words = RUN_REFUSAL_WORDS[answer.reason];
          if (words !== null) setSaid({ key: item.id, text: words });
        }
      } catch (error) {
        controller.report('workflows:run', error);
        setSaid({ key: item.id, text: RUN_REFUSAL_WORDS.unavailable ?? '' });
      } finally {
        setBusy(false);
      }
    },
    [controller],
  );

  /**
   * One of the four changes: asked, answered by the user in the window of Windows, and told in words when it was not made (nothing is said of the user's own Cancel). The list is asked for again after
   * a change that was made, and after one whose outcome is not what the page showed (`changed`) or not known (`unknown`), so that what is drawn is what is there.
   */
  const change = useCallback(
    async (
      what: WorkflowChange,
      key: string,
      ask: () => Promise<WorkflowChangeAnswer>,
    ): Promise<void> => {
      setBusy(true);
      setSaid(null);
      if (key === 'list' || key === 'history') setWaitingFor(what);
      try {
        const answer = await ask();
        if (answer.ok) {
          await refresh();
        } else {
          const words = changeRefusalWords(what, answer.reason);
          if (words !== null) setSaid({ key, text: words });
          if (answer.reason === 'changed' || answer.reason === 'unknown') await refresh();
        }
      } catch (error) {
        controller.report(`workflows:${what}`, error);
        setSaid({ key, text: changeRefusalWords(what, 'unavailable') ?? '' });
      } finally {
        setWaitingFor(null);
        setBusy(false);
      }
    },
    [controller, refresh],
  );

  const deleteOne = useCallback(
    async (item: WorkflowItem): Promise<void> => {
      if (view === null) return;
      const at = view.workflows.findIndex((one) => one.id === item.id);
      const neighbour = view.workflows[at + 1] ?? view.workflows[at - 1];
      focusAfter.current = () =>
        deletes.current.get(item.id) ??
        (neighbour === undefined ? undefined : deletes.current.get(neighbour.id)) ??
        empty.current;
      await change('delete', item.id, () =>
        controller.bridge.invoke('workflows:delete', { id: item.id, revision: view.revision }),
      );
    },
    [change, controller, view],
  );

  const deleteEvery = async (): Promise<void> => {
    if (view === null) return;
    focusAfter.current = () => deleteAll.current ?? empty.current;
    await change('clear', 'list', () =>
      controller.bridge.invoke('workflows:clear', { revision: view.revision }),
    );
  };

  const repair = async (): Promise<void> => {
    if (view === null) return;
    focusAfter.current = () => repairButton.current ?? list.current ?? empty.current;
    await change('repair', 'list', () =>
      controller.bridge.invoke('workflows:repair', { revision: view.revision }),
    );
  };

  const startAgain = async (): Promise<void> => {
    if (view === null) return;
    focusAfter.current = () => freshButton.current ?? list.current ?? empty.current;
    await change('startFresh', 'list', () =>
      controller.bridge.invoke('workflows:startFresh', { revision: view.revision }),
    );
  };

  // What is left of the history when a change is made: the button that was pressed while it is there, then the notice that there is no run, or the block itself, and, when the history is off and has nothing
  // to say any more (the whole block is gone), the list of the workflows or the notice that there is none: the focus must not be lost with the button.
  const afterHistoryChange = (pressed: HTMLElement | null): HTMLElement | null =>
    pressed ??
    historyEmpty.current ??
    historySection.current ??
    list.current ??
    empty.current ??
    freshButton.current;

  const clearHistory = async (): Promise<void> => {
    if (view === null) return;
    focusAfter.current = () => afterHistoryChange(historyClear.current);
    await change('clearHistory', 'history', () =>
      controller.bridge.invoke('workflows:clearHistory', { stamp: view.history.stamp }),
    );
  };

  const startHistoryAgain = async (): Promise<void> => {
    if (view === null) return;
    focusAfter.current = () => afterHistoryChange(historyFresh.current);
    await change('startFreshHistory', 'history', () =>
      controller.bridge.invoke('workflows:startFreshHistory', { stamp: view.history.stamp }),
    );
  };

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

  // Nothing is asked while another thing is, and nothing is changed in a private session: the controls are off then, and the page says why where it can.
  const blocked = busy || view.confirming || view.private;
  // The history is shown when it is on, when it holds runs, and when its file is not what it should be: a history that is off and empty has nothing to say.
  const { history } = view;
  const showHistory =
    history.enabled || history.total > 0 || history.state !== 'ready' || history.dropped > 0;

  return (
    <div className="flex flex-col gap-3">
      {view.private ? (
        <InlineNotice icon="lock">
          A private session is on. Nothing is run, kept or deleted in it, and the list below is what
          was kept before.
        </InlineNotice>
      ) : null}
      {view.state === 'damaged' ? (
        <InlineNotice
          tone="warning"
          action={
            <Button
              ref={freshButton}
              size="sm"
              disabled={blocked}
              onClick={() => void startAgain()}
            >
              Start again…
            </Button>
          }
        >
          {STORE_STATE_WORDS.damaged}
        </InlineNotice>
      ) : view.state === 'ready' ? null : (
        <InlineNotice tone="warning">{STORE_STATE_WORDS[view.state]}</InlineNotice>
      )}
      {view.state === 'ready' && view.dropped > 0 ? (
        <InlineNotice
          tone="warning"
          action={
            <Button ref={repairButton} size="sm" disabled={blocked} onClick={() => void repair()}>
              Repair…
            </Button>
          }
        >
          {droppedWords(view.dropped)}
        </InlineNotice>
      ) : null}
      {waitingFor === null ? null : (
        <p role="status" className="text-[12px] leading-[18px] text-fg-muted">
          Waiting for you in the window of Windows that asks about it.
        </p>
      )}
      {said?.key === 'list' ? (
        <InlineNotice tone="warning" live>
          {said.text}
        </InlineNotice>
      ) : null}
      {view.state === 'ready' && view.workflows.length === 0 ? (
        <div ref={empty} tabIndex={-1} className="outline-none">
          <InlineNotice>
            No workflow is kept yet. When a task goes well, a button on its card keeps it as one:
            you see every step in a window of Windows first, and a workflow never runs without you.
          </InlineNotice>
        </div>
      ) : null}
      {view.workflows.length > 0 ? (
        <>
          <ul
            ref={list}
            tabIndex={-1}
            aria-label="Your workflows"
            className="bk-glass-card divide-y divide-line overflow-hidden rounded-card outline-none"
          >
            {view.workflows.map((item) => (
              <WorkflowRow
                key={item.id}
                item={item}
                now={now}
                busy={blocked}
                said={said?.key === item.id ? said.text : null}
                onRun={run}
                onDelete={deleteOne}
                deleteRef={(node) => {
                  if (node === null) deletes.current.delete(item.id);
                  else deletes.current.set(item.id, node);
                }}
              />
            ))}
          </ul>
          <div className="flex items-center justify-between gap-3">
            <p className="text-[12px] leading-[18px] text-fg-muted">
              {pluralize(view.workflows.length, 'workflow')} kept.
            </p>
            <Button
              ref={deleteAll}
              size="sm"
              icon="trash"
              disabled={blocked}
              onClick={() => void deleteEvery()}
            >
              Delete all…
            </Button>
          </div>
        </>
      ) : null}
      {showHistory ? (
        <WorkflowHistory
          history={view.history}
          now={now}
          blocked={blocked}
          said={said?.key === 'history' ? said.text : null}
          onClear={clearHistory}
          onStartAgain={startHistoryAgain}
          clearRef={historyClear}
          freshRef={historyFresh}
          emptyRef={historyEmpty}
          sectionRef={historySection}
        />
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
