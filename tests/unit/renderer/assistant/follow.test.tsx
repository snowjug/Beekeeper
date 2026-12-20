import { act, render, waitFor } from '@testing-library/react';
import { MotionConfig } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StatusCard } from '@shared/cards';
import { App } from '@renderer/assistant/App';
import { ControllerContext } from '@renderer/assistant/context';
import { AssistantController } from '@renderer/assistant/controller';
import { useAssistantStore } from '@renderer/assistant/store';
import { baseHandlers, createBridge, voice } from './support';

/** The cards of the bar need to measure themselves, which jsdom cannot do. */
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe = vi.fn();
    unobserve = vi.fn();
    disconnect = vi.fn();
  },
);

const scrolls = vi.fn<(options: ScrollToOptions) => void>();

const store = () => useAssistantStore.getState();

const note = (index: number): StatusCard => ({
  kind: 'status',
  id: `note-${index}`,
  createdAt: index,
  tone: 'neutral',
  icon: 'info',
  title: `Note ${index}`,
});

/** The bar, shown, with `count` cards on it that were there before it was drawn. */
async function openBar(count: number): Promise<() => void> {
  const fake = createBridge(baseHandlers());
  const controller = new AssistantController(fake.bridge, voice());
  const off = await controller.start();
  act(() => {
    store().noteShown({ listen: false, source: 'hotkey' });
    store().addCards(Array.from({ length: count }, (_, index) => note(index + 1)));
  });
  render(
    <MotionConfig reducedMotion="always">
      <ControllerContext.Provider value={controller}>
        <App
          levelRef={{ current: 0 }}
          onToggleListening={() => undefined}
          onToggleConversation={() => undefined}
        />
      </ControllerContext.Provider>
    </MotionConfig>,
  );
  return off;
}

beforeEach(() => {
  scrolls.mockReset();
  // jsdom has no scrolling of an element: what the bar asks of one is what a test sees.
  Object.defineProperty(Element.prototype, 'scrollTo', {
    configurable: true,
    writable: true,
    value: scrolls,
  });
  act(() => store().reset());
});

afterEach(() => {
  Reflect.deleteProperty(Element.prototype, 'scrollTo');
});

// c-ui 105205 F1: the bar followed the count of its cards, and the count stops at the cap of twelve, where a new card takes the place
// of the oldest: the longer replies that came after were left below the fold.
describe('the bar that follows its newest card', () => {
  it('goes to a card that is added to a list that is not full', async () => {
    const off = await openBar(3);
    expect(scrolls).not.toHaveBeenCalled();

    act(() => store().addCards([note(4)]));

    await waitFor(() => expect(scrolls).toHaveBeenCalled());
    off();
  });

  it('goes to a card that is added to a list that is full, which takes the place of the oldest and leaves the count where it was', async () => {
    const off = await openBar(12);
    expect(scrolls).not.toHaveBeenCalled();

    act(() => store().addCards([note(13)]));

    expect(store().cards).toHaveLength(12);
    expect(store().cards.at(-1)?.id).toBe('note-13');
    await waitFor(() => expect(scrolls).toHaveBeenCalled());
    off();
  });

  it('does not move for a card that changes where it is: the newest is the same one', async () => {
    const off = await openBar(12);

    act(() =>
      store().replaceCard((card) => card.id === 'note-12', { ...note(12), title: 'Changed' }),
    );
    await act(() => new Promise((resolve) => setTimeout(resolve, 60)));

    expect(scrolls).not.toHaveBeenCalled();
    off();
  });
});
