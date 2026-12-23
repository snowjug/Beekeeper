import { useEffect, useRef, useState } from 'react';
import type { Card } from '@shared/cards';
import { describeCard } from './store';

/**
 * What a screen reader is told of the bar: the words of whatever changed last, and not of the card that is last in the list.
 * A task is updated where it stands, and the cards that came after it (the answer to the question about the screen, which
 * takes the place of the question) would otherwise keep the bar announcing the same words while the task goes on to tell
 * what to do next. When several cards change together, as they do when a turn brings its cards, the last of them is
 * announced; a bar that has no cards announces nothing.
 */
export function useAnnouncement(cards: readonly Card[]): string {
  const [announcement, setAnnouncement] = useState('');
  const heard = useRef(new Map<string, string>());

  useEffect(() => {
    const now = new Map<string, string>();
    let changed: string | null = null;
    for (const card of cards) {
      const words = card.announce ?? describeCard(card);
      now.set(card.id, words);
      if (heard.current.get(card.id) !== words) changed = words;
    }
    heard.current = now;
    if (cards.length === 0) setAnnouncement('');
    else if (changed !== null) setAnnouncement(changed);
  }, [cards]);

  return announcement;
}
