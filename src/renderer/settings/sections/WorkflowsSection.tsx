import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type {
  WorkflowEdit,
  WorkflowEditableAnswer,
  WorkflowEditAnswer,
} from '@shared/hive/workflowEdit';
import type { WorkflowChangeAnswer, WorkflowItem } from '@shared/hive/workflowPage';
import type { ScheduleRule } from '@shared/hive/workflowSchedule';
import { Button } from '@renderer/components/Button';
import { SettingsGroup, ToggleRow } from '@renderer/components/forms';
import { More } from '@renderer/components/More';
import { useController, useSettingsStore, useView } from '../context';
import { useWorkflowsView } from '../hooks/useWorkflowsView';
import { pluralize } from '../lib/format';
import { patchOf } from '../lib/patch';
import {
  ADAPT_REFUSAL_WORDS,
  changeRefusalWords,
  DRAFT_REFUSAL_WORDS,
  droppedWords,
  EDIT_REFUSAL_WORDS,
  EXPORT_REFUSAL_WORDS,
  IMPORT_KEPT_WORDS,
  IMPORT_REFUSAL_WORDS,
  PHRASE_REFUSAL_WORDS,
  RECORD_REFUSAL_WORDS,
  RECORD_START_WORDS,
  RUN_REFUSAL_WORDS,
  SCHEDULE_REFUSAL_WORDS,
  STORE_STATE_WORDS,
  TRIGGER_REFUSAL_WORDS,
  UNDO_REFUSAL_WORDS,
  undoneWords,
  type valuesOf,
  type WorkflowChange,
} from '../lib/workflows';
import { InlineNotice } from '../ui/InlineNotice';
import { SectionPage } from '../ui/SectionPage';
import { DraftForm } from './workflows/DraftForm';
import { Revealed, type Result } from './workflows/Revealed';
import { RecordingPanel } from './workflows/RecordingPanel';
import { WorkflowHistory } from './workflows/WorkflowHistory';
import { WorkflowRow, type Said } from './workflows/WorkflowRow';

/**
 * One switch of the workflows. It shows what the app has; when the change could not be saved to the disk it is still what the app has (until Beekeeper is started again), and the page says so
 * next to the switch. The words are kept by the window (see `saveFailures`), so that they are there again when the user comes back from another page.
 */
function useWorkflowsSwitch(key: 'enabled' | 'history' | 'offers'): {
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
 * The workflows that are kept, Run, Export and Import, the changes that cannot be taken back (delete one, delete all, repair the list, start it again), and the history of the runs with its own two (delete it,
 * start it again): asked for when the page is shown, and not before. What the page presses asks for a change, with the revision of the list (or the stamp of the history) that it is showing, and the user confirms
 * it in a window of Windows that this page cannot press, as the user names a file in one; every control is disabled while one is asked about, so that a press is never dropped without a word, and what came of
 * a press is told next to the control that was pressed, where it can be seen.
 */
function WorkflowsBody({ enabled, offering }: { enabled: boolean; offering: boolean }) {
  const controller = useController();
  const { view, failed, refresh } = useWorkflowsView();
  const now = useNow(60_000);
  const [busy, setBusy] = useState(false);
  /** Something that was kept has been listed: with the workflows off, the page shows nothing of them until it has, and says that none is kept after it was all deleted. */
  const [sawKept, setSawKept] = useState(false);
  const [said, setSaid] = useState<({ key: string } & Said) | null>(null);
  /** The change of the whole list, or of the history, that is waiting for the user in the window of Windows. */
  const [waitingFor, setWaitingFor] = useState<WorkflowChange | null>(null);
  /** The windows of Windows of an import are open (the one in which the file is named, and the one that confirms it). */
  const [importing, setImporting] = useState(false);
  /** An edit asks a model for new steps (LE-11): the wait is said on that workflow, not beside the draft of a new one. */
  const [adding, setAdding] = useState(false);
  /** What the last import, draft or recording came to: shown by what was pressed (a file that was refused is no workflow's, so it is not told under one). */
  const [imported, setImported] = useState<(Result & { at?: 'draft' | 'record' }) | null>(null);
  const deletes = useRef(new Map<string, HTMLButtonElement>());
  const deleteAll = useRef<HTMLButtonElement | null>(null);
  const importButton = useRef<HTMLButtonElement | null>(null);
  const repairButton = useRef<HTMLButtonElement | null>(null);
  const freshButton = useRef<HTMLButtonElement | null>(null);
  const historyClear = useRef<HTMLButtonElement | null>(null);
  const historyFresh = useRef<HTMLButtonElement | null>(null);
  const historyEmpty = useRef<HTMLDivElement | null>(null);
  const historySection = useRef<HTMLElement | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const empty = useRef<HTMLDivElement>(null);
  const focusAfter = useRef<(() => HTMLElement | null | undefined) | null>(null);
  /** What came of a press whose control is gone, told with the list. */
  const orphan = useRef<HTMLDivElement>(null);

  // What was pressed has been answered and the list is drawn again: the focus goes where the change leaves it (the button that was pressed while it is there, and after that the next workflow, the
  // list, or the notice that there is none). A window of Windows had it while it was open, and a disabled button cannot keep it. When the control is gone and there are words of what came of the press,
  // the focus goes to them, so that they are in sight.
  useEffect(() => {
    if (busy || focusAfter.current === null) return;
    const target = orphan.current ?? focusAfter.current();
    focusAfter.current = null;
    target?.focus();
  }, [busy, view]);

  const run = useCallback(
    async (item: WorkflowItem, values: ReturnType<typeof valuesOf>): Promise<void> => {
      setBusy(true);
      setSaid(null);
      setImported(null);
      try {
        const answer = await controller.bridge.invoke('workflows:run', { id: item.id, values });
        if (!answer.ok) {
          const words = RUN_REFUSAL_WORDS[answer.reason];
          if (words !== null) setSaid({ key: item.id, text: words, tone: 'warning' });
        }
      } catch (error) {
        controller.report('workflows:run', error);
        setSaid({ key: item.id, text: RUN_REFUSAL_WORDS.unavailable ?? '', tone: 'warning' });
      } finally {
        setBusy(false);
      }
    },
    [controller],
  );

  /** Takes a workflow out to a file that the user names in a window of Windows: the page chooses no file, and is told only whether it was written. */
  const exportOne = useCallback(
    async (item: WorkflowItem): Promise<void> => {
      setBusy(true);
      setSaid(null);
      setImported(null);
      // A write that waits for another program to let go of the file is ended by Esc on this page.
      const release = controller.stopWithEscape();
      try {
        const answer = await controller.bridge.invoke('workflows:export', { id: item.id });
        if (answer.ok) {
          setSaid({ key: item.id, text: 'Exported to the file that you chose.', tone: 'success' });
        } else {
          const words = EXPORT_REFUSAL_WORDS[answer.reason];
          if (words !== null) setSaid({ key: item.id, text: words, tone: 'warning' });
        }
      } catch (error) {
        controller.report('workflows:export', error);
        setSaid({
          key: item.id,
          text: EXPORT_REFUSAL_WORDS.unavailable ?? '',
          tone: 'warning',
        });
      } finally {
        release();
        setBusy(false);
      }
    },
    [controller],
  );

  /** Puts back what the last run of a workflow changed, when the user confirms it in a window of Windows: the page names the workflow and nothing else, and is told how many changes were put back. */
  const undoOne = useCallback(
    async (item: WorkflowItem): Promise<void> => {
      setBusy(true);
      setSaid(null);
      setImported(null);
      // Esc ends what is put back, whichever page of the settings is shown while it goes on.
      const release = controller.stopWithEscape();
      try {
        const answer = await controller.bridge.invoke('workflows:undoRun', { id: item.id });
        if (answer.ok) {
          setSaid({
            key: item.id,
            text: undoneWords(answer.undone, answer.left, answer.stopped === true),
            tone: answer.undone > 0 && answer.stopped !== true ? 'success' : 'warning',
          });
        } else {
          const words = UNDO_REFUSAL_WORDS[answer.reason];
          if (words !== null) setSaid({ key: item.id, text: words, tone: 'warning' });
          // What was asked about is not what is there: the list is asked for again, with how many changes can be put back now.
          if (answer.reason === 'changed' || answer.reason === 'not-needed') await refresh();
        }
      } catch (error) {
        controller.report('workflows:undoRun', error);
        setSaid({ key: item.id, text: UNDO_REFUSAL_WORDS.unavailable ?? '', tone: 'warning' });
      } finally {
        release();
        setBusy(false);
      }
    },
    [controller, refresh],
  );

  /** A stop, as Esc in the bar is: what is being put back ends, and a request for a draft. */
  const stopEverything = useCallback((): void => controller.stopEverything(), [controller]);

  /** Gives a workflow its voice command, or takes it away, and says why when it could not. */
  const setPhrase = useCallback(
    async (item: WorkflowItem, phrase: string | null): Promise<boolean> => {
      setSaid(null);
      setImported(null);
      try {
        const answer = await controller.bridge.invoke('workflows:setPhrase', {
          id: item.id,
          phrase,
        });
        if (!answer.ok) {
          setSaid({ key: item.id, text: PHRASE_REFUSAL_WORDS[answer.reason], tone: 'warning' });
          return false;
        }
        setSaid({
          key: item.id,
          text:
            phrase === null ? 'The voice command was taken away.' : 'The voice command was saved.',
          tone: 'success',
        });
        return true;
      } catch (error) {
        controller.report('workflows:setPhrase', error);
        setSaid({ key: item.id, text: PHRASE_REFUSAL_WORDS.unavailable, tone: 'warning' });
        return false;
      }
    },
    [controller],
  );

  /** Gives a workflow the time at which it is offered, or takes it away, and says why when it could not. */
  const setSchedule = useCallback(
    async (item: WorkflowItem, rule: ScheduleRule | null): Promise<boolean> => {
      setSaid(null);
      setImported(null);
      try {
        const answer = await controller.bridge.invoke('workflows:setSchedule', {
          id: item.id,
          rule,
        });
        if (!answer.ok) {
          setSaid({ key: item.id, text: SCHEDULE_REFUSAL_WORDS[answer.reason], tone: 'warning' });
          return false;
        }
        setSaid({
          key: item.id,
          text: rule === null ? 'The time was taken away.' : 'The time was saved.',
          tone: 'success',
        });
        return true;
      } catch (error) {
        controller.report('workflows:setSchedule', error);
        setSaid({ key: item.id, text: SCHEDULE_REFUSAL_WORDS.unavailable, tone: 'warning' });
        return false;
      }
    },
    [controller],
  );

  /** Gives a workflow the program whose window it is offered at (LE-08), or takes its trigger away, and says why when it could not. */
  const setTrigger = useCallback(
    async (item: WorkflowItem, program: string | null): Promise<boolean> => {
      setSaid(null);
      setImported(null);
      try {
        const answer = await controller.bridge.invoke('workflows:setTrigger', {
          id: item.id,
          program,
        });
        if (!answer.ok) {
          const words = TRIGGER_REFUSAL_WORDS[answer.reason];
          if (words !== null) setSaid({ key: item.id, text: words, tone: 'warning' });
          return false;
        }
        setSaid({
          key: item.id,
          text: program === null ? 'The trigger was taken away.' : 'The trigger was saved.',
          tone: 'success',
        });
        return true;
      } catch (error) {
        controller.report('workflows:setTrigger', error);
        setSaid({
          key: item.id,
          text: TRIGGER_REFUSAL_WORDS.unavailable ?? '',
          tone: 'warning',
        });
        return false;
      }
    },
    [controller],
  );

  /** Opens the window in which the user chooses the folder whose new files a workflow is offered at (LE-08): the page names no folder and learns only its name. */
  const chooseTriggerFolder = useCallback(
    async (item: WorkflowItem): Promise<boolean> => {
      setBusy(true);
      setSaid(null);
      setImported(null);
      try {
        const answer = await controller.bridge.invoke('workflows:chooseFolder', { id: item.id });
        if (!answer.ok) {
          const words = TRIGGER_REFUSAL_WORDS[answer.reason];
          if (words !== null) setSaid({ key: item.id, text: words, tone: 'warning' });
          return false;
        }
        setSaid({ key: item.id, text: 'The trigger was saved.', tone: 'success' });
        return true;
      } catch (error) {
        controller.report('workflows:chooseFolder', error);
        setSaid({
          key: item.id,
          text: TRIGGER_REFUSAL_WORDS.unavailable ?? '',
          tone: 'warning',
        });
        return false;
      } finally {
        setBusy(false);
      }
    },
    [controller],
  );

  const listPrograms = useCallback(async (): Promise<readonly string[]> => {
    try {
      return await controller.bridge.invoke('workflows:programs');
    } catch (error) {
      controller.report('workflows:programs', error);
      return [];
    }
  }, [controller]);

  /** Asks to watch what the user does (LE-01, LE-02), which they allow in a window of Windows. */
  const startRecording = useCallback(async (): Promise<void> => {
    setBusy(true);
    setSaid(null);
    setImported(null);
    try {
      const answer = await controller.bridge.invoke('workflows:record');
      if (!answer.ok) {
        const words = RECORD_START_WORDS[answer.reason];
        if (words !== null) setImported({ tone: 'warning', text: words, at: 'record' });
      }
    } catch (error) {
      controller.report('workflows:record', error);
      setImported({ tone: 'warning', text: RECORD_START_WORDS.unavailable ?? '', at: 'record' });
    } finally {
      setBusy(false);
    }
  }, [controller]);

  /** Ends the watching and asks for what was noticed to be kept, which the user confirms in a window of Windows that shows every step. */
  const reviewRecording = useCallback(async (): Promise<void> => {
    setBusy(true);
    setSaid(null);
    setImported(null);
    try {
      const answer = await controller.bridge.invoke('workflows:reviewRecording');
      if (answer.ok) {
        setImported({ tone: 'success', text: IMPORT_KEPT_WORDS[answer.kept], at: 'record' });
      } else {
        const words = RECORD_REFUSAL_WORDS[answer.reason];
        if (words !== null) setImported({ tone: 'warning', text: words, at: 'record' });
      }
    } catch (error) {
      controller.report('workflows:reviewRecording', error);
      setImported({ tone: 'warning', text: RECORD_REFUSAL_WORDS.unavailable ?? '', at: 'record' });
    } finally {
      setBusy(false);
    }
  }, [controller]);

  const discardRecording = useCallback(async (): Promise<void> => {
    setSaid(null);
    setImported(null);
    try {
      await controller.bridge.invoke('workflows:discardRecording');
    } catch (error) {
      controller.report('workflows:discardRecording', error);
    }
  }, [controller]);

  /**
   * Asks a model for a workflow from what the user wrote (LE-05): its steps are shown to them in a window of Windows, which is what keeps it. Resolves to whether one was kept.
   */
  const draftOne = useCallback(
    async (description: string): Promise<boolean> => {
      setBusy(true);
      setSaid(null);
      setImported(null);
      const release = controller.stopWithEscape();
      try {
        const answer = await controller.bridge.invoke('workflows:draft', { description });
        if (answer.ok) {
          setImported({ tone: 'success', text: IMPORT_KEPT_WORDS[answer.kept], at: 'draft' });
          return true;
        }
        const words =
          answer.message === undefined
            ? DRAFT_REFUSAL_WORDS[answer.reason]
            : `${answer.message} Nothing was kept.`;
        if (words !== null) setImported({ tone: 'warning', text: words, at: 'draft' });
      } catch (error) {
        controller.report('workflows:draft', error);
        setImported({ tone: 'warning', text: DRAFT_REFUSAL_WORDS.unavailable ?? '', at: 'draft' });
      } finally {
        release();
        setBusy(false);
      }
      return false;
    },
    [controller],
  );

  /** Hands a workflow to Beekeeper to work out (LE-04, LE-09), which the user confirms in a window of Windows that shows the words of the task. */
  const adaptOne = useCallback(
    async (item: WorkflowItem): Promise<void> => {
      setBusy(true);
      setSaid(null);
      setImported(null);
      try {
        const answer = await controller.bridge.invoke('workflows:adapt', { id: item.id });
        if (answer.ok) {
          setSaid({
            key: item.id,
            text: 'The task started: its card is in the bar.',
            tone: 'success',
          });
        } else {
          const words = ADAPT_REFUSAL_WORDS[answer.reason];
          if (words !== null) setSaid({ key: item.id, text: words, tone: 'warning' });
        }
      } catch (error) {
        controller.report('workflows:adapt', error);
        setSaid({ key: item.id, text: ADAPT_REFUSAL_WORDS.unavailable ?? '', tone: 'warning' });
      } finally {
        setBusy(false);
      }
    },
    [controller],
  );

  /** The steps of a workflow, to be edited (LE-11). */
  const readSteps = useCallback(
    async (id: string): Promise<WorkflowEditableAnswer> => {
      try {
        return await controller.bridge.invoke('workflows:editable', { id });
      } catch (error) {
        controller.report('workflows:editable', error);
        return { ok: false, reason: 'unavailable' };
      }
    },
    [controller],
  );

  /** Asks for an edit of a workflow to be kept, which the user confirms in a window of Windows that shows every step; what came of it is said under the workflow. */
  const editOne = useCallback(
    async (item: WorkflowItem, edit: WorkflowEdit): Promise<WorkflowEditAnswer> => {
      setBusy(true);
      setSaid(null);
      setImported(null);
      // Esc stops it: a model that is asked for new steps, and the writing of the change, which can wait for a program that holds the file.
      const release = controller.stopWithEscape();
      setAdding(edit.add !== undefined);
      try {
        const answer = await controller.bridge.invoke('workflows:edit', edit);
        if (answer.ok) {
          setSaid({
            key: item.id,
            text: answer.kept === 'saved' ? 'The changes were saved.' : 'Nothing was changed.',
            tone: 'success',
          });
        } else {
          const words =
            answer.message === undefined
              ? EDIT_REFUSAL_WORDS[answer.reason]
              : `${answer.message} Nothing was changed.`;
          if (words !== null) setSaid({ key: item.id, text: words, tone: 'warning' });
        }
        return answer;
      } catch (error) {
        controller.report('workflows:edit', error);
        setSaid({ key: item.id, text: EDIT_REFUSAL_WORDS.unavailable ?? '', tone: 'warning' });
        return { ok: false, reason: 'unavailable' };
      } finally {
        release();
        setAdding(false);
        setBusy(false);
      }
    },
    [controller],
  );

  // A request for a draft that the page did not make itself (the settings were opened again while it was under way) is ended with Esc too.
  const drafting = view?.drafting === true;
  useEffect(() => {
    if (!drafting) return;
    return controller.stopWithEscape();
  }, [controller, drafting]);

  /** Brings in a file that the user names in a window of Windows, and keeps it as a workflow when the user confirms every step in another: the page sends and learns nothing of the file. */
  const importOne = useCallback(async (): Promise<void> => {
    focusAfter.current = () => importButton.current;
    setBusy(true);
    setImporting(true);
    setSaid(null);
    setImported(null);
    try {
      const answer = await controller.bridge.invoke('workflows:import');
      if (answer.ok) {
        setImported({ tone: 'success', text: IMPORT_KEPT_WORDS[answer.kept] });
      } else {
        const words = IMPORT_REFUSAL_WORDS[answer.reason];
        if (words !== null) setImported({ tone: 'warning', text: words });
      }
    } catch (error) {
      controller.report('workflows:import', error);
      setImported({ tone: 'warning', text: IMPORT_REFUSAL_WORDS.unavailable ?? '' });
    } finally {
      setImporting(false);
      setBusy(false);
    }
  }, [controller]);

  /**
   * One of the changes that cannot be taken back: asked, answered by the user in the window of Windows, and told in words when it was not made (nothing is said of the user's own Cancel). The list is asked for again after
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
      setImported(null);
      if (key === 'list' || key === 'all' || key === 'history') setWaitingFor(what);
      try {
        const answer = await ask();
        if (answer.ok) {
          await refresh();
        } else {
          const words = changeRefusalWords(what, answer.reason);
          if (words !== null) setSaid({ key, text: words, tone: 'warning' });
          if (answer.reason === 'changed' || answer.reason === 'unknown') await refresh();
          // It was deleted all the same: the list is another.
          if (answer.reason === 'phrase-kept' || answer.reason === 'trigger-kept') await refresh();
        }
      } catch (error) {
        controller.report(`workflows:${what}`, error);
        setSaid({ key, text: changeRefusalWords(what, 'unavailable') ?? '', tone: 'warning' });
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
    // Said above the button that asked, at the foot of the list, and not with what is said of the list at the top of the page (c-ui c9ccbd2 F2).
    await change('clear', 'all', () =>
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
  const blocked = busy || view.confirming || view.private || view.drafting;
  // The history is shown when it is on, when it holds runs, and when its file is not what it should be: a history that is off and empty has nothing to say.
  const { history } = view;
  const historyHolds = history.total > 0 || history.state !== 'ready' || history.dropped > 0;
  const showHistory = (enabled && history.enabled) || historyHolds;
  // With the workflows off nothing is run, kept or brought in, and what was kept before is still the user's to delete: it is listed, and there is nothing to say while nothing was ever kept.
  const kept =
    view.state !== 'ready' || view.workflows.length > 0 || view.dropped > 0 || historyHolds;
  if (kept && !sawKept) setSawKept(true);
  if (!enabled && !kept && !sawKept) return null;
  // What came of a press is told under what was pressed. When that is gone (a change whose outcome is not known can take the row, or the block of the history, away) it is told with the list.
  const told =
    said === null
      ? false
      : said.key === 'history'
        ? !showHistory
        : said.key === 'all'
          ? view.workflows.length === 0
          : said.key === 'list' || !view.workflows.some((one) => one.id === said.key);
  // What a draft or a recording came to is told by it, while it is shown.
  const forms = view.state === 'ready' && enabled;
  const atImport = imported !== null && (imported.at === undefined || !forms) ? imported : null;

  return (
    <div className="flex flex-col gap-3">
      {enabled ? null : (
        <InlineNotice>Workflows are off. You can still delete what was kept.</InlineNotice>
      )}
      {view.offersPaused && offering && enabled ? (
        <InlineNotice tone="warning">
          An emergency stop holds back the offers: turn them off and on again.
        </InlineNotice>
      ) : null}
      {view.private ? (
        <InlineNotice icon="lock">
          A private session is on: nothing is run, kept or deleted.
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
      {forms ? (
        <DraftForm
          drafting={view.drafting && !adding}
          disabled={blocked}
          said={imported?.at === 'draft' ? imported : null}
          onDraft={draftOne}
          onStop={stopEverything}
        />
      ) : null}
      {forms ? (
        <RecordingPanel
          recording={view.recording}
          disabled={blocked}
          onRecord={() => void startRecording()}
          onReview={() => void reviewRecording()}
          onDiscard={() => void discardRecording()}
        />
      ) : null}
      {forms && imported?.at === 'record' ? <Revealed said={imported} /> : null}
      {forms ? (
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1 text-[12px] leading-[18px] text-fg-muted">
            You check every step of an imported file.
            <More about="importing">
              A workflow can be taken to another PC as a file. A file that you bring in is not
              trusted: you see every step, and every text and number that a step is given, in a
              window of Windows before it is kept.
            </More>
          </div>
          <Button
            ref={importButton}
            size="sm"
            icon="plus"
            disabled={blocked}
            onClick={() => void importOne()}
          >
            Import a workflow…
          </Button>
        </div>
      ) : null}
      {importing ? (
        <p role="status" className="text-[12px] leading-[18px] text-fg-muted">
          Waiting for you in the windows of Windows.
        </p>
      ) : atImport === null ? null : (
        <InlineNotice tone={atImport.tone} live>
          {atImport.text}
        </InlineNotice>
      )}
      {waitingFor === null ? null : (
        <p role="status" className="text-[12px] leading-[18px] text-fg-muted">
          Waiting for you in the window of Windows that asks about it.
        </p>
      )}
      {said !== null && told ? (
        // What is said of the list itself has its button: only what has lost its control takes the focus.
        <div ref={said.key === 'list' ? undefined : orphan} tabIndex={-1} className="outline-none">
          <InlineNotice tone={said.tone} live>
            {said.text}
          </InlineNotice>
        </div>
      ) : null}
      {view.state === 'ready' && view.workflows.length === 0 ? (
        <div ref={empty} tabIndex={-1} className="outline-none">
          <InlineNotice>
            {enabled ? (
              <>
                No workflow is kept yet. Keep one from a task’s card.
                <More about="keeping a workflow">
                  When a task goes well, a button on its card keeps it as one: you see every step in
                  a window of Windows first, and a workflow never runs without you.
                </More>
              </>
            ) : (
              'No workflow is kept.'
            )}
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
                busy={busy || view.confirming || view.drafting}
                private={view.private}
                runnable={enabled}
                said={said?.key === item.id ? said : null}
                onRun={run}
                onExport={exportOne}
                onUndo={undoOne}
                onStop={stopEverything}
                puttingBack={view.puttingBack}
                onDelete={deleteOne}
                onPhrase={setPhrase}
                onSchedule={setSchedule}
                onTrigger={setTrigger}
                onTriggerFolder={chooseTriggerFolder}
                onPrograms={listPrograms}
                onEditable={readSteps}
                onAdapt={adaptOne}
                onEdit={editOne}
                drafting={view.drafting}
                offering={offering}
                deleteRef={(node) => {
                  if (node === null) deletes.current.delete(item.id);
                  else deletes.current.set(item.id, node);
                }}
              />
            ))}
          </ul>
          {said?.key === 'all' ? (
            <InlineNotice tone={said.tone} live>
              {said.text}
            </InlineNotice>
          ) : null}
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
  const offers = useWorkflowsSwitch('offers');

  return (
    <SectionPage section="workflows">
      <SettingsGroup>
        <ToggleRow
          label="Keep tasks as workflows, and run them"
          description="A workflow runs only when you confirm it."
          more="Off until you turn it on. When it is on, a button on the card of a task that went well keeps its steps as a workflow, and a workflow runs only after you confirm every step in a window of Windows."
          checked={workflows.enabled}
          onChange={keep.change}
          below={keep.notice}
        />
        <ToggleRow
          label="Keep a history of the runs"
          description="What ran and when, not what it said."
          more="Which workflow ran, when, how long it took and how each step went, and nothing of what a step said. Turn it off and nothing more is kept."
          checked={workflows.history}
          disabled={!workflows.enabled}
          onChange={history.change}
          below={history.notice}
        />
        <ToggleRow
          label="Offer workflows when they are due"
          description="Says when one is due. Nothing runs by itself."
          more="At its time, or when its trigger happens, a notification says that a workflow is due, and a click on it opens the window of its steps, which is what runs it. Nothing runs by itself."
          checked={workflows.offers}
          disabled={!workflows.enabled}
          onChange={offers.change}
          below={offers.notice}
        />
      </SettingsGroup>
      <WorkflowsBody enabled={workflows.enabled} offering={workflows.offers} />
    </SectionPage>
  );
}
