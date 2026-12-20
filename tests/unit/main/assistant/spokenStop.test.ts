import { describe, expect, it, vi } from 'vitest';
import { SettingsSchema } from '@shared/settings';
import { allCommands, createCommandEngine } from '@main/commands';
import type { CommandServices } from '@main/commands/types';
import { AssistantService } from '@main/assistant/assistantService';
import { createUiBridge, type UiBridgeDeps } from '@main/assistant/uiBridge';
import { EmergencyStop, StopError, type StopResult } from '@main/guardian/stop';
import { createFakeLogger, createFakeServices, NOW } from '../commands/helpers';

// The only things of Electron that the bridge of the commands to the application uses.
vi.mock('electron', () => ({
  clipboard: { writeText: () => Promise.resolve() },
  shell: { openExternal: () => Promise.resolve() },
}));

/**
 * The assistant as the application builds it, with no fake of what a spoken stop goes through: the real engine and the real stop
 * command, the real bridge of the commands to the application, and the real registry of the emergency stop. Only the windows are
 * a list of what was sent to them.
 */
function world() {
  const stop = new EmergencyStop();
  const stopped: StopResult[] = [];
  stop.onStop((result) => stopped.push(result));
  const sent: Array<{ role: string; channel: string }> = [];
  const logger = createFakeLogger();
  const late: { service: AssistantService | null } = { service: null };
  const ui = createUiBridge({
    windows: {
      send: (role: string, channel: string): void => {
        sent.push({ role, channel });
      },
    } as unknown as UiBridgeDeps['windows'],
    openers: {} as unknown as UiBridgeDeps['openers'],
    stop,
    getAssistant: () => {
      if (late.service === null) throw new Error('The assistant is not made yet.');
      return late.service;
    },
    startCircle: vi.fn(),
    startCapture: vi.fn(),
    openCaptureStudio: vi.fn(),
    startDictation: vi.fn(),
    logger,
  });
  const services: CommandServices = { ...createFakeServices(), ui };
  let counter = 0;
  const service = new AssistantService({
    engine: createCommandEngine({ modules: allCommands, logger }),
    getServices: () => services,
    getSettings: () => SettingsSchema.parse({}),
    logger,
    streamer: null,
    emitStream: vi.fn(),
    now: () => NOW,
    newId: () => `id-${(counter += 1)}`,
  });
  late.service = service;
  return { service, stop, stopped, sent };
}

// c-docs 163326 F1 [P0]: the bar sends the words of a stop that was said as the answer to a question as a request, so that this is what
// happens to them. Nothing else of the application tells the voice from the keyboard, or an answer from a request: a stop is the stop.
describe('a spoken stop, through everything that the bar relies on', () => {
  it('runs the stop command, triggers the emergency stop with the voice as its source, and cancels the task that is running', async () => {
    const { service, stop, stopped, sent } = world();
    const task = stop.begin('t1');
    expect(task.signal.aborted).toBe(false);

    const result = await service.submit('stop', 'voice');

    expect(result).toMatchObject({ cards: [], closeNow: true });
    expect(stopped.map((one) => one.source)).toEqual(['voice']);
    expect(stopped[0]?.cancelled).toEqual({ 'task:t1': 1 });
    expect(task.signal.aborted).toBe(true);
    expect(task.signal.reason).toBeInstanceOf(StopError);
    expect(task.signal.reason).toMatchObject({ source: 'voice' });
    expect(sent).toEqual([{ role: 'assistant', channel: 'assistant:stopSpeaking' }]);
  });

  it.each([
    'Stop.',
    'never mind',
    'cancel',
    'be quiet',
    "that's all",
    'Hey Beekeeper, stop please',
  ])('does the same for %j', async (words) => {
    const { service, stop, stopped } = world();
    const task = stop.begin('t1');

    const result = await service.submit(words, 'voice');

    expect(result.closeNow).toBe(true);
    expect(stopped.map((one) => one.source)).toEqual(['voice']);
    expect(task.signal.aborted).toBe(true);
  });

  it('leaves a task alone when what is said is another request', async () => {
    const { service, stop, stopped } = world();
    const task = stop.begin('t1');

    await service.submit('what time is it', 'voice');

    expect(stopped).toEqual([]);
    expect(task.signal.aborted).toBe(false);
  });
});
