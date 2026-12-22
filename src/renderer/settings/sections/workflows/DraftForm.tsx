import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { DRAFT_MAX_CHARS } from '@shared/hive/workflowPage';
import { Button } from '@renderer/components/Button';

export interface DraftFormProps {
  /** A model is being asked for a draft, which a stop ends. */
  drafting: boolean;
  /** Nothing can be asked now: something is asked about, or a private session is on. */
  disabled: boolean;
  /** Asks for a workflow from what was written; resolves to whether one was kept (the field is emptied then). */
  onDraft: (description: string) => Promise<boolean>;
  /** A stop, which ends the request. */
  onStop: () => void;
}

/** A workflow from words (LE-05): what it should do, which a model turns into steps that are shown in a window of Windows before anything is kept. */
export function DraftForm({ drafting, disabled, onDraft, onStop }: DraftFormProps) {
  const [words, setWords] = useState('');
  const [back, setBack] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const id = useId();

  // The Esc of the bar does not reach this window, so it is listened for here while the model is asked.
  useEffect(() => {
    if (!drafting) return;
    const pressed = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !event.isComposing) onStop();
    };
    window.addEventListener('keydown', pressed);
    return () => window.removeEventListener('keydown', pressed);
  }, [drafting, onStop]);

  // The answer came: the focus goes back to the field, once it can take it again.
  useEffect(() => {
    if (!back || drafting || disabled) return;
    field.current?.focus();
    setBack(false);
  }, [back, drafting, disabled]);

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (words.trim() === '' || drafting || disabled) return;
    void onDraft(words.trim()).then((kept) => {
      if (kept) setWords('');
      setBack(true);
    });
  };

  return (
    <form onSubmit={submit} className="space-y-2">
      <label htmlFor={id} className="block text-[13px] font-medium text-fg">
        A new workflow from your words
      </label>
      <textarea
        ref={field}
        id={id}
        rows={2}
        dir="auto"
        value={words}
        maxLength={DRAFT_MAX_CHARS}
        placeholder="For example: open Notepad, then set the volume to 20"
        disabled={drafting}
        onChange={(event) => setWords(event.target.value)}
        className="w-full resize-y rounded-control border border-line bg-sunken px-3 py-2 text-[13px] text-fg disabled:opacity-50"
      />
      <div className="flex items-center gap-3">
        <p className="min-w-0 flex-1 text-[12px] leading-[18px] text-fg-muted">
          A model turns it into steps, which you see in a window of Windows before anything is kept.
          Nothing is run.
        </p>
        {drafting ? (
          <Button size="sm" onClick={onStop}>
            Stop
          </Button>
        ) : (
          <Button type="submit" size="sm" disabled={disabled || words.trim() === ''}>
            Draft it…
          </Button>
        )}
      </div>
      {drafting ? (
        <p role="status" className="text-[12px] leading-[18px] text-fg-muted">
          Asking the model for the steps. Esc or Stop ends it.
        </p>
      ) : null}
    </form>
  );
}
