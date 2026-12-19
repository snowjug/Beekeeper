import { act } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AssistantController } from '@renderer/assistant/controller';
import { useAssistantStore } from '@renderer/assistant/store';
import { SpeechActivity, registerSpeechStop } from '@main/assistant/speechActivity';
import { EmergencyStop } from '@main/guardian/stop';
import { cancelledTotal, describeStop } from '@main/guardian/stopReport';
import { registerCoreHandlers } from '@main/ipc/handlers';
import type { AppContext } from '@main/context';
import type { IpcRouter } from '@main/ipc/router';
import { silentLogger } from '@shared/logger';
import { baseHandlers, createBridge, endingVoice, voice, type Handler } from './support';

vi.mock('electron', () => ({
  app: { getVersion: () => '0.0.0' },
  clipboard: {},
  nativeTheme: { shouldUseDarkColors: false },
  shell: {},
  screen: {},
  BrowserWindow: class {},
}));

beforeEach(() => {
  act(() => useAssistantStore.getState().reset());
});

/** The real handlers of the main process behind the bridge of the bar, with the real stop and the real speech counter. */
function wire() {
  const stop = new EmergencyStop();
  const speech = new SpeechActivity();
  registerSpeechStop(stop, speech, () => undefined);
  const triggered = vi.spyOn(stop, 'trigger');
  const handlers = new Map<string, (input: unknown, meta: { role: string }) => unknown>();
  const router = {
    handle: (channel: string, handler: (input: unknown, meta: { role: string }) => unknown) => {
      handlers.set(channel, handler);
    },
  } as unknown as IpcRouter;
  const hide = vi.fn();
  registerCoreHandlers(router, {
    logger: silentLogger,
    models: { onProgress: () => undefined },
    stop,
    speech,
    assistant: { hide },
  } as unknown as AppContext);
  const asMain = (channel: string): Handler => {
    return (input) => handlers.get(channel)?.(input, { role: 'assistant' });
  };
  return { triggered, hide, asMain };
}

describe('Escape in the bar, from the controller through the main process to the stop', () => {
  it('is a stop that reached the speech when Escape ends speech and nothing else: the audit line says so', async () => {
    const { triggered, hide, asMain } = wire();
    const { hooks } = endingVoice();
    const fake = createBridge(
      baseHandlers({
        'assistant:setSpeaking': asMain('assistant:setSpeaking'),
        'assistant:close': asMain('assistant:close'),
      }),
    );
    const controller = new AssistantController(fake.bridge, hooks);
    const off = await controller.start();
    act(() => useAssistantStore.getState().setSpeaking(true));

    await controller.close('escape');

    expect(triggered).toHaveBeenCalledTimes(1);
    const result = triggered.mock.results[0]?.value as ReturnType<EmergencyStop['trigger']>;
    expect(result.cancelled['speech']).toBe(1);
    expect(cancelledTotal(result)).toBe(1);
    expect(describeStop(result)).toBe('cancelled speech 1');
    expect(hide).toHaveBeenCalledWith('escape');
    off();
  });

  it('counts nothing when the bar was quiet, and does not stop for a close that is not Escape', async () => {
    const { triggered, asMain } = wire();
    const fake = createBridge(
      baseHandlers({
        'assistant:setSpeaking': asMain('assistant:setSpeaking'),
        'assistant:close': asMain('assistant:close'),
      }),
    );
    const controller = new AssistantController(fake.bridge, voice());
    const off = await controller.start();

    await controller.close('escape');
    expect(
      cancelledTotal(triggered.mock.results[0]?.value as ReturnType<EmergencyStop['trigger']>),
    ).toBe(0);

    act(() => useAssistantStore.getState().setSpeaking(true));
    await controller.close('backdrop');
    expect(triggered).toHaveBeenCalledTimes(1);
    off();
  });
});
