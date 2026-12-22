import { useEffect, useMemo, useRef, useState } from 'react';
import type { HistoryEntry } from '@shared/cards';
import { hasWords, searchWords, timelineOf } from '@shared/hive/extras/timeline';
import { Button, IconButton } from '@renderer/components/Button';
import { Icon } from '@renderer/components/Icon';
import { useController } from './context';
import { ConversationGroup } from './history/ConversationGroup';
import { dayLabel, detailOf, shownWords, SOURCE_WORDS } from './history/words';
import { useAssistantStore, type HistoryFilter } from './store';

const SOURCES: HistoryEntry['source'][] = ['text', 'voice', 'circle'];

/**
 * The saved requests (spec 4.9) as a timeline (ME-03, ME-09): by day and, in a day, by conversation (the requests with no more than half an hour between them, made of the whole list before anything is
 * searched for or filtered), found by words that are marked in what matched, filtered by how they were said or to the ones that started a task (UX-15), and deleted one by one or a conversation at a time;
 * and a clear of all of them.
 */
export function HistoryPanel() {
  const controller = useController();
  const history = useAssistantStore((state) => state.history);
  const query = useAssistantStore((state) => state.historyQuery);
  const filter = useAssistantStore((state) => state.historyFilter);
  const said = useAssistantStore((state) => state.historySaid);
  const [confirmClear, setConfirmClear] = useState(false);
  /** The conversation whose delete is being asked about. */
  const [confirming, setConfirming] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const words = useMemo(() => searchWords(query), [query]);
  const sources = useMemo(() => new Set(history.map((entry) => entry.source)), [history]);
  const tasks = useMemo(
    () => history.filter((entry) => entry.task !== undefined).length,
    [history],
  );
  // The filters are offered when they can make a difference: by how a request was said when the requests were said in more than one way, and to tasks when some requests started one and some did not. A filter
  // that nothing is left of is no filter.
  const filters: HistoryFilter[] = [
    'all',
    ...(sources.size > 1 ? SOURCES.filter((one) => sources.has(one)) : []),
    ...(tasks > 0 && tasks < history.length ? (['tasks'] as const) : []),
  ];
  const filtering = filters.length > 1;
  const active: HistoryFilter = filters.includes(filter) ? filter : 'all';
  const days = useMemo(
    () =>
      timelineOf(history, {
        keep: (entry) =>
          (active === 'all' ||
            (active === 'tasks' ? entry.task !== undefined : entry.source === active)) &&
          hasWords(words, entry.text, detailOf(entry)),
      }),
    [history, words, active],
  );
  const now = Date.now();
  const conversations = days.reduce((sum, one) => sum + one.conversations.length, 0);
  const requests = days.reduce(
    (sum, one) => sum + one.conversations.reduce((inDay, each) => inDay + each.shown.length, 0),
    0,
  );
  const count = shownWords(requests, conversations);
  // A question is for a conversation that is drawn: when a search or a filter hides the conversation, the question is let go, and is not there when the conversation comes back.
  const drawn =
    confirming !== null &&
    days.some((one) => one.conversations.some((each) => each.id === confirming));
  useEffect(() => {
    if (confirming !== null && !drawn) setConfirming(null);
  }, [confirming, drawn]);

  /**
   * Takes the requests that were drawn out of the history. The button that was pressed is gone with them (also when the delete says that a copy of the file is left: the requests are gone then), and the focus
   * is put on the list; when nothing was deleted the button is there still, and it keeps the focus.
   */
  const remove = async (ids: readonly string[]): Promise<void> => {
    setConfirming(null);
    await controller.deleteHistory(ids);
    const active = document.activeElement;
    if (active === null || active === document.body)
      listRef.current?.focus({ preventScroll: true });
  };

  return (
    <section aria-label="History" className="flex min-h-0 flex-1 flex-col px-3 pt-3">
      <div className="flex items-center gap-2 px-1 pb-2">
        <IconButton
          size="sm"
          icon="chevron-right"
          label="Back"
          className="rotate-180"
          onClick={() => controller.closeHistory()}
        />
        <h2 className="flex-1 text-[15px] font-semibold">History</h2>
        {confirmClear ? (
          <>
            <span className="text-[13px] text-fg-muted">Clear everything?</span>
            <Button
              size="sm"
              variant="danger"
              onClick={() => void controller.clearHistory().then(() => setConfirmClear(false))}
            >
              Clear
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirmClear(false)}>
              Keep
            </Button>
          </>
        ) : (
          // On when nothing is listed too: a clear also takes away a copy of the file that an earlier one had to leave.
          <Button size="sm" variant="ghost" icon="trash-can" onClick={() => setConfirmClear(true)}>
            Clear
          </Button>
        )}
      </div>

      <label className="mx-1 mb-2 flex items-center gap-2 rounded-control bg-sunken px-3 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[color:var(--bk-focus)]">
        <Icon name="search" size={16} />
        <span className="sr-only">Search history</span>
        <input
          value={query}
          onChange={(event) => controller.setHistoryQuery(event.target.value)}
          maxLength={200}
          placeholder="Search history"
          className="h-9 w-full bg-transparent text-[14px] placeholder:text-fg-faint focus:outline-none"
        />
      </label>

      {filtering ? (
        <div role="group" aria-label="Show" className="mx-1 mb-2 flex flex-wrap gap-1.5">
          {filters.map((one) => (
            <Button
              key={one}
              size="sm"
              variant={active === one ? 'secondary' : 'ghost'}
              aria-pressed={active === one}
              onClick={() => controller.setHistoryFilter(one)}
            >
              {one === 'all' ? 'All' : one === 'tasks' ? 'Tasks' : SOURCE_WORDS[one]}
            </Button>
          ))}
        </div>
      ) : null}

      <p role="status" aria-live="polite" className="mx-2 mb-1 text-[12px] text-fg-faint">
        {said === null ? count : `${said} ${count}`}
      </p>

      <div
        ref={listRef}
        role="group"
        aria-label="Saved requests"
        tabIndex={-1}
        className="min-h-0 flex-1 overflow-y-auto rounded-control pb-3 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[color:var(--bk-focus)]"
      >
        {requests === 0 ? (
          <p className="px-3 py-8 text-center text-[14px] text-fg-muted">
            {history.length === 0
              ? 'Nothing here yet. Your requests will show up here.'
              : 'Nothing matches your search.'}
          </p>
        ) : (
          days.map((one) => (
            <section key={one.day} aria-labelledby={`history-day-${one.day}`} className="mb-2">
              <h3
                id={`history-day-${one.day}`}
                className="px-3 pt-3 pb-1 text-[13px] font-semibold text-fg-muted"
              >
                {dayLabel(one.day, now)}
              </h3>
              <ul>
                {one.conversations.map((conversation) => (
                  <ConversationGroup
                    key={conversation.id}
                    conversation={conversation}
                    words={words}
                    confirming={drawn && confirming === conversation.id}
                    onAsk={() => setConfirming(conversation.id)}
                    onKeep={() => setConfirming(null)}
                    onDeleteAll={() =>
                      void remove(conversation.items.map((entry: HistoryEntry) => entry.id))
                    }
                    onDeleteRow={(entry) => void remove([entry.id])}
                  />
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
    </section>
  );
}
