import { AnimatePresence, motion } from 'framer-motion';
import { useEffect, type MutableRefObject } from 'react';
import { IconButton } from '@renderer/components/Button';
import { Icon } from '@renderer/components/Icon';
import { Orb } from '@renderer/components/Orb';
import { Waveform } from '@renderer/components/Waveform';
import { spring } from '@renderer/motion/tokens';
import { useReduceMotion } from '@renderer/motion/useMotionPrefs';
import type { DictationPhase } from '@shared/ipc/types';
import { describePill, hintFor, languageBadge, languageName } from './copy';
import { usePillStore } from './store';

export interface PillController {
  levelRef: MutableRefObject<number>;
  /** The microphone button: finish and transcribe. */
  finishNow: () => void;
  /** The close button and Esc. */
  cancel: () => void;
}

interface LeadProps {
  phase: DictationPhase;
  levelRef: MutableRefObject<number>;
  /** The tooltip of the microphone. */
  hint: string;
  onFinish: () => void;
}

/** The round control on the left: the live microphone while listening, then the outcome. */
function Lead({ phase, levelRef, hint, onFinish }: LeadProps) {
  const base = 'grid h-10 w-10 shrink-0 place-items-center rounded-full';
  switch (phase) {
    case 'listening':
      return (
        <button
          type="button"
          aria-label="Finish dictation"
          title={hint}
          onClick={onFinish}
          className={`${base} border border-accent bg-raised transition-colors duration-[var(--bk-dur-fast)] hover:bg-raised-hover`}
        >
          <Orb state="listening" size={28} levelRef={levelRef} decorative />
        </button>
      );
    case 'transcribing':
    case 'typing':
      return (
        <span className={`${base} border border-line bg-raised`} aria-hidden>
          <Orb state="thinking" size={28} decorative />
        </span>
      );
    case 'done':
      return (
        <span className={`${base} bg-success/15 text-success`} aria-hidden>
          <Icon name="check" size={22} strokeWidth={2.2} />
        </span>
      );
    case 'error':
      return (
        <span className={`${base} bg-danger/15 text-danger`} aria-hidden>
          <Icon name="warning" size={20} />
        </span>
      );
    case 'cancelled':
      return (
        <span className={`${base} bg-raised text-fg-muted`} aria-hidden>
          <Icon name="close" size={20} />
        </span>
      );
  }
}

export function Pill({ controller }: { controller: PillController }) {
  const reduceMotion = useReduceMotion();
  const state = usePillStore();
  const copy = describePill(state);
  const listening = state.phase === 'listening';
  const showWave = listening && state.speaking && !reduceMotion;
  const cancellable = listening || state.phase === 'transcribing';

  // The pill never has the keyboard focus (the main process cancels on Esc); this covers a focused one.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') controller.cancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [controller]);

  return (
    <div className="relative h-full w-full">
      <AnimatePresence>
        {state.visible ? (
          <motion.div
            key={state.session}
            data-testid="dictation-pill"
            data-phase={state.phase}
            role="status"
            aria-live="polite"
            className="absolute inset-[10px] text-fg"
            initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 10, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 6, scale: 0.98 }}
            transition={spring.snappy}
          >
            {listening ? <div className="bk-ring" aria-hidden /> : null}
            {/* Opaque: a see-through window cannot blur what is behind it, which would show through. */}
            <div className="relative flex h-full items-center gap-2.5 rounded-full border border-line bg-surface-solid pr-1.5 pl-2 shadow-soft">
              <Lead
                phase={state.phase}
                levelRef={controller.levelRef}
                hint={hintFor(state.hotkey)}
                onFinish={() => controller.finishNow()}
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <p
                    data-testid="pill-title"
                    className={`text-[14px] leading-5 font-semibold ${
                      showWave ? 'shrink-0' : 'min-w-0 flex-1'
                    } ${state.phase === 'error' ? 'line-clamp-2' : 'truncate'}`}
                  >
                    {copy.title}
                  </p>
                  {showWave ? (
                    <div className="min-w-0 flex-1">
                      <Waveform levelRef={controller.levelRef} active height={22} bars={14} />
                    </div>
                  ) : null}
                  {listening && state.language !== 'auto' ? (
                    // The tint lies on an opaque fill of its own, so the text holds 4.5:1 whatever the accent is.
                    <span className="shrink-0 rounded-full bg-surface-solid">
                      <span
                        data-testid="pill-language"
                        title={languageName(state.language)}
                        className="block rounded-full border border-accent bg-accent/15 px-2 text-[11px] leading-5 font-semibold text-accent-text"
                      >
                        {languageBadge(state.language)}
                      </span>
                    </span>
                  ) : null}
                </div>
                {copy.subtitle ? (
                  <p
                    data-testid="pill-subtitle"
                    className="line-clamp-2 text-[11px] leading-[14px] text-fg-muted"
                  >
                    {copy.subtitle}
                  </p>
                ) : null}
              </div>
              {cancellable ? (
                <IconButton
                  icon="close"
                  size="sm"
                  label="Cancel dictation"
                  onClick={() => controller.cancel()}
                />
              ) : null}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
