import { useEffect, useId, useRef } from 'react';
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
  const questionId = useId();
  const deleteRef = useRef<HTMLButtonElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  // Set by an answer to the question that was given in it: only then did the focus leave with the button that was pressed, and it goes back to the button that opened the question. A question that closes for
  // another reason (a request of the conversation was deleted with its own button, another question was opened, a search hid the conversation) leaves the focus to whoever took it.
  const answered = useRef(false);

  // The question puts the focus on the safe answer.
  useEffect(() => {
    if (confirming) {
      keepRef.current?.focus();
      return;
    }
    if (answered.current) {
      answered.current = false;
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
            <div
              role="group"
              aria-labelledby={questionId}
              className="flex flex-wrap items-center gap-2"
            >
              <span id={questionId} className="text-fg-muted">
                {confirmWords(all, all - shown)}
              </span>
              <Button
                size="sm"
                variant="danger"
                onClick={() => {
                  answered.current = true;
                  onDeleteAll();
                }}
              >
                Delete
              </Button>
              <Button
                ref={keepRef}
                size="sm"
                variant="ghost"
                onClick={() => {
                  answered.current = true;
                  onKeep();
                }}
              >
                Keep
              </Button>
            </div>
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
