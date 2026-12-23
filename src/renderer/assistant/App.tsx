import { AnimatePresence, motion } from 'framer-motion';
import { useEffect, type MutableRefObject } from 'react';
import { parseAccelerator, releasesAccelerator } from '@shared/hotkeys';
import { Button } from '@renderer/components/Button';
import { Icon } from '@renderer/components/Icon';
import { barVariants } from '@renderer/motion/variants';
import { useAnnouncement } from './announcement';
import { AutoHeight } from './AutoHeight';
import { CardView } from './cards/CardView';
import { useController } from './context';
import { FocusChip } from './FocusChip';
import { HistoryPanel } from './HistoryPanel';
import { IdleHome } from './IdleHome';
import { InputBar } from './InputBar';
import { useAssistantStore } from './store';

export interface AppProps {
  levelRef: MutableRefObject<number>;
  onToggleListening: () => void;
  onToggleConversation: () => void;
}

const CONTENT_MAX_HEIGHT = 'calc(100vh - 72px - 140px)';

/**
 * Push-to-talk (spec 4.2): when enabled and listening started from the hotkey, letting go of the
 * hotkey sends the utterance. Windows only delivers key-up to the focused window, which the bar is
 * while it is open; the silence timeout remains the fallback if the key was already released.
 */
function usePushToTalk(onRelease: () => void): void {
  const pushToTalk = useAssistantStore((state) => state.settings?.voice.pushToTalk ?? false);
  const accelerator = useAssistantStore((state) => state.settings?.hotkeys.assistant ?? '');
  const listening = useAssistantStore((state) => state.listening);
  const source = useAssistantStore((state) => state.lastShow?.source);

  useEffect(() => {
    if (!pushToTalk || !listening || source !== 'hotkey') return undefined;
    const parsed = parseAccelerator(accelerator);
    if (!parsed) return undefined;
    const onKeyUp = (event: KeyboardEvent): void => {
      if (releasesAccelerator(event, parsed)) onRelease();
    };
    window.addEventListener('keyup', onKeyUp);
    return () => window.removeEventListener('keyup', onKeyUp);
  }, [pushToTalk, listening, source, accelerator, onRelease]);
}

export function App({ levelRef, onToggleListening, onToggleConversation }: AppProps) {
  const controller = useController();
  const visible = useAssistantStore((state) => state.visible);
  const view = useAssistantStore((state) => state.view);
  const cards = useAssistantStore((state) => state.cards);
  const listening = useAssistantStore((state) => state.listening);
  const input = useAssistantStore((state) => state.input);
  const notice = useAssistantStore((state) => state.notice);
  const pending = useAssistantStore((state) => state.pending);
  const live = useAssistantStore((state) => state.live);

  usePushToTalk(onToggleListening);

  // Esc is the stop, whichever view is open (History has its Back button): it ends what runs for the user, speech and
  // listening too, and closes the bar. A first press that only left History would leave a task running.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || !visible) return;
      event.preventDefault();
      void controller.close('escape');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [controller, visible]);

  const announcement = useAnnouncement(cards);

  const idle =
    view === 'home' &&
    cards.length === 0 &&
    !listening &&
    live === null &&
    input === '' &&
    !pending;

  return (
    <div
      className="flex h-full items-end justify-center p-9"
      onPointerDown={(event) => {
        if (event.target !== event.currentTarget) return;
        // Like a click elsewhere on the screen, it dismisses the bar only when it is not kept open, and never during a
        // countdown: its Cancel would go while the action goes on (c-sec 111043 F1).
        const { pinned, cards: shown } = useAssistantStore.getState();
        if (!pinned && !shown.some((card) => card.kind === 'countdown')) {
          void controller.close('backdrop');
        }
      }}
    >
      <AnimatePresence onExitComplete={() => void controller.acknowledgeHidden()}>
        {visible ? (
          // Only the floating surfaces take clicks: one between them falls through and closes the bar.
          <motion.div
            key="bar"
            role="dialog"
            aria-label="Beekeeper assistant"
            variants={barVariants}
            initial="hidden"
            animate="visible"
            exit="exit"
            className={`bk-bar pointer-events-none flex max-h-full max-w-full origin-bottom flex-col justify-end gap-2.5 transition-[width] duration-300 ease-standard *:pointer-events-auto ${idle && notice === null ? 'w-[460px]' : 'w-[560px]'}`}
          >
            {view === 'history' ? (
              <div
                className="bk-float flex min-h-0 flex-1 flex-col overflow-hidden rounded-[24px]"
                style={{ maxHeight: CONTENT_MAX_HEIGHT }}
              >
                <HistoryPanel />
              </div>
            ) : (
              // The negative margin and the padding leave room for the shadows of the cards.
              <AutoHeight
                maxHeight={CONTENT_MAX_HEIGHT}
                followKey={cards[cards.length - 1]?.id}
                followSelector="[data-card-kind]"
                className="-mx-5 -my-3 [mask-image:linear-gradient(to_bottom,transparent,black_12px)]"
              >
                <div className="flex flex-col gap-2.5 px-5 py-3 empty:hidden">
                  <AnimatePresence initial={false} mode="popLayout">
                    {cards.map((card, index) => (
                      <CardView key={card.id} card={card} index={index} />
                    ))}
                  </AnimatePresence>
                </div>
                {idle ? <IdleHome /> : null}
              </AutoHeight>
            )}
            {/* Outside what scrolls and over either view: what a press of the microphone says is seen in History too, and under a long answer. */}
            {notice ? (
              <div
                role="status"
                className="bk-float flex max-w-full items-center gap-2.5 self-center rounded-[22px] py-1.5 pr-1.5 pl-3.5 text-[14px]"
              >
                <span className="text-accent-text">
                  <Icon name={notice.tone === 'error' ? 'error' : 'info'} size={17} />
                </span>
                <span className="max-h-[30vh] min-w-0 flex-1 overflow-y-auto py-1 [overflow-wrap:anywhere]">
                  {notice.text}
                </span>
                {notice.actionLabel && notice.onAction ? (
                  <Button size="sm" variant="primary" onClick={notice.onAction}>
                    {notice.actionLabel}
                  </Button>
                ) : null}
              </div>
            ) : null}
            <FocusChip />
            <InputBar
              levelRef={levelRef}
              onToggleListening={onToggleListening}
              onToggleConversation={onToggleConversation}
            />
            <div className="sr-only" role="status" aria-live="polite" aria-atomic>
              {announcement}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
