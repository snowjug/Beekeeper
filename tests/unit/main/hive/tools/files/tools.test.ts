import { describe, expect, it } from 'vitest';
import { GateRequestSchema } from '@shared/guardian/policy';
import { parseFileQuery } from '@shared/hive/tools/fileQuery';
import { SettingsSchema, type Settings } from '@shared/settings';
import { createHiveTools } from '@main/hive/tools/compose';
import { createFileSearchTools } from '@main/hive/tools/files/tools';
import { createFileToolsService } from '@main/hive/tools/files/service';
import { toolDefinition, type HiveTool, type ToolPlan } from '@main/hive/tools/types';
import { createFakeServices, NOW, runContext } from '../../../commands/helpers';
import { buildQueen, call, done, text, type QueenHarnessOptions } from '../support/queenHarness';
import { DOCUMENTS, DOWNLOADS, fakeSearchPort, TAX_RETURN } from '../support/fakeSearchPort';
import { changesDeps } from '../support/changesHarness';

function setup(
  over: { enabled?: boolean; access?: 'deny' | 'ask' | 'allow'; roots?: string[] } = {},
) {
  const fake = fakeSearchPort(over.roots === undefined ? {} : { roots: over.roots });
  const service = createFileToolsService({
    files: fake.port,
    enabled: () => over.enabled ?? true,
    fileAccess: () => over.access ?? 'ask',
  });
  const built = createFileSearchTools(service);
  const tool = built.tools[0] as HiveTool;
  const plan = (args: unknown): ToolPlan => tool.plan(tool.args.parse(args), { now: NOW });
  return { ...fake, service, built, tool, plan };
}

const gateOf = (planned: ToolPlan) => {
  if (!planned.ok) throw new Error(planned.message);
  return planned.gate;
};

describe('the tool that looks for files and folders', () => {
  it('takes the words of a request and filters, and nothing else', () => {
    const { tool } = setup();
    expect(tool.name).toBe('search_files');
    expect(tool.args.safeParse({ query: 'pdfs about taxes from last month' }).success).toBe(true);
    expect(
      tool.args.safeParse({
        query: 'budget',
        kind: 'spreadsheet',
        folder: 'downloads',
        changedAfter: '2026-11-02',
        changedBefore: '2026-11-09',
        largerThanMB: 1,
        smallerThanMB: 20.5,
        only: 'files',
        limit: 10,
      }).success,
    ).toBe(true);
    for (const bad of [
      { path: 'C:\\Windows' },
      { query: 'x', folder: 'windows' },
      { query: 'x', folder: 'C:\\Users\\me' },
      { kind: 'program' },
      { changedAfter: 'yesterday' },
      { changedAfter: '2026-02-31' },
      { largerThanMB: -1 },
      { largerThanMB: 'big' },
      { only: 'both' },
      { limit: 0 },
      { limit: 11 },
      { query: 'a'.repeat(101) },
      { query: 'two\nlines' },
      { query: '' },
    ]) {
      expect(tool.args.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('is described to a model as a search by plain words, with the arguments it takes', () => {
    const { tool } = setup();
    const definition = toolDefinition(tool);
    expect(definition.name).toBe('search_files');
    expect(definition.description).toContain('plain words');
    expect(Object.keys(definition.parameters['properties'] ?? {}).sort()).toEqual([
      'changedAfter',
      'changedBefore',
      'folder',
      'kind',
      'largerThanMB',
      'limit',
      'only',
      'query',
      'smallerThanMB',
    ]);
  });

  it('asks Guardian to list the files of a folder, in words that the code wrote from what it understood, and logs fixed words', () => {
    const { plan } = setup();
    const planned = plan({ query: 'pdfs about taxes from last month in downloads' });
    expect(planned.ok).toBe(true);
    const gate = gateOf(planned);
    expect(GateRequestSchema.safeParse(gate).success).toBe(true);
    expect(gate).toEqual({
      kind: 'file.list',
      summary: 'Look for PDF files named "taxes", changed in October 2026, in Downloads',
      audit: 'Look for files and folders',
      detail: `Looks in: ${DOCUMENTS}, ${DOWNLOADS}`,
      target: { path: DOWNLOADS },
    });
    // The words that were looked for are not in what the log says.
    expect(JSON.stringify(gate?.audit)).not.toContain('taxes');
  });

  it('puts the folder of the request in the step, and the first folder when it names none', () => {
    const { plan } = setup();
    expect(gateOf(plan({ query: 'budget' }))?.target).toEqual({ path: DOCUMENTS });
    expect(gateOf(plan({ query: 'budget', folder: 'downloads' }))?.target).toEqual({
      path: DOWNLOADS,
    });
    // A folder that is not one of those that are looked in is the first one, and the search finds nothing there.
    expect(gateOf(plan({ query: 'budget', folder: 'pictures' }))?.target).toEqual({
      path: DOCUMENTS,
    });
  });

  it('hands the command the request as it was understood: the words and the filters together', () => {
    const { plan } = setup();
    const planned = plan({ query: 'budget from last week', kind: 'spreadsheet', largerThanMB: 2 });
    if (!planned.ok) throw new Error(planned.message);
    expect(planned.command).toBe('tools-search-files');
    const slots = planned.slots as { query: ReturnType<typeof parseFileQuery>; limit: number };
    expect(slots.limit).toBe(5);
    expect(slots.query.words).toEqual(['budget']);
    expect(slots.query.kinds).toEqual(['spreadsheet']);
    expect(slots.query.minBytes).toBe(2 * 1024 * 1024);
    expect(slots.query.modifiedAfter).toBe(new Date(2026, 10, 2).getTime());
    const ten = plan({ query: 'budget', limit: 10 });
    if (!ten.ok) throw new Error(ten.message);
    expect((ten.slots as { limit: number }).limit).toBe(10);
  });

  it('refuses a request that asks for every file there is, and one with no folder to look in', () => {
    expect(setup().plan({ only: 'files' })).toEqual({
      ok: false,
      message: 'Say what to look for: a word of the name, a kind of file, a time or a size.',
    });
    expect(setup().plan({ query: 'the files' }).ok).toBe(false);
    expect(setup({ roots: [] }).plan({ query: 'budget' })).toEqual({
      ok: false,
      message: 'There is no folder set up to look for files in.',
    });
  });

  it('keeps the step one that Guardian takes for the longest request that a model may send, with every filter', () => {
    const { plan } = setup();
    const words = ['a', 'b', 'c'].map((letter) => letter.repeat(31)).join(' ');
    const gate = gateOf(
      plan({
        query: words,
        kind: 'spreadsheet',
        folder: 'downloads',
        changedAfter: '2026-11-02',
        changedBefore: '2026-11-09',
        largerThanMB: 1,
        smallerThanMB: 20,
      }),
    );
    expect(gate?.summary.length).toBeLessThanOrEqual(280);
    expect(GateRequestSchema.safeParse(gate).success).toBe(true);
  });

  it('runs a search for the command and shows what was found, and says when it is off', async () => {
    const on = setup();
    const planned = on.plan({ query: 'tax' });
    if (!planned.ok) throw new Error(planned.message);
    const module = on.built.modules.find((candidate) => candidate.id === planned.command);
    const result = await module?.run(planned.slots, runContext());
    expect(result?.cards.map((card) => card.kind)).toEqual(['status', 'text']);
    expect(on.search).toHaveBeenCalledTimes(1);
    expect(result?.failed).toBeUndefined();

    const off = setup({ enabled: false });
    const offPlanned = off.plan({ query: 'tax' });
    if (!offPlanned.ok) throw new Error(offPlanned.message);
    const refused = await off.built.modules[0]?.run(offPlanned.slots, runContext());
    expect(refused?.failed).toBe(true);
    expect(refused?.cards[0]).toMatchObject({ title: 'Looking for files is off' });
    expect(off.search).not.toHaveBeenCalled();
  });
});

describe('the tools of HiveTools, as the Queen is given them', () => {
  function settingsWith(
    tools: Record<string, boolean> = {},
    guardian: Record<string, unknown> = {},
  ): Settings {
    return SettingsSchema.parse({ ai: { agentEnabled: true }, tools, guardian });
  }

  it('are not offered while the switch is off, which it is until the user turns it on', () => {
    const settings = settingsWith();
    const hive = createHiveTools({
      files: fakeSearchPort().port,
      settings: () => settings,
      changes: changesDeps(),
    });
    const [tool] = hive.family.tools as [HiveTool];
    expect(hive.family.visible?.(tool, {})).toBe(false);
    settings.tools.files = true;
    expect(hive.family.visible?.(tool, {})).toBe(true);
    settings.tools.files = false;
    expect(hive.family.visible?.(tool, {})).toBe(false);
  });

  it('offer no tool that has no switch', () => {
    const settings = settingsWith({ files: true });
    const hive = createHiveTools({
      files: fakeSearchPort().port,
      settings: () => settings,
      changes: changesDeps(),
    });
    const stranger = { ...(hive.family.tools[0] as HiveTool), name: 'something_else' };
    expect(hive.family.visible?.(stranger, {})).toBe(false);
  });

  it('give the commands a service that looks at the same switch', async () => {
    const settings = settingsWith();
    const fake = fakeSearchPort();
    const hive = createHiveTools({
      files: fake.port,
      settings: () => settings,
      changes: changesDeps(),
    });
    const query = parseFileQuery('tax', NOW);
    expect(await hive.services.files.search(query, 5, new AbortController().signal)).toEqual({
      ok: false,
      reason: 'off',
    });
    expect(fake.search).not.toHaveBeenCalled();
    settings.tools.files = true;
    expect((await hive.services.files.search(query, 5, new AbortController().signal)).ok).toBe(
      true,
    );
    // What the user switched off in Settings > Guardian is off here too.
    settings.guardian.fileAccess = 'deny';
    expect(await hive.services.files.search(query, 5, new AbortController().signal)).toEqual({
      ok: false,
      reason: 'denied',
    });
    expect(await hive.services.files.open(TAX_RETURN.path, new AbortController().signal)).toEqual({
      ok: false,
      reason: 'denied',
    });
    expect(fake.open).not.toHaveBeenCalled();
  });
});

describe('the search of files in a task of the Queen, with the real gate', () => {
  function queenWith(
    tools: Record<string, boolean>,
    turns: QueenHarnessOptions['turns'],
    guardian: Record<string, unknown> = {},
    autoAnswer: 'approved' | 'declined' = 'approved',
  ) {
    const settings = SettingsSchema.parse({ ai: { agentEnabled: true }, tools, guardian });
    const fake = fakeSearchPort();
    const hive = createHiveTools({
      files: fake.port,
      settings: () => settings,
      changes: changesDeps(),
    });
    const built = buildQueen({
      settingsValue: settings,
      families: [hive.family],
      turns,
      autoAnswer,
      services: createFakeServices([], { tools: hive.services }),
    });
    return { ...built, ...fake, settings, hive };
  }

  it('is not offered to the model, and a call for it is found to be no tool, while it is off', async () => {
    const built = queenWith({}, [
      [call('search_files', { query: 'tax' }, 'a'), done],
      [text('I could not.'), done],
    ]);
    built.queen.port.start('find my tax documents');
    await built.queen.manager.idle();
    expect(built.requests[0]?.tools?.map((tool) => tool.name)).not.toContain('search_files');
    expect(JSON.stringify(built.requests[1]?.messages)).toContain('There is no tool called');
    expect(built.search).not.toHaveBeenCalled();
    expect(built.approvals.asked).toHaveLength(0);
  });

  it('is offered once the switch is on; the user is asked before it looks, and what it found is what the model is told', async () => {
    const built = queenWith({ files: true }, [
      [call('search_files', { query: 'tax', kind: 'document' }, 'a'), done],
      [text('It is in Documents.'), done],
    ]);
    built.queen.port.start('find my tax documents');
    await built.queen.manager.idle();

    expect(built.requests[0]?.tools?.map((tool) => tool.name)).toContain('search_files');
    // Guardian asks before a task reads files for the first time: the question is about the permission.
    expect(built.approvals.asked).toHaveLength(1);
    expect(built.approvals.asked[0]?.prompt.title).toBe('Let Beekeeper read files for this task?');
    expect(built.search).toHaveBeenCalledTimes(1);
    const told = built.requests[1]?.messages.find((message) => message.role === 'tool');
    expect(told?.content).toContain(TAX_RETURN.path);
    expect(built.queen.manager.list()[0]).toMatchObject({ state: 'succeeded' });
    // The log has the step, as the kind that the tool asked for and in fixed words: not what was looked for (the task's own record has the user's words).
    const records = built.audit.recent();
    const decisions = records.filter((entry) => entry.type === 'decision');
    expect(decisions.map((entry) => [entry.kind, entry.summary])).toEqual([
      ['file.list', 'Look for files and folders'],
    ]);
    expect(JSON.stringify(decisions)).not.toContain('tax');
  });

  it('tells the model the names and the places of what it found, in the request that goes to the model that plans the task, as the page of settings says', async () => {
    const built = queenWith({ files: true }, [
      [call('search_files', { query: 'tax', kind: 'document' }, 'a'), done],
      [text('It is in Documents.'), done],
    ]);
    built.queen.port.start('find my tax documents');
    await built.queen.manager.idle();
    // What goes to the model that plans the task, a cloud one included: every message of the request that carries what was found.
    const sent = (built.requests[1]?.messages ?? [])
      .map((message) => (typeof message.content === 'string' ? message.content : ''))
      .join('\n');
    expect(sent).toContain(TAX_RETURN.name);
    expect(sent).toContain(TAX_RETURN.path);
  });

  it('is refused by Guardian when the user turned off the permission to read files, and the disk is not asked', async () => {
    const built = queenWith(
      { files: true },
      [
        [call('search_files', { query: 'tax' }, 'a'), done],
        [text('I may not.'), done],
      ],
      { fileAccess: 'deny' },
    );
    built.queen.port.start('find my tax documents');
    await built.queen.manager.idle();
    expect(built.search).not.toHaveBeenCalled();
    expect(JSON.stringify(built.requests[1]?.messages)).toContain('Not allowed');
  });

  it('does not look when the user says no to the question', async () => {
    const built = queenWith(
      { files: true },
      [
        [call('search_files', { query: 'tax' }, 'a'), done],
        [text('Understood.'), done],
      ],
      {},
      'declined',
    );
    built.queen.port.start('find my tax documents');
    await built.queen.manager.idle();
    expect(built.search).not.toHaveBeenCalled();
    expect(JSON.stringify(built.requests[1]?.messages)).toContain('The user said no');
  });

  it('does not look when the switch is turned off after the question was answered but before the step ran', async () => {
    const built = queenWith({ files: true }, [
      [call('search_files', { query: 'tax' }, 'a'), done],
      [text('It is off now.'), done],
    ]);
    // The user turns the switch off while the question is open: the step was allowed, and the service says no all the same.
    built.approvals.autoAnswer = null;
    built.approvals.onAsk = (asked) => {
      built.settings.tools.files = false;
      asked.answer('approved');
    };
    built.queen.port.start('find my tax documents');
    await built.queen.manager.idle();
    expect(built.search).not.toHaveBeenCalled();
    expect(JSON.stringify(built.requests[1]?.messages)).toContain('Looking for files is off');
  });
});
