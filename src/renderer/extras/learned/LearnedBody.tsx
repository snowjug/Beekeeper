import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@renderer/components/Button';
import { useController } from '@renderer/settings/context';
import { howLongAgo, isoOf } from '@renderer/settings/lib/memory';
import { pluralize } from '@renderer/settings/lib/format';
import { InlineNotice } from '@renderer/settings/ui/InlineNotice';
import { InlineConfirm } from '@renderer/settings/sections/memory/InlineConfirm';
import { useLearnedView } from './useLearnedView';
import {
  forgetRefusal,
  kindsInWords,
  LEFTOVER,
  RESULT_WORDS,
  tallyInWords,
  titleOfKind,
  totalsInWords,
} from './words';

/** The time, brought up to date every minute so that "2 hours ago" does not stay what it was when the page opened. */
function useNow(everyMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), everyMs);
    return () => window.clearInterval(timer);
  }, [everyMs]);
  return now;
}

/** A name that a program or a model may have written is shown as text of its own direction, and never read as anything but text. */
function Plain({ children }: { children: string }) {
  return <bdi>{children}</bdi>;
}

/**
 * What Beekeeper learned: how its tasks ended, what can be done to it (forget it) and, when it cannot be opened, why and the one thing that can be done. Nothing here holds a word of
 * what was asked: it is counts, and the kinds of work in the words of Beekeeper. What was done is told in words, in a status that a screen reader hears. It is asked for when this is
 * shown, and not before: `off` is learning being off while the user looks at what was kept, and `focusOnMount` is that look being asked for by pressing a button that this takes the place of.
 */
export function LearnedBody({ off, focusOnMount }: { off: boolean; focusOnMount: boolean }) {
  const controller = useController();
  const { view, privateSession, failed, refresh } = useLearnedView();
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [said, setSaid] = useState<{ n: number; text: string; tone: 'success' | 'warning' } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const now = useNow(60_000);

  useEffect(() => {
    if (focusOnMount) heading.current?.focus();
  }, [focusOnMount]);

  const tell = (text: string, tone: 'success' | 'warning'): void => {
    setSaid((before) => ({ n: (before?.n ?? 0) + 1, text, tone }));
  };

  const forget = async (): Promise<void> => {
    setBusy(true);
    try {
      const result = await controller.bridge.invoke('learned:forget', {
        what: 'outcomes',
        confirm: true,
      });
      if (result.ok)
        tell(
          result.leftover === true ? LEFTOVER : 'Forgotten.',
          result.leftover === true ? 'warning' : 'success',
        );
      else tell(forgetRefusal(result.reason), 'warning');
    } catch (error) {
      controller.report('learned:forget', error);
      tell('Beekeeper could not ask for that just now. Nothing was changed.', 'warning');
    } finally {
      setBusy(false);
      void refresh();
    }
  };

  const startFresh = async (): Promise<void> => {
    try {
      const result = await controller.bridge.invoke('learned:startFresh', { confirm: true });
      if (result.ok) tell('Started fresh. The old file was put aside, not deleted.', 'success');
      else tell(forgetRefusal(result.reason), 'warning');
    } catch (error) {
      controller.report('learned:startFresh', error);
      tell('Beekeeper could not ask for that just now. Nothing was changed.', 'warning');
    } finally {
      void refresh();
    }
  };

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <h2
        id={headingId}
        ref={heading}
        tabIndex={-1}
        className="px-1 text-[12px] font-semibold tracking-wide text-fg-muted uppercase [overflow-wrap:anywhere]"
      >
        What Beekeeper learned
      </h2>
      <div className="bk-glass-card flex flex-col gap-4 rounded-card px-4 py-3">
        {failed && view === null ? (
          <div className="flex flex-col gap-3">
            <InlineNotice tone="warning" live>
              Beekeeper could not ask for what it learned just now.
            </InlineNotice>
            <div>
              <Button size="sm" icon="refresh" onClick={() => void refresh()}>
                Try again
              </Button>
            </div>
          </div>
        ) : view === null ? (
          <p className="text-[13px] leading-5 text-fg-muted">Looking at what was learned…</p>
        ) : view.state === 'locked' || view.state === 'damaged' ? (
          <div className="flex flex-col gap-3">
            <InlineNotice tone="warning" live>
              Beekeeper cannot open what it learned.{' '}
              {view.state === 'locked'
                ? 'It was made for another user of Windows or on another PC, so it is left as it is.'
                : 'The file is damaged, so it is left as it is.'}
            </InlineNotice>
            <div>
              <InlineConfirm
                label="Start fresh"
                question="Start fresh? The old file is put aside in a folder (not deleted) and Beekeeper begins with nothing learned."
                confirmLabel="Start fresh"
                disabled={privateSession}
                onConfirm={startFresh}
              />
            </div>
          </div>
        ) : view.state === 'unavailable' ? (
          <div className="flex flex-col gap-3">
            <InlineNotice tone="warning" live>
              Beekeeper cannot open what it learned just now. Another program may be using the file.
            </InlineNotice>
            <div>
              <Button size="sm" icon="refresh" onClick={() => void refresh()}>
                Try again
              </Button>
            </div>
          </div>
        ) : (
          <>
            {privateSession ? (
              <InlineNotice icon="lock">
                A private session is on: nothing is learned and nothing can be forgotten until it
                ends.
              </InlineNotice>
            ) : null}
            {off ? (
              <p className="text-[13px] leading-5 text-fg-muted">
                Learning is off. What was learned before is listed here and can be forgotten, and
                none of it is used.
              </p>
            ) : null}
            <p className="text-[13px] leading-5 text-fg">
              {totalsInWords(
                view.outcomes.total,
                view.outcomes.succeeded,
                view.outcomes.failed,
                view.outcomes.cancelled,
              )}
            </p>
            {view.outcomes.byKind.length === 0 ? null : (
              <ul aria-label="How each kind of work went" className="flex flex-col gap-1.5">
                {view.outcomes.byKind.map((tally) => (
                  <li key={tally.kind} className="text-[13px] leading-5 text-fg">
                    <span className="font-medium">
                      <Plain>{titleOfKind(tally.kind)}</Plain>
                    </span>
                    : {tallyInWords(tally.succeeded, tally.failed, tally.cancelled)}.
                  </li>
                ))}
              </ul>
            )}
            {view.outcomes.recent.length === 0 ? null : (
              <div>
                <h3 className="mb-1 text-[12px] font-semibold text-fg-muted">The latest tasks</h3>
                <ol aria-label="The latest tasks" className="flex flex-col gap-1.5">
                  {view.outcomes.recent.map((outcome) => (
                    <li
                      key={outcome.id}
                      className="text-[13px] leading-5 text-fg [overflow-wrap:anywhere]"
                    >
                      <Plain>{kindsInWords(outcome.kinds)}</Plain> {RESULT_WORDS[outcome.result]},{' '}
                      {pluralize(outcome.steps, 'step')},{' '}
                      <time dateTime={isoOf(outcome.at)} className="text-fg-muted">
                        {howLongAgo(outcome.at, now)}
                      </time>
                      .
                    </li>
                  ))}
                </ol>
              </div>
            )}
            <div>
              <InlineConfirm
                label="Forget how my tasks ended"
                icon="trash-can"
                question="Forget how your tasks ended? This cannot be undone."
                confirmLabel="Forget"
                disabled={busy || privateSession || view.outcomes.total === 0}
                onConfirm={forget}
              />
            </div>
          </>
        )}
        <p
          role="status"
          aria-live="polite"
          className={said === null ? 'sr-only' : 'text-[13px] leading-5 text-fg'}
        >
          {said?.text ?? ''}
        </p>
      </div>
    </section>
  );
}
