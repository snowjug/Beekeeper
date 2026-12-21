import { useEffect, useId, useRef, useState } from 'react';
import type { WorkflowItem } from '@shared/hive/workflowPage';
import { Button } from '@renderer/components/Button';
import { SelectField } from '@renderer/components/forms';
import { isoOf, howLongAgo } from '../../lib/memory';
import { pluralize } from '../../lib/format';
import { initialField, SOURCE_WORDS, type FieldState, valuesOf } from '../../lib/workflows';
import { InlineNotice } from '../../ui/InlineNotice';

export interface WorkflowRowProps {
  item: WorkflowItem;
  /** The time that the age is counted to. */
  now: number;
  /** A run or a change is being asked about (a window of Windows is open, or a request is under way): no other can be asked. */
  busy: boolean;
  /** What the last press of Run or Delete on this workflow came to, in words, or nothing. */
  said: string | null;
  /** Asks for a run with these values; resolves when the user has decided in the window of Windows. */
  onRun: (item: WorkflowItem, values: ReturnType<typeof valuesOf>) => Promise<void>;
  /** Asks for this workflow to be deleted; resolves when the user has decided in the window of Windows. */
  onDelete: (item: WorkflowItem) => Promise<void>;
  /** Gives the page the button that deletes this workflow, and takes it back when the row goes: the focus is put there. */
  deleteRef: (node: HTMLButtonElement | null) => void;
}

const FIELD =
  'h-9 w-full rounded-control border border-line bg-sunken px-3 text-[14px] text-fg disabled:opacity-50';

/**
 * One workflow: its name and what it is for (the user's own words, shown as text, all of it, wrapping anywhere), how many steps it has and where it came from, Run and Delete. A workflow
 * that has parameters asks for their values first, in fields that the parameters describe. Pressing Run or Delete opens a window of Windows that shows what is asked and asks the user to confirm;
 * this page confirms nothing, and says only that the window is waiting.
 */
export function WorkflowRow({
  item,
  now,
  busy,
  said,
  onRun,
  onDelete,
  deleteRef,
}: WorkflowRowProps) {
  const [asking, setAsking] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [back, setBack] = useState(false);
  const [fields, setFields] = useState<Record<string, FieldState>>(() =>
    Object.fromEntries(item.params.map((param) => [param.name, initialField(param)])),
  );
  const runButton = useRef<HTMLButtonElement>(null);
  const formId = useId();

  // The window of Windows had the focus while it was open: it goes back to the button that asked, once the page has drawn that button enabled again (a disabled button cannot take it).
  useEffect(() => {
    if (!back) return;
    const button = runButton.current;
    if (button !== null && !button.disabled) button.focus();
    setBack(false);
  }, [back]);

  const run = async (): Promise<void> => {
    setWaiting(true);
    try {
      await onRun(item, valuesOf(item.params, fields));
    } finally {
      setWaiting(false);
      setBack(true);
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
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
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
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            ref={runButton}
            size="sm"
            variant="primary"
            icon="play"
            aria-label={`Run: ${item.name}`}
            aria-describedby={waiting ? formId : undefined}
            disabled={busy || waiting || deleting}
            onClick={press}
          >
            {item.params.length > 0 && !asking ? 'Run…' : 'Run'}
          </Button>
          <Button
            ref={deleteRef}
            size="sm"
            icon="trash"
            aria-label={`Delete: ${item.name}`}
            aria-describedby={deleting ? formId : undefined}
            disabled={busy || waiting || deleting}
            onClick={() => void remove()}
          >
            Delete
          </Button>
        </div>
      </div>

      {asking ? (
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
      ) : deleting ? (
        <p id={formId} role="status" className="text-[12px] leading-[18px] text-fg-muted">
          Waiting for you in the window of Windows that asks whether to delete it.
        </p>
      ) : said === null ? null : (
        <InlineNotice tone="warning" live>
          {said}
        </InlineNotice>
      )}
    </li>
  );
}
