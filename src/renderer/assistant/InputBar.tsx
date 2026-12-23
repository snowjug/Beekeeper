import { AnimatePresence, motion } from 'framer-motion';
import { useEffect, useRef, useState, type KeyboardEvent, type MutableRefObject } from 'react';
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

/**
 * The pill: the orb, one field where the words you speak or type show, the microphone, and the other
 * controls behind "More" (spec 4.1: text input always available). No box is drawn inside it.
 */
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
  const spoken = micOpen || live !== null;
  const pending = useAssistantStore((state) => state.pending);
  const pinned = useAssistantStore((state) => state.pinned);
  const privateSession = useAssistantStore((state) => state.privateSession);
  const transcript = useAssistantStore((state) => state.transcript);
  const view = useAssistantStore((state) => state.view);
  const showCount = useAssistantStore((state) => state.showCount);
  const focusLost = useAssistantStore((state) => state.focusLost);
  const field = useRef<HTMLInputElement>(null);
  const [more, setMore] = useState(false);
  const moreButton = useRef<HTMLButtonElement>(null);

  /** A choice from "More" closes it, as a menu would, and the keyboard stays on "More". */
  const choose = (action: () => void): void => {
    setMore(false);
    moreButton.current?.focus();
    action();
  };

  useEffect(() => {
    if (showCount > 0) field.current?.focus();
    setMore(false);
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

  const hint =
    live !== null
      ? live.state === 'connecting'
        ? 'Connecting…'
        : 'Live'
      : listening
        ? 'Listening'
        : pending
          ? 'Working…'
          : conversation
            ? 'Conversation'
            : privateSession
              ? 'Private'
              : 'Ask anything';

  const hasWords = transcript.partial !== '' || transcript.final !== '';

  return (
    <div className="flex flex-col gap-2.5">
      {rows === null ? null : (
        <div className="bk-float overflow-hidden rounded-[22px] pb-2">
          <PaletteList
            items={rows.items}
            pick={rows.pick}
            stale={stale}
            onRun={(item) => void controller.runRow(item)}
          />
        </div>
      )}
      {paletteOn ? (
        <p className="sr-only" role="status" aria-live="polite">
          {open ? `${rows.items.length} ${rows.items.length === 1 ? 'match' : 'matches'}` : ''}
        </p>
      ) : null}

      <div className="relative" data-listening={spoken || undefined}>
        {spoken ? (
          <>
            <div className="bk-halo" aria-hidden>
              <div className="bk-ring" />
            </div>
            <div className="bk-ring" aria-hidden />
          </>
        ) : null}
        {/* The ring of the keyboard is drawn round the pill, not as a box inside it (c-ui 232113 F3); outside the ring of colour while it listens. */}
        <div
          data-pill
          className={`bk-float relative flex min-h-16 items-center gap-2 rounded-[32px] py-2 pr-2.5 pl-3 has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-[color:color-mix(in_srgb,var(--bk-focus)_60%,transparent)] ${spoken ? 'has-[input:focus-visible]:outline-offset-[3px]' : 'has-[input:focus-visible]:outline-offset-2'}`}
        >
          <div className="bk-orb">
            <Orb state={orb} size={30} levelRef={levelRef} pulseSignal={pulse} decorative />
          </div>

          {/* The field and what is heard share one cell, so the pill grows with the words and typing still works. The words of a live conversation have a row of their own above the field, so that a click on the field reaches it. */}
          <div className="grid min-w-0 flex-1 items-center pl-1.5">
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
              placeholder={hint}
              aria-label="Ask Beekeeper"
              autoComplete="off"
              spellCheck={false}
              maxLength={2000}
              className={`h-11 w-full bg-transparent text-[17px] text-fg placeholder:text-fg-faint focus:outline-none ${live !== null ? '[grid-area:2/1]' : '[grid-area:1/1]'} ${live === null && listening ? 'opacity-0' : ''}`}
            />
            {live !== null ? (
              <div className="[grid-area:1/1] min-w-0 py-1">
                <LiveWords
                  text={
                    live.words ||
                    (live.state === 'connecting'
                      ? 'Connecting…'
                      : `Your voice goes to ${live.host ?? 'the service'}.`)
                  }
                />
              </div>
            ) : listening ? (
              <div className="pointer-events-none max-h-[30vh] min-w-0 overflow-hidden py-1 [grid-area:1/1]">
                {hasWords ? null : (
                  <Waveform levelRef={levelRef} active={micOpen} height={36} bars={32} />
                )}
                <Transcript
                  partial={transcript.partial}
                  final={transcript.final}
                  listening={listening}
                />
              </div>
            ) : pending ? (
              <div
                className="bk-working pointer-events-none self-end [grid-area:1/1]"
                aria-hidden
              />
            ) : null}
          </div>

          {privateSession ? (
            <IconButton
              icon="lock"
              label="End the private session"
              active
              aria-pressed
              onClick={() => void controller.togglePrivate()}
            />
          ) : null}
          {conversation || live !== null ? (
            <IconButton
              icon="volume"
              label={live !== null ? 'End the live conversation' : 'End the voice conversation'}
              active
              aria-pressed
              onClick={onToggleConversation}
            />
          ) : null}
          <AnimatePresence initial={false}>
            {more ? (
              <motion.div
                key="more"
                initial={{ width: 0, opacity: 0 }}
                animate={{ width: 'auto', opacity: 1 }}
                exit={{ width: 0, opacity: 0 }}
                transition={spring.soft}
                className="flex shrink-0 items-center overflow-hidden"
              >
                {conversation || live !== null ? null : (
                  <IconButton
                    icon="volume"
                    label="Start a voice conversation"
                    aria-pressed={false}
                    onClick={() => choose(onToggleConversation)}
                  />
                )}
                {privateSession ? null : (
                  <IconButton
                    icon="lock"
                    label="Start a private session"
                    aria-pressed={false}
                    onClick={() => choose(() => void controller.togglePrivate())}
                  />
                )}
                <IconButton
                  icon="history"
                  label="History"
                  active={view === 'history'}
                  onClick={() =>
                    choose(
                      () =>
                        void (view === 'history'
                          ? controller.closeHistory()
                          : controller.openHistory()),
                    )
                  }
                />
                <IconButton
                  icon={pinned ? 'pin-filled' : 'pin'}
                  label={pinned ? 'Unpin (close when focus is lost)' : 'Keep open'}
                  active={pinned}
                  aria-pressed={pinned}
                  onClick={() => choose(() => void controller.togglePinned())}
                />
                <IconButton
                  icon="settings"
                  label="Settings"
                  onClick={() => choose(() => controller.openSettings())}
                />
              </motion.div>
            ) : null}
          </AnimatePresence>
          <IconButton
            icon={micOpen ? 'stop' : 'mic'}
            label={micOpen ? 'Stop listening' : 'Start listening'}
            active={micOpen}
            onClick={onToggleListening}
            className={micOpen ? 'bg-accent! text-accent-contrast!' : 'bg-sunken'}
          />
          <IconButton
            ref={moreButton}
            icon="more"
            label="More"
            size="sm"
            aria-expanded={more}
            onClick={() => setMore((shown) => !shown)}
          />
        </div>
      </div>
    </div>
  );
}
