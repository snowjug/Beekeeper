/**
 * The files tools as the app puts them together: the bar's own path (the assistant, the command engine with every command, the commands' services) with the
 * service of HiveTools under it, and a port of the files that is the only fake. It proves that the feature is reachable by what a person types, that it is off
 * until they turn it on, and that the rules of the bar (read-only mode, the history, the conversation) hold for it.
 */
import { describe, expect, it, vi } from 'vitest';
import type { HistoryEntry } from '@shared/cards';
import { parseFileQuery } from '@shared/hive/tools/fileQuery';
import { SettingsSchema, type Settings } from '@shared/settings';
import { AssistantService } from '@main/assistant/assistantService';
import { allCommands, createCommandEngine } from '@main/commands';
import { createFilePort } from '@main/hive/files/port';
import { createHiveTools } from '@main/hive/tools/compose';
import { createFakeLogger, createFakeServices, NOW } from '../../../commands/helpers';
import { fakeSearchPort, TAX_RETURN } from '../support/fakeSearchPort';
import { changesDeps, DAY, KB } from '../support/changesHarness';
import { FakeDisk } from '../support/fakeDisk';
import { FakeOps } from '../support/fakeOps';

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

describe('a known folder that was moved to a directory of another name', () => {
  const WORK_DOCS = 'D:\\WorkDocs';
  const INCOMING = 'D:\\Incoming';
  const MOVED = [
    { name: 'Documents', path: WORK_DOCS },
    { name: 'Downloads', path: INCOMING },
  ];

  function moved(
    folders: { name: string; path: string }[] = MOVED,
    tools: Record<string, unknown> = {},
  ) {
    const settings = SettingsSchema.parse({
      tools: { files: true, fileChanges: true, duplicates: true, ...tools },
    });
    const disk = new FakeDisk()
      .file(`${WORK_DOCS}\\budget.xlsx`, KB, NOW.getTime() - DAY)
      .file(`${INCOMING}\\budget.pdf`, KB, NOW.getTime() - DAY);
    const port = createFilePort({
      fs: disk,
      roots: () => folders,
      protectedPaths: () => [],
      openPath: () => Promise.resolve(true),
    });
    const ops = new FakeOps();
    ops.file(`${folders[0]?.path ?? ''}\\Holiday.jpg`, KB, NOW.getTime() - DAY);
    ops.file(`${folders[1]?.path ?? ''}\\report.pdf`, KB, NOW.getTime() - DAY);
    const hive = createHiveTools({
      files: port,
      settings: () => settings,
      changes: changesDeps({
        ops,
        now: () => NOW.getTime(),
        copies: {
          hashes: { hash: () => Promise.resolve('same') },
          trash: { trash: () => Promise.resolve(true) },
          isFixed: () => Promise.resolve(true),
        },
      }),
    });
    const { changes, duplicates } = hive.services;
    if (changes === undefined || duplicates === undefined) throw new Error('no services');
    const assistant = new AssistantService({
      engine: createCommandEngine({ modules: allCommands, logger: createFakeLogger() }),
      getServices: () => createFakeServices([], { tools: hive.services }),
      getSettings: () => settings,
      logger: createFakeLogger(),
      streamer: null,
      emitStream: vi.fn(),
      now: () => NOW,
      newId: () => 'id',
    });
    const signal = new AbortController().signal;
    return { hive, changes, duplicates, assistant, signal, ops };
  }

  it('is searched by the name that Windows knows it by', async () => {
    const { hive, assistant, signal } = moved();
    const found = await hive.services.files.search(
      parseFileQuery('budget in my documents', NOW),
      10,
      signal,
    );
    if (!found.ok) throw new Error(found.reason);
    expect(found.value.searched).toEqual(['Documents']);
    expect(found.value.found.map((file) => file.path)).toEqual([`${WORK_DOCS}\\budget.xlsx`]);
    const said = await assistant.submit('find budget files in my downloads', 'text');
    expect(JSON.stringify(said.cards)).toContain('budget.pdf');
    expect(JSON.stringify(said.cards)).not.toContain('budget.xlsx');
  });

  it('is sorted, renamed in and looked through for copies under that name', async () => {
    const { changes, duplicates, signal } = moved();
    expect(changes.folders()).toEqual(['Documents', 'Downloads']);
    const sorted = await changes.plan({ folder: 'downloads', strategy: 'kind' }, 'user', signal);
    expect(sorted).toMatchObject({ ok: true, plan: { root: INCOMING } });
    const renamed = await changes.planRename(
      {
        folder: 'documents',
        selection: { kinds: [], extensions: [], words: [] },
        steps: [{ op: 'case', to: 'lower' }],
      },
      'user',
      signal,
    );
    expect(renamed).toMatchObject({ ok: true, plan: { root: WORK_DOCS } });
    expect(await changes.survey('documents', signal)).toMatchObject({ ok: true });
    const copies = await duplicates.find(
      { folder: 'downloads', kinds: [], keep: 'original', scope: 'copies' },
      'user',
      signal,
    );
    expect(copies).toMatchObject({ ok: true, plan: { root: INCOMING } });
  });

  it('is offered by buttons that the bar understands', async () => {
    const { assistant } = moved();
    const asked = await assistant.submit('organize my files', 'text');
    const card = asked.cards[0];
    const actions = card?.kind === 'status' ? (card.actions ?? []) : [];
    expect(actions.map((action) => action.label)).toEqual(['Documents', 'Downloads']);
    const press = actions[1];
    const pressed = await assistant.submit(press?.type === 'command' ? press.text : '', 'text');
    expect(JSON.stringify(pressed.cards)).toContain('report.pdf');
  });

  it('is what the gate of a task names', () => {
    const { hive } = moved();
    const target = (name: string, args: unknown) => {
      const tool = hive.family.tools.find((candidate) => candidate.name === name);
      const planned = tool?.plan(tool.args.parse(args), { now: NOW });
      return planned?.ok === true ? planned.gate?.target : planned;
    };
    expect(target('search_files', { query: 'budget', folder: 'downloads' })).toEqual({
      path: INCOMING,
    });
    expect(target('plan_organize_files', { folder: 'documents', strategy: 'kind' })).toEqual({
      path: WORK_DOCS,
    });
  });

  it('is never taken for another folder whose directory has the same name', async () => {
    const rules = [{ folder: 'Invoices', extensions: ['pdf', 'jpg'], nameContains: [] }];
    const { changes, signal } = moved(
      [
        { name: 'Documents', path: 'D:\\Work\\Downloads' },
        { name: 'Downloads', path: INCOMING },
      ],
      { downloadRules: rules },
    );
    // The rules are for Downloads, not for a directory that is called so.
    expect(await changes.plan({ folder: 'documents', strategy: 'rules' }, 'user', signal)).toEqual({
      ok: false,
      reason: 'rules-elsewhere',
    });
  });

  it('is sorted by the rules of the user when it is Downloads that was moved', async () => {
    const rules = [{ folder: 'Invoices', extensions: ['pdf'], nameContains: [] }];
    const { changes, signal } = moved(MOVED, { downloadRules: rules });
    expect(
      await changes.plan({ folder: 'downloads', strategy: 'rules' }, 'user', signal),
    ).toMatchObject({ ok: true, plan: { root: INCOMING } });
    expect(await changes.survey('downloads', signal)).toMatchObject({
      ok: true,
      survey: { ruled: 1 },
    });
  });

  it('keeps its name on the card of a search for copies and on the button of that card', async () => {
    const { assistant, ops } = moved();
    ops.file(`${INCOMING}\\Old\\report.pdf`, KB, NOW.getTime() - DAY);
    const found = await assistant.submit('find duplicate files in my downloads', 'text');
    const card = found.cards[0];
    expect(card).toMatchObject({ title: 'Some files in Downloads are the same' });
    const press = card?.kind === 'status' ? card.actions?.[0] : undefined;
    expect(press).toMatchObject({ text: 'find all duplicate files in my downloads' });
    const again = await assistant.submit(press?.type === 'command' ? press.text : '', 'text');
    expect(again.cards[0]).toMatchObject({ title: '1 copy in Downloads' });
  });

  it('is refused rather than another folder that the engine would take for it', async () => {
    const twins = moved([
      { name: 'Documents', path: 'D:\\Work\\Files' },
      { name: 'Downloads', path: 'E:\\Files' },
    ]);
    expect(
      await twins.changes.plan({ folder: 'downloads', strategy: 'kind' }, 'user', twins.signal),
    ).toEqual({ ok: false, reason: 'no-such-folder' });
  });
});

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
