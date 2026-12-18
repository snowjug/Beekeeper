import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Bridge } from '@shared/ipc/bridge';
import { DEFAULT_SETTINGS, type SettingsView } from '@shared/settings';
import { useToastStore } from '@renderer/components/Toast';
import { ControllerContext } from '@renderer/assistant/context';
import { AssistantController, type VoiceHooks } from '@renderer/assistant/controller';
import { InputBar } from '@renderer/assistant/InputBar';
import { useAssistantStore } from '@renderer/assistant/store';

type Handler = (input?: unknown) => unknown;

function createBridge(handlers: Record<string, Handler>) {
  const calls: Array<{ channel: string; input: unknown }> = [];
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const bridge = {
    role: 'assistant',
    invoke: (channel: string, input?: unknown): Promise<unknown> => {
      calls.push({ channel, input });
      const handler = handlers[channel];
      if (!handler) return Promise.reject(new Error(`No fake handler for ${channel}`));
      try {
        return Promise.resolve(handler(input));
      } catch (error) {
        return Promise.reject(error instanceof Error ? error : new Error(String(error)));
      }
    },
    on: (channel: string, listener: (payload: unknown) => void): (() => void) => {
      const set = listeners.get(channel) ?? new Set();
      set.add(listener);
      listeners.set(channel, set);
      return () => {
        set.delete(listener);
      };
    },
  } as unknown as Bridge<'assistant'>;
  const emit = (channel: string, payload: unknown): void => {
    act(() => {
      for (const listener of listeners.get(channel) ?? []) listener(payload);
    });
  };
  const inputsOf = (channel: string): unknown[] =>
    calls.filter((call) => call.channel === channel).map((call) => call.input);
  return { bridge, emit, inputsOf };
}

function voice(): VoiceHooks {
  return {
    speak: vi.fn(),
    stopSpeaking: vi.fn(),
    startListening: vi.fn(() => Promise.resolve()),
    stopListening: vi.fn(),
    playEarcon: vi.fn(),
  };
}

const VIEW: SettingsView = {
  ...structuredClone(DEFAULT_SETTINGS),
  secrets: { speechKey: null, openAiKey: null, elevenLabsKey: null },
};

function baseHandlers(extra: Record<string, Handler> = {}): Record<string, Handler> {
  return {
    'settings:get': () => VIEW,
    'app:info': () => ({ theme: 'dark' }),
    'guardian:status': () => ({ privateSession: false }),
    ...extra,
  };
}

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
        <InputBar levelRef={{ current: 0 }} onToggleListening={vi.fn()} />
      </ControllerContext.Provider>,
    );
    return controller;
  }

  it('offers to start a private session, and says what is asked in the field as usual', () => {
    renderBar();
    const button = screen.getByRole('button', { name: 'Start a private session' });
    expect(button).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('textbox', { name: 'Ask Beekeeper' })).toHaveAttribute(
      'placeholder',
      'Ask Beekeeper, or press the orb to talk',
    );
  });

  it('shows that a session is on, in the button and in the field, and offers to end it', () => {
    act(() => useAssistantStore.getState().setPrivateSession(true));
    renderBar();
    const button = screen.getByRole('button', { name: 'End the private session' });
    expect(button).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('textbox', { name: 'Ask Beekeeper' })).toHaveAttribute(
      'placeholder',
      'Private session: nothing you ask is saved',
    );
  });

  it('switches the session when the button is pressed', async () => {
    const user = userEvent.setup();
    const controller = renderBar();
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
      'Working on it...',
    );
  });
});
