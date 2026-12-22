import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { PHRASE_LIMITS } from '@shared/hive/workflowPhrase';
import type { WorkflowItem } from '@shared/hive/workflowPage';
import { Button } from '@renderer/components/Button';

export interface PhraseEditorProps {
  item: WorkflowItem;
  /** Nothing can be changed now: something is asked about, or a private session is on. */
  disabled: boolean;
  /** Gives the workflow the phrase, or takes it away (`null`); resolves to whether it was done (the row says why not). */
  onSave: (item: WorkflowItem, phrase: string | null) => Promise<boolean>;
}

/** The voice command of a workflow (LE-06): what to say to ask for it, and a small form to give it one, change it or take it away. Saying it only opens the window that shows the steps. */
export function PhraseEditor({ item, disabled, onSave }: PhraseEditorProps) {
  const [editing, setEditing] = useState(false);
  const [words, setWords] = useState('');
  const [saving, setSaving] = useState(false);
  const [back, setBack] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();

  useEffect(() => {
    if (editing) input.current?.focus();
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

  const save = async (phrase: string | null): Promise<void> => {
    setSaving(true);
    try {
      if (await onSave(item, phrase)) close();
    } finally {
      setSaving(false);
    }
  };

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (words.trim() !== '' && !disabled && !saving) void save(words);
  };

  const keyed = (event: KeyboardEvent): void => {
    // The Escape that ends the composition of a character (an input method) is the input method's.
    if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    close();
  };

  if (!editing) {
    return (
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {item.phrase === undefined ? null : (
          <p
            dir="auto"
            className="min-w-0 text-[12px] leading-[18px] text-fg-muted [overflow-wrap:anywhere]"
          >
            Say “{item.phrase}” to ask for it.
          </p>
        )}
        <Button
          ref={opener}
          size="sm"
          variant="ghost"
          aria-label={`Voice command: ${item.name}`}
          disabled={disabled}
          onClick={() => {
            setWords(item.phrase ?? '');
            setEditing(true);
          }}
        >
          {item.phrase === undefined ? 'Add a voice command…' : 'Change…'}
        </Button>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="flex flex-wrap items-center gap-2">
      <label htmlFor={id} className="sr-only">
        Voice command for {item.name}
      </label>
      <input
        ref={input}
        id={id}
        type="text"
        value={words}
        maxLength={PHRASE_LIMITS.maxChars}
        placeholder="For example: begin my morning routine"
        disabled={saving}
        onChange={(event) => setWords(event.target.value)}
        onKeyDown={keyed}
        className="h-8 min-w-48 flex-1 rounded-control border border-line bg-sunken px-3 text-[13px] text-fg placeholder:text-fg-muted disabled:opacity-50"
      />
      <Button type="submit" size="sm" disabled={disabled || saving || words.trim() === ''}>
        Save
      </Button>
      {item.phrase === undefined ? null : (
        <Button size="sm" disabled={disabled || saving} onClick={() => void save(null)}>
          Remove
        </Button>
      )}
      <Button size="sm" variant="ghost" disabled={saving} onClick={close}>
        Cancel
      </Button>
    </form>
  );
}
