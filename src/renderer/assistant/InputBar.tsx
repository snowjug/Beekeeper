import { AnimatePresence, motion } from 'framer-motion';
import { useEffect, useRef, type KeyboardEvent, type MutableRefObject } from 'react';
import { IconButton } from '@renderer/components/Button';
import { Orb } from '@renderer/components/Orb';
import { Waveform } from '@renderer/components/Waveform';
import { spring } from '@renderer/motion/tokens';
import { useController } from './context';
import { LiveWords } from './live/LiveWords';
import { PALETTE_LIST_ID, PaletteList, paletteOptionId } from './palette/PaletteList';
import { shownPalette, useAssistantStore } from './store';
import { Transcript } from './Transcript';

export interface InputBarProps {
  /** Smoothed microphone level driving the orb and waveform. */
  levelRef: MutableRefObject<number>;
  onToggleListening: () => void;
  /** Begins a conversation (the assistant listens again after every answer), or ends the one that is on. */
  onToggleConversation: () => void;
}

/** Orb + text field + mic / conversation / history / settings / pin buttons (spec 4.1: text input always available). */
export function InputBar({ levelRef, onToggleListening, onToggleConversation }: InputBarProps) {
  const controller = useController();
  const input = useAssistantStore((state) => state.input);
  const setInput = useAssistantStore((state) => state.setInput);
  const paletteOn = useAssistantStore((state) => state.settings?.tools.palette === true);
  const orb = useAssistantStore((state) => state.orb);
  const pulse = useAssistantStore((state) => state.pulse);
  const listening = useAssistantStore((state) => state.listening);
  const conversation = useAssistantStore((state) => state.conversation);
  const live = useAssistantStore((state) => state.live);
  // The microphone of a live conversation is one that is on.
  const micOpen = listening || live?.state === 'on';
  const pending = useAssistantStore((state) => state.pending);
  const pinned = useAssistantStore((state) => state.pinned);
  const privateSession = useAssistantStore((state) => state.privateSession);
  const transcript = useAssistantStore((state) => state.transcript);
  const view = useAssistantStore((state) => state.view);
  const showCount = useAssistantStore((state) => state.showCount);
  const focusLost = useAssistantStore((state) => state.focusLost);
  const field = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (showCount > 0) field.current?.focus();
  }, [showCount]);

  // What held the focus went away: the input takes it, unless what came in its place (an approval, a question) did.
  useEffect(() => {
    if (focusLost > 0 && document.activeElement === document.body) field.current?.focus();
  }, [focusLost]);

  // The rows are listed while the person types, never while the bar listens, works or shows the History.
  const rows = useAssistantStore(shownPalette);
  const stale = rows !== null && rows.text !== input;
  const picked =
    rows === null || stale ? -1 : rows.items.findIndex((item) => item.id === rows.pick);
  const open = rows !== null && !stale;

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    // The keys of an input method that is composing a character are its own.
    const composing = event.nativeEvent.isComposing;
    if (event.key === 'Enter' && !event.shiftKey && !composing) {
      event.preventDefault();
      void controller.enter(event.repeat);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (!(open && !composing && controller.movePick(-1))) void controller.recallPrevious();
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!(open && !composing && controller.movePick(1))) void controller.recallNext();
    }
  };

  return (
    <div className="border-t border-line/70">
      {rows === null ? null : (
        <PaletteList
          items={rows.items}
          pick={rows.pick}
          stale={stale}
          onRun={(item) => void controller.runRow(item)}
        />
      )}
      {paletteOn ? (
        <p className="sr-only" role="status" aria-live="polite">
          {open ? `${rows.items.length} ${rows.items.length === 1 ? 'match' : 'matches'}` : ''}
        </p>
      ) : null}
      <AnimatePresence initial={false}>
        {micOpen || live !== null ? (
          <motion.div
            key="listening"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={spring.soft}
            className="overflow-hidden px-5 pt-3"
          >
            <Waveform levelRef={levelRef} active={micOpen} height={44} />
            <div className="min-h-[30px] pt-1 pb-1">
              {live === null ? (
                <Transcript
                  partial={transcript.partial}
                  final={transcript.final}
                  listening={listening}
                />
              ) : (
                <LiveWords
                  text={
                    live.words ||
                    (live.state === 'connecting'
                      ? 'Connecting the live conversation...'
                      : `Live: talk any time. Your voice goes to ${live.host ?? 'the service'}.`)
                  }
                />
              )}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>

      <div className="flex items-center gap-2.5 px-3.5 py-3">
        <button
          type="button"
          onClick={onToggleListening}
          aria-label={micOpen ? 'Stop listening' : 'Start listening'}
          className="rounded-full p-1 outline-offset-4"
        >
          <Orb state={orb} size={40} levelRef={levelRef} pulseSignal={pulse} decorative />
        </button>

        <label className="min-w-0 flex-1">
          <span className="sr-only">Ask Beekeeper</span>
          <input
            ref={field}
            value={input}
            onChange={(event) => {
              if (listening || live !== null) onToggleListening();
              setInput(event.target.value);
              controller.typed(event.target.value);
            }}
            onKeyDown={onKeyDown}
            {...(paletteOn
              ? {
                  role: 'combobox',
                  'aria-autocomplete': 'list',
                  'aria-expanded': open,
                  'aria-controls': open ? PALETTE_LIST_ID : undefined,
                  'aria-activedescendant': picked < 0 ? undefined : paletteOptionId(picked),
                }
              : {})}
            placeholder={
              live !== null
                ? 'Live conversation - Esc to end, or just type'
                : listening
                  ? conversation
                    ? 'Listening - say stop to end, or just type'
                    : 'Listening - or just type'
                  : pending
                    ? 'Working on it...'
                    : conversation
                      ? 'In a conversation: press Esc, or the speaker button, to end it'
                      : privateSession
                        ? 'Private session: nothing you ask is saved'
                        : 'Ask Beekeeper, or press the orb to talk'
            }
            aria-label="Ask Beekeeper"
            autoComplete="off"
            spellCheck={false}
            maxLength={2000}
            className="h-11 w-full bg-transparent text-[17px] text-fg placeholder:text-fg-faint"
          />
        </label>

        <IconButton
          icon={micOpen ? 'stop' : 'mic'}
          label={micOpen ? 'Stop listening' : 'Start listening'}
          active={micOpen}
          onClick={onToggleListening}
        />
        <IconButton
          icon="volume"
          label={
            live !== null
              ? 'End the live conversation'
              : conversation
                ? 'End the voice conversation'
                : 'Start a voice conversation'
          }
          active={conversation || live !== null}
          aria-pressed={conversation || live !== null}
          onClick={onToggleConversation}
        />
        <IconButton
          icon="lock"
          label={privateSession ? 'End the private session' : 'Start a private session'}
          active={privateSession}
          aria-pressed={privateSession}
          onClick={() => void controller.togglePrivate()}
        />
        <IconButton
          icon="history"
          label="History"
          active={view === 'history'}
          onClick={() =>
            void (view === 'history' ? controller.closeHistory() : controller.openHistory())
          }
        />
        <IconButton
          icon={pinned ? 'pin-filled' : 'pin'}
          label={pinned ? 'Unpin (close when focus is lost)' : 'Keep open'}
          active={pinned}
          aria-pressed={pinned}
          onClick={() => void controller.togglePinned()}
        />
        <IconButton icon="settings" label="Settings" onClick={() => controller.openSettings()} />
      </div>
    </div>
  );
}
