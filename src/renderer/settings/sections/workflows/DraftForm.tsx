import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { DRAFT_MAX_CHARS } from '@shared/hive/workflowPage';
import { Button } from '@renderer/components/Button';
import { More } from '@renderer/components/More';
import { Revealed, type Result } from './Revealed';

export interface DraftFormProps {
  /** A model is being asked for a draft, which a stop ends. */
  drafting: boolean;
  /** Nothing can be asked now: something is asked about, or a private session is on. */
  disabled: boolean;
  /** What the last draft came to, shown under the form. */
  said: Result | null;
  /** Asks for a workflow from what was written; resolves to whether one was kept (the field is emptied then). */
  onDraft: (description: string) => Promise<boolean>;
  /** A stop, which ends the request. */
  onStop: () => void;
}

/** A workflow from words (LE-05): what it should do, which a model turns into steps that are shown in a window of Windows before anything is kept. */
export function DraftForm({ drafting, disabled, said, onDraft, onStop }: DraftFormProps) {
  const [words, setWords] = useState('');
  const [back, setBack] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const id = useId();

  // The answer came: the focus goes back to the field, once it can take it again. It does not scroll away from the words of what came of it.
  useEffect(() => {
    if (!back || drafting || disabled) return;
    field.current?.focus({ preventScroll: said !== null });
    setBack(false);
  }, [back, drafting, disabled, said]);

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (words.trim() === '' || drafting || disabled) return;
    const sent = words.trim();
    void onDraft(sent).then((kept) => {
      // Only what was sent is taken out: the field can be typed in again while the workflow is confirmed and kept.
      if (kept) setWords((now) => (now.trim() === sent ? '' : now));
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
        className="w-full resize-y rounded-control border border-line bg-sunken px-3 py-2 text-[13px] text-fg placeholder:text-fg-muted disabled:opacity-50"
      />
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1 text-[12px] leading-[18px] text-fg-muted">
          A model drafts the steps. Nothing is run.
          <More about="drafting">
            A model turns it into steps, which you see in a window of Windows before anything is
            kept.
          </More>
        </div>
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
      ) : said === null ? null : (
        <Revealed said={said} />
      )}
    </form>
  );
}
