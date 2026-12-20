import { useEffect, useMemo, useRef, useState } from 'react';
import { isActionKind } from '@shared/guardian/actions';
import type { ActionTarget, Decision } from '@shared/guardian/policy';
import { SelectField, SettingRow, SettingsGroup, StatusPill } from '@renderer/components/forms';
import { useController, useSettingsStore } from '../../context';
import { KIND_OPTIONS, verdictPresentation } from '../../lib/guardian';

const PREVIEW_DELAY_MS = 250;
const INPUT_CLASS =
  'h-9 min-w-0 rounded-control border border-line bg-sunken px-3 text-[14px] text-fg placeholder:text-fg-faint';

type Answer = { decision: Decision } | { error: string };
/** What Guardian said and the question that it was asked: an answer is shown only for the question that is on the page. */
type Outcome = { question: string; answer: Answer } | null;

/** "Try it": asks Guardian what it would do with a step, right now. Nothing is run or recorded. */
export function PreviewGroup() {
  const controller = useController();
  const [kind, setKind] = useState('input.click');
  const [app, setApp] = useState('');
  const [title, setTitle] = useState('');
  const [label, setLabel] = useState('');
  const [path, setPath] = useState('');
  const [passwordField, setPasswordField] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const latest = useRef(0);
  const fileStep = kind.startsWith('file.');
  // What Guardian holds: only a change that main has confirmed is one it answers by. A change that is still being
  // saved is not asked about yet, and a change in another section is none of its business.
  const rules = useSettingsStore((state) => JSON.stringify(state.committed?.guardian ?? null));

  const target = useMemo<ActionTarget>(
    () => ({
      ...(app.trim() === '' ? {} : { app: app.trim() }),
      ...(title.trim() === '' ? {} : { title: title.trim() }),
      ...(label.trim() === '' ? {} : { label: label.trim() }),
      ...(!fileStep || path.trim() === '' ? {} : { path: path.trim() }),
      ...(passwordField ? { passwordField: true } : {}),
    }),
    [app, title, label, path, passwordField, fileStep],
  );
  const question = useMemo(() => JSON.stringify({ kind, target, rules }), [kind, target, rules]);

  useEffect(() => {
    if (!isActionKind(kind)) return undefined;
    latest.current += 1;
    const request = latest.current;
    const timer = window.setTimeout(() => {
      controller.bridge
        .invoke('guardian:preview', {
          kind,
          ...(Object.keys(target).length === 0 ? {} : { target }),
        })
        .then((decision) => {
          if (latest.current === request) setOutcome({ question, answer: { decision } });
        })
        .catch((error: unknown) => {
          controller.report('guardian:preview', error);
          if (latest.current === request) {
            setOutcome({
              question,
              answer: { error: 'Guardian could not answer right now. Try again in a moment.' },
            });
          }
        });
    }, PREVIEW_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [controller, question, kind, target]);

  // The answer to an earlier question is not shown for a new one, whatever it said: a step that was allowed under the old
  // settings is not shown as allowed while the new settings are being asked.
  const answer = outcome !== null && outcome.question === question ? outcome.answer : null;
  const decision = answer !== null && 'decision' in answer ? answer.decision : null;
  const presentation = decision === null ? null : verdictPresentation(decision);

  return (
    <SettingsGroup
      title="Try it"
      footer="Nothing is run or recorded. This only asks Guardian what it would do with a step, with your settings as they are now."
    >
      <SettingRow
        label="A step"
        description="Pick a kind of step and, if you like, what it touches."
        stacked
      >
        <div className="flex flex-wrap items-center gap-2">
          <SelectField
            label="Kind of step"
            value={kind}
            options={KIND_OPTIONS}
            onChange={setKind}
          />
          <input
            type="text"
            aria-label="Program it touches"
            placeholder="Program, e.g. notepad"
            value={app}
            maxLength={260}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => setApp(event.target.value)}
            className={`${INPUT_CLASS} w-[190px]`}
          />
          <input
            type="text"
            aria-label="Window title"
            placeholder="Window title"
            value={title}
            maxLength={300}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => setTitle(event.target.value)}
            className={`${INPUT_CLASS} w-[190px]`}
          />
          <input
            type="text"
            aria-label="Button or control text"
            placeholder="Button text, e.g. Send"
            value={label}
            maxLength={200}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => setLabel(event.target.value)}
            className={`${INPUT_CLASS} w-[190px]`}
          />
          {fileStep ? (
            <input
              type="text"
              aria-label="File or folder"
              placeholder="C:\Users\you\Documents\report.docx"
              value={path}
              maxLength={1024}
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => setPath(event.target.value)}
              className={`${INPUT_CLASS} w-[320px]`}
            />
          ) : null}
          <label className="flex items-center gap-2 text-[13px] text-fg-muted">
            <input
              type="checkbox"
              checked={passwordField}
              onChange={(event) => setPasswordField(event.target.checked)}
              className="size-4 cursor-pointer accent-accent"
            />
            It is a password field
          </label>
        </div>
      </SettingRow>
      <SettingRow
        label="Guardian says"
        status={
          presentation === null ? undefined : (
            <StatusPill tone={presentation.tone}>{presentation.label}</StatusPill>
          )
        }
        description={
          <span role="status">
            {answer === null
              ? 'Asking...'
              : 'error' in answer
                ? answer.error
                : `${[answer.decision.message, ...answer.decision.warnings].join(' ')} Risk: ${answer.decision.risk}.`}
          </span>
        }
      />
    </SettingsGroup>
  );
}
