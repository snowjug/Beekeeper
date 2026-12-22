import { useEffect, useRef } from 'react';
import { Button } from '@renderer/components/Button';
import { TRANSLATE_CODES, TRANSLATE_LANGUAGES, type TranslateCode } from '@shared/circle/translate';
import { useController } from '../context';
import { useCircleStore } from '../store';
import { onlyInResults } from './layout';
import { translatorWords } from './words';

/** "Translate here" under the text of the selection: the language, the model that would do it, and what came of it. */
export function TranslatePanel() {
  const controller = useController();
  const session = useCircleStore((state) => state.session);
  const ocr = useCircleStore((state) => state.ocr);
  const translate = useCircleStore((state) => state.translate);
  const chosen = useCircleStore((state) => state.translateTo);
  const translator = session?.translator ?? null;
  if (session === null || translator === null) return null;

  const language = chosen ?? session.translateTo;
  const working = translate.status === 'working';
  const done = translate.status === 'done' && translate.of === ocr.result;
  const hasText = ocr.status === 'done' && ocr.text !== '';

  return (
    <div className="mt-3 border-t border-line pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 text-[13px] text-fg-muted">
          Translate into
          <select
            value={language}
            disabled={working}
            onChange={(event) => controller.chooseLanguage(event.target.value as TranslateCode)}
            className="h-8 rounded-control border border-line bg-sunken px-2 text-[13px] text-fg *:bg-surface-solid"
          >
            {TRANSLATE_CODES.map((code) => (
              <option key={code} value={code} lang={code}>
                {TRANSLATE_LANGUAGES[code].own}
              </option>
            ))}
          </select>
        </label>
        {working ? (
          <Button key="stop" size="sm" icon="stop" onClick={() => controller.stopTranslation()}>
            Stop
          </Button>
        ) : (
          <Button
            key="go"
            size="sm"
            icon="translate"
            variant="primary"
            disabled={!hasText}
            onClick={() => void controller.translate()}
          >
            Translate here
          </Button>
        )}
      </div>
      <p className="mt-2 text-[12.5px] text-fg-muted">
        Draws an AI translation of the English text over the screen, {translatorWords(translator)}.
      </p>
      {working ? <p className="mt-1 text-[13px] text-fg-muted">Translating&hellip;</p> : null}
      {translate.status === 'error' ? (
        <p role="alert" className="mt-1 text-[13px] text-danger">
          {translate.message}
        </p>
      ) : null}
      {done ? <Translated /> : null}
    </div>
  );
}

/** The translations as one list, for reading and for a screen reader. */
function Translated() {
  const controller = useController();
  const translate = useCircleStore((state) => state.translate);
  const focusAsked = useCircleStore((state) => state.focusResults);
  const setFocusResults = useCircleStore((state) => state.setFocusResults);
  const heading = useRef<HTMLHeadingElement>(null);
  // The translation bar that asked for these results is gone: the keyboard goes to what it asked for.
  useEffect(() => {
    if (!focusAsked) return;
    heading.current?.focus();
    setFocusResults(false);
  }, [focusAsked, setFocusResults]);
  if (translate.status !== 'done') return null;
  const crowded = onlyInResults(translate.drawn);
  const notes = [
    translate.notice,
    translate.cut ? 'Some of it may be missing: the model ran out of room.' : undefined,
    translate.held > 0
      ? `${translate.held} piece${translate.held === 1 ? '' : 's'} that looked like a password, key or card number ${translate.held === 1 ? 'was' : 'were'} not sent.`
      : undefined,
    crowded > 0
      ? `${crowded} piece${crowded === 1 ? '' : 's'} did not fit over the screen, so ${crowded === 1 ? 'it is' : 'they are'} only listed here.`
      : undefined,
  ].filter((note) => note !== undefined);
  return (
    <div className="mt-2">
      <h3 ref={heading} tabIndex={-1} className="mb-1 text-[13px] font-semibold">
        AI translation into {TRANSLATE_LANGUAGES[translate.language].name}{' '}
        <span className="font-normal text-fg-muted">{translatorWords(translate.translator)}</span>
      </h3>
      <ul
        data-selectable="true"
        data-testid="circle-translated-text"
        className="max-h-48 overflow-y-auto text-[15px] leading-relaxed"
      >
        {translate.segments.map((segment, index) => {
          const text = translate.translations[index];
          return typeof text === 'string' ? (
            <li key={index} lang={translate.language} dir="auto">
              {text}
            </li>
          ) : (
            <li key={index} lang="en" className="text-fg-muted">
              {segment.text}
            </li>
          );
        })}
      </ul>
      {notes.map((note) => (
        <p key={note} className="mt-1 text-[13px] text-fg-muted">
          {note}
        </p>
      ))}
      <Button size="sm" icon="translate" className="mt-2" onClick={() => controller.showOnScreen()}>
        Show on the screen
      </Button>
    </div>
  );
}
