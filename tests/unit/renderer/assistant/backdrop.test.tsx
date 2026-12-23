/**
 * A click beside the pill is inside the bar's window, which is see-through there. It dismisses the bar like a click elsewhere on
 * the screen does, but never a bar that is kept open, and never while a countdown runs, whose Cancel would go while the PC still
 * shuts down (c-sec 111043 F1).
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MotionConfig } from 'framer-motion';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CountdownCard } from '@shared/cards';
import { App } from '@renderer/assistant/App';
import { ControllerContext } from '@renderer/assistant/context';
import type { AssistantController } from '@renderer/assistant/controller';
import { useAssistantStore } from '@renderer/assistant/store';

vi.stubGlobal(
  'ResizeObserver',
  class {
    observe = vi.fn();
    unobserve = vi.fn();
    disconnect = vi.fn();
  },
);

beforeEach(() => {
  act(() => useAssistantStore.getState().reset());
  act(() => useAssistantStore.getState().setVisible(true));
});

const countdown: CountdownCard = {
  kind: 'countdown',
  id: 'c1',
  createdAt: 0,
  confirmId: 'confirm-1',
  action: 'shutdown',
  title: 'Shutting down',
  startedAt: Date.now(),
  endsAt: Date.now() + 10_000,
};

/** A click on the see-through part of the bar's window, beside what floats in it. */
function clickBeside(): ReturnType<typeof vi.fn> {
  const close = vi.fn(() => Promise.resolve());
  const controller = new Proxy(
    { close },
    { get: (target, key) => (key === 'close' ? target.close : () => Promise.resolve(null)) },
  );
  render(
    <MotionConfig reducedMotion="always">
      <ControllerContext.Provider value={controller as unknown as AssistantController}>
        <App
          levelRef={{ current: 0 }}
          onToggleListening={() => undefined}
          onToggleConversation={() => undefined}
        />
      </ControllerContext.Provider>
    </MotionConfig>,
  );
  const window = screen.getByRole('dialog', { name: 'Beekeeper assistant' }).parentElement;
  if (!window) throw new Error('The bar has no window around it.');
  fireEvent.pointerDown(window);
  return close;
}

describe('a click beside the pill', () => {
  it('closes the bar', () => {
    expect(clickBeside()).toHaveBeenCalledWith('backdrop');
  });

  it('leaves a bar that is kept open', () => {
    act(() => useAssistantStore.getState().setPinned(true));
    expect(clickBeside()).not.toHaveBeenCalled();
  });

  it('leaves the bar while a countdown runs, even when the pin was taken off', () => {
    act(() => useAssistantStore.getState().addCards([countdown]));
    expect(clickBeside()).not.toHaveBeenCalled();
  });
});
