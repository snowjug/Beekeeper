import { useId, useMemo } from 'react';
import { lookAlikes } from '@shared/hive/extras/lookalike';
import type { MemoryItem } from '@shared/memory/types';
import { howLongAgo, isoOf } from '@renderer/settings/lib/memory';
import { useNow } from './useNow';

/** What a memory says is the user's own words: shown as text of its own direction, and never read as anything but text. */
function Plain({ children }: { children: string }) {
  return <bdi>{children}</bdi>;
}

function Said({ label, item, now }: { label: string; item: MemoryItem; now: number }) {
  return (
    <span>
      <span className="font-medium">{label}:</span> {'\u201C'}
      <Plain>{item.text}</Plain>
      {'\u201D'}{' '}
      <time dateTime={isoOf(item.updatedAt)} className="text-fg-muted">
        ({howLongAgo(item.updatedAt, now)})
      </time>
    </span>
  );
}

/**
 * Two memories that use nearly the same words (ME-13), pointed out under the list of memories, from that very list: Beekeeper never merges, edits or forgets a memory by itself, so what it does
 * is to say which two look alike, and the user forgets the one that they do not need with the button of its row. Nothing is kept: it is made again at every change of the list, and the
 * memory is not asked for it (the list is what the page shows, and the page asks for it when the user looks at it).
 */
export function LookAlikeMemories({
  items,
  privateSession,
}: {
  items: readonly MemoryItem[];
  privateSession: boolean;
}) {
  const now = useNow(60_000);
  const headingId = useId();
  const pairs = useMemo(
    () =>
      lookAlikes(items.map((item) => ({ id: item.id, text: item.text, at: item.updatedAt, item }))),
    [items],
  );
  if (pairs.length === 0) return null;
  return (
    <section aria-labelledby={headingId} className="mt-4 flex flex-col gap-3">
      <h2
        id={headingId}
        className="px-1 text-[12px] font-semibold tracking-wide text-fg-muted uppercase [overflow-wrap:anywhere]"
      >
        Memories with nearly the same words
      </h2>
      <div className="bk-glass-card flex flex-col gap-3 rounded-card px-4 py-3">
        <p className="text-[13px] leading-5 text-fg-muted">
          These memories use nearly the same words. Two of them may say the same thing twice, or one
          may say the opposite of the other. Beekeeper never changes a memory that you asked it to
          keep: if you do not need both, forget one of them in the list above.
          {privateSession
            ? ' A private session is on: nothing can be forgotten until it ends.'
            : ''}
        </p>
        <ul aria-label="Memories with nearly the same words" className="flex flex-col gap-3">
          {pairs.map(({ older, newer }) => (
            <li
              key={`${older.id}:${newer.id}`}
              className="flex flex-col gap-1 text-[13px] leading-5 text-fg [overflow-wrap:anywhere]"
            >
              <Said label="Earlier" item={older.item} now={now} />
              <Said label="Later" item={newer.item} now={now} />
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
