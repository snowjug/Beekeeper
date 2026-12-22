import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import type { WorkflowItem } from '@shared/hive/workflowPage';
import { Button } from '@renderer/components/Button';

export interface TriggerEditorProps {
  item: WorkflowItem;
  /** The switch of the offers is on. */
  offering: boolean;
  /** Nothing can be changed now: something is asked about, or a private session is on. */
  disabled: boolean;
  /** Gives the workflow the trigger of this program, or takes its trigger away (`null`); resolves to whether it was done (the row says why not). */
  onSave: (item: WorkflowItem, program: string | null) => Promise<boolean>;
  /** Opens the window in which the user chooses a folder, for the trigger of a new file in it; resolves to whether it was done. */
  onFolder: (item: WorkflowItem) => Promise<boolean>;
  /** The programs that have a window now. */
  onPrograms: () => Promise<readonly string[]>;
}

const SELECT =
  'h-8 min-w-0 max-w-full rounded-control border border-line bg-sunken px-2 text-[13px] text-fg disabled:opacity-50';

/** What on the PC a workflow is offered at (LE-08): what it is, and a small form to give it one, change it or take it away. A trigger runs nothing: it brings a notice. */
export function TriggerEditor({
  item,
  offering,
  disabled,
  onSave,
  onFolder,
  onPrograms,
}: TriggerEditorProps) {
  const [editing, setEditing] = useState(false);
  const [kind, setKind] = useState<'folder' | 'program'>('folder');
  const [programs, setPrograms] = useState<readonly string[] | null>(null);
  const [program, setProgram] = useState('');
  const [saving, setSaving] = useState(false);
  const [back, setBack] = useState(false);
  /** The window in which a folder is chosen is open. */
  const [choosing, setChoosing] = useState(false);
  const [again, setAgain] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const first = useRef<HTMLSelectElement>(null);
  const chooser = useRef<HTMLButtonElement>(null);
  const id = useId();
  const saved = item.trigger?.program;

  useEffect(() => {
    if (editing) first.current?.focus();
  }, [editing]);
  // The form is gone: the focus goes to the button that opened it, once it is drawn again.
  useEffect(() => {
    if (!back || editing) return;
    opener.current?.focus();
    setBack(false);
  }, [back, editing]);
  // No folder was chosen: the window had the focus, which goes back to the button that opened it, once that is enabled again.
  useEffect(() => {
    if (!again || disabled || saving) return;
    chooser.current?.focus();
    setAgain(false);
  }, [again, disabled, saving]);
  // The programs are asked for when one is to be chosen, as they are then.
  useEffect(() => {
    if (!editing || kind !== 'program') return;
    let wanted = true;
    void onPrograms().then((names) => {
      if (!wanted) return;
      // The saved program stays to be chosen while it has no window, and is the one chosen: saving unchanged keeps it.
      setPrograms(saved === undefined || names.includes(saved) ? names : [saved, ...names]);
      setProgram(saved ?? names[0] ?? '');
    });
    return () => {
      wanted = false;
    };
  }, [editing, kind, onPrograms, saved]);

  const close = (): void => {
    setEditing(false);
    setPrograms(null);
    setBack(true);
  };

  const done = async (change: () => Promise<boolean>): Promise<boolean> => {
    setSaving(true);
    try {
      const changed = await change();
      if (changed) close();
      return changed;
    } finally {
      setSaving(false);
    }
  };

  const choose = async (): Promise<void> => {
    setChoosing(true);
    try {
      if (!(await done(() => onFolder(item)))) setAgain(true);
    } finally {
      setChoosing(false);
    }
  };

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (disabled || saving) return;
    if (kind === 'folder') void choose();
    else if (program !== '') void done(() => onSave(item, program));
  };

  const keyed = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    close();
  };

  if (!editing) {
    if (item.trigger === undefined && !item.schedulable) return null;
    return (
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {item.trigger === undefined ? null : (
          <p
            dir="auto"
            className="min-w-0 text-[12px] leading-[18px] text-fg-muted [overflow-wrap:anywhere]"
          >
            {!offering
              ? `It would be offered ${item.trigger.words}. Turn the offers on above to be told.`
              : item.trigger.unwatched === true
                ? `It is to be offered ${item.trigger.words}, but that folder cannot be watched just now. Beekeeper keeps trying.`
                : `Offered ${item.trigger.words}.`}
          </p>
        )}
        <Button
          ref={opener}
          size="sm"
          variant="ghost"
          aria-label={`Trigger: ${item.name}`}
          disabled={disabled}
          onClick={() => {
            setKind(item.trigger?.kind ?? 'folder');
            setEditing(true);
          }}
        >
          {item.trigger === undefined ? 'Offer it when something happens…' : 'Change trigger…'}
        </Button>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="flex flex-wrap items-center gap-2">
      <label htmlFor={`${id}-kind`} className="sr-only">
        What offers {item.name}
      </label>
      <select
        ref={first}
        id={`${id}-kind`}
        value={kind}
        disabled={saving}
        onChange={(event) => setKind(event.target.value === 'program' ? 'program' : 'folder')}
        onKeyDown={keyed}
        className={SELECT}
      >
        <option value="folder">A new file appears in a folder</option>
        <option value="program">A program opens a window</option>
      </select>
      {kind === 'program' ? (
        programs !== null && programs.length === 0 ? (
          <p className="text-[12px] leading-[18px] text-fg-muted">
            Open the program first, then choose it here.
          </p>
        ) : (
          <>
            <label htmlFor={`${id}-program`} className="sr-only">
              Program for {item.name}
            </label>
            <select
              id={`${id}-program`}
              value={program}
              disabled={saving || programs === null}
              onChange={(event) => setProgram(event.target.value)}
              onKeyDown={keyed}
              className={SELECT}
            >
              {(programs ?? []).map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </>
        )
      ) : null}
      <Button
        ref={chooser}
        type="submit"
        size="sm"
        disabled={disabled || saving || (kind === 'program' && program === '')}
        onKeyDown={keyed}
      >
        {kind === 'folder' ? 'Choose folder…' : 'Save'}
      </Button>
      {item.trigger === undefined ? null : (
        <Button
          size="sm"
          disabled={disabled || saving}
          onClick={() => void done(() => onSave(item, null))}
          onKeyDown={keyed}
        >
          Remove
        </Button>
      )}
      <Button size="sm" variant="ghost" disabled={saving} onClick={close} onKeyDown={keyed}>
        Cancel
      </Button>
      {choosing ? (
        <p role="status" className="w-full text-[12px] leading-[18px] text-fg-muted">
          Waiting for you in the window of Windows in which you choose the folder.
        </p>
      ) : null}
    </form>
  );
}
