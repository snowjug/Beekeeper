import type { HistoryEntry } from '@shared/cards';
import { IconButton } from '@renderer/components/Button';
import { Icon } from '@renderer/components/Icon';
import { useController } from '../context';
import { Marked } from './Marked';
import { briefly, clockOf, detailOf, SOURCE_WORDS } from './words';

const ICONS = { voice: 'mic', circle: 'circle', text: 'keyboard' } as const;

/** One saved request: what was asked, the first line of the answer (or how its task went), the time, and what can be done with it. */
export function HistoryRow({
  entry,
  words,
  onDelete,
}: {
  entry: HistoryEntry;
  /** The words of the search, marked in the text and in the line under it. */
  words: readonly string[];
  onDelete: (entry: HistoryEntry) => void;
}) {
  const controller = useController();
  const detail = detailOf(entry);
  return (
    <li
      data-request={entry.id}
      className="group flex items-start gap-3 rounded-control px-3 py-2.5 hover:bg-raised-hover"
    >
      <span className="mt-0.5 text-fg-faint">
        <Icon name={ICONS[entry.source]} size={16} />
      </span>
      <div className="min-w-0 flex-1" data-selectable="true">
        <p className="truncate text-[15px] font-medium">
          <Marked text={entry.text} words={words} />
        </p>
        {detail ? (
          <p className="truncate text-[13px] text-fg-muted">
            <Marked text={detail} words={words} />
          </p>
        ) : null}
        <p className="text-[12px] text-fg-faint">
          {clockOf(entry.at)}
          <span className="sr-only">, {SOURCE_WORDS[entry.source].toLowerCase()}</span>
        </p>
      </div>
      <div className="flex shrink-0 gap-1 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
        <IconButton
          size="sm"
          icon="refresh"
          label={`Run "${entry.text}" again`}
          onClick={() => void controller.submit(entry.text, 'chip')}
        />
        <IconButton
          size="sm"
          icon="copy"
          label="Copy"
          onClick={() => void controller.copyText(entry.text)}
        />
        <IconButton
          size="sm"
          icon="trash-can"
          label={`Delete "${briefly(entry.text)}"`}
          onClick={() => onDelete(entry)}
        />
      </div>
    </li>
  );
}
