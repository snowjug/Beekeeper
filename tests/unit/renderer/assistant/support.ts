import { act } from '@testing-library/react';
import { vi } from 'vitest';
import type { Bridge } from '@shared/ipc/bridge';
import { DEFAULT_SETTINGS, type SettingsView } from '@shared/settings';
import { viewFor } from '@shared/settingsViews';
import type { VoiceHooks } from '@renderer/assistant/controller';
import { useAssistantStore } from '@renderer/assistant/store';

export type Handler = (input?: unknown) => unknown;

/** A stand-in for window.beekeeper in the assistant bar: answers from `handlers`, emits events. */
export function createBridge(handlers: Record<string, Handler>) {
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
  /** The channels that were asked, in the order that they were asked, with the input of each. */
  const sent = (): Array<{ channel: string; input: unknown }> => calls.map((call) => ({ ...call }));
  return { bridge, emit, inputsOf, sent };
}

export function voice(): VoiceHooks {
  return {
    speak: vi.fn(),
    stopSpeaking: vi.fn(),
    startListening: vi.fn(() => Promise.resolve()),
    stopListening: vi.fn(),
    clickAway: vi.fn(),
    loopEpoch: vi.fn(() => 0),
    capturesBegun: vi.fn(() => 0),
    listenForAnswer: vi.fn(() => Promise.resolve()),
    playEarcon: vi.fn(),
  };
}

/** A voice that ends the speech it cancels at once, as the real speaker does (its end callback runs inside `cancel`). */
export function endingVoice() {
  const stopSpeaking = vi.fn(() => {
    act(() => useAssistantStore.getState().setSpeaking(false));
  });
  const stopListening = vi.fn();
  const hooks: VoiceHooks = { ...voice(), stopSpeaking, stopListening };
  return { hooks, stopSpeaking, stopListening };
}

/** The settings as the main process gives them to the bar: the part that its page reads. */
export const VIEW = viewFor('assistant', {
  ...structuredClone(DEFAULT_SETTINGS),
  secrets: { speechKey: null, openAiKey: null, elevenLabsKey: null, llmKeys: {} },
} satisfies SettingsView);

/** What the bar asks the main process for when it starts. */
export function baseHandlers(extra: Record<string, Handler> = {}): Record<string, Handler> {
  return {
    'settings:get': () => VIEW,
    'app:info': () => ({ theme: 'dark' }),
    'guardian:status': () => ({ privateSession: false }),
    ...extra,
  };
}
