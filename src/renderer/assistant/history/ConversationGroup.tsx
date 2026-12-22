import { useEffect, useRef } from 'react';
import type { HistoryEntry } from '@shared/cards';
import type { ShownConversation } from '@shared/hive/extras/timeline';
import { Button, IconButton } from '@renderer/components/Button';
import { HistoryRow } from './HistoryRow';
import { confirmWords, conversationWords, rangeOf } from './words';

/**
 * A conversation: the requests that follow each other closely, with the ones that the search and the filter show. Two or more requests have a header with the time, how many of them are shown,
 * and the way to delete all of them, which asks first, about all of its requests whatever is shown. A request that is alone is a row and no more.
 */
export function ConversationGroup({
  conversation,
  words,
  confirming,
  onAsk,
  onKeep,
  onDeleteAll,
  onDeleteRow,
}: {
  conversation: ShownConversation<HistoryEntry>;
  words: readonly string[];
  confirming: boolean;
  onAsk: () => void;
  onKeep: () => void;
  onDeleteAll: () => void;
  onDeleteRow: (entry: HistoryEntry) => void;
}) {
  const all = conversation.items.length;
  const shown = conversation.shown.length;
  const deleteRef = useRef<HTMLButtonElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  const asked = useRef(false);

  // The question puts the focus on the safe answer, and when it is closed without a delete the focus is back on the button that opened it.
  useEffect(() => {
    if (confirming) {
      asked.current = true;
      keepRef.current?.focus();
    } else if (asked.current) {
      asked.current = false;
      deleteRef.current?.focus();
    }
  }, [confirming]);

  return (
    <li className="mb-2">
      {all > 1 ? (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 pt-1 text-[12px] text-fg-faint">
          <span>{rangeOf(conversation.from, conversation.to)}</span>
          <span aria-hidden="true">·</span>
          <span>{conversationWords(shown, all)}</span>
          <span className="flex-1" />
          {confirming ? (
            <>
              <span className="text-fg-muted">{confirmWords(all, all - shown)}</span>
              <Button size="sm" variant="danger" onClick={onDeleteAll}>
                Delete
              </Button>
              <Button ref={keepRef} size="sm" variant="ghost" onClick={onKeep}>
                Keep
              </Button>
            </>
          ) : (
            <IconButton
              ref={deleteRef}
              size="sm"
              icon="trash-can"
              label={`Delete these ${all} requests`}
              onClick={onAsk}
            />
          )}
        </div>
      ) : null}
      <ul className={all > 1 ? 'ml-3 border-l-2 border-line' : undefined}>
        {conversation.shown.map((entry) => (
          <HistoryRow key={entry.id} entry={entry} words={words} onDelete={onDeleteRow} />
        ))}
      </ul>
    </li>
  );
}
