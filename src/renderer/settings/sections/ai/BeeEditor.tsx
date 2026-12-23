import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { Button } from '@renderer/components/Button';
import {
  SelectField,
  SettingRow,
  SettingsGroup,
  StatusPill,
  useRowDescription,
} from '@renderer/components/forms';
import { CUSTOM_KITS, newBeeId, type CustomBee, type CustomKit } from '@shared/hive/agents/custom';
import {
  beeOf,
  blankDraft,
  draftOf,
  KIT_INFO,
  kitBlocked,
  MARK_WORDS,
  marksOf,
  PROBLEM_FIELDS,
  problemsOf,
  promptLength,
  stepChoices,
  toggleKit,
  type Draft,
  type KitMark,
  type Problems,
} from '../../lib/bees';
import { InlineNotice } from '../../ui/InlineNotice';
import type { SaveResult } from '../../controller';

const INPUT_CLASS =
  'h-9 w-full rounded-control border bg-sunken px-3 text-[14px] text-fg placeholder:text-fg-faint read-only:opacity-70';
const MAX_PROMPT = 800;

const MARK_TONE: Record<KitMark, 'info' | 'neutral'> = {
  internet: 'info',
  reads: 'neutral',
  acts: 'neutral',
};

/** The marks of a tool or of a bee, as small labels: colour is never the only signal. */
export function Marks({ marks, id }: { marks: readonly KitMark[]; id?: string }) {
  if (marks.length === 0) return null;
  return (
    <span id={id} className="flex flex-wrap gap-1.5">
      {marks.map((mark) => (
        <StatusPill key={mark} tone={MARK_TONE[mark]} icon={null}>
          {MARK_WORDS[mark]}
        </StatusPill>
      ))}
    </span>
  );
}

function Problem({ id, children }: { id: string; children: string | undefined }) {
  if (children === undefined) return null;
  return (
    <p id={id} role="alert" className="mt-1.5 text-[12.5px] leading-[18px] text-danger">
      {children}
    </p>
  );
}

/** The id of the description of the row that a field is in, for the field to announce: the context is the row's, so it is read from inside it. */
function InRow({ children }: { children: (row: string | undefined) => ReactNode }) {
  return <>{children(useRowDescription())}</>;
}

interface KitBoxProps {
  kit: CustomKit;
  chosen: readonly CustomKit[];
  /** The bee is being saved: what was chosen is what is saved, so nothing is changed now. */
  busy: boolean;
  onToggle: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
}

/** One tool of the choice: what it is called, what it does, what it touches, and why it cannot be had with what is already chosen. */
function KitBox({ kit, chosen, busy, onToggle, onKeyDown }: KitBoxProps) {
  const id = useId();
  const wordsId = `${id}-words`;
  const marksId = `${id}-marks`;
  const reasonId = `${id}-reason`;
  const info = KIT_INFO[kit];
  const checked = chosen.includes(kit);
  const reason = checked ? null : kitBlocked(chosen, kit);
  const described = [
    wordsId,
    info.marks.length > 0 ? marksId : null,
    reason === null ? null : reasonId,
  ]
    .filter((one): one is string => one !== null)
    .join(' ');

  return (
    <div className={`flex items-start gap-3 py-1.5 ${reason === null ? '' : 'opacity-70'}`}>
      <input
        id={id}
        type="checkbox"
        checked={checked}
        disabled={reason !== null || busy}
        aria-describedby={described}
        onChange={onToggle}
        onKeyDown={onKeyDown}
        className="mt-1 h-4 w-4 shrink-0 cursor-pointer accent-accent disabled:cursor-not-allowed"
      />
      <div className="min-w-0 flex-1">
        <label htmlFor={id} className="text-[14px] leading-5 font-medium text-fg">
          {info.title}
        </label>
        <p id={wordsId} className="mt-0.5 text-[12.5px] leading-[18px] text-fg-muted">
          {info.words}
        </p>
        <div className="mt-1">
          <Marks marks={info.marks} id={marksId} />
        </div>
        {reason === null ? null : (
          <p id={reasonId} className="mt-1 text-[12.5px] leading-[18px] text-fg-muted">
            {reason}
          </p>
        )}
      </div>
    </div>
  );
}

export interface BeeEditorProps {
  /** The bee that is changed, or null for a new one. */
  bee: CustomBee | null;
  /** Every bee that there is now: for the names that are taken, and the ids. */
  bees: readonly CustomBee[];
  /** Saves the bee: resolves with whether the main process took it, and with its words when it did not. */
  onSave: (bee: CustomBee) => Promise<SaveResult>;
  /** Closes the form; `id` is the bee that the focus goes back to, or null for the button that makes a new one. */
  onClose: (id: string | null) => void;
}

/**
 * The form that a bee of the user is made or changed in: its name, what it is for, its instructions, its tools and its steps. What is wrong is said under the field (after the field was left, or
 * when Save was pressed), and Save puts the cursor on the first field that is wrong. Nothing is sent before Save. The tools that cannot be had together are not offered together, and say why; what the bee
 * may do is made from the tools in code, so the page only chooses them.
 */
export function BeeEditor({ bee, bees, onSave, onClose }: BeeEditorProps) {
  const [draft, setDraft] = useState<Draft>(() => (bee === null ? blankDraft() : draftOf(bee)));
  const [tried, setTried] = useState(false);
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const fields = useRef<Partial<Record<keyof Problems, HTMLElement | null>>>({});
  const [issued, setIssued] = useState<string | null>(null);
  const mounted = useRef(true);
  const ids = { name: useId(), purpose: useId(), prompt: useId(), kits: useId() };
  const countId = useId();

  useEffect(() => {
    mounted.current = true;
    fields.current.name?.focus();
    return () => {
      mounted.current = false;
    };
  }, []);

  // The id of a new bee is made when Save is first pressed and kept for as long as the form is open: a save that was refused after the main process took the bee is made again with the same
  // id, and is not a second bee (its own name is then in the list, and is not a name that is taken).
  const mine = draft.id ?? issued;
  const problems = problemsOf({ ...draft, id: mine }, bees);
  const said = (field: keyof Problems): string | undefined =>
    tried || left.has(field) ? problems[field] : undefined;
  const leave = (field: keyof Problems): void => setLeft((now) => new Set(now).add(field));
  const change = (values: Partial<Draft>): void => setDraft((now) => ({ ...now, ...values }));

  const cancel = (): void => {
    if (!busy) onClose(bee?.id ?? null);
  };

  const submit = async (): Promise<void> => {
    if (busy) return;
    setTried(true);
    const first = PROBLEM_FIELDS.find((field) => problems[field] !== undefined);
    if (first !== undefined) {
      fields.current[first]?.focus();
      return;
    }
    const id = mine ?? newBeeId(new Set(bees.map((one) => one.id)));
    setIssued(id);
    const made = beeOf(draft, id);
    if (made === null) return;
    setBusy(true);
    setRefused(null);
    const result = await onSave(made);
    if (!mounted.current) return;
    setBusy(false);
    if (result.saved) onClose(id);
    else setRefused(result.message);
  };

  // Escape gives the form up from the fields, the tools and the buttons. The list of steps is left out: there it closes the list.
  const escaped = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    cancel();
  };

  const flagged = (field: keyof Problems): true | undefined =>
    said(field) === undefined ? undefined : true;
  /** What a field announces besides its name: the description of its row, anything of its own, and what is wrong with it. */
  const describedBy = (
    field: keyof Problems,
    ...before: Array<string | undefined>
  ): string | undefined =>
    [...before, said(field) === undefined ? undefined : `${ids[field]}-problem`]
      .filter(Boolean)
      .join(' ') || undefined;
  const borderOf = (field: keyof Problems): string =>
    said(field) === undefined ? 'border-line' : 'border-danger';
  const count = promptLength(draft.prompt);

  return (
    <form
      noValidate
      aria-busy={busy}
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        void submit();
      }}
    >
      <SettingsGroup
        title={bee === null ? 'New bee' : `Change ${bee.name}`}
        footer="Nothing is saved until you press Save."
        more="What the bee may do is made from the tools that you choose, and Guardian looks at each of its steps."
      >
        <SettingRow stacked label="Name" description="2 to 24 letters, digits, spaces or hyphens.">
          <InRow>
            {(row) => (
              <input
                ref={(element) => {
                  fields.current.name = element;
                }}
                type="text"
                aria-label="Name"
                aria-describedby={describedBy('name', row)}
                aria-invalid={flagged('name')}
                value={draft.name}
                readOnly={busy}
                spellCheck={false}
                autoComplete="off"
                onChange={(event) => change({ name: event.target.value })}
                onBlur={() => leave('name')}
                onKeyDown={escaped}
                className={`${INPUT_CLASS} ${borderOf('name')}`}
              />
            )}
          </InRow>
          <Problem id={`${ids.name}-problem`}>{said('name')}</Problem>
        </SettingRow>
        <SettingRow
          stacked
          label="What it is for"
          description="The Queen reads this to pick the bee."
        >
          <InRow>
            {(row) => (
              <input
                ref={(element) => {
                  fields.current.purpose = element;
                }}
                type="text"
                aria-label="What it is for"
                aria-describedby={describedBy('purpose', row)}
                aria-invalid={flagged('purpose')}
                value={draft.purpose}
                readOnly={busy}
                autoComplete="off"
                onChange={(event) => change({ purpose: event.target.value })}
                onBlur={() => leave('purpose')}
                onKeyDown={escaped}
                className={`${INPUT_CLASS} ${borderOf('purpose')}`}
              />
            )}
          </InRow>
          <Problem id={`${ids.purpose}-problem`}>{said('purpose')}</Problem>
        </SettingRow>
        <SettingRow
          stacked
          label="Instructions (optional)"
          description="Do not write a password or a key here."
          more="In your own words. They can only narrow what the bee does: the rules that every bee has come first, and the bee has only the tools that you choose below. Do not write a password or a key here: the words go to the language model."
        >
          <InRow>
            {(row) => (
              <textarea
                ref={(element) => {
                  fields.current.prompt = element;
                }}
                aria-label="Instructions (optional)"
                aria-describedby={describedBy('prompt', row, countId)}
                aria-invalid={flagged('prompt')}
                value={draft.prompt}
                readOnly={busy}
                rows={5}
                spellCheck
                onChange={(event) => change({ prompt: event.target.value })}
                onBlur={() => leave('prompt')}
                onKeyDown={escaped}
                className={`w-full resize-y rounded-control border bg-sunken px-3 py-2 text-[14px] leading-5 text-fg placeholder:text-fg-faint read-only:opacity-70 ${borderOf('prompt')}`}
              />
            )}
          </InRow>
          <p
            id={countId}
            className={`mt-1 flex justify-end text-[12px] tabular-nums ${
              count > MAX_PROMPT ? 'font-semibold text-danger' : 'text-fg-faint'
            }`}
          >
            <span aria-hidden="true">
              {count} / {MAX_PROMPT}
            </span>
            <span className="sr-only">
              {count} of {MAX_PROMPT} characters
            </span>
          </p>
          <Problem id={`${ids.prompt}-problem`}>{said('prompt')}</Problem>
        </SettingRow>
        <SettingRow
          stacked
          label="Tools"
          description="The bee has these tools and no other. A bee that reads this PC cannot also use the internet."
          more="The bee has these tools and no other. A bee that reads this PC cannot also use the internet, your browser or your mail app."
        >
          <InRow>
            {(row) => (
              <div
                role="group"
                aria-label="Tools of the bee"
                aria-describedby={describedBy('kits', row)}
                ref={(element) => {
                  fields.current.kits =
                    element?.querySelector<HTMLElement>('input:not(:disabled)') ?? null;
                }}
                className="flex flex-col divide-y divide-line"
              >
                {CUSTOM_KITS.map((kit) => (
                  <KitBox
                    key={kit}
                    kit={kit}
                    chosen={draft.kits}
                    busy={busy}
                    onToggle={() => {
                      change({ kits: toggleKit(draft.kits, kit) });
                      leave('kits');
                    }}
                    onKeyDown={escaped}
                  />
                ))}
              </div>
            )}
          </InRow>
          <Problem id={`${ids.kits}-problem`}>{said('kits')}</Problem>
          {draft.kits.length > 0 ? (
            <p className="mt-2 flex flex-wrap items-center gap-2 text-[12.5px] text-fg-muted">
              This bee: <Marks marks={marksOf(draft.kits)} />
            </p>
          ) : null}
        </SettingRow>
        <SettingRow label="Most steps" description="For one part of a task.">
          <SelectField
            label="Most steps for one part of a task"
            value={String(draft.maxSteps)}
            options={stepChoices()}
            disabled={busy}
            onChange={(text) => {
              const steps = Number(text);
              if (Number.isInteger(steps)) change({ maxSteps: steps });
            }}
          />
        </SettingRow>
        <div className="flex flex-col gap-2.5 px-4 py-3">
          {refused === null ? null : <InlineNotice tone="danger">{refused}</InlineNotice>}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="submit"
              size="sm"
              variant="primary"
              aria-disabled={busy || undefined}
              onKeyDown={escaped}
            >
              {busy ? 'Saving...' : 'Save bee'}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              aria-disabled={busy || undefined}
              onClick={cancel}
              onKeyDown={escaped}
            >
              Cancel
            </Button>
          </div>
        </div>
      </SettingsGroup>
    </form>
  );
}
