import { useState, type ReactNode } from 'react';
import { Button } from '@renderer/components/Button';
import { More } from '@renderer/components/More';
import { InlineConfirm } from '@renderer/settings/sections/memory/InlineConfirm';
import type { AppPrefView, PrefView } from '@shared/hive/extras/prefs';
import type { AppKind } from '@shared/hive/extras/usage';
import { around } from './places';

/** What the page asks to do with a preference, as the channel takes it. */
export type PreferInput =
  | { op: 'use' | 'decline'; subject: string; key: string; kind: AppKind }
  | { op: 'forget'; id: string }
  | { op: 'rememberBrowser' | 'declineBrowser'; value: string };

/** What was done with a preference, said where the user acted: in the line that they acted on (or under the heading of the list when that line is gone). */
export interface PrefSaid {
  /** The id of the line that was acted on. */
  row: string;
  text: string;
  tone: 'success' | 'warning';
}

/**
 * The id of the line that a request is about once it is `done`, as the line is called then: a browser that is said no to
 * is the line of the browser that was said no to, and one that could not be is the suggestion still.
 */
export function rowOfRequest(request: PreferInput, done: boolean): string {
  switch (request.op) {
    case 'use':
    case 'decline':
      return `app:${request.subject}`;
    case 'forget':
      return request.id === 'browser' ? 'browser:off' : request.id;
    case 'rememberBrowser':
      return 'browser:suggested';
    case 'declineBrowser':
      return done ? 'browser:off' : 'browser:suggested';
  }
}

/**
 * The name of a line, for what is said in it and for the place that the focus is put back on: the id of an app preference, and for a browser the state of the line, since there are two such lines at most (one that
 * the user said no to, and one that is suggested) and each has its own words, its own buttons and its own place.
 */
export function rowOf(pref: PrefView): string {
  return pref.kind === 'browser' ? `browser:${pref.state}` : pref.id;
}

/** The names of the lines that are next to a line, the one after it first, as the list has them now: where the focus goes when the line that was acted on is gone. */
export function neighborsOf(prefs: readonly PrefView[], row: string): string[] {
  return around(prefs.map(rowOf), row);
}

/**
 * The key of a line: its id, which stays the same when the line is kept or changed, so that it is the same element and keeps the focus. The same words may be in two lines (an app that the user said
 * no to, and another that is suggested for them): the second of them has a key of its own.
 */
function lineKey(prefs: readonly PrefView[], index: number): string {
  const line = prefs[index];
  const before = prefs.slice(0, index).filter((pref) => pref.id === line?.id).length;
  return before === 0 ? (line?.id ?? '') : `${line?.id ?? ''}#${before + 1}`;
}

/**
 * What was done with a line that is gone is said under the heading of its list, and stays in view while the list is on the screen: the line that has the focus then may be far
 * below the heading (a forget of the last of a long list), where the words would be out of sight (c-ui 080921 F3).
 */
export const KEPT_IN_VIEW =
  'sticky top-2 z-10 mb-2 w-fit max-w-full rounded-md border border-border bg-surface-solid px-2 py-1 text-[13px] leading-5 shadow-sm';

/** What was done in a line: the words of the result, where the user is looking. */
function Said({ said }: { said: PrefSaid | null }): ReactNode {
  if (said === null) return null;
  return (
    <span className={said.tone === 'warning' ? 'text-danger' : 'text-success'}>{said.text}</span>
  );
}

/** A name that a program or the user's own words made is shown as text of its own direction, and never read as anything but text. */
function Plain({ children }: { children: string }) {
  return <bdi>{children}</bdi>;
}

const QUOTED = (words: string) => (
  <>
    {'\u201C'}
    <Plain>{words}</Plain>
    {'\u201D'}
  </>
);

/** How often, in words: "4 of the 5 times that you were asked". */
function evidenceInWords(picked: number, of: number): string {
  return picked === of
    ? `${picked === 1 ? 'the only time' : `all ${picked} times`} that you were asked`
    : `${picked} of the ${of} times that you were asked`;
}

interface RowProps {
  disabled: boolean;
  /** What the user asked, and what it was before they asked. */
  onPrefer: (request: PreferInput, before: PrefView['state']) => void;
  /** What was done with this line, when the user acted on it. */
  said: PrefSaid | null;
}

/** One preference about an app for some words: what was noticed or decided, and what the user may do about it. The apps that can be put in its place are the ones that the words were picked for. */
function AppPrefRow({
  pref,
  learning,
  disabled,
  onPrefer,
  said,
}: RowProps & { pref: AppPrefView; learning: boolean }) {
  // What the user chose in the box is theirs for the line as it is: a line that became another (it was kept, or changed) begins with its own app shown. The line is the same element all the same, so
  // that the focus that is put on it stays and what is said in it is not lost.
  const shown = `${pref.app.kind}:${pref.app.key}`;
  const identity = `${pref.state}:${shown}`;
  const [picked, setPicked] = useState<{ identity: string; value: string } | null>(null);
  const chosen = picked?.identity === identity ? picked.value : shown;
  const choice = pref.candidates.find((one) => `${one.kind}:${one.key}` === chosen) ?? pref.app;
  const sameAsShown = choice.key === pref.app.key && choice.kind === pref.app.kind;
  // Use it and Change take the app that the box shows; Stop using it and Not this are about the app that is shown in the sentence (the one that is kept, or suggested), whichever app the box shows.
  const request = (op: 'use' | 'decline'): PreferInput => {
    const app = op === 'use' ? choice : pref.app;
    return { op, subject: pref.subject, key: app.key, kind: app.kind };
  };
  return (
    <li
      data-focus-id={`pref:${pref.id}`}
      tabIndex={-1}
      className="flex flex-col gap-1.5 text-[13px] leading-5 text-fg [overflow-wrap:anywhere]"
    >
      <span>
        {pref.state === 'suggested' ? (
          <>
            When you say {QUOTED(pref.subject)}, you pick <Plain>{pref.app.name}</Plain>
            {pref.evidence === null
              ? ''
              : ` (${evidenceInWords(pref.evidence.picked, pref.evidence.of)})`}
            .
          </>
        ) : pref.state === 'on' ? (
          <>
            When you say {QUOTED(pref.subject)}, Beekeeper opens <Plain>{pref.app.name}</Plain>{' '}
            without asking
            {pref.evidence === null
              ? ''
              : ` (you picked it ${evidenceInWords(pref.evidence.picked, pref.evidence.of)})`}
            .{learning ? '' : ' It is not used while learning is off.'}
          </>
        ) : (
          <>
            You said no to <Plain>{pref.app.name}</Plain> for {QUOTED(pref.subject)}.
          </>
        )}
      </span>
      <span className="flex flex-wrap items-center gap-2">
        {pref.candidates.length > 1 ? (
          <select
            aria-label={`The app to open for \u201C${pref.subject}\u201D`}
            className="max-w-full min-w-0 rounded-md border border-border bg-transparent px-2 py-1 text-[13px] text-fg"
            value={chosen}
            disabled={disabled}
            onChange={(event) => setPicked({ identity, value: event.target.value })}
          >
            {pref.candidates.map((one) => (
              <option key={`${one.kind}:${one.key}`} value={`${one.kind}:${one.key}`}>
                {one.name}
              </option>
            ))}
          </select>
        ) : null}
        {pref.state === 'on' && sameAsShown ? null : (
          <Button
            size="sm"
            aria-label={`${pref.state === 'on' ? 'Change to' : 'Use'} ${choice.name} for \u201C${pref.subject}\u201D`}
            disabled={disabled}
            onClick={() => onPrefer(request('use'), pref.state)}
          >
            {pref.state === 'on' ? 'Change' : 'Use it'}
          </Button>
        )}
        {pref.state === 'off' ? null : (
          <Button
            size="sm"
            aria-label={`${pref.state === 'on' ? 'Stop using' : 'Not'} ${pref.app.name} for \u201C${pref.subject}\u201D`}
            disabled={disabled}
            onClick={() => onPrefer(request('decline'), pref.state)}
          >
            {pref.state === 'on' ? 'Stop using it' : 'Not this'}
          </Button>
        )}
        {pref.state === 'suggested' ? null : (
          <Button
            size="sm"
            aria-label={`Forget what you decided for \u201C${pref.subject}\u201D`}
            disabled={disabled}
            onClick={() => onPrefer({ op: 'forget', id: pref.id }, pref.state)}
          >
            Forget
          </Button>
        )}
      </span>
      <Said said={said} />
    </li>
  );
}

interface PrefsListProps {
  prefs: readonly PrefView[];
  /** The learning switch is on: what the user kept is used. */
  learning: boolean;
  /** The memory is on: a browser can be remembered. */
  memoryOn: boolean;
  /** Something is under way, or a private session is on: nothing can be changed now. */
  disabled: boolean;
  onPrefer: (request: PreferInput, before: PrefView['state']) => void;
  onForgetAll: () => Promise<void>;
  /** What was done with a preference or with all of them, said where the user acted. */
  said: PrefSaid | null;
}

/**
 * What Beekeeper noticed of how the user likes to have things done, by two plain rules that are told here, and what the user decided of it. Nothing that was noticed is used until the user says so:
 * an app that they keep for some words is opened for those words without being asked (and the card says why); a browser is remembered, as the memory remembers it when they say it in words.
 */
export function PrefsList({
  prefs,
  learning,
  memoryOn,
  disabled,
  onPrefer,
  onForgetAll,
  said,
}: PrefsListProps) {
  const decided = prefs.filter((pref) => pref.state !== 'suggested').length;
  // What was done with a line that is gone (it was forgotten) is said under the heading, where the focus is.
  const lineKnown = said !== null && prefs.some((pref) => rowOf(pref) === said.row);
  const saidOf = (row: string): PrefSaid | null => (said?.row === row ? said : null);
  return (
    <div>
      <h3
        data-focus-id="prefs"
        tabIndex={-1}
        className="mb-1 text-[12px] font-semibold text-fg-muted"
      >
        What Beekeeper noticed
      </h3>
      <div className="mb-2">
        <p className="text-[12px] leading-[18px] text-fg-muted">
          From what you picked before. You approve each one.
        </p>
        <More about="what was noticed">
          Beekeeper suggests an app for some words when it asked you which app you meant at least 3
          times and you picked the same one in at least 4 of every 5 of them. It suggests a browser
          when you opened browsers at least 5 times, one of them in at least 4 of every 5, and no
          browser is remembered. Nothing is used until you say so.
        </More>
      </div>
      {lineKnown || said === null ? null : (
        <p className={KEPT_IN_VIEW}>
          <Said said={said} />
        </p>
      )}
      {prefs.length === 0 ? (
        <p className="text-[13px] leading-5 text-fg-muted">
          Nothing has been noticed yet that is worth a suggestion.
        </p>
      ) : (
        <ul aria-label="What Beekeeper noticed" className="flex flex-col gap-3">
          {prefs.map((pref, index) =>
            pref.kind === 'app' ? (
              <AppPrefRow
                key={lineKey(prefs, index)}
                pref={pref}
                learning={learning}
                disabled={disabled}
                onPrefer={onPrefer}
                said={saidOf(pref.id)}
              />
            ) : (
              <li
                key={rowOf(pref)}
                data-focus-id={`pref:${rowOf(pref)}`}
                tabIndex={-1}
                className="flex flex-col gap-1.5 text-[13px] leading-5 text-fg [overflow-wrap:anywhere]"
              >
                <span>
                  {pref.state === 'suggested' ? (
                    <>
                      The browser that you open most seems to be <Plain>{pref.browser}</Plain>
                      {pref.evidence === null
                        ? ''
                        : ` (${pref.evidence.opened} of the ${pref.evidence.of} times that you opened a browser)`}
                      , and Beekeeper does not know which browser is yours.
                      {memoryOn
                        ? ' Remembering it adds a memory like any other: the assistant may use it, and you can forget it in the list of memories above.'
                        : ' Turn on the memory above to remember it.'}
                    </>
                  ) : (
                    <>
                      You said no to <Plain>{pref.browser}</Plain> as your browser.
                    </>
                  )}
                </span>
                <span className="flex flex-wrap items-center gap-2">
                  {pref.state === 'suggested' ? (
                    <>
                      <Button
                        size="sm"
                        aria-label={`Remember ${pref.browser} as my browser`}
                        disabled={disabled || !memoryOn}
                        onClick={() =>
                          onPrefer({ op: 'rememberBrowser', value: pref.browser }, pref.state)
                        }
                      >
                        Remember it as my browser
                      </Button>
                      <Button
                        size="sm"
                        aria-label={`Not ${pref.browser} as my browser`}
                        disabled={disabled}
                        onClick={() =>
                          onPrefer({ op: 'declineBrowser', value: pref.browser }, pref.state)
                        }
                      >
                        Not this
                      </Button>
                    </>
                  ) : (
                    <Button
                      size="sm"
                      aria-label={`Forget that you said no to ${pref.browser} as your browser`}
                      disabled={disabled}
                      onClick={() => onPrefer({ op: 'forget', id: pref.id }, pref.state)}
                    >
                      Forget
                    </Button>
                  )}
                </span>
                <Said said={saidOf(rowOf(pref))} />
              </li>
            ),
          )}
        </ul>
      )}
      <div className="mt-2">
        <InlineConfirm
          label="Forget what I decided"
          icon="trash-can"
          question="Forget what you decided of these suggestions? This cannot be undone."
          confirmLabel="Forget"
          disabled={disabled || decided === 0}
          onConfirm={onForgetAll}
        />
      </div>
    </div>
  );
}
