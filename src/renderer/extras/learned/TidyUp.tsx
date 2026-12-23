import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@renderer/components/Button';
import { More } from '@renderer/components/More';
import type { LearnedView } from '@shared/hive/extras/learned';
import { howLongAgo, isoOf } from '@renderer/settings/lib/memory';
import { InlineConfirm } from '@renderer/settings/sections/memory/InlineConfirm';
import { EXPIRE_DAYS, FOLD_DAYS, logLineInWords } from './words';

/** What an action of this block came to, in words, and whether it is a warning. */
export interface Said {
  text: string;
  tone: 'success' | 'warning';
}

/** What clearing the log came to: `cleared` when the list went, though an older copy of the file may remain. */
export interface ClearSaid extends Said {
  cleared?: boolean;
}

/** How many lines of the log are shown at first: all of them when the user asks. */
const SHOWN = 8;

interface TidyUpProps {
  tidy: LearnedView['tidy'];
  now: number;
  /** Learning is off: nothing is tidied, and what was learned is only listed. */
  off: boolean;
  /** A private session is on, or something else is under way: nothing can be changed now. */
  disabled: boolean;
  /** Tidies now, and says what it came to. It reports its own failures. */
  onTidy: () => Promise<Said>;
  /** Forgets the log, and says so. It reports its own failures. */
  onClear: () => Promise<ClearSaid>;
}

/**
 * Tidying up (ME-13): what it is, when it was last made, the button that makes it now, and the log of what it did, in words that are fixed and say nothing of what was folded or forgotten. What
 * the buttons did is told in a status of this block, right under them, where the user looks, so that nothing here takes the page to another place to say it.
 */
export function TidyUp({ tidy, now, off, disabled, onTidy, onClear }: TidyUpProps) {
  const headingId = useId();
  const [said, setSaid] = useState<Said | null>(null);
  const [all, setAll] = useState(false);
  const statusRef = useRef<HTMLParagraphElement>(null);
  // Goes up when the list was cleared: the button that was pressed goes with the list (it is there only while the list has lines), so the focus is put on the words that say that it was done.
  const [cleared, setCleared] = useState(0);
  const shown = all ? tidy.log : tidy.log.slice(0, SHOWN);
  const say = async <T extends Said>(request: () => Promise<T>): Promise<T> => {
    const result = await request();
    setSaid(result);
    return result;
  };
  useEffect(() => {
    if (cleared > 0) statusRef.current?.focus();
  }, [cleared]);
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h3 id={headingId} className="text-[12px] font-semibold text-fg-muted">
        Tidying up
      </h3>
      <div>
        <p className="text-[12px] leading-[18px] text-fg-muted">
          Old records are folded into totals once a day.
        </p>
        <More about="tidying up">
          Once a day, while learning is on, Beekeeper folds the tasks that ended more than{' '}
          {FOLD_DAYS} days before the newest thing that it kept (a task, an app, a folder or a pick)
          into totals for their month, and forgets the apps, folders and picks that you used more
          than {EXPIRE_DAYS} days before it. It uses no model, and it never changes a memory that
          you asked it to keep.
        </More>
      </div>
      {off ? (
        <p className="text-[13px] leading-5 text-fg-muted">
          Learning is off, so nothing is tidied.
        </p>
      ) : null}
      <p className="text-[13px] leading-5 text-fg">
        {tidy.at === null ? (
          'Not tidied yet.'
        ) : (
          <>
            Last tidied <time dateTime={isoOf(tidy.at)}>{howLongAgo(tidy.at, now)}</time>.
          </>
        )}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <InlineConfirm
          label="Tidy up now"
          icon="refresh"
          question={`Tidy up now? Tasks that ended more than ${FOLD_DAYS} days before the newest thing that Beekeeper kept (a task, an app, a folder or a pick) are folded into totals, and apps, folders and picks that you used more than ${EXPIRE_DAYS} days before it are forgotten. This cannot be undone.`}
          confirmLabel="Tidy up"
          disabled={disabled || off}
          onConfirm={async () => {
            await say(onTidy);
          }}
        />
        {tidy.log.length === 0 ? null : (
          <InlineConfirm
            label="Clear this list"
            icon="trash-can"
            question="Clear the list of what was tidied? This cannot be undone."
            confirmLabel="Clear"
            disabled={disabled}
            onConfirm={async () => {
              const result = await say(onClear);
              if (result.cleared) setCleared((count) => count + 1);
            }}
          />
        )}
      </div>
      <p
        ref={statusRef}
        tabIndex={-1}
        role="status"
        aria-label="What tidying did"
        aria-live="polite"
        className={
          said === null
            ? 'sr-only'
            : 'rounded-control text-[13px] leading-5 text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--bk-focus)]'
        }
      >
        {said?.text ?? ''}
      </p>
      {tidy.log.length === 0 ? (
        <p className="text-[13px] leading-5 text-fg-muted">Nothing has been tidied yet.</p>
      ) : (
        <>
          <ol aria-label="What was tidied" className="flex flex-col gap-1.5">
            {shown.map((line, index) => (
              <li
                key={`${line.at}:${line.action}:${index}`}
                className="text-[13px] leading-5 text-fg [overflow-wrap:anywhere]"
              >
                {logLineInWords(line)}{' '}
                <time dateTime={isoOf(line.at)} className="text-fg-muted">
                  {howLongAgo(line.at, now)}
                </time>
              </li>
            ))}
          </ol>
          {tidy.log.length > SHOWN ? (
            <div>
              <Button size="sm" onClick={() => setAll(!all)}>
                {all ? 'Show fewer lines' : `Show all ${tidy.log.length} lines`}
              </Button>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
