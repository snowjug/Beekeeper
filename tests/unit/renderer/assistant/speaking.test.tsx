import { act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AssistantController } from '@renderer/assistant/controller';
import { useAssistantStore } from '@renderer/assistant/store';
import { baseHandlers, createBridge, endingVoice, voice, type Handler } from './support';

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

describe('Escape while the bar speaks', () => {
  it('asks the main process to close before it says that the speech ended, so that the stop finds the bar speaking and counts it', async () => {
    const { hooks, stopSpeaking } = endingVoice();
    const fake = createBridge(
      baseHandlers({
        'assistant:setSpeaking': () => undefined,
        'assistant:close': () => undefined,
      }),
    );
    const controller = new AssistantController(fake.bridge, hooks);
    const stop = await controller.start();
    act(() => useAssistantStore.getState().setSpeaking(true));

    await controller.close('escape');

    const told = fake
      .sent()
      .filter(
        (call) => call.channel === 'assistant:close' || call.channel === 'assistant:setSpeaking',
      )
      .map((call) => (call.channel === 'assistant:close' ? 'close' : JSON.stringify(call.input)));
    expect(told).toEqual(['{"speaking":true}', 'close', '{"speaking":false}']);
    expect(stopSpeaking).toHaveBeenCalledTimes(1);
    stop();
  });

  it('still stops the speech and the listening when the main process does not answer the close', async () => {
    const { hooks, stopSpeaking, stopListening } = endingVoice();
    const fake = createBridge(
      baseHandlers({
        'assistant:setSpeaking': () => undefined,
        'assistant:close': () => {
          throw new Error('the main process is not there');
        },
      }),
    );
    const controller = new AssistantController(fake.bridge, hooks);
    const stop = await controller.start();
    act(() => useAssistantStore.getState().setSpeaking(true));

    await expect(controller.close('escape')).rejects.toThrow('the main process is not there');
    expect(stopSpeaking).toHaveBeenCalledTimes(1);
    expect(stopListening).toHaveBeenCalledWith(false);
    stop();
  });
});
