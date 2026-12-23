import { forwardRef, type ReactNode } from 'react';
import type { MemoryItem } from '@shared/memory/types';
import { Button } from '@renderer/components/Button';
import { howLongAgo, isoOf, typedNote } from '../../lib/memory';
import { InlineNotice } from '../../ui/InlineNotice';

export interface MemoryRowProps {
  item: MemoryItem;
  /** The time that the age is counted to. */
  now: number;
  /** The buttons cannot be pressed: a private session is on, or a memory is being forgotten (a second request would not be taken). */
  disabled: boolean;
  /** This memory is the one that is being forgotten: its button says so. */
  pending: boolean;
  /** What an edit of this memory said when it left it without the key that it was kept under: it is shown under the row until the row is edited again. */
  lost: string | null;
  onForget: (item: MemoryItem) => void;
  onEdit: (item: MemoryItem) => void;
  /** Hands the page the Edit button, so that the focus can go back to it when the form that takes the place of the row is closed. */
  editRef: (node: HTMLButtonElement | null) => void;
  /** Hands the page the Forget button, so that the focus can go back to it when the memory was not forgotten (a button that is disabled while the request is under way keeps no focus). */
  forgetRef: (node: HTMLButtonElement | null) => void;
  /** The form that takes the place of the words and of the buttons while the row is being edited. */
  form: ReactNode;
}

/**
 * One memory: what the user said, how long ago, what it sets when it is kept under a key, and the buttons that change it and forget it. The text is the user's
 * own and is shown as text, whatever it holds, all of it: it wraps anywhere, keeps its line breaks, and takes the direction of its own script. The row can take
 * the focus from the page (after another row was forgotten) but is not a stop of the Tab key. While it is edited it is the form instead.
 */
export const MemoryRow = forwardRef<HTMLLIElement, MemoryRowProps>(function MemoryRow(
  { item, now, disabled, pending, lost, onForget, onEdit, editRef, forgetRef, form },
  ref,
) {
  if (form !== null) {
    return (
      <li ref={ref} tabIndex={-1} className="flex items-start gap-3 px-4 py-3">
        {form}
      </li>
    );
  }
  const note = typedNote(item.key);
  return (
    <li ref={ref} tabIndex={-1} className="flex items-start gap-3 px-4 py-3">
      <div className="min-w-0 flex-1">
        <p
          dir="auto"
          className="text-[14px] leading-5 whitespace-pre-wrap text-fg [overflow-wrap:anywhere]"
        >
          {item.text}
        </p>
        <p className="mt-0.5 text-[12px] leading-[18px] text-fg-muted">
          <time dateTime={isoOf(item.updatedAt)}>{howLongAgo(item.updatedAt, now)}</time>
        </p>
        {note === null ? null : (
          <p className="mt-0.5 text-[12px] leading-[18px] text-fg-muted">{note}</p>
        )}
        {lost === null ? null : (
          <div className="mt-2">
            <InlineNotice tone="warning">{lost}</InlineNotice>
          </div>
        )}
      </div>
      <div className="flex items-center gap-2">
        <Button
          ref={editRef}
          size="sm"
          aria-label={`Edit: ${item.text}`}
          disabled={disabled}
          onClick={() => onEdit(item)}
        >
          Edit
        </Button>
        <Button
          ref={forgetRef}
          size="sm"
          aria-label={`Forget: ${item.text}`}
          aria-busy={pending}
          disabled={disabled}
          onClick={() => onForget(item)}
        >
          {pending ? 'Forgetting...' : 'Forget'}
        </Button>
      </div>
    </li>
  );
});
