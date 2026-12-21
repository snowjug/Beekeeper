import { forwardRef, type ReactNode } from 'react';
import type { MemoryItem } from '@shared/memory/types';
import { Button } from '@renderer/components/Button';
import { howLongAgo, isoOf } from '../../lib/memory';

export interface MemoryRowProps {
  item: MemoryItem;
  /** The time that the age is counted to. */
  now: number;
  disabled: boolean;
  onForget: (item: MemoryItem) => void;
  onEdit: (item: MemoryItem) => void;
  /** Hands the page the Edit button, so that the focus can go back to it when the form that takes the place of the row is closed. */
  editRef: (node: HTMLButtonElement | null) => void;
  /** The form that takes the place of the words and of the buttons while the row is being edited. */
  form: ReactNode;
}

/**
 * One memory: what the user said, how long ago, and the buttons that change it and forget it. The text is the user's own and is shown as
 * text, whatever it holds, all of it: it wraps anywhere, keeps its line breaks, and takes the direction of its own script. The row can take
 * the focus from the page (after another row was forgotten) but is not a stop of the Tab key. While it is edited it is the form instead.
 */
export const MemoryRow = forwardRef<HTMLLIElement, MemoryRowProps>(function MemoryRow(
  { item, now, disabled, onForget, onEdit, editRef, form },
  ref,
) {
  if (form !== null) {
    return (
      <li ref={ref} tabIndex={-1} className="flex items-start gap-3 px-4 py-3">
        {form}
      </li>
    );
  }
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
          size="sm"
          aria-label={`Forget: ${item.text}`}
          disabled={disabled}
          onClick={() => onForget(item)}
        >
          Forget
        </Button>
      </div>
    </li>
  );
});
