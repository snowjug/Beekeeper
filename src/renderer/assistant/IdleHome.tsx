import { useEffect, useRef, useState } from 'react';
import { SUGGESTION_WORDS } from '@shared/hive/extras/suggestWords';
import type { SuggestionAnswer } from '@shared/hive/extras/suggest';
import type { SuggestionOffer } from '@shared/ipc/areas/suggestions.contract';
import { Button } from '@renderer/components/Button';
import { useController } from './context';
import { useAssistantStore } from './store';
import { Suggestions } from './Suggestions';

/**
 * The card that points out that Beekeeper noticed something about how the user opens apps (ME-14). It says nothing of what was noticed (no app, no word, no number): the user decides what is
 * done with it in Settings > Memory. It takes no focus, and it comes before the input in the order of the page, as the chips of the bar do, so that Shift+Tab from the input reaches it.
 */
export function NoticedCard({ onAnswer }: { onAnswer: (answer: SuggestionAnswer) => void }) {
  return (
    <section
      aria-label={SUGGESTION_WORDS.region}
      className="flex flex-col gap-2 rounded-control bg-accent/12 px-3.5 py-3"
    >
      <p className="text-[14px] font-medium text-fg">{SUGGESTION_WORDS.title}</p>
      <p className="text-[13px] text-fg-muted">{SUGGESTION_WORDS.detail}</p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="primary" onClick={() => onAnswer('accept')}>
          {SUGGESTION_WORDS.buttons.accept}
        </Button>
        <Button size="sm" onClick={() => onAnswer('later')}>
          {SUGGESTION_WORDS.buttons.later}
        </Button>
        <Button size="sm" onClick={() => onAnswer('never')}>
          {SUGGESTION_WORDS.buttons.never}
        </Button>
      </div>
    </section>
  );
}

/**
 * What the bar shows when it is open and idle: the chips, or, when Beekeeper has something to point out, the card in their place. The main process decides whether it has (the switch, learning, a
 * private session, a task that runs, how often it came); this only asks, once, when the idle view is shown. The card is drawn only after the main process said that it kept that it was drawn,
 * so a card that is on the screen is one that will not come again at once, and it is not drawn for a bar that has left the idle view meanwhile.
 */
export function IdleHome() {
  const controller = useController();
  const privateSession = useAssistantStore((state) => state.privateSession);
  const [offer, setOffer] = useState<SuggestionOffer | null>(null);
  const switchedOn = useAssistantStore(
    (state) => state.settings?.memory.learn === true && state.settings.memory.suggestions === true,
  );
  const wasSwitchedOn = useRef(switchedOn);
  // Goes up each time that learning or the suggestions are switched off: an offer that was asked for before is void, also when they are on again since.
  const switchedOffs = useRef(0);
  const card = useRef<HTMLDivElement>(null);

  // A card on the screen is taken away when learning or the suggestions are switched off: its offer is void then, and a click on it would keep nothing.
  useEffect(() => {
    if (wasSwitchedOn.current && !switchedOn) {
      switchedOffs.current += 1;
      setOffer(null);
    }
    wasSwitchedOn.current = switchedOn;
  }, [switchedOn]);

  useEffect(() => {
    // Nothing is pointed out in a private session, and a card that was drawn before it began is taken away (it is not the user's to answer in it); when the session ends the main process is asked again.
    if (privateSession) {
      setOffer(null);
      return undefined;
    }
    let present = true;
    const offsBefore = switchedOffs.current;
    void (async () => {
      const found = await controller.suggestionOffer();
      if (!present || !found) return;
      if (!(await controller.suggestionShown(found.id)) || !present) return;
      if (switchedOffs.current === offsBefore) setOffer(found);
    })();
    return () => {
      present = false;
    };
  }, [controller, privateSession]);

  const answer = (said: SuggestionAnswer): void => {
    if (offer === null) return;
    // A card that held the focus hands it to the input as it goes, or a keyboard user would be left at the top of the page.
    if (card.current?.contains(document.activeElement)) useAssistantStore.getState().focusInput();
    setOffer(null);
    void controller.suggestionAnswer(offer.id, said);
  };

  return (
    <>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic>
        {offer === null ? '' : SUGGESTION_WORDS.announce}
      </div>
      {offer === null ? (
        <Suggestions />
      ) : (
        <div ref={card} className="px-4 pt-4 pb-3">
          <NoticedCard onAnswer={answer} />
        </div>
      )}
    </>
  );
}
