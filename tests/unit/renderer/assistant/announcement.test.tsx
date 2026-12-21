/**
 * What a screen reader is told of the bar: the words of whatever changed last. A card that shows what the user copied asks to be announced by a sentence of its own, so that the words that were
 * copied are not read out loud the moment the card appears (the bar may be on a screen that others see or hear); the words stay in the card, to be read when the user goes to it.
 */
import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Card, TextCard } from '@shared/cards';
import { useAnnouncement } from '@renderer/assistant/announcement';

const text = (id: string, markdown: string, announce?: string): TextCard => ({
  kind: 'text',
  id,
  createdAt: 1,
  markdown,
  ...(announce === undefined ? {} : { announce }),
});

describe('the announcement of the bar', () => {
  it('is the words of the card that changed last', () => {
    const cards: Card[] = [text('a', 'First answer.'), text('b', 'Second answer.')];
    const { result } = renderHook(() => useAnnouncement(cards));
    expect(result.current).toBe('Second answer.');
  });

  it('is the sentence that a card asks to be announced by, and not the words that it shows', () => {
    const cards: Card[] = [
      text('a', '1. `the secret plan of the quarter`', 'Clipboard history, 1 item.'),
    ];
    const { result } = renderHook(() => useAnnouncement(cards));
    expect(result.current).toBe('Clipboard history, 1 item.');
    expect(result.current).not.toContain('secret');
  });

  it('is empty for a bar that has no cards', () => {
    const { result } = renderHook(() => useAnnouncement([]));
    expect(result.current).toBe('');
  });
});
