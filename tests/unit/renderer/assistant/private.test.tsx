import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useToastStore } from '@renderer/components/Toast';
import { ControllerContext } from '@renderer/assistant/context';
import { AssistantController } from '@renderer/assistant/controller';
import { InputBar } from '@renderer/assistant/InputBar';
import { useAssistantStore } from '@renderer/assistant/store';
import { baseHandlers, createBridge, voice } from './support';

beforeEach(() => {
  act(() => {
    useAssistantStore.getState().reset();
    useAssistantStore.getState().setPrivateSession(false);
  });
});

afterEach(() => {
  act(() => useToastStore.getState().clear());
});

describe('the private session in the assistant controller', () => {
  it('learns at start whether a private session is already on', async () => {
    const fake = createBridge(
      baseHandlers({ 'guardian:status': () => ({ privateSession: true }) }),
    );
    const controller = new AssistantController(fake.bridge, voice());
    const stop = await controller.start();
    expect(useAssistantStore.getState().privateSession).toBe(true);
    stop();
  });

  it('starts without it when the main process cannot say', async () => {
    const fake = createBridge(
      baseHandlers({
        'guardian:status': () => {
          throw new Error('not ready');
        },
      }),
    );
    const controller = new AssistantController(fake.bridge, voice());
    const stop = await controller.start();
    expect(useAssistantStore.getState().privateSession).toBe(false);
    expect(useAssistantStore.getState().settings).not.toBeNull();
    stop();
  });

  it('follows the main process when the session starts or ends elsewhere (the settings window)', async () => {
    const fake = createBridge(baseHandlers());
    const controller = new AssistantController(fake.bridge, voice());
    const stop = await controller.start();

    fake.emit('guardian:state', { privateSession: true });
    expect(useAssistantStore.getState().privateSession).toBe(true);
    fake.emit('guardian:state', { privateSession: false });
    expect(useAssistantStore.getState().privateSession).toBe(false);

    stop();
    fake.emit('guardian:state', { privateSession: true });
    expect(useAssistantStore.getState().privateSession).toBe(false);
  });

  it('asks the main process to switch it, from off to on and back, and shows what it answers', async () => {
    const fake = createBridge(
      baseHandlers({
        'guardian:setPrivate': (input) => ({ privateSession: (input as { on: boolean }).on }),
      }),
    );
    const controller = new AssistantController(fake.bridge, voice());
    const stop = await controller.start();

    await controller.togglePrivate();
    expect(fake.inputsOf('guardian:setPrivate')).toEqual([{ on: true }]);
    expect(useAssistantStore.getState().privateSession).toBe(true);

    await controller.togglePrivate();
    expect(fake.inputsOf('guardian:setPrivate')).toEqual([{ on: true }, { on: false }]);
    expect(useAssistantStore.getState().privateSession).toBe(false);
    stop();
  });

  it('keeps what it showed and says so when the switch fails', async () => {
    const fake = createBridge(
      baseHandlers({
        'guardian:setPrivate': () => {
          throw new Error('busy');
        },
      }),
    );
    const controller = new AssistantController(fake.bridge, voice());
    const stop = await controller.start();

    await controller.togglePrivate();

    expect(useAssistantStore.getState().privateSession).toBe(false);
    expect(useToastStore.getState().toasts.map((toast) => toast.title)).toEqual([
      "I couldn't change the private session",
    ]);
    stop();
  });

  it('stays on when the bar is shown and hidden again, which resets everything else', () => {
    act(() => {
      useAssistantStore.getState().setPrivateSession(true);
      useAssistantStore.getState().setInput('draft');
      useAssistantStore.getState().reset();
    });
    expect(useAssistantStore.getState().privateSession).toBe(true);
    expect(useAssistantStore.getState().input).toBe('');
  });
});

describe('the private session in the input bar', () => {
  function renderBar() {
    const controller = { togglePrivate: vi.fn(() => Promise.resolve()) };
    render(
      <ControllerContext.Provider value={controller as unknown as AssistantController}>
        <InputBar
          levelRef={{ current: 0 }}
          onToggleListening={vi.fn()}
          onToggleConversation={vi.fn()}
        />
      </ControllerContext.Provider>,
    );
    return controller;
  }

  const openMore = (): void => {
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
  };

  it('offers to start a private session behind More, and asks for anything in the field', () => {
    renderBar();
    openMore();
    const button = screen.getByRole('button', { name: 'Start a private session' });
    expect(button).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('textbox', { name: 'Ask Beekeeper' })).toHaveAttribute(
      'placeholder',
      'Ask anything',
    );
  });

  it('shows that a session is on, in the button and in the field, and offers to end it', () => {
    act(() => useAssistantStore.getState().setPrivateSession(true));
    renderBar();
    const button = screen.getByRole('button', { name: 'End the private session' });
    expect(button).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('textbox', { name: 'Ask Beekeeper' })).toHaveAttribute(
      'placeholder',
      'Private',
    );
  });

  it('switches the session when the button is pressed', async () => {
    const user = userEvent.setup();
    const controller = renderBar();
    openMore();
    await user.click(screen.getByRole('button', { name: 'Start a private session' }));
    expect(controller.togglePrivate).toHaveBeenCalledTimes(1);
  });

  it('keeps the listening and working hints when they apply during a private session', () => {
    act(() => {
      useAssistantStore.getState().setPrivateSession(true);
      useAssistantStore.getState().setPending(true);
    });
    renderBar();
    expect(screen.getByRole('textbox', { name: 'Ask Beekeeper' })).toHaveAttribute(
      'placeholder',
      'Working…',
    );
  });
});
