import { useId, type Ref } from 'react';
import type { HistoryPage } from '@shared/hive/workflowPage';
import { Button } from '@renderer/components/Button';
import { pluralize } from '../../lib/format';
import { howLongAgo, isoOf } from '../../lib/memory';
import {
  durationWords,
  ENDING_WORDS,
  HISTORY_STATE_WORDS,
  historyDroppedWords,
  stepsWords,
  troubleWords,
} from '../../lib/workflows';
import { InlineNotice } from '../../ui/InlineNotice';
import { Revealed } from './Revealed';

export interface WorkflowHistoryProps {
  history: HistoryPage;
  /** The time that the age of a run is counted to. */
  now: number;
  /** Another change is being asked about, or a private session is on: the buttons are off. */
  blocked: boolean;
  /** What the last change of the history came to, in words, or nothing. */
  said: string | null;
  /** Asks for the history to be deleted; resolves when the user has decided in the window of Windows. */
  onClear: () => Promise<void>;
  /** Asks for the file of a damaged history to be put aside; resolves when the user has decided in the window of Windows. */
  onStartAgain: () => Promise<void>;
  /** Where the focus goes when a change leaves nothing of the control that was pressed: the buttons, the notice that there is no run, and the block itself. */
  clearRef: Ref<HTMLButtonElement>;
  freshRef: Ref<HTMLButtonElement>;
  emptyRef: Ref<HTMLDivElement>;
  sectionRef: Ref<HTMLElement>;
}

/** What a run is called when its workflow is not in the list: it was deleted, or the list cannot be read. */
const UNLISTED = 'A workflow that is not in the list';

/**
 * The history of the runs of the workflows (LE-14), and what it says of them (LE-16): the newest runs, each with the name that its workflow has now, how it ended, how many of its steps went well, how
 * long it took and when; and, for each workflow, the step that did not work most often. A record holds no text of its own, so nothing that a step said or read is here. Deleting the history and
 * starting a damaged file again are asked for here and confirmed in a window of Windows, which this page cannot press; the workflows are not touched by either.
 */
export function WorkflowHistory({
  history,
  now,
  blocked,
  said,
  onClear,
  onStartAgain,
  clearRef,
  freshRef,
  emptyRef,
  sectionRef,
}: WorkflowHistoryProps) {
  const titleId = useId();
  const listed = history.state === 'ready' && history.runs.length > 0;
  // A record that could not be read is in the file as well, and the user can delete it, though no run is listed.
  const clearable = history.state === 'ready' && (history.runs.length > 0 || history.dropped > 0);
  const kept = `${pluralize(history.total, 'run')} kept${
    history.total > history.runs.length ? `, and the newest ${history.runs.length} are listed` : ''
  }.`;
  const result = said === null ? null : <Revealed said={{ tone: 'warning', text: said }} />;

  return (
    <section
      ref={sectionRef}
      tabIndex={-1}
      aria-labelledby={titleId}
      className="flex flex-col gap-3 outline-none"
    >
      <h2
        id={titleId}
        className="px-1 text-[12px] font-semibold tracking-wide text-fg-muted uppercase"
      >
        History of the runs
      </h2>
      {history.state === 'damaged' ? (
        <InlineNotice
          tone="warning"
          action={
            <Button ref={freshRef} size="sm" disabled={blocked} onClick={() => void onStartAgain()}>
              Start the history again…
            </Button>
          }
        >
          {HISTORY_STATE_WORDS.damaged}
        </InlineNotice>
      ) : history.state === 'ready' ? null : (
        <InlineNotice tone="warning">{HISTORY_STATE_WORDS[history.state]}</InlineNotice>
      )}
      {history.state === 'ready' && history.dropped > 0 ? (
        <InlineNotice tone="warning">{historyDroppedWords(history.dropped)}</InlineNotice>
      ) : null}
      {clearable ? null : result}
      {history.state === 'ready' && history.runs.length === 0 ? (
        <div ref={emptyRef} tabIndex={-1} className="outline-none">
          <InlineNotice>
            {history.enabled
              ? 'No run is kept yet. When a workflow has run, it is listed here: which one, how it ended, how long it took and how many of its steps went well.'
              : 'The history is off, so no run is kept. Turn it on above to keep the runs that follow.'}
          </InlineNotice>
        </div>
      ) : null}
      {history.trouble.length > 0 ? (
        <ul
          aria-label="Steps that did not work"
          className="bk-glass-card divide-y divide-line overflow-hidden rounded-card"
        >
          {history.trouble.map((one) => (
            <li key={one.id} className="px-4 py-3">
              <p
                dir="auto"
                className="text-[14px] leading-5 font-medium [overflow-wrap:anywhere] text-fg"
              >
                {one.name}
              </p>
              <p className="mt-0.5 text-[12px] leading-[18px] text-fg-muted">{troubleWords(one)}</p>
            </li>
          ))}
        </ul>
      ) : null}
      {listed ? (
        <ul
          aria-label="Runs of your workflows"
          className="bk-glass-card divide-y divide-line overflow-hidden rounded-card"
        >
          {history.runs.map((run) => (
            <li key={run.id} className="px-4 py-3">
              <p
                dir="auto"
                className={`text-[14px] leading-5 font-medium [overflow-wrap:anywhere] ${
                  run.name === null ? 'text-fg-muted' : 'text-fg'
                }`}
              >
                {run.name ?? UNLISTED}
              </p>
              <p className="mt-0.5 text-[12px] leading-[18px] text-fg-muted">
                {ENDING_WORDS[run.ending]} · {stepsWords(run.stepsDone, run.stepCount)} ·{' '}
                {durationWords(run.durationMs)} ·{' '}
                <time dateTime={isoOf(run.startedAt)}>{howLongAgo(run.startedAt, now)}</time>
              </p>
            </li>
          ))}
        </ul>
      ) : null}
      {/* By the button that asked, which the focus goes back to: a list of many runs is above it. */}
      {clearable ? result : null}
      {clearable ? (
        <div className="flex items-center justify-between gap-3">
          <p className="text-[12px] leading-[18px] text-fg-muted">{listed ? kept : null}</p>
          <Button
            ref={clearRef}
            size="sm"
            icon="trash"
            disabled={blocked}
            onClick={() => void onClear()}
          >
            Delete history…
          </Button>
        </div>
      ) : null}
    </section>
  );
}
