import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import {
  EDIT_ADD_CHARS,
  type EditableWorkflow,
  type EditField,
  type EditStep,
  type WorkflowEdit,
  type WorkflowEditableAnswer,
  type WorkflowEditAnswer,
} from '@shared/hive/workflowEdit';
import { WORKFLOW_LIMITS } from '@shared/hive/workflow';
import type { WorkflowItem } from '@shared/hive/workflowPage';
import { Button } from '@renderer/components/Button';
import { EDITABLE_WORDS, failingWords, fieldLabel } from '../../lib/workflows';

export interface WorkflowEditorProps {
  item: WorkflowItem;
  /** Nothing can be saved now: something is asked about, or a private session is on. */
  disabled: boolean;
  /** A model is being asked for new steps, which a stop ends. */
  drafting: boolean;
  onEditable: (id: string) => Promise<WorkflowEditableAnswer>;
  /** Asks for the edit to be kept; what came of it is said on the row. */
  onEdit: (item: WorkflowItem, edit: WorkflowEdit) => Promise<WorkflowEditAnswer>;
  onStop: () => void;
  onClose: () => void;
}

const INPUT =
  'h-9 w-full rounded-control border border-line bg-surface-solid px-3 text-[14px] text-fg disabled:opacity-50';
const AREA =
  'w-full resize-y rounded-control border border-line bg-surface-solid px-3 py-2 text-[13px] text-fg placeholder:text-fg-muted disabled:opacity-50';
const SELECT =
  'h-8 rounded-control border border-line bg-surface-solid px-2 text-[13px] text-fg disabled:opacity-50';

/** A step as it stands in the form: which one of the workflow it is, and the values as they are typed (a number as its text, so that it can be cleared and typed again). */
interface Row {
  readonly from: number;
  readonly step: EditStep;
  readonly values: Readonly<Record<string, string | boolean>>;
}

const typed = (field: EditField): string | boolean =>
  field.type === 'boolean' ? field.value : String(field.value);

const rowsOf = (workflow: EditableWorkflow): Row[] =>
  workflow.steps.map((step, from) => ({
    from,
    step,
    values: Object.fromEntries(step.fields.map((field) => [field.key, typed(field)])),
  }));

/** The values of a row that are not as they were, each as the kind that it is. */
function changedValues(row: Row): Record<string, string | number | boolean> {
  const changed: Record<string, string | number | boolean> = {};
  for (const field of row.step.fields) {
    const now = row.values[field.key];
    if (now === undefined || now === typed(field)) continue;
    changed[field.key] = field.type === 'number' ? Number(now) : now;
  }
  return changed;
}

/**
 * A kept workflow, edited (LE-11): its name and purpose, its steps, which can be moved, removed and given other values, and new steps in words. Saving opens a window of Windows that shows every step as it
 * will be, and only a yes there changes the workflow.
 */
export function WorkflowEditor({
  item,
  disabled,
  drafting,
  onEditable,
  onEdit,
  onStop,
  onClose,
}: WorkflowEditorProps) {
  const [loaded, setLoaded] = useState<EditableWorkflow | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [rows, setRows] = useState<readonly Row[]>([]);
  const [add, setAdd] = useState('');
  const [saving, setSaving] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const focusNext = useRef<readonly string[]>([]);
  /** A refusal left the form open: the focus, which the disabled button lost, goes back to Save. */
  const [refused, setRefused] = useState(false);
  const id = useId();
  const workflowId = item.id;

  useEffect(() => {
    let wanted = true;
    void onEditable(workflowId).then((answer) => {
      if (!wanted) return;
      if (!answer.ok) {
        setProblem(EDITABLE_WORDS[answer.reason]);
        return;
      }
      setLoaded(answer.workflow);
      setName(answer.workflow.name);
      setDescription(answer.workflow.description);
      setRows(rowsOf(answer.workflow));
    });
    return () => {
      wanted = false;
    };
  }, [workflowId, onEditable]);

  const ready = loaded !== null;
  useEffect(() => {
    if (ready) nameField.current?.focus();
  }, [ready]);

  useEffect(() => {
    if (!refused || saving || disabled) return;
    setRefused(false);
    // Where the user has put the focus meanwhile, it stays.
    const at = document.activeElement;
    if (at === null || at === document.body || form.current?.contains(at) === true) {
      saveButton.current?.focus({ preventScroll: true });
    }
  }, [refused, saving, disabled]);

  // Esc closes the form; while it is saved, Esc is the stop's.
  useEffect(() => {
    const node = form.current;
    if (node === null) return;
    const pressed = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.isComposing || saving) return;
      event.preventDefault();
      onClose();
    };
    node.addEventListener('keydown', pressed);
    return () => node.removeEventListener('keydown', pressed);
  }, [ready, saving, onClose]);

  // A step that was moved or removed: the focus goes where it can be pressed again (the button of the step that moved, or of the one that took its place).
  useEffect(() => {
    const wanted = focusNext.current;
    focusNext.current = [];
    for (const key of wanted) {
      const button = form.current?.querySelector<HTMLButtonElement>(`[data-focus="${key}"]`);
      if (button !== null && button !== undefined && !button.disabled) {
        button.focus();
        return;
      }
    }
  }, [rows]);

  const move = (at: number, by: -1 | 1): void => {
    const next = [...rows];
    const [row] = next.splice(at, 1);
    if (row === undefined) return;
    next.splice(at + by, 0, row);
    const side = by < 0 ? 'up' : 'down';
    focusNext.current = [`${side}-${row.from}`, `${side === 'up' ? 'down' : 'up'}-${row.from}`];
    setRows(next);
  };

  const remove = (at: number): void => {
    const next = rows.filter((_, index) => index !== at);
    const after = next[Math.min(at, next.length - 1)];
    focusNext.current = after === undefined ? ['add'] : [`remove-${after.from}`];
    setRows(next);
  };

  const change = (from: number, key: string, value: string | boolean): void => {
    setRows((before) =>
      before.map((row) =>
        row.from === from ? { ...row, values: { ...row.values, [key]: value } } : row,
      ),
    );
  };

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (loaded === null || saving || disabled) return;
    const words = add.trim();
    setSaving(true);
    void onEdit(item, {
      id: item.id,
      digest: loaded.digest,
      name: name.trim(),
      description: description.trim(),
      steps: rows.map((row) => ({ from: row.from, values: changedValues(row) })),
      ...(words === '' ? {} : { add: words }),
    }).then((answer) => {
      setSaving(false);
      // What was edited is not there to be edited any more: the form goes, and the row says why.
      if (answer.ok || ['changed', 'missing', 'private', 'off'].includes(answer.reason)) onClose();
      else setRefused(true);
    });
  };

  const keyed = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || saving) return;
    event.preventDefault();
    onClose();
  };

  if (loaded === null) {
    return (
      <div className="flex items-center justify-between gap-3">
        <p role="status" className="text-[12px] leading-[18px] text-fg-muted">
          {problem ?? 'Reading the steps.'}
        </p>
        <Button size="sm" variant="ghost" onClick={onClose} onKeyDown={keyed}>
          Close
        </Button>
      </div>
    );
  }

  const nothing = rows.length === 0 && add.trim() === '';
  return (
    <form
      ref={form}
      onSubmit={submit}
      aria-label={`Edit ${item.name}`}
      className="flex flex-col gap-3 rounded-control border border-line bg-sunken px-3 py-2.5"
    >
      <div className="flex flex-col gap-1">
        <label htmlFor={`${id}-name`} className="text-[13px] text-fg">
          Name
        </label>
        <input
          ref={nameField}
          id={`${id}-name`}
          dir="auto"
          required
          maxLength={WORKFLOW_LIMITS.nameChars}
          value={name}
          disabled={saving}
          onChange={(event) => setName(event.target.value)}
          className={INPUT}
        />
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor={`${id}-description`} className="text-[13px] text-fg">
          What it is for
        </label>
        <textarea
          id={`${id}-description`}
          dir="auto"
          rows={2}
          maxLength={WORKFLOW_LIMITS.descriptionChars}
          value={description}
          disabled={saving}
          onChange={(event) => setDescription(event.target.value)}
          className={AREA}
        />
      </div>
      <ol aria-label="Steps" className="flex flex-col gap-2">
        {rows.map((row, at) => {
          const position = at + 1;
          const edited = Object.keys(changedValues(row)).length > 0;
          return (
            <li key={row.from} className="rounded-control border border-line px-2.5 py-2">
              <div className="flex items-start justify-between gap-3">
                <p dir="auto" className="min-w-0 text-[13px] text-fg [overflow-wrap:anywhere]">
                  Step {position}: {row.step.words || 'This step cannot be described.'}
                  {edited ? <span className="text-fg-muted"> (as it was; changed)</span> : null}
                </p>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    data-focus={`up-${row.from}`}
                    aria-label={`Move step ${position} up`}
                    disabled={saving || at === 0}
                    onClick={() => move(at, -1)}
                  >
                    Up
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    data-focus={`down-${row.from}`}
                    aria-label={`Move step ${position} down`}
                    disabled={saving || at === rows.length - 1}
                    onClick={() => move(at, 1)}
                  >
                    Down
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    data-focus={`remove-${row.from}`}
                    aria-label={`Remove step ${position}`}
                    disabled={saving}
                    onClick={() => remove(at)}
                  >
                    Remove
                  </Button>
                </div>
              </div>
              {item.failing !== undefined && item.failing.step === row.from + 1 ? (
                <p className="mt-1 text-[12px] leading-[18px] text-warning-text">
                  {failingWords(item.failing)} Change it, or remove it.
                </p>
              ) : null}
              {row.step.asks.length === 0 ? null : (
                <p dir="auto" className="mt-1 text-[12px] leading-[18px] text-fg-muted">
                  Asks for: {row.step.asks.join(', ')}
                </p>
              )}
              {row.step.fields.length === 0 ? null : (
                <div className="mt-1.5 flex flex-col gap-1.5">
                  {row.step.fields.map((field) => (
                    <StepField
                      key={field.key}
                      id={`${id}-${row.from}-${field.key}`}
                      field={field}
                      step={position}
                      value={row.values[field.key] ?? ''}
                      disabled={saving}
                      onChange={(value) => change(row.from, field.key, value)}
                    />
                  ))}
                </div>
              )}
            </li>
          );
        })}
      </ol>
      {rows.length === 0 ? (
        <p className="text-[12px] leading-[18px] text-fg-muted">
          No step is left. Write what the new steps should do, or press Cancel.
        </p>
      ) : null}
      {loaded.canAdd ? (
        <div className="flex flex-col gap-1">
          <label htmlFor={`${id}-add`} className="text-[13px] text-fg">
            New steps, in your words
          </label>
          <textarea
            id={`${id}-add`}
            data-focus="add"
            dir="auto"
            rows={2}
            maxLength={EDIT_ADD_CHARS}
            placeholder="For example: then set the volume to 30"
            value={add}
            disabled={saving}
            onChange={(event) => setAdd(event.target.value)}
            className={AREA}
          />
        </div>
      ) : null}
      <p className="text-[12px] leading-[18px] text-fg-muted">
        Saving opens a window of Windows that shows every step and asks you to confirm.
      </p>
      <div className="flex items-center gap-2">
        <Button
          ref={saveButton}
          type="submit"
          size="sm"
          variant="primary"
          disabled={saving || disabled || nothing}
        >
          Save changes…
        </Button>
        {saving && drafting ? (
          <Button size="sm" onClick={onStop}>
            Stop
          </Button>
        ) : (
          <Button size="sm" variant="ghost" disabled={saving} onClick={onClose}>
            Cancel
          </Button>
        )}
      </div>
      {saving ? (
        <p role="status" className="text-[12px] leading-[18px] text-fg-muted">
          {drafting
            ? 'Asking the model for the new steps. Esc or Stop ends it.'
            : 'Waiting for you in the window of Windows that shows the steps.'}
        </p>
      ) : null}
    </form>
  );
}

interface StepFieldProps {
  id: string;
  field: EditField;
  step: number;
  value: string | boolean;
  disabled: boolean;
  onChange: (value: string | boolean) => void;
}

/** One value of a step, in the control that its kind calls for. */
function StepField({ id, field, step, value, disabled, onChange }: StepFieldProps) {
  const label = fieldLabel(field.key);
  const named = `${label} of step ${step}`;
  return (
    <div className="flex items-center gap-2">
      <label htmlFor={id} className="w-28 shrink-0 text-[12px] leading-[18px] text-fg-muted">
        {label}
      </label>
      {field.type === 'boolean' ? (
        <input
          id={id}
          type="checkbox"
          aria-label={named}
          checked={value === true}
          disabled={disabled}
          onChange={(event) => onChange(event.target.checked)}
          className="size-4"
        />
      ) : field.type === 'choice' ? (
        <select
          id={id}
          aria-label={named}
          value={String(value)}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
          className={SELECT}
        >
          {field.options.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      ) : field.type === 'text' && field.multiline === true ? (
        <textarea
          id={id}
          aria-label={named}
          dir="auto"
          rows={3}
          value={String(value)}
          disabled={disabled}
          maxLength={WORKFLOW_LIMITS.textChars}
          onChange={(event) => onChange(event.target.value)}
          className="min-w-0 flex-1 resize-y rounded-control border border-line bg-surface-solid px-2 py-1 text-[13px] text-fg disabled:opacity-50"
        />
      ) : (
        <input
          id={id}
          type={field.type === 'number' ? 'number' : 'text'}
          aria-label={named}
          dir="auto"
          value={String(value)}
          disabled={disabled}
          {...(field.type === 'number'
            ? {
                required: true,
                step: 'any',
                ...(field.min === undefined ? {} : { min: field.min }),
                ...(field.max === undefined ? {} : { max: field.max }),
              }
            : { maxLength: WORKFLOW_LIMITS.textChars })}
          onChange={(event) => onChange(event.target.value)}
          className="h-8 min-w-0 flex-1 rounded-control border border-line bg-surface-solid px-2 text-[13px] text-fg disabled:opacity-50"
        />
      )}
    </div>
  );
}
