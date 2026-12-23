import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import type { WorkflowItem } from '@shared/hive/workflowPage';
import type { ScheduleRule } from '@shared/hive/workflowSchedule';
import { Button } from '@renderer/components/Button';

/** The days of the week from Monday, with the number that the schedule gives each (0 is Sunday). */
const DAYS = [
  [1, 'Monday'],
  [2, 'Tuesday'],
  [3, 'Wednesday'],
  [4, 'Thursday'],
  [5, 'Friday'],
  [6, 'Saturday'],
  [0, 'Sunday'],
] as const;

const WORKING_DAYS: readonly number[] = [1, 2, 3, 4, 5];

export interface ScheduleEditorProps {
  item: WorkflowItem;
  /** The switch of the offers is on. */
  offering: boolean;
  /** Nothing can be changed now: something is asked about, or a private session is on. */
  disabled: boolean;
  /** Gives the workflow the time, or takes it away (`null`); resolves to whether it was done (the row says why not). */
  onSave: (item: WorkflowItem, rule: ScheduleRule | null) => Promise<boolean>;
}

/** The time at which a workflow is offered (LE-07): what it is, and a small form to give it one, change it or take it away. A time runs nothing: it brings a notice. */
export function ScheduleEditor({ item, offering, disabled, onSave }: ScheduleEditorProps) {
  const [editing, setEditing] = useState(false);
  const [kind, setKind] = useState<ScheduleRule['kind']>('daily');
  const [at, setAt] = useState('08:00');
  const [days, setDays] = useState<readonly number[]>(WORKING_DAYS);
  const [saving, setSaving] = useState(false);
  const [back, setBack] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const first = useRef<HTMLSelectElement>(null);
  const id = useId();

  useEffect(() => {
    if (editing) first.current?.focus();
  }, [editing]);
  // The form is gone: the focus goes to the button that opened it, once it is drawn again.
  useEffect(() => {
    if (!back || editing) return;
    opener.current?.focus();
    setBack(false);
  }, [back, editing]);

  const close = (): void => {
    setEditing(false);
    setBack(true);
  };

  const open = (): void => {
    const rule = item.schedule?.rule;
    setKind(rule?.kind ?? 'daily');
    setAt(rule?.at ?? '08:00');
    setDays(rule?.kind === 'weekly' ? rule.days : WORKING_DAYS);
    setEditing(true);
  };

  const ready = at !== '' && (kind === 'daily' || days.length > 0) && !disabled && !saving;

  const save = async (rule: ScheduleRule | null): Promise<void> => {
    setSaving(true);
    try {
      if (await onSave(item, rule)) close();
    } finally {
      setSaving(false);
    }
  };

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (!ready) return;
    void save(kind === 'daily' ? { kind, at } : { kind, at, days: [...days] });
  };

  const keyed = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    close();
  };

  if (!editing) {
    if (item.schedule === undefined && !item.schedulable) return null;
    return (
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {item.schedule === undefined ? null : (
          <p className="min-w-0 text-[12px] leading-[18px] text-fg-muted">
            {offering
              ? `Offered ${item.schedule.words}.`
              : `Its time is ${item.schedule.words}. Turn the offers on above to be told.`}
          </p>
        )}
        <Button
          ref={opener}
          size="sm"
          variant="ghost"
          aria-label={`Time: ${item.name}`}
          disabled={disabled}
          onClick={open}
        >
          {item.schedule === undefined ? 'Offer it at a time…' : 'Change time…'}
        </Button>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="flex flex-wrap items-center gap-2">
      <label htmlFor={`${id}-kind`} className="sr-only">
        How often to offer {item.name}
      </label>
      <select
        ref={first}
        id={`${id}-kind`}
        value={kind}
        disabled={saving}
        onChange={(event) => setKind(event.target.value === 'weekly' ? 'weekly' : 'daily')}
        onKeyDown={keyed}
        className="h-8 rounded-control border border-line bg-sunken px-2 text-[13px] text-fg disabled:opacity-50"
      >
        <option value="daily">Every day</option>
        <option value="weekly">On some days</option>
      </select>
      <label htmlFor={`${id}-at`} className="sr-only">
        Time for {item.name}
      </label>
      <input
        id={`${id}-at`}
        type="time"
        value={at}
        required
        disabled={saving}
        onChange={(event) => setAt(event.target.value)}
        onKeyDown={keyed}
        className="h-8 rounded-control border border-line bg-sunken px-2 text-[13px] text-fg disabled:opacity-50"
      />
      {kind === 'weekly' ? (
        <fieldset className="flex w-full flex-wrap gap-x-3 gap-y-1">
          <legend className="sr-only">Days to offer {item.name}</legend>
          {DAYS.map(([day, name]) => (
            <label key={day} className="flex items-center gap-1 text-[12px] text-fg">
              <input
                type="checkbox"
                checked={days.includes(day)}
                disabled={saving}
                onChange={(event) =>
                  setDays(
                    event.target.checked ? [...days, day] : days.filter((other) => other !== day),
                  )
                }
                onKeyDown={keyed}
              />
              {name}
            </label>
          ))}
        </fieldset>
      ) : null}
      <Button type="submit" size="sm" disabled={!ready} onKeyDown={keyed}>
        Save
      </Button>
      {item.schedule === undefined ? null : (
        <Button
          size="sm"
          disabled={disabled || saving}
          onClick={() => void save(null)}
          onKeyDown={keyed}
        >
          Remove
        </Button>
      )}
      <Button size="sm" variant="ghost" disabled={saving} onClick={close} onKeyDown={keyed}>
        Cancel
      </Button>
    </form>
  );
}
