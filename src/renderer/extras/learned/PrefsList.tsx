import { useState } from 'react';
import { Button } from '@renderer/components/Button';
import { InlineConfirm } from '@renderer/settings/sections/memory/InlineConfirm';
import type { AppPrefView, PrefView } from '@shared/hive/extras/prefs';
import type { AppKind } from '@shared/hive/extras/usage';

/** What the page asks to do with a preference, as the channel takes it. */
export type PreferInput =
  | { op: 'use' | 'decline'; subject: string; key: string; kind: AppKind }
  | { op: 'forget'; id: string }
  | { op: 'rememberBrowser' | 'declineBrowser'; value: string };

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
  onPrefer: (request: PreferInput) => void;
}

/** One preference about an app for some words: what was noticed or decided, and what the user may do about it. The apps that can be put in its place are the ones that the words were picked for. */
function AppPrefRow({
  pref,
  learning,
  disabled,
  onPrefer,
}: RowProps & { pref: AppPrefView; learning: boolean }) {
  const [chosen, setChosen] = useState(`${pref.app.kind}:${pref.app.key}`);
  const choice = pref.candidates.find((one) => `${one.kind}:${one.key}` === chosen) ?? pref.app;
  const sameAsShown = choice.key === pref.app.key && choice.kind === pref.app.kind;
  const request = (op: 'use' | 'decline'): PreferInput => ({
    op,
    subject: pref.subject,
    key: choice.key,
    kind: choice.kind,
  });
  return (
    <li className="flex flex-col gap-1.5 text-[13px] leading-5 text-fg [overflow-wrap:anywhere]">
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
            className="rounded-md border border-border bg-transparent px-2 py-1 text-[13px] text-fg"
            value={chosen}
            disabled={disabled}
            onChange={(event) => setChosen(event.target.value)}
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
            onClick={() => onPrefer(request('use'))}
          >
            {pref.state === 'on' ? 'Change' : 'Use it'}
          </Button>
        )}
        {pref.state === 'off' ? null : (
          <Button
            size="sm"
            aria-label={`${pref.state === 'on' ? 'Stop using' : 'Not'} ${choice.name} for \u201C${pref.subject}\u201D`}
            disabled={disabled}
            onClick={() => onPrefer(request('decline'))}
          >
            {pref.state === 'on' ? 'Stop using it' : 'Not this'}
          </Button>
        )}
        {pref.state === 'suggested' ? null : (
          <Button
            size="sm"
            aria-label={`Forget what you decided for \u201C${pref.subject}\u201D`}
            disabled={disabled}
            onClick={() => onPrefer({ op: 'forget', id: pref.id })}
          >
            Forget
          </Button>
        )}
      </span>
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
  onPrefer: (request: PreferInput) => void;
  onForgetAll: () => Promise<void>;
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
}: PrefsListProps) {
  const decided = prefs.filter((pref) => pref.state !== 'suggested').length;
  return (
    <div>
      <h3 className="mb-1 text-[12px] font-semibold text-fg-muted">What Beekeeper noticed</h3>
      <p className="mb-2 text-[12px] leading-[18px] text-fg-muted">
        Beekeeper suggests an app for some words when it asked you which app you meant at least 3
        times and you picked the same one in at least 4 of every 5 of them. It suggests a browser
        when you opened browsers at least 5 times, one of them in at least 4 of every 5, and no
        browser is remembered. Nothing is used until you say so.
      </p>
      {prefs.length === 0 ? (
        <p className="text-[13px] leading-5 text-fg-muted">
          Nothing has been noticed yet that is worth a suggestion.
        </p>
      ) : (
        <ul aria-label="What Beekeeper noticed" className="flex flex-col gap-3">
          {prefs.map((pref) =>
            pref.kind === 'app' ? (
              <AppPrefRow
                key={`${pref.id}:${pref.state}:${pref.app.kind}:${pref.app.key}`}
                pref={pref}
                learning={learning}
                disabled={disabled}
                onPrefer={onPrefer}
              />
            ) : (
              <li
                key={`browser:${pref.state}:${pref.browser}`}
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
                        onClick={() => onPrefer({ op: 'rememberBrowser', value: pref.browser })}
                      >
                        Remember it as my browser
                      </Button>
                      <Button
                        size="sm"
                        aria-label={`Not ${pref.browser} as my browser`}
                        disabled={disabled}
                        onClick={() => onPrefer({ op: 'declineBrowser', value: pref.browser })}
                      >
                        Not this
                      </Button>
                    </>
                  ) : (
                    <Button
                      size="sm"
                      aria-label={`Forget that you said no to ${pref.browser} as your browser`}
                      disabled={disabled}
                      onClick={() => onPrefer({ op: 'forget', id: pref.id })}
                    >
                      Forget
                    </Button>
                  )}
                </span>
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
