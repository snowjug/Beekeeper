import { Fragment, useEffect, useId, useRef, useState } from 'react';
import { Button } from '@renderer/components/Button';
import { More } from '@renderer/components/More';
import { useController, useView } from '@renderer/settings/context';
import { howLongAgo, isoOf } from '@renderer/settings/lib/memory';
import { pluralize } from '@renderer/settings/lib/format';
import { InlineNotice } from '@renderer/settings/ui/InlineNotice';
import { InlineConfirm } from '@renderer/settings/sections/memory/InlineConfirm';
import { KEPT_IN_VIEW, neighborsOf, PrefsList, rowOfRequest, type PreferInput } from './PrefsList';
import { around } from './places';
import { TidyUp, type ClearSaid, type Said } from './TidyUp';
import { useLearnedView } from './useLearnedView';
import { useNow } from './useNow';
import type { LearnedView } from '@shared/hive/extras/learned';
import type { PrefView } from '@shared/hive/extras/prefs';
import {
  decidedInWords,
  kindsInWords,
  LEFTOVER,
  monthInWords,
  pathInWords,
  PROBLEM_WORDS,
  refusalInWords,
  suggestionsInWords,
  RESULT_WORDS,
  tallyInWords,
  tidyInWords,
  timesInWords,
  titleOfKind,
  totalsInWords,
} from './words';
import type { TidyAction } from '@shared/hive/extras/tidy';
import type { AppUse, Choice, FolderUse } from '@shared/hive/extras/usage';
import { appIdOf, folderIdOf, USAGE_LIMITS } from '@shared/hive/extras/usage';

const ASK_FAILED = 'Beekeeper could not ask for that just now. Nothing was changed.';

/** Where the words of a result are shown besides the status of the whole page: in the line of a preference that the user acted on (or under the heading of its list), or under the heading of a list of counters. */
type Place =
  | { list: 'prefs'; row: string }
  | { list: 'usage'; row: 'apps' | 'folders' }
  | { list: 'suggestions'; row: 'suggestions' };

/**
 * A name that a program or a model may have written is shown as text of its own direction, and never read as anything but text. `exact` keeps the spaces of the name as they are (the name of a
 * folder: two folders of one folder may differ by them, and are shown as they are).
 */
function Plain({ children, exact = false }: { children: string; exact?: boolean }) {
  return <bdi className={exact ? 'whitespace-pre-wrap' : undefined}>{children}</bdi>;
}

/**
 * What Beekeeper learned: how its tasks ended, what can be done to it (forget it) and, when it cannot be opened, why and the one thing that can be done. Nothing here holds a word of
 * what was asked: it is counts, and the kinds of work in the words of Beekeeper. What was done is told in words, in a status that a screen reader hears. It is asked for when this is
 * shown, and not before: `off` is learning being off while the user looks at what was kept, and `focusOnMount` is that look being asked for by pressing a button that this takes the place of.
 */
export function LearnedBody({ off, focusOnMount }: { off: boolean; focusOnMount: boolean }) {
  const controller = useController();
  const { memory } = useView();
  const { view, privateSession, failed, refresh } = useLearnedView();
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [said, setSaid] = useState<{
    n: number;
    text: string;
    tone: 'success' | 'warning';
    at: Place | null;
  } | null>(null);
  const root = useRef<HTMLElement>(null);
  /** Where the focus is to be put when the page shows what a request came to: the first of these that is there. */
  const [restore, setRestore] = useState<{ n: number; ids: readonly string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const now = useNow(60_000);

  useEffect(() => {
    if (focusOnMount) heading.current?.focus();
  }, [focusOnMount]);

  const tell = (text: string, tone: 'success' | 'warning', at: Place | null = null): void => {
    setSaid((before) => ({ n: (before?.n ?? 0) + 1, text, tone, at }));
  };

  // What a request came to is shown by asking again; once it is shown, the focus goes back to where the user acted (the line that they acted on, or a line next to it, or the heading of its list when no line is left),
  // and never to the heading of the whole section, which scrolls the page away from what they did. The focus is put without scrolling, and the place is then brought into view only if it is not: a line that moved in the
  // list (it was kept, and is among the decided now) may be far from where the user was.
  useEffect(() => {
    if (restore === null) return;
    const places = Array.from(root.current?.querySelectorAll<HTMLElement>('[data-focus-id]') ?? []);
    for (const id of restore.ids) {
      const there = places.find((place) => place.dataset['focusId'] === id);
      if (there !== undefined) {
        there.focus({ preventScroll: true });
        there.scrollIntoView?.({ block: 'nearest' });
        break;
      }
    }
    setRestore(null);
  }, [restore]);
  /** Shows what a request came to, and then puts the focus on the first of these places that is there. */
  const settle = (ids: readonly string[]): void => {
    void refresh().then(() => setRestore((before) => ({ n: (before?.n ?? 0) + 1, ids })));
  };

  const forget = async (what: 'outcomes' | 'usage' | 'prefs'): Promise<void> => {
    setBusy(true);
    try {
      const result = await controller.bridge.invoke('learned:forget', { what, confirm: true });
      const here: Place | null = what === 'prefs' ? { list: 'prefs', row: '' } : null;
      if (result.ok)
        tell(
          result.leftover === true ? LEFTOVER : 'Forgotten.',
          result.leftover === true ? 'warning' : 'success',
          here,
        );
      else tell(refusalInWords(result.reason, 'forget'), 'warning', here);
    } catch (error) {
      controller.report('learned:forget', error);
      tell('Beekeeper could not ask for that just now. Nothing was changed.', 'warning');
    } finally {
      setBusy(false);
      void refresh();
    }
  };

  const forgetOne = async (
    item:
      | { part: 'app'; key: string; kind: AppUse['kind'] }
      | { part: 'folder'; root: FolderUse['root']; parts: string[] },
  ): Promise<void> => {
    const here: Extract<Place, { list: 'usage' }> = {
      list: 'usage',
      row: item.part === 'app' ? 'apps' : 'folders',
    };
    // The place that the focus goes to when the line is gone: the line after it in the list, or the one before it when it was the last, and the heading only when no line is left.
    const next = around(
      item.part === 'app'
        ? (view?.usage.apps ?? []).map((one) => `usage:apps:${appIdOf(one)}`)
        : (view?.usage.folders ?? []).map((one) => `usage:folders:${folderIdOf(one)}`),
      item.part === 'app'
        ? `usage:apps:${appIdOf(item)}`
        : `usage:folders:${folderIdOf({ root: item.root, parts: item.parts })}`,
    );
    setBusy(true);
    try {
      const result = await controller.bridge.invoke('learned:forgetItem', item);
      if (result.ok)
        tell(
          result.leftover === true ? LEFTOVER : 'Forgotten.',
          result.leftover === true ? 'warning' : 'success',
          here,
        );
      else tell(refusalInWords(result.reason, 'forget'), 'warning', here);
    } catch (error) {
      controller.report('learned:forgetItem', error);
      tell('Beekeeper could not ask for that just now. Nothing was changed.', 'warning', here);
    } finally {
      setBusy(false);
      settle([...next, `usage:${here.row}`]);
    }
  };

  const prefer = async (request: PreferInput, before: PrefView['state']): Promise<void> => {
    // The line that was acted on; once the request is done, the line that it has become.
    const from = rowOfRequest(request, false);
    let row = from;
    const here = (): Place => ({ list: 'prefs', row });
    // Where the focus goes when the line that was acted on is gone (it was forgotten, or it was a suggestion of a browser that was remembered): a line that was next to it. A browser that is said no to
    // is a line of "no" after, which the focus finds before it looks for a neighbour.
    const next = neighborsOf(view?.prefs ?? [], from);
    setBusy(true);
    try {
      const result = await controller.bridge.invoke('learned:prefer', request);
      if (result.ok) {
        row = rowOfRequest(request, true);
        tell(
          result.leftover === true ? LEFTOVER : decidedInWords(request.op, before),
          result.leftover === true ? 'warning' : 'success',
          here(),
        );
      } else tell(refusalInWords(result.reason, 'keep'), 'warning', here());
    } catch (error) {
      controller.report('learned:prefer', error);
      tell('Beekeeper could not ask for that just now. Nothing was changed.', 'warning', here());
    } finally {
      setBusy(false);
      settle([`pref:${row}`, ...next.map((id) => `pref:${id}`), 'prefs']);
    }
  };

  /** The pointing out in the bar comes again as if it was never shown (ME-14): what is kept of when it came and what was said of it is forgotten; what was learned is not. */
  const showAgain = async (): Promise<void> => {
    const here: Place = { list: 'suggestions', row: 'suggestions' };
    setBusy(true);
    try {
      const result = await controller.bridge.invoke('learned:forget', {
        what: 'suggestions',
        confirm: true,
      });
      if (result.ok) {
        tell(
          result.leftover === true ? LEFTOVER : 'Suggestions can come again.',
          result.leftover === true ? 'warning' : 'success',
          here,
        );
      } else tell(refusalInWords(result.reason, 'forget'), 'warning', here);
    } catch (error) {
      controller.report('learned:forget', error);
      tell('Beekeeper could not ask for that just now. Nothing was changed.', 'warning', here);
    } finally {
      setBusy(false);
      settle(['suggestions']);
    }
  };

  /** Tidies now, and says in words what came of it: for the block of the tidying, which tells it under its own button. */
  const tidyNow = async (): Promise<Said> => {
    setBusy(true);
    try {
      const result = await controller.bridge.invoke('learned:tidy');
      if (!result.ok) return { text: refusalInWords(result.reason, 'tidy'), tone: 'warning' };
      const done = tidyInWords(result.did);
      return result.leftover === true
        ? { text: `${done} ${LEFTOVER}`, tone: 'warning' }
        : { text: done, tone: 'success' };
    } catch (error) {
      controller.report('learned:tidy', error);
      return { text: ASK_FAILED, tone: 'warning' };
    } finally {
      setBusy(false);
      void refresh();
    }
  };

  /** Forgets the log of the tidying, and says so: for the same block. */
  const clearLog = async (): Promise<ClearSaid> => {
    setBusy(true);
    try {
      const result = await controller.bridge.invoke('learned:forget', {
        what: 'log',
        confirm: true,
      });
      if (!result.ok) return { text: refusalInWords(result.reason, 'forget'), tone: 'warning' };
      return result.leftover === true
        ? { text: LEFTOVER, tone: 'warning', cleared: true }
        : { text: 'Cleared the list.', tone: 'success', cleared: true };
    } catch (error) {
      controller.report('learned:forget', error);
      return { text: ASK_FAILED, tone: 'warning' };
    } finally {
      setBusy(false);
      void refresh();
    }
  };

  const startFresh = async (): Promise<void> => {
    try {
      const result = await controller.bridge.invoke('learned:startFresh', { confirm: true });
      if (result.ok) tell('Started fresh. The old file was put aside, not deleted.', 'success');
      else tell(refusalInWords(result.reason, 'start'), 'warning');
    } catch (error) {
      controller.report('learned:startFresh', error);
      tell('Beekeeper could not ask for that just now. Nothing was changed.', 'warning');
    } finally {
      void refresh();
    }
  };

  /** Whether the log of the tidying holds a line of one of these actions: what is forgotten takes its lines with it, so a part with such lines left can still be forgotten. */
  const logHolds = (actions: readonly TidyAction[]): boolean =>
    view?.tidy.log.some((line) => actions.includes(line.action)) === true;

  return (
    <section ref={root} aria-labelledby={headingId} className="flex flex-col gap-3">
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
            {view.problem === null ? null : (
              <InlineNotice tone="warning" live>
                {PROBLEM_WORDS[view.problem]}
              </InlineNotice>
            )}
            {view.leftover ? (
              <InlineNotice tone="warning" live>
                {LEFTOVER}
              </InlineNotice>
            ) : null}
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
            <EarlierMonths months={view.outcomes.earlier} />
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
                disabled={
                  busy ||
                  privateSession ||
                  (view.outcomes.total === 0 && !logHolds(['folded', 'expired-months']))
                }
                onConfirm={() => forget('outcomes')}
              />
            </div>
            <UsageLists
              view={view.usage}
              now={now}
              nothingToForget={
                view.usage.appTotal === 0 &&
                view.usage.folderTotal === 0 &&
                !logHolds(['expired-apps', 'expired-picks', 'expired-folders'])
              }
              disabled={busy || privateSession}
              onForgetOne={(item) => void forgetOne(item)}
              onForgetAll={() => forget('usage')}
              said={
                said?.at?.list === 'usage'
                  ? { row: said.at.row, text: said.text, tone: said.tone }
                  : null
              }
            />
            <PrefsList
              prefs={view.prefs}
              learning={!off}
              memoryOn={memory.enabled}
              disabled={busy || privateSession}
              onPrefer={(request, before) => void prefer(request, before)}
              onForgetAll={() => forget('prefs')}
              said={
                said?.at?.list === 'prefs'
                  ? { row: said.at.row, text: said.text, tone: said.tone }
                  : null
              }
            />
            <section aria-label="Suggestions in the bar">
              <h3
                data-focus-id="suggestions"
                tabIndex={-1}
                className="mb-1 text-[12px] font-semibold text-fg-muted"
              >
                Suggestions in the bar
              </h3>
              <SaidUnder said={said?.at?.list === 'suggestions' ? said : null} />
              <HintWords
                {...suggestionsInWords(memory.suggestions, view.suggestions, now, memory.learn)}
              />
              <Button
                size="sm"
                disabled={busy || privateSession || !view.suggestions.kept}
                onClick={() => void showAgain()}
              >
                Show suggestions again
              </Button>
            </section>
            <TidyUp
              tidy={view.tidy}
              now={now}
              off={off}
              disabled={busy || privateSession}
              onTidy={tidyNow}
              onClear={clearLog}
            />
          </>
        )}
        <p
          role="status"
          aria-label="What was done"
          aria-live="polite"
          className={
            said === null || said.at !== null ? 'sr-only' : 'text-[13px] leading-5 text-fg'
          }
        >
          {said?.text ?? ''}
        </p>
      </div>
    </section>
  );
}

/** How many months are shown at first: all of them when the user asks. */
const MONTHS_SHOWN = 6;

/** The tasks that were folded into totals (ME-13): one line for each month, the newest first, in words that Beekeeper makes. */
function EarlierMonths({ months }: { months: LearnedView['outcomes']['earlier'] }) {
  const [all, setAll] = useState(false);
  if (months.length === 0) return null;
  const shown = all ? months : months.slice(0, MONTHS_SHOWN);
  return (
    <div>
      <h3 className="mb-1 text-[12px] font-semibold text-fg-muted">Earlier months, as totals</h3>
      <ul aria-label="Earlier months, as totals" className="flex flex-col gap-1.5">
        {shown.map((one) => (
          <li key={one.month} className="text-[13px] leading-5 text-fg">
            {monthInWords(one.month)}: {pluralize(one.total, 'task')}:{' '}
            {tallyInWords(one.succeeded, one.failed, one.cancelled)}.
          </li>
        ))}
      </ul>
      {months.length > MONTHS_SHOWN ? (
        <div className="mt-1">
          <Button size="sm" onClick={() => setAll(!all)}>
            {all ? 'Show fewer months' : `Show all ${months.length} months`}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** The words that an app was picked for when Beekeeper asked which one was meant, in words that are shown as text: they are forgotten with the app. */
function PickedFor({ picks }: { picks: readonly Choice[] }) {
  if (picks.length === 0) return null;
  return (
    <span className="block text-fg-muted">
      Picked when you said{' '}
      {picks.map((pick, index) => (
        <Fragment key={pick.query}>
          {index > 0 ? '; ' : ''}“<Plain>{pick.query}</Plain>”: {timesInWords(pick.count)}
        </Fragment>
      ))}
      .
    </span>
  );
}

/** One short line of what is said of the hints in the bar, with the longer words behind "More". */
function HintWords({ line, more }: { line: string; more?: string }) {
  return (
    <div className="mb-2">
      <p className="text-[13px] leading-5 text-fg">{line}</p>
      {more === undefined ? null : <More about="suggestions in the bar">{more}</More>}
    </div>
  );
}

/** What was done with a counter, under the heading of its list, kept in view while the list is (see `KEPT_IN_VIEW`). */
function SaidUnder({ said }: { said: { text: string; tone: 'success' | 'warning' } | null }) {
  if (said === null) return null;
  return (
    <p className={`${KEPT_IN_VIEW} ${said.tone === 'warning' ? 'text-danger' : 'text-success'}`}>
      {said.text}
    </p>
  );
}

interface UsageListsProps {
  view: LearnedView['usage'];
  now: number;
  /** Nothing is counted, and no line of the log is left of what was: there is nothing to forget. */
  nothingToForget: boolean;
  disabled: boolean;
  onForgetOne: (
    item:
      | { part: 'app'; key: string; kind: AppUse['kind'] }
      | { part: 'folder'; root: FolderUse['root']; parts: string[] },
  ) => void;
  onForgetAll: () => Promise<void>;
  /** What was done with a counter, said under the heading of its list, where the focus is put. */
  said: { row: 'apps' | 'folders'; text: string; tone: 'success' | 'warning' } | null;
}

/** The apps that are opened and the folders that are used, as counters: the names are what a program or a folder chose, shown as text and never as anything else. */
function UsageLists({
  view,
  now,
  nothingToForget,
  disabled,
  onForgetOne,
  onForgetAll,
  said,
}: UsageListsProps) {
  const { apps, choices, folders } = view;
  // A window shows the most used at first, and all that is counted when the user asks: every one of them can be forgotten.
  const [allApps, setAllApps] = useState(false);
  const [allFolders, setAllFolders] = useState(false);
  const shownApps = allApps ? apps : apps.slice(0, USAGE_LIMITS.shown);
  const shownFolders = allFolders ? folders : folders.slice(0, USAGE_LIMITS.shown);
  return (
    <>
      <div>
        <h3
          data-focus-id="usage:apps"
          tabIndex={-1}
          className="mb-1 text-[12px] font-semibold text-fg-muted"
        >
          Apps that you open
        </h3>
        <SaidUnder said={said?.row === 'apps' ? said : null} />
        {apps.length === 0 ? (
          <p className="text-[13px] leading-5 text-fg-muted">
            No app has been counted yet. Apps that you ask Beekeeper to open are counted here.
          </p>
        ) : (
          <>
            <ul aria-label="Apps that you open" className="flex flex-col gap-1.5">
              {shownApps.map((app) => (
                <li
                  key={appIdOf(app)}
                  data-focus-id={`usage:apps:${appIdOf(app)}`}
                  tabIndex={-1}
                  className="flex items-start gap-3 text-[13px] leading-5 text-fg [overflow-wrap:anywhere]"
                >
                  <span className="min-w-0 flex-1">
                    <Plain>{app.name}</Plain>: {timesInWords(app.count)}, last{' '}
                    <time dateTime={isoOf(app.last)}>{howLongAgo(app.last, now)}</time>.
                    <PickedFor
                      picks={choices.filter(
                        (choice) => choice.key === app.key && choice.kind === app.kind,
                      )}
                    />
                  </span>
                  <Button
                    size="sm"
                    aria-label={`Forget the count of ${app.name}`}
                    disabled={disabled}
                    onClick={() => onForgetOne({ part: 'app', key: app.key, kind: app.kind })}
                  >
                    Forget
                  </Button>
                </li>
              ))}
            </ul>
            {apps.length > USAGE_LIMITS.shown ? (
              <div className="mt-1 flex flex-wrap items-center gap-2 text-[12px] leading-[18px] text-fg-muted">
                <span>
                  {allApps
                    ? `All ${apps.length} that are counted.`
                    : `The ${USAGE_LIMITS.shown} that you open most, of ${apps.length}.`}
                </span>
                <Button size="sm" onClick={() => setAllApps(!allApps)}>
                  {allApps ? 'Show fewer apps' : `Show all ${apps.length} apps`}
                </Button>
              </div>
            ) : null}
          </>
        )}
      </div>
      <div>
        <h3
          data-focus-id="usage:folders"
          tabIndex={-1}
          className="mb-1 text-[12px] font-semibold text-fg-muted"
        >
          Folders that hold the files that you open
        </h3>
        <SaidUnder said={said?.row === 'folders' ? said : null} />
        {folders.length === 0 ? (
          <>
            <p className="text-[13px] leading-5 text-fg-muted">No folder has been counted yet.</p>
            <More about="counted folders">
              Folders of your documents, desktop, downloads and pictures are counted when Beekeeper
              opens or shows a file in them.
            </More>
          </>
        ) : (
          <>
            <ul aria-label="Folders that you use" className="flex flex-col gap-1.5">
              {shownFolders.map((folder) => (
                <li
                  key={folderIdOf(folder)}
                  data-focus-id={`usage:folders:${folderIdOf(folder)}`}
                  tabIndex={-1}
                  className="flex items-start gap-3 text-[13px] leading-5 text-fg [overflow-wrap:anywhere]"
                >
                  <span className="min-w-0 flex-1">
                    <Plain exact>{pathInWords(folder.root, folder.parts)}</Plain>:{' '}
                    {timesInWords(folder.count)}, last{' '}
                    <time dateTime={isoOf(folder.last)}>{howLongAgo(folder.last, now)}</time>.
                  </span>
                  <Button
                    size="sm"
                    aria-label={`Forget the count of ${pathInWords(folder.root, folder.parts)}`}
                    disabled={disabled}
                    onClick={() =>
                      onForgetOne({ part: 'folder', root: folder.root, parts: [...folder.parts] })
                    }
                  >
                    Forget
                  </Button>
                </li>
              ))}
            </ul>
            {folders.length > USAGE_LIMITS.shown ? (
              <div className="mt-1 flex flex-wrap items-center gap-2 text-[12px] leading-[18px] text-fg-muted">
                <span>
                  {allFolders
                    ? `All ${folders.length} that are counted.`
                    : `The ${USAGE_LIMITS.shown} that you use most, of ${folders.length}.`}
                </span>
                <Button size="sm" onClick={() => setAllFolders(!allFolders)}>
                  {allFolders ? 'Show fewer folders' : `Show all ${folders.length} folders`}
                </Button>
              </div>
            ) : null}
          </>
        )}
      </div>
      <div>
        <InlineConfirm
          label="Forget what Beekeeper counted"
          icon="trash-can"
          question="Forget the counts of your apps and folders? This cannot be undone."
          confirmLabel="Forget"
          disabled={disabled || nothingToForget}
          onConfirm={onForgetAll}
        />
      </div>
    </>
  );
}
