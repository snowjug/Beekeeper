/**
 * The files tools as the app puts them together: the bar's own path (the assistant, the command engine with every command, the commands' services) with the
 * service of HiveTools under it, and a port of the files that is the only fake. It proves that the feature is reachable by what a person types, that it is off
 * until they turn it on, and that the rules of the bar (read-only mode, the history, the conversation) hold for it.
 */
import { describe, expect, it, vi } from 'vitest';
import type { HistoryEntry } from '@shared/cards';
import { SettingsSchema, type Settings } from '@shared/settings';
import { AssistantService } from '@main/assistant/assistantService';
import { allCommands, createCommandEngine } from '@main/commands';
import { createHiveTools } from '@main/hive/tools/compose';
import { createFakeLogger, createFakeServices, NOW } from '../../../commands/helpers';
import { fakeSearchPort, TAX_RETURN } from '../support/fakeSearchPort';
import { changesDeps } from '../support/changesHarness';

function setup(settingsPatch: Record<string, unknown> = {}) {
  const settings: Settings = SettingsSchema.parse(settingsPatch);
  const fake = fakeSearchPort();
  const hive = createHiveTools({
    files: fake.port,
    settings: () => settings,
    changes: changesDeps(),
  });
  const historyAdd = vi.fn((entry: Omit<HistoryEntry, 'id'>) => ({ id: 'history-1', ...entry }));
  const services = createFakeServices([], {
    tools: hive.services,
    history: { add: historyAdd, noteTask: () => true, list: () => [], clear: () => 0 },
  });
  const logger = createFakeLogger();
  let counter = 0;
  const assistant = new AssistantService({
    engine: createCommandEngine({ modules: allCommands, logger }),
    getServices: () => services,
    getSettings: () => settings,
    logger,
    streamer: null,
    emitStream: vi.fn(),
    now: () => NOW,
    newId: () => `id-${(counter += 1)}`,
  });
  return { assistant, settings, historyAdd, ...fake };
}

describe('looking for files from the bar', () => {
  it('is off until the user turns it on: the bar says so, and the disk is not asked', async () => {
    const { assistant, search } = setup();
    const result = await assistant.submit('find pdfs about taxes in downloads', 'text');
    expect(result.cards).toHaveLength(1);
    expect(result.cards[0]).toMatchObject({ kind: 'status', title: 'Looking for files is off' });
    expect(search).not.toHaveBeenCalled();
  });

  it('answers once the switch is on, with what it found, and opens the one that the user says', async () => {
    const { assistant, settings, search, open } = setup();
    settings.tools.files = true;
    const found = await assistant.submit('find pdfs about taxes in downloads', 'text');
    expect(found.cards.map((card) => card.kind)).toEqual(['status', 'text']);
    expect(search).toHaveBeenCalledTimes(1);
    const query = search.mock.calls[0]?.[0] as { extensions: string[]; root: string };
    expect(query).toMatchObject({ extensions: ['.pdf'], root: 'downloads' });

    const opened = await assistant.submit('open 1', 'text');
    expect(opened.cards[0]).toMatchObject({ kind: 'status', title: 'Opened tax return 2025.pdf' });
    expect(open.mock.calls.map((call) => call[0])).toEqual([TAX_RETURN.path]);
    // The folder is shown in File Explorer: it is never opened.
    const shown = await assistant.submit('open 2', 'text');
    expect(shown.cards[0]).toMatchObject({ title: 'Showing Taxes in File Explorer' });
  });

  it('keeps the names of what was found out of the history, which keeps the first line of what was shown', async () => {
    const { assistant, settings, historyAdd } = setup();
    settings.tools.files = true;
    await assistant.submit('find pdfs about taxes in downloads', 'text');
    const entry = historyAdd.mock.calls[0]?.[0];
    expect(entry?.summary).toBe('Found 2 matches. PDF files named "taxes", in Downloads.');
    expect(JSON.stringify(entry)).not.toContain('tax return');
  });

  it('is a look, so read-only mode lets it through, and opening a file is a change, so it does not', async () => {
    const { assistant, settings, open } = setup({ guardian: { readOnly: true } });
    settings.tools.files = true;
    const found = await assistant.submit('find pdfs about taxes in downloads', 'text');
    expect(found.cards[0]).toMatchObject({ title: 'Found 2 matches' });
    const opened = await assistant.submit('open 1', 'text');
    expect(JSON.stringify(opened.cards)).toContain('Read-only mode');
    expect(open).not.toHaveBeenCalled();
  });

  it('forgets what it found with the conversation: after a private session the numbers mean nothing', async () => {
    const { assistant, settings, open } = setup();
    settings.tools.files = true;
    await assistant.submit('find pdfs about taxes in downloads', 'text');
    assistant.forgetConversation();
    const result = await assistant.submit('open 1', 'text');
    expect(open).not.toHaveBeenCalled();
    expect(JSON.stringify(result.cards)).not.toContain('Opened');
  });

  it('is turned off again by the switch, even for a list that was shown before', async () => {
    const { assistant, settings, open } = setup();
    settings.tools.files = true;
    await assistant.submit('find pdfs about taxes in downloads', 'text');
    settings.tools.files = false;
    const result = await assistant.submit('open 1', 'text');
    expect(result.cards[0]).toMatchObject({ title: 'Looking for files is off' });
    expect(open).not.toHaveBeenCalled();
  });

  it('is refused when the user turned off the permission to read files in Guardian', async () => {
    const { assistant, settings, search } = setup({ guardian: { fileAccess: 'deny' } });
    settings.tools.files = true;
    const result = await assistant.submit('find pdfs about taxes in downloads', 'text');
    expect(result.cards[0]).toMatchObject({ title: 'Reading your files is off' });
    expect(search).not.toHaveBeenCalled();
  });
});
