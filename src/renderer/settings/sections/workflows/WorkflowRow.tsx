import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type {
  WorkflowEdit,
  WorkflowEditableAnswer,
  WorkflowEditAnswer,
} from '@shared/hive/workflowEdit';
import type { WorkflowItem } from '@shared/hive/workflowPage';
import type { ScheduleRule } from '@shared/hive/workflowSchedule';
import { Button } from '@renderer/components/Button';
import { SelectField } from '@renderer/components/forms';
import { isoOf, howLongAgo } from '../../lib/memory';
import { pluralize } from '../../lib/format';
import {
  failingWords,
  initialField,
  SOURCE_WORDS,
  type FieldState,
  valuesOf,
} from '../../lib/workflows';
import { InlineNotice, type NoticeTone } from '../../ui/InlineNotice';
import { PhraseEditor } from './PhraseEditor';
import { ScheduleEditor } from './ScheduleEditor';
import { TriggerEditor } from './TriggerEditor';
import { WorkflowEditor } from './WorkflowEditor';

/** What a press of a button of this row came to, in words, and how much it matters. */
export interface Said {
  text: string;
  tone: Extract<NoticeTone, 'success' | 'warning'>;
}

export interface WorkflowRowProps {
  item: WorkflowItem;
  /** The time that the age is counted to. */
  now: number;
  /** Something is being asked about (a window of Windows is open, or a request is under way): nothing else can be asked. */
  busy: boolean;
  /** A private session is on: nothing is run or deleted in it (a file may still be written, which keeps nothing). */
  private: boolean;
  /** The workflows are on: with them off nothing is run or taken out to a file, and what was kept can still be put back and deleted. */
  runnable: boolean;
  /** What the last press of Run, Export, Undo or Delete on this workflow came to, in words, or nothing. */
  said: Said | null;
  /** Asks for a run with these values; resolves when the user has decided in the window of Windows. */
  onRun: (item: WorkflowItem, values: ReturnType<typeof valuesOf>) => Promise<void>;
  /** Takes the workflow out to a file that the user names in a window of Windows; resolves when that window is closed. */
  onExport: (item: WorkflowItem) => Promise<void>;
  /** Asks for what the last run of this workflow changed to be put back; resolves when the user has decided in the window of Windows. */
  onUndo: (item: WorkflowItem) => Promise<void>;
  /** A stop, which ends what is being put back. */
  onStop: () => void;
  /** What the last run changed is being put back now: the question is answered. */
  puttingBack: boolean;
  /** Asks for this workflow to be deleted; resolves when the user has decided in the window of Windows. */
  onDelete: (item: WorkflowItem) => Promise<void>;
  /** Gives the workflow a phrase (a voice command), or takes it away; resolves to whether it was done. */
  onPhrase: (item: WorkflowItem, phrase: string | null) => Promise<boolean>;
  /** Gives the workflow the time at which it is offered (LE-07), or takes it away; resolves to whether it was done. */
  onSchedule: (item: WorkflowItem, rule: ScheduleRule | null) => Promise<boolean>;
  /** Gives the workflow the program whose window it is offered at (LE-08), or takes its trigger away; resolves to whether it was done. */
  onTrigger: (item: WorkflowItem, program: string | null) => Promise<boolean>;
  /** Opens the window in which the user chooses the folder whose new files it is offered at; resolves to whether it was done. */
  onTriggerFolder: (item: WorkflowItem) => Promise<boolean>;
  /** The programs that have a window now. */
  onPrograms: () => Promise<readonly string[]>;
  /** Hands the workflow to Beekeeper to work out (LE-04, LE-09). */
  onAdapt: (item: WorkflowItem) => Promise<void>;
  /** The steps of the workflow, to be edited (LE-11). */
  onEditable: (id: string) => Promise<WorkflowEditableAnswer>;
  /** Asks for an edit to be kept, which the user confirms in a window of Windows. */
  onEdit: (item: WorkflowItem, edit: WorkflowEdit) => Promise<WorkflowEditAnswer>;
  /** A model is being asked for steps, which a stop ends. */
  drafting: boolean;
  /** The switch of the offers is on. */
  offering: boolean;
  /** Gives the page the button that deletes this workflow, and takes it back when the row goes: the focus is put there. */
  deleteRef: (node: HTMLButtonElement | null) => void;
}

const FIELD =
  'h-9 w-full rounded-control border border-line bg-sunken px-3 text-[14px] text-fg disabled:opacity-50';

/**
 * One workflow: its name and what it is for (the user's own words, shown as text, all of it, wrapping anywhere), how many steps it has and where it came from, Run, Export and Delete. A workflow
 * that has parameters asks for their values first, in fields that the parameters describe. Pressing Run or Delete opens a window of Windows that shows what is asked and asks the user to confirm, and pressing
 * Export opens the window in which the user names the file; this page confirms nothing and chooses no file, and says only that the window is waiting.
 */
export function WorkflowRow({
  item,
  now,
  busy,
  private: inPrivate,
  runnable,
  said,
  onRun,
  onExport,
  onUndo,
  onStop,
  puttingBack,
  onDelete,
  onPhrase,
  onSchedule,
  onTrigger,
  onTriggerFolder,
  onPrograms,
  onEditable,
  onAdapt,
  onEdit,
  drafting,
  offering,
  deleteRef,
}: WorkflowRowProps) {
  const [asking, setAsking] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  /** The workflow is being edited (LE-11). */
  const [editing, setEditing] = useState(false);
  const [back, setBack] = useState<'run' | 'export' | 'undo' | 'edit' | null>(null);
  const [fields, setFields] = useState<Record<string, FieldState>>(() =>
    Object.fromEntries(item.params.map((param) => [param.name, initialField(param)])),
  );
  const runButton = useRef<HTMLButtonElement>(null);
  const exportButton = useRef<HTMLButtonElement>(null);
  const undoButton = useRef<HTMLButtonElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const deleteButton = useRef<HTMLButtonElement | null>(null);
  const formId = useId();

  // What came of a press can be under the window: it is brought into view when it is drawn, and when it says another thing, and the focus stays where it is. (jsdom has no `scrollIntoView`.)
  const intoView = useCallback(
    (notice: HTMLDivElement | null): void => {
      if (said === null || notice === null || typeof notice.scrollIntoView !== 'function') return;
      notice.scrollIntoView({ block: 'nearest' });
    },
    [said],
  );

  // The window of Windows had the focus while it was open: it goes back to the button that asked, once the page has drawn that button enabled again (a disabled button cannot take it). The button that
  // puts back what a run changed is gone when all of it was put back, and the focus goes to Run then, or to Delete while the workflows are off. It does not scroll away from the words of what came of
  // the press, which were brought into view.
  useEffect(() => {
    if (back === null) return;
    const button =
      back === 'run'
        ? runButton.current
        : back === 'export'
          ? exportButton.current
          : back === 'edit'
            ? editButton.current
            : (undoButton.current ?? runButton.current ?? deleteButton.current);
    if (button !== null && !button.disabled) button.focus({ preventScroll: said !== null });
    setBack(null);
  }, [back, said]);

  const run = async (): Promise<void> => {
    setWaiting(true);
    try {
      await onRun(item, valuesOf(item.params, fields));
    } finally {
      setWaiting(false);
      setBack('run');
    }
  };

  const exportIt = async (): Promise<void> => {
    setExporting(true);
    try {
      await onExport(item);
    } finally {
      setExporting(false);
      setBack('export');
    }
  };

  const undoIt = async (): Promise<void> => {
    setUndoing(true);
    try {
      await onUndo(item);
    } finally {
      setUndoing(false);
      setBack('undo');
    }
  };

  const remove = async (): Promise<void> => {
    setDeleting(true);
    try {
      await onDelete(item);
    } finally {
      setDeleting(false);
    }
  };

  const press = (): void => {
    if (item.params.length > 0 && !asking) {
      setAsking(true);
      return;
    }
    void run();
  };

  return (
    <li className="flex flex-col gap-2 px-4 py-3">
      {/* The actions go beneath the summary where the two do not fit beside each other, so that the words keep a readable width. */}
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1 basis-64">
          <p
            dir="auto"
            className="text-[14px] leading-5 font-medium [overflow-wrap:anywhere] text-fg"
          >
            {item.name}
          </p>
          {item.description === '' ? null : (
            <p
              dir="auto"
              className="mt-0.5 text-[13px] leading-5 whitespace-pre-wrap text-fg-muted [overflow-wrap:anywhere]"
            >
              {item.description}
            </p>
          )}
          <p className="mt-0.5 text-[12px] leading-[18px] text-fg-muted">
            {pluralize(item.stepCount, 'step')} · {SOURCE_WORDS[item.source]} ·{' '}
            <time dateTime={isoOf(item.createdAt)}>{howLongAgo(item.createdAt, now)}</time>
            {item.undoable > 0
              ? ` · ${pluralize(item.undoable, 'change')} of its last run can be put back`
              : ''}
          </p>
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          {item.undoable > 0 ? (
            <Button
              ref={undoButton}
              size="sm"
              icon="undo"
              aria-label={`Undo: ${item.name}`}
              aria-describedby={undoing ? formId : undefined}
              disabled={busy || inPrivate || waiting || exporting || undoing || deleting}
              onClick={() => void undoIt()}
            >
              Undo…
            </Button>
          ) : null}
          {runnable ? (
            <>
              <Button
                ref={exportButton}
                size="sm"
                icon="download"
                aria-label={`Export: ${item.name}`}
                aria-describedby={exporting ? formId : undefined}
                disabled={busy || waiting || exporting || undoing || deleting}
                onClick={() => void exportIt()}
              >
                Export…
              </Button>
              <Button
                ref={runButton}
                size="sm"
                variant="primary"
                icon="play"
                aria-label={`Run: ${item.name}`}
                aria-describedby={waiting ? formId : undefined}
                disabled={busy || inPrivate || waiting || exporting || undoing || deleting}
                onClick={press}
              >
                {item.params.length > 0 && !asking ? 'Run…' : 'Run'}
              </Button>
            </>
          ) : null}
          <Button
            ref={(node) => {
              deleteButton.current = node;
              deleteRef(node);
            }}
            size="sm"
            icon="trash"
            aria-label={`Delete: ${item.name}`}
            aria-describedby={deleting ? formId : undefined}
            disabled={busy || inPrivate || waiting || exporting || undoing || deleting}
            onClick={() => void remove()}
          >
            Delete
          </Button>
        </div>
      </div>

      {runnable && !editing ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {item.failing === undefined ? null : (
            <p className="text-[12px] leading-[18px] text-warning-text">
              {failingWords(item.failing)}
            </p>
          )}
          <Button
            ref={editButton}
            size="sm"
            variant="ghost"
            aria-label={`Edit: ${item.name}`}
            disabled={busy || inPrivate || waiting || exporting || undoing || deleting}
            onClick={() => setEditing(true)}
          >
            Edit steps…
          </Button>
          {item.schedulable ? (
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Work it out: ${item.name}`}
              disabled={busy || inPrivate || waiting || exporting || undoing || deleting}
              onClick={() => void onAdapt(item)}
            >
              Work it out…
            </Button>
          ) : null}
        </div>
      ) : null}
      {runnable && editing ? (
        <WorkflowEditor
          item={item}
          disabled={busy || inPrivate || waiting || exporting || undoing || deleting}
          drafting={drafting}
          onEditable={onEditable}
          onEdit={onEdit}
          onStop={onStop}
          onClose={() => {
            setEditing(false);
            setBack('edit');
          }}
        />
      ) : null}

      {runnable ? (
        <ScheduleEditor
          item={item}
          offering={offering}
          disabled={busy || inPrivate || waiting || exporting || undoing || deleting}
          onSave={onSchedule}
        />
      ) : null}

      {runnable ? (
        <TriggerEditor
          item={item}
          offering={offering}
          disabled={busy || inPrivate || waiting || exporting || undoing || deleting}
          onSave={onTrigger}
          onFolder={onTriggerFolder}
          onPrograms={onPrograms}
        />
      ) : null}

      {runnable ? (
        <PhraseEditor
          item={item}
          disabled={busy || inPrivate || waiting || exporting || undoing || deleting}
          onSave={onPhrase}
        />
      ) : null}

      {runnable && asking ? (
        <div className="flex flex-col gap-2 rounded-control border border-line bg-sunken px-3 py-2.5">
          {item.params.map((param) => {
            const id = `${formId}-${param.name}`;
            const value = fields[param.name] ?? '';
            const set = (next: FieldState): void =>
              setFields((before) => ({ ...before, [param.name]: next }));
            return (
              <div key={param.name} className="flex flex-col gap-1">
                <label
                  htmlFor={id}
                  dir="auto"
                  className="text-[13px] text-fg [overflow-wrap:anywhere]"
                >
                  {param.label}
                </label>
                {param.type === 'boolean' ? (
                  <input
                    id={id}
                    type="checkbox"
                    checked={value === true}
                    disabled={waiting}
                    onChange={(event) => set(event.target.checked)}
                    className="size-4 self-start"
                  />
                ) : param.type === 'choice' ? (
                  <SelectField
                    id={id}
                    label={param.label}
                    value={typeof value === 'string' ? value : ''}
                    options={param.options.map((option) => ({ value: option, label: option }))}
                    disabled={waiting}
                    fullWidth
                    onChange={set}
                  />
                ) : (
                  <input
                    id={id}
                    type={param.type === 'number' ? 'number' : 'text'}
                    value={typeof value === 'string' ? value : ''}
                    disabled={waiting}
                    {...(param.type === 'number'
                      ? {
                          ...(param.min === undefined ? {} : { min: param.min }),
                          ...(param.max === undefined ? {} : { max: param.max }),
                        }
                      : { maxLength: param.maxChars ?? 2000 })}
                    onChange={(event) => set(event.target.value)}
                    className={FIELD}
                  />
                )}
              </div>
            );
          })}
          <p className="text-[12px] leading-[18px] text-fg-muted">
            Pressing Run opens a window of Windows that shows every step and asks you to confirm.
          </p>
        </div>
      ) : null}

      {waiting ? (
        <p id={formId} role="status" className="text-[12px] leading-[18px] text-fg-muted">
          Waiting for you in the window of Windows that shows the steps.
        </p>
      ) : exporting ? (
        <p id={formId} role="status" className="text-[12px] leading-[18px] text-fg-muted">
          Waiting for you in the window of Windows in which you name the file.
        </p>
      ) : undoing ? (
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0 text-[12px] leading-[18px] text-fg-muted">
            {puttingBack ? (
              <p id={formId} role="status">
                Putting back what the run changed: Esc or Stop ends it.
              </p>
            ) : (
              <>
                <p id={formId} role="status">
                  Waiting for you in the window of Windows that asks whether to put back what the
                  run changed.
                </p>
                <p>Once you say yes it is put back: Esc or Stop ends it.</p>
              </>
            )}
          </div>
          <Button size="sm" onClick={onStop}>
            Stop
          </Button>
        </div>
      ) : deleting ? (
        <p id={formId} role="status" className="text-[12px] leading-[18px] text-fg-muted">
          Waiting for you in the window of Windows that asks whether to delete it.
        </p>
      ) : said === null ? null : (
        <div ref={intoView}>
          <InlineNotice tone={said.tone} live>
            {said.text}
          </InlineNotice>
        </div>
      )}
    </li>
  );
}
