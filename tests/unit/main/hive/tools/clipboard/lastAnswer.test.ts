/**
 * What is said about the last answer after the clipboard history was shown: "copy that" and "repeat that" work from the text of the last answer, and the list of what the user copied is not an answer that
 * either may take. Through the real service of the bar, the real commands and the real history: after the list was shown, nothing that was copied is on the clipboard again, said aloud, in the history
 * of what was asked, or in the context that the conversation keeps, and the answer that was before it is not given in its place.
 */
import { describe, expect, it, vi } from 'vitest';
import { SettingsSchema, type Settings } from '@shared/settings';
import { AssistantService } from '@main/assistant/assistantService';
import { allCommands, createCommandEngine } from '@main/commands';
import { createHiveTools } from '@main/hive/tools/compose';
import type { FileSearchPort } from '@main/hive/tools/ports';
import { createFakeLogger, createFakeServices, NOW } from '../../../commands/helpers';
import { FakeClipboard, FakeEvery, notepad, SELF_PID } from './support';

const SECRET_WORDS = 'the quarterly numbers are bad';

async function world() {
  const settings: Settings = SettingsSchema.parse({
    privacy: { saveHistory: true },
    tools: { clipboardHistory: true },
  });
  const clipboard = new FakeClipboard();
  const timer = new FakeEvery();
  let serial = 0;
  const tools = createHiveTools({
    files: {} as FileSearchPort,
    settings: () => settings,
    clipboard: {
      probe: clipboard,
      text: clipboard,
      foreground: () => Promise.resolve(notepad),
      selfPid: SELF_PID,
      isPrivate: () => false,
      every: timer.every,
      newId: () => {
        serial += 1;
        return `id${String(serial)}`;
      },
    },
  });
  tools.refresh();
  await tools.services.clipboard?.poll();
  clipboard.copy(SECRET_WORDS);
  await tools.services.clipboard?.poll();

  const services = createFakeServices(allCommands, { tools: tools.services });
  const logger = createFakeLogger();
  const emitStream = vi.fn();
  let counter = 0;
  const service = new AssistantService({
    engine: createCommandEngine({ modules: allCommands, logger }),
    getServices: () => services,
    getSettings: () => settings,
    logger,
    streamer: null,
    emitStream,
    now: () => NOW,
    newId: () => `id-${(counter += 1)}`,
  });
  services.ui.getLastAnswerText.mockImplementation(() => service.getLastAnswerText());
  return { service, services, emitStream, clipboard };
}

describe('the last answer, after the clipboard history was shown', () => {
  it('shows what was copied, and gives it to nobody else', async () => {
    const { service, services, emitStream } = await world();
    const shown = await service.submit('show my clipboard history', 'text');
    expect(JSON.stringify(shown.cards)).toContain(SECRET_WORDS);
    // What is said aloud is the count, in words that are ours.
    expect(shown.speech).toBe('There is one item in your clipboard history. It is on the screen.');

    expect(service.getLastAnswerText()).toBeNull();
    expect(JSON.stringify(service.getTurns())).not.toContain('quarterly');
    const saved = (services.history.add as unknown as { mock: { calls: unknown[][] } }).mock.calls;
    expect(JSON.stringify(saved)).not.toContain('quarterly');
    expect(saved).toHaveLength(1);
    expect(saved[0]?.[0]).toMatchObject({
      text: 'show my clipboard history',
      summary: 'Your clipboard history. 1 item, newest first.',
    });
    expect(emitStream).not.toHaveBeenCalled();
  });

  it('is not what "copy that" copies, and not what "repeat that" says, and the answer before it is not given in its place', async () => {
    const { service, services } = await world();
    await service.submit('calculate 15% of 2400', 'text');
    expect(service.getLastAnswerText()).toContain('360');

    await service.submit('show my clipboard history', 'text');
    const copied = await service.submit('copy that', 'text');
    expect(copied.cards[0]).toMatchObject({ kind: 'status', title: 'Nothing to copy yet' });
    expect(services.ui.copyToClipboard).not.toHaveBeenCalled();

    const repeated = await service.submit('repeat that', 'text');
    expect(repeated.cards[0]).toMatchObject({ kind: 'status', title: 'Nothing to repeat yet' });
    expect(JSON.stringify([copied, repeated])).not.toContain('quarterly');
  });

  it('leaves "copy that" working for an answer that follows it', async () => {
    const { service, services } = await world();
    await service.submit('show my clipboard history', 'text');
    await service.submit('calculate 15% of 2400', 'text');
    await service.submit('copy that', 'text');
    expect(services.ui.copyToClipboard).toHaveBeenCalledTimes(1);
    expect(String(vi.mocked(services.ui.copyToClipboard).mock.calls[0]?.[0])).toContain('360');
  });
});
