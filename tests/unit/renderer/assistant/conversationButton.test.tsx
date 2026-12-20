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

describe('the conversation button of the bar', () => {
  it('begins a conversation when it is pressed, and is not pressed in until the voice system says that one is on', () => {
    const { toggle } = bar();
    const button = screen.getByRole('button', { name: 'Start a voice conversation' });
    expect(button).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(button);

    expect(toggle).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'End the voice conversation' })).toBeNull();
  });

  it('says that a conversation is on, ends it when it is pressed, and tells in the field how to end it', () => {
    const { toggle } = bar();
    act(() => useAssistantStore.getState().setConversation(true));

    const button = screen.getByRole('button', { name: 'End the voice conversation' });
    expect(button).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('textbox', { name: 'Ask Beekeeper' })).toHaveAttribute(
      'placeholder',
      'In a conversation: press Esc, or the speaker button, to end it',
    );

    fireEvent.click(button);
    expect(toggle).toHaveBeenCalledTimes(1);
  });

  it('invites a spoken stop only while a microphone is open to hear it: nothing listens while an answer is said or worked on', () => {
    bar();
    const placeholder = (): string | null =>
      screen.getByRole('textbox', { name: 'Ask Beekeeper' }).getAttribute('placeholder');
    act(() => useAssistantStore.getState().setConversation(true));

    // The microphone is closed (the answer is spoken, or the next is waited for): a stop that is said is not heard.
    expect(placeholder()).not.toMatch(/say stop/i);
    act(() => useAssistantStore.getState().setPending(true));
    expect(placeholder()).not.toMatch(/say stop/i);
    act(() => useAssistantStore.getState().setPending(false));

    act(() => useAssistantStore.getState().setListening(true));
    expect(placeholder()).toBe('Listening - say stop to end, or just type');

    // Outside a conversation the field says nothing of a stop, as it did not before.
    act(() => useAssistantStore.getState().setConversation(false));
    expect(placeholder()).toBe('Listening - or just type');
  });

  it('leaves the field to what is going on: the microphone that is open, and a request that is being worked on', () => {
    bar();
    act(() => useAssistantStore.getState().setConversation(true));
    act(() => useAssistantStore.getState().setPending(true));
    expect(screen.getByRole('textbox', { name: 'Ask Beekeeper' })).toHaveAttribute(
      'placeholder',
      'Working on it...',
    );

    act(() => useAssistantStore.getState().setPending(false));
    act(() => useAssistantStore.getState().setListening(true));
    expect(screen.getByRole('textbox', { name: 'Ask Beekeeper' })).toHaveAttribute(
      'placeholder',
      'Listening - say stop to end, or just type',
    );
  });
});
