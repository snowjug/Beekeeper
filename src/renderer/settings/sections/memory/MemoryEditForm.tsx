import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { isNoLongerThan, MEMORY_LIMITS } from '@shared/memory/types';
import { Button } from '@renderer/components/Button';
import { countCharacters, editRefusal, oneLine } from '../../lib/memory';
import { InlineNotice } from '../../ui/InlineNotice';

/**
 * What is said under the field. `words`: the memory did not take these words (they name a secret, or are not one line). `other`: it could not
 * do it, for a reason that is not the words. `note`: the user is asked to do something first. `n` is another number each time, so that the same
 * words are said again.
 */
export interface EditMessage {
  n: number;
  kind: 'words' | 'other' | 'note';
  text: string;
}

export interface MemoryEditFormProps {
  /** The words that the row showed when the form was opened: what the field holds at first, and what it is compared with. */
  original: string;
  /** What the memory sets, when it is kept under a key: said under the field, since the words that are typed there decide whether it still does. */
  sets: string | null;
  busy: boolean;
  message: EditMessage | null;
  /** Save was pressed with words that can be kept: they are cut at both ends. */
  onSave: (words: string) => void;
  onCancel: () => void;
  /** Said when the words in the field become, or stop being, other than the words that the form began with. */
  onDirty: (dirty: boolean) => void;
}

/**
 * The words of one memory, changed in the row itself: a field that holds them, how many characters they are of the most that a memory may
 * hold, Save and Cancel. The words are one line: Enter saves and is never a line break, and a line break that is pasted is a space. What is
 * said under the field is the memory's reason for not taking them, in words of its own that repeat none of the user's; nothing is said of them
 * anywhere else. While the words are being saved the field is read-only, and Save and Cancel wait (they stay where they are, for the focus).
 */
export function MemoryEditForm({
  original,
  sets,
  busy,
  message,
  onSave,
  onCancel,
  onDirty,
}: MemoryEditFormProps) {
  const [draft, setDraft] = useState(original);
  const field = useRef<HTMLTextAreaElement>(null);
  const countId = useId();
  const setsId = useId();
  const messageId = useId();
  const words = draft.trim();
  const count = countCharacters(words);
  const tooLong = !isNoLongerThan(words, MEMORY_LIMITS.textChars);
  const blank = words === '';

  // The field has the focus, with the caret after the words, as soon as the form is there.
  useEffect(() => {
    const element = field.current;
    if (element === null) return;
    element.focus();
    element.setSelectionRange(element.value.length, element.value.length);
  }, []);

  // What is said under the field is said to a person who is in the field, whatever they pressed.
  useEffect(() => {
    if (message !== null) field.current?.focus();
  }, [message]);

  useEffect(() => {
    onDirty(draft !== original);
  }, [draft, original, onDirty]);

  const submit = (): void => {
    if (blank || tooLong) return;
    onSave(words);
  };

  /** Escape gives the edit up, from the field and from either button, unless a word is still being composed (it belongs to the composition then). */
  const escaped = (event: KeyboardEvent<HTMLElement>): boolean => {
    if (event.key !== 'Escape' || event.nativeEvent.isComposing) return false;
    event.preventDefault();
    event.stopPropagation();
    onCancel();
    return true;
  };

  const fieldKey = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (escaped(event) || event.key !== 'Enter' || event.nativeEvent.isComposing) return;
    // The words are one line: Enter is never a line break, and it saves unless another key is held with it.
    event.preventDefault();
    if (!event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) submit();
  };

  const said = tooLong
    ? { key: 'too-long', note: false, text: editRefusal('invalid') }
    : message === null
      ? null
      : { key: String(message.n), note: message.kind === 'note', text: message.text };
  const described = [countId, sets === null ? null : setsId, said === null ? null : messageId]
    .filter((id): id is string => id !== null)
    .join(' ');

  return (
    <form
      aria-busy={busy}
      className="flex min-w-0 flex-1 flex-col gap-2"
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        submit();
      }}
    >
      <textarea
        ref={field}
        aria-label="Edit what Beekeeper remembers"
        aria-describedby={described}
        aria-invalid={tooLong || message?.kind === 'words' ? true : undefined}
        value={draft}
        readOnly={busy}
        rows={2}
        dir="auto"
        spellCheck
        onChange={(event) => setDraft(oneLine(event.target.value))}
        onKeyDown={fieldKey}
        className="field-sizing-content w-full resize-y rounded-control border border-line bg-sunken px-3 py-2 text-[14px] leading-5 text-fg [overflow-wrap:anywhere] read-only:opacity-70"
      />
      {sets === null ? null : (
        <p id={setsId} className="text-[12px] leading-[18px] text-fg-muted">
          {sets}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <p
          id={countId}
          className={`text-[12px] leading-[18px] tabular-nums ${tooLong ? 'font-semibold text-danger' : 'text-fg-muted'}`}
        >
          <span aria-hidden="true">
            {count} / {MEMORY_LIMITS.textChars}
          </span>
          <span className="sr-only">
            {count} of {MEMORY_LIMITS.textChars} characters
          </span>
        </p>
        <div className="flex items-center gap-2">
          <Button
            type="submit"
            size="sm"
            variant="primary"
            disabled={blank || tooLong}
            aria-disabled={busy ? true : undefined}
            onKeyDown={(event) => {
              escaped(event);
            }}
          >
            {busy ? 'Saving...' : 'Save'}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-disabled={busy ? true : undefined}
            onClick={onCancel}
            onKeyDown={(event) => {
              escaped(event);
            }}
          >
            Cancel
          </Button>
        </div>
      </div>
      {said === null ? null : (
        <div id={messageId} key={said.key}>
          <InlineNotice tone={said.note ? 'warning' : 'danger'} live={said.note}>
            {said.text}
          </InlineNotice>
        </div>
      )}
    </form>
  );
}
