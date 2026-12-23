/**
 * The two fields of the assistant bar keep a ring that shows where the keyboard is. A caret that blinks is not one, and the
 * ring that the page draws for every field was taken away from the field that asks Beekeeper (c-ui 232113 F3).
 */
import { act, render, screen } from '@testing-library/react';
import { MotionConfig } from 'framer-motion';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ControllerContext } from '@renderer/assistant/context';
import type { AssistantController } from '@renderer/assistant/controller';
import { HistoryPanel } from '@renderer/assistant/HistoryPanel';
import { InputBar } from '@renderer/assistant/InputBar';
import { useAssistantStore } from '@renderer/assistant/store';

beforeEach(() => {
  act(() => useAssistantStore.getState().reset());
});

function inBar(children: React.ReactNode): void {
  const controller = new Proxy({}, { get: () => () => Promise.resolve() });
  render(
    <MotionConfig reducedMotion="always">
      <ControllerContext.Provider value={controller as unknown as AssistantController}>
        {children}
      </ControllerContext.Provider>
    </MotionConfig>,
  );
}

describe('the focus ring of the fields of the bar', () => {
  it('is drawn round the pill that holds the field that asks Beekeeper, not as a box inside it', () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe = vi.fn();
        unobserve = vi.fn();
        disconnect = vi.fn();
      },
    );
    inBar(
      <InputBar
        levelRef={{ current: 0 }}
        onToggleListening={() => undefined}
        onToggleConversation={() => undefined}
      />,
    );
    const field = screen.getByRole('textbox', { name: 'Ask Beekeeper' });
    const pill = field.closest('[data-pill]');
    expect(pill).toHaveClass('has-[input:focus-visible]:outline-2');
    expect(pill).toHaveClass('has-[input:focus-visible]:outline-offset-2');
    // At full strength, or it falls under 3:1 on a light desktop (c-adv 113025 F3).
    expect(pill).toHaveClass('has-[input:focus-visible]:outline-[color:var(--bk-focus)]');
    // The field keeps the keyboard while the bar listens, and keeps its ring (c-cor 111105 F2), flush with the ring of
    // colour that reaches 2px past the pill: a gap between them read as a frame round a frame.
    act(() => useAssistantStore.getState().setListening(true));
    expect(pill).toHaveClass('has-[input:focus-visible]:outline-2');
    expect(pill).toHaveClass('has-[input:focus-visible]:outline-offset-2');
    vi.unstubAllGlobals();
  });

  it('is drawn around the field of the search of the history, which is the box that holds it', () => {
    inBar(<HistoryPanel />);
    const field = screen.getByRole('textbox', { name: 'Search history' });
    const box = field.closest('label');
    expect(box).toHaveClass('focus-within:outline-2');
    expect(box).toHaveClass('focus-within:outline-offset-2');
  });
});
