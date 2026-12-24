/**
 * The button of the bar that begins a voice conversation, or ends the one that is on. A conversation listens again after every
 * answer, so the bar says when it is on and how to end it.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MotionConfig } from 'framer-motion';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ControllerContext } from '@renderer/assistant/context';
import type { AssistantController } from '@renderer/assistant/controller';
import { InputBar } from '@renderer/assistant/InputBar';
import { useAssistantStore } from '@renderer/assistant/store';

beforeEach(() => {
  act(() => useAssistantStore.getState().reset());
  act(() => useAssistantStore.getState().setConversation(false));
  act(() => useAssistantStore.getState().setLive(null));
});

function bar(): { toggle: ReturnType<typeof vi.fn> } {
  const toggle = vi.fn();
  const controller = new Proxy({}, { get: () => () => Promise.resolve() });
  render(
    <MotionConfig reducedMotion="always">
      <ControllerContext.Provider value={controller as unknown as AssistantController}>
        <InputBar
          levelRef={{ current: 0 }}
          onToggleListening={() => undefined}
          onToggleConversation={toggle}
        />
      </ControllerContext.Provider>
    </MotionConfig>,
  );
  return { toggle };
}

/** The controls that are not the microphone are behind "More". */
function openMore(): void {
  fireEvent.click(screen.getByRole('button', { name: 'More' }));
}

describe('the conversation button of the bar', () => {
  it('begins a conversation when it is pressed, and is not pressed in until the voice system says that one is on', () => {
    const { toggle } = bar();
    expect(screen.queryByRole('button', { name: 'Start a voice conversation' })).toBeNull();
    openMore();
    const button = screen.getByRole('button', { name: 'Start a voice conversation' });
    expect(button).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(button);

    expect(toggle).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'End the voice conversation' })).toBeNull();
  });

  it('says that a conversation is on, and offers to end it without opening More', () => {
    const { toggle } = bar();
    act(() => useAssistantStore.getState().setConversation(true));

    const button = screen.getByRole('button', { name: 'End the voice conversation' });
    expect(button).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('textbox', { name: 'Ask Beekeeper' })).toHaveAttribute(
      'placeholder',
      'Conversation',
    );

    fireEvent.click(button);
    expect(toggle).toHaveBeenCalledTimes(1);
  });

  it('says in the field only what is going on', () => {
    bar();
    const placeholder = (): string | null =>
      screen.getByRole('textbox', { name: 'Ask Beekeeper' }).getAttribute('placeholder');
    act(() => useAssistantStore.getState().setConversation(true));

    expect(placeholder()).toBe('Conversation');
    act(() => useAssistantStore.getState().setPending(true));
    expect(placeholder()).toBe('Working…');
    act(() => useAssistantStore.getState().setPending(false));

    act(() => useAssistantStore.getState().setListening(true));
    expect(placeholder()).toBe('Listening');
  });

  it('shows a live conversation: its buttons end it and the bar says where the sound goes', () => {
    const toggle = vi.fn();
    const listen = vi.fn();
    const controller = new Proxy({}, { get: () => () => Promise.resolve() });
    render(
      <MotionConfig reducedMotion="always">
        <ControllerContext.Provider value={controller as unknown as AssistantController}>
          <InputBar
            levelRef={{ current: 0 }}
            onToggleListening={listen}
            onToggleConversation={toggle}
          />
        </ControllerContext.Provider>
      </MotionConfig>,
    );
    act(() =>
      useAssistantStore.getState().setLive({ state: 'on', host: 'api.example.com', words: '' }),
    );
    const button = screen.getByRole('button', { name: 'End the live conversation' });
    expect(button).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(button);
    expect(toggle).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Your voice goes to api\.example\.com\./)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Stop listening' }).length).toBeGreaterThan(0);
    const field = screen.getByRole('textbox', { name: 'Ask Beekeeper' });
    expect(field).toHaveAttribute('placeholder', 'Live');
    // The words have a row of their own, so the field is seen and a click on it reaches it (c-cor 111105 F1).
    expect(field).not.toHaveClass('opacity-0');
    expect(field).toHaveClass('[grid-area:2/1]');
    fireEvent.change(field, { target: { value: 'h' } });
    expect(listen).toHaveBeenCalledTimes(1);

    act(() => useAssistantStore.getState().setLive({ state: 'on', host: null, words: 'Hi.' }));
    expect(screen.getByText('Hi.')).toBeInTheDocument();
  });

  it('keeps a long live answer in a box of its own that follows the newest words, so that the controls stay on the screen (c-ui 080921 F1)', () => {
    bar();
    const say = (words: string): void =>
      act(() => useAssistantStore.getState().setLive({ state: 'on', host: 'x.example', words }));
    say('First.');
    const box = screen.getByRole('group', { name: 'Live conversation' });
    expect(box).toHaveClass('overflow-y-auto');
    expect(box.className).toMatch(/\bmax-h-/);
    expect(box).toHaveAttribute('tabindex', '0');
    Object.defineProperty(box, 'scrollHeight', { configurable: true, get: () => 900 });
    Object.defineProperty(box, 'clientHeight', { configurable: true, get: () => 144 });
    say('long '.repeat(800));
    expect(box.scrollTop).toBe(900);
    // Scrolled up to read it from the start: the newest words do not pull it down again.
    box.scrollTop = 0;
    fireEvent.scroll(box);
    say('long '.repeat(801));
    expect(box.scrollTop).toBe(0);
    box.scrollTop = 750;
    fireEvent.scroll(box);
    say('long '.repeat(802));
    expect(box.scrollTop).toBe(900);
  });

  it('keeps the newest of a long request that is heard in view, also when the room for it changes (c-adv 113025 F1)', () => {
    bar();
    const hear = (partial: string): void =>
      act(() => useAssistantStore.getState().setTranscript({ partial }));
    act(() => useAssistantStore.getState().setListening(true));
    hear('screens');
    const box = screen.getByTestId('heard');
    Object.defineProperty(box, 'scrollHeight', { configurable: true, get: () => 900 });
    hear(`${'screens '.repeat(40)}newest`);
    expect(box.scrollTop).toBe(900);
    box.scrollTop = 0;
    openMore();
    expect(box.scrollTop).toBe(900);
  });

  it('keeps them in view also when only the box changes, as when the window gets shorter (c-adv 132614 F1)', () => {
    const watched = new Map<Element, () => void>();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly resized: () => void) {}
        observe = (element: Element): void => void watched.set(element, this.resized);
        unobserve = vi.fn();
        disconnect = vi.fn();
      },
    );
    bar();
    act(() => useAssistantStore.getState().setListening(true));
    act(() => useAssistantStore.getState().setTranscript({ partial: 'screens newest' }));
    const box = screen.getByTestId('heard');
    Object.defineProperty(box, 'scrollHeight', { configurable: true, get: () => 900 });
    box.scrollTop = 0;
    act(() => watched.get(box)?.());
    expect(box.scrollTop).toBe(900);
    vi.unstubAllGlobals();
  });

  it('leaves the field to what is going on: the microphone that is open, and a request that is being worked on', () => {
    bar();
    act(() => useAssistantStore.getState().setConversation(true));
    act(() => useAssistantStore.getState().setPending(true));
    expect(screen.getByRole('textbox', { name: 'Ask Beekeeper' })).toHaveAttribute(
      'placeholder',
      'Working…',
    );

    act(() => useAssistantStore.getState().setPending(false));
    act(() => useAssistantStore.getState().setListening(true));
    expect(screen.getByRole('textbox', { name: 'Ask Beekeeper' })).toHaveAttribute(
      'placeholder',
      'Listening',
    );
  });
});
