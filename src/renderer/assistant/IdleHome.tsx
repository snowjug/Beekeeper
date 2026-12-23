import { useEffect, useLayoutEffect, useRef, useState } from 'react';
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
  const section = useRef<HTMLElement>(null);
  // A card that holds the focus hands it on as it goes, however it goes (answered, withdrawn, a private session, a card that takes its place), or a keyboard user would be left at the top of the page. A layout effect's clean-up runs while the card is still in the page.
  useLayoutEffect(() => {
    const card = section.current;
    return () => {
      if (card?.contains(document.activeElement)) useAssistantStore.getState().restoreFocus();
    };
  }, []);

  return (
    <section
      ref={section}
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
  const voids = useAssistantStore((state) => state.suggestionVoids);
  // What was offered, and how often it had been withdrawn (learning or the suggestions switched off, read-only mode begun, a private session) when it was asked for: after one more it is void (a click on its card would keep nothing), also when it is allowed again since.
  const [offered, setOffered] = useState<{ offer: SuggestionOffer; voids: number } | null>(null);
  const offer = offered?.voids === voids ? offered.offer : null;

  useEffect(() => {
    // Nothing is pointed out in a private session, and a card that was drawn before it began is taken away (it is not the user's to answer in it); when the session ends the main process is asked again.
    if (privateSession) {
      setOffered(null);
      return undefined;
    }
    let present = true;
    const asked = useAssistantStore.getState().suggestionVoids;
    void (async () => {
      const found = await controller.suggestionOffer();
      if (!present || !found) return;
      if (!(await controller.suggestionShown(found.id)) || !present) return;
      setOffered({ offer: found, voids: asked });
    })();
    return () => {
      present = false;
    };
  }, [controller, privateSession]);

  const answer = (said: SuggestionAnswer): void => {
    if (offer === null) return;
    setOffered(null);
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
        <div className="px-4 pt-4 pb-3">
          <NoticedCard onAnswer={answer} />
        </div>
      )}
    </>
  );
}
