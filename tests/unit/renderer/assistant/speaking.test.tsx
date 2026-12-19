import { act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AssistantController } from '@renderer/assistant/controller';
import { useAssistantStore } from '@renderer/assistant/store';
import { baseHandlers, createBridge, voice, type Handler } from './support';

async function startBar(extra: Record<string, Handler> = {}) {
  const fake = createBridge(baseHandlers(extra));
  const controller = new AssistantController(fake.bridge, voice());
  const stop = await controller.start();
  return { ...fake, controller, stop };
}

beforeEach(() => {
  act(() => useAssistantStore.getState().reset());
});

afterEach(() => {
  vi.useRealTimers();
});

describe('telling the main process when the bar speaks', () => {
  it('says when the bar starts speaking and when it ends, once for each change, and nothing after it is torn down', async () => {
    const bar = await startBar({ 'assistant:setSpeaking': () => undefined });
    act(() => useAssistantStore.getState().setSpeaking(true));
    act(() => useAssistantStore.getState().setSpeaking(true));
    act(() => useAssistantStore.getState().setSpeaking(false));
    expect(bar.inputsOf('assistant:setSpeaking')).toEqual([
      { speaking: true },
      { speaking: false },
    ]);

    bar.stop();
    act(() => useAssistantStore.getState().setSpeaking(true));
    expect(bar.inputsOf('assistant:setSpeaking')).toHaveLength(2);
  });

  it('goes on speaking and listening when the main process does not answer', async () => {
    const bar = await startBar({
      'assistant:setSpeaking': () => {
        throw new Error('the main process is not there');
      },
    });
    act(() => useAssistantStore.getState().setSpeaking(true));
    await Promise.resolve();
    expect(useAssistantStore.getState().speaking).toBe(true);
    bar.stop();
  });
});
