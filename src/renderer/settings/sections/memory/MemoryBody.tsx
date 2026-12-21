import { motion, type Variants } from 'framer-motion';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import type { MemoryItem } from '@shared/memory/types';
import { spring } from '@renderer/motion/tokens';
import { useController } from '../../context';
import { useMemoryView } from '../../hooks/useMemoryView';
import { pluralize } from '../../lib/format';
import {
  FORGET_ALL_WITHDRAWN,
  forgetAllRefusal,
  forgetRefusal,
  leftoverWarning,
  newestFirst,
  startFreshRefusal,
} from '../../lib/memory';
import { InlineNotice } from '../../ui/InlineNotice';
import { InlineConfirm } from './InlineConfirm';
import { MemoryProblem } from './MemoryProblem';
import { MemoryRow } from './MemoryRow';

const groupVariants: Variants = {
  hidden: { opacity: 0, y: 6 },
  visible: { opacity: 1, y: 0, transition: spring.soft },
};

/** Where the focus goes when the row that had it is forgotten: the row that takes its place, or the heading when none is left. */
interface FocusPlan {
  /** The row that is being forgotten. */
  gone: string;
  next: string | null;
  /** The request was answered: a list that still holds `gone` then is a list where nothing was forgotten. */
  answered: boolean;
}

/** The time, brought up to date every minute so that "2 hours ago" does not stay what it was when the page opened. */
function useNow(everyMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), everyMs);
    return () => window.clearInterval(timer);
  }, [everyMs]);
  return now;
}

/**
 * What Beekeeper remembers: the list, what can be done to it (forget one, forget all) and, when the memory cannot be opened, why and
 * the one thing that can be done. What was done is told in words, on the page and to a screen reader; neither holds the text of a
 * memory, which is only in its row (and in the name of the button that forgets it). The memory is asked for when this is shown, and
 * not before: `off` is the memory being off while the user looks at what it kept, and `focusOnMount` is that look being asked for by
 * pressing a button that this takes the place of, so the focus goes to where the list begins.
 */
export function MemoryBody({ off, focusOnMount }: { off: boolean; focusOnMount: boolean }) {
  const controller = useController();
  const { view, privateSession: inPrivateSession, failed, refresh } = useMemoryView();
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const rows = useRef(new Map<string, HTMLLIElement>());
  const plan = useRef<FocusPlan | null>(null);
  const forgetting = useRef(false);
  const retried = useRef(false);
  const takesFocus = useRef(focusOnMount);
  const [problem, setProblem] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState<{ n: number; text: string } | null>(null);
  const now = useNow(60_000);

  const items = useMemo(() => (view === null ? [] : newestFirst(view.items)), [view]);

  useEffect(() => {
    if (takesFocus.current) heading.current?.focus();
  }, []);

  // The list has changed: if the row that had the focus is gone, the focus goes where the plan says.
  useEffect(() => {
    const current = plan.current;
    if (current === null) return;
    if (items.some((item) => item.id === current.gone)) {
      if (current.answered) plan.current = null;
      return;
    }
    plan.current = null;
    const next = current.next === null ? undefined : rows.current.get(current.next);
    (next ?? heading.current)?.focus();
  }, [items]);

  // The list that answers "Try again" takes the place of the button that was pressed: the focus goes to where the list begins.
  useEffect(() => {
    if (!retried.current || view === null) return;
    retried.current = false;
    if (view.state === 'ready' || view.state === 'absent') heading.current?.focus();
  }, [view]);

  const tryAgain = (): void => {
    retried.current = true;
    void refresh();
  };

  /** Said to a screen reader; each call is a new node, so that the same words are heard again. */
  const announce = (text: string): void =>
    setAnnouncement((previous) => ({ n: (previous?.n ?? 0) + 1, text }));

  const forget = async (item: MemoryItem): Promise<void> => {
    if (forgetting.current) return;
    forgetting.current = true;
    const at = items.findIndex((one) => one.id === item.id);
    plan.current = {
      gone: item.id,
      next: items[at + 1]?.id ?? items[at - 1]?.id ?? null,
      answered: false,
    };
    setProblem(null);
    try {
      const result = await controller.bridge.invoke('memory:forget', {
        id: item.id,
        version: item.version,
      });
      if (!result.ok) setProblem(forgetRefusal(result.reason));
      else if (result.leftover === true) setProblem(leftoverWarning('Forgotten'));
      else announce('Forgotten.');
    } catch (error) {
      controller.report('memory:forget', error);
      setProblem(forgetRefusal('unknown-outcome'));
    }
    if (plan.current !== null) plan.current.answered = true;
    forgetting.current = false;
    await refresh();
  };

  /** Forgets all of the list that the user was asked about, whose digest is `snapshot`: the main process does it only while the memory is that list. */
  const forgetAll = async (snapshot: string): Promise<void> => {
    const first = items[0];
    if (first !== undefined) plan.current = { gone: first.id, next: null, answered: false };
    setProblem(null);
    try {
      const result = await controller.bridge.invoke('memory:forgetAll', {
        confirm: true,
        snapshot,
      });
      if (!result.ok) setProblem(forgetAllRefusal(result.reason));
      else if (result.leftover === true) setProblem(leftoverWarning('Everything was forgotten'));
      else announce('Everything was forgotten.');
    } catch (error) {
      controller.report('memory:forgetAll', error);
      setProblem(forgetRefusal('unknown-outcome'));
    }
    if (plan.current !== null) plan.current.answered = true;
    await refresh();
  };

  const startFresh = async (): Promise<void> => {
    setProblem(null);
    try {
      const result = await controller.bridge.invoke('memory:startFresh', { confirm: true });
      if (result.ok) {
        announce('Beekeeper has started with an empty memory.');
        heading.current?.focus();
      } else {
        setProblem(startFreshRefusal(result.reason));
      }
    } catch (error) {
      controller.report('memory:startFresh', error);
      setProblem(startFreshRefusal('unknown-outcome'));
    }
    await refresh();
  };

  let body: ReactNode;
  if (view === null) {
    body = failed ? (
      <MemoryProblem kind="failed" onTryAgain={tryAgain} onStartFresh={startFresh} />
    ) : (
      <p className="px-4 py-3 text-[13px] leading-5 text-fg-muted">Reading...</p>
    );
  } else if (view.state === 'locked' || view.state === 'damaged' || view.state === 'unavailable') {
    body = <MemoryProblem kind={view.state} onTryAgain={tryAgain} onStartFresh={startFresh} />;
  } else {
    body = (
      <>
        {items.length === 0 ? (
          <p className="px-4 py-3 text-[13px] leading-5 text-fg-muted">
            {off
              ? 'Nothing is kept.'
              : 'Nothing yet. Say “remember that” and then what to remember, to the assistant.'}
          </p>
        ) : (
          <ul aria-labelledby={headingId} className="divide-y divide-line">
            {items.map((item) => (
              <MemoryRow
                key={item.id}
                ref={(node) => {
                  if (node) rows.current.set(item.id, node);
                  else rows.current.delete(item.id);
                }}
                item={item}
                now={now}
                disabled={inPrivateSession}
                onForget={(one) => void forget(one)}
              />
            ))}
          </ul>
        )}
        <div className="px-4 py-3">
          <InlineConfirm
            label="Forget all"
            icon="trash-can"
            question={
              items.length === 1
                ? 'Forget the one thing that is kept? This cannot be undone.'
                : `Forget all ${pluralize(items.length, 'thing')}? This cannot be undone.`
            }
            confirmLabel="Forget all"
            disabled={items.length === 0 || inPrivateSession}
            about={view.snapshot}
            onConfirm={forgetAll}
            onWithdrawn={() => setProblem(FORGET_ALL_WITHDRAWN)}
          />
        </div>
      </>
    );
  }

  return (
    <>
      {off ? (
        <InlineNotice icon="info">
          Memory is off. Beekeeper neither reads nor writes it. This is what it kept before.
        </InlineNotice>
      ) : null}
      {inPrivateSession ? (
        <InlineNotice icon="lock">
          A private session is on: nothing is remembered or forgotten until it ends.
        </InlineNotice>
      ) : null}
      <motion.section variants={groupVariants} aria-labelledby={headingId}>
        <h2
          id={headingId}
          ref={heading}
          tabIndex={-1}
          className="mb-2 px-1 text-[12px] font-semibold tracking-wide text-fg-muted uppercase [overflow-wrap:anywhere]"
        >
          What Beekeeper remembers
        </h2>
        <div className="bk-glass-card divide-y divide-line rounded-card">{body}</div>
        <div role="status">
          {problem === null ? null : (
            <div className="mt-2">
              <InlineNotice tone="warning">{problem}</InlineNotice>
            </div>
          )}
        </div>
        <div role="status" className="sr-only">
          {announcement === null ? null : <span key={announcement.n}>{announcement.text}</span>}
        </div>
      </motion.section>
    </>
  );
}
