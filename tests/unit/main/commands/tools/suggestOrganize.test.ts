import { describe, expect, it, vi } from 'vitest';
import type { Card, StatusCard, TextCard } from '@shared/cards';
import { SettingsSchema } from '@shared/settings';
import { allCommands, createCommandEngine } from '@main/commands';
import { AssistantService } from '@main/assistant/assistantService';
import { createHiveTools } from '@main/hive/tools/compose';
import { createFakeLogger, createFakeServices, matchOf, NOW } from '../helpers';
import { suggestOrganizeCommand } from '@main/commands/tools/suggestOrganize';
import { changesDeps, DAY, DOWNLOADS, KB } from '../../hive/tools/support/changesHarness';
import { fakeSearchPort } from '../../hive/tools/support/fakeSearchPort';
import { FakeOps } from '../../hive/tools/support/fakeOps';

const engine = createCommandEngine({ modules: allCommands });
const idFor = (text: string): string | null =>
  engine.parse(text, { now: NOW, turns: [] })?.command.id ?? null;

describe('the words that ask how to sort a folder', () => {
  it.each([
    ['How should I organize my downloads?', 'downloads'],
    ['how should i organise my download folder', 'downloads'],
    ['how can I sort my pictures?', 'pictures'],
    ['how do I best tidy up my desktop', 'desktop'],
    ['how would you organize the documents folder?', 'documents'],
    ['how might we clean up my docs', 'documents'],
    ['suggest a way to sort my downloads', 'downloads'],
    ['suggest some ways of organizing my photos', 'pictures'],
    ['suggest how to organize my downloads', 'downloads'],
    ['suggest how I should tidy up my desktop', 'desktop'],
    ['can you suggest a way to arrange my documents please', 'documents'],
    ["What's the best way to organize my documents?", 'documents'],
    ['what is a good way of sorting out my downloads', 'downloads'],
    ['help me organize my pictures', 'pictures'],
  ])('%s', (words, folder) => {
    expect(idFor(words)).toBe('suggest-organization');
    expect(matchOf(suggestOrganizeCommand, words)?.slots).toEqual({ folder });
  });

  it.each([
    'how should I organize my files?',
    'suggest a way to sort my stuff',
    'how do I tidy up things',
  ])('%s asks which folder', (words) => {
    expect(idFor(words)).toBe('suggest-organization');
    expect(matchOf(suggestOrganizeCommand, words)?.slots).toEqual({ folder: undefined });
  });

  it.each([
    ['organize my downloads', 'organize-files'],
    ['sort my downloads by month', 'organize-files'],
    ['please tidy up my desktop', 'organize-files'],
    ['rename my files in downloads to lowercase', 'rename-files'],
    ['find pdfs in my downloads', 'search-files'],
  ])('leaves "%s" to %s', (words, command) => {
    expect(idFor(words)).toBe(command);
  });

  it.each([
    'how should I organize my week?',
    'how do I organize a party',
    'suggest a way to sort this list',
    'how do I sort my pictures by date',
    'what is the best way to make tea',
  ])('does not take "%s"', (words) => {
    expect(idFor(words)).not.toBe('suggest-organization');
  });

  it('has examples that it takes itself', () => {
    for (const example of suggestOrganizeCommand.examples)
      expect(idFor(example)).toBe('suggest-organization');
  });
});

/** The bar through the whole of the application: the composition of the everyday tools over a disk in memory. */
function setup(tools: Record<string, unknown> = { fileChanges: true }, readOnly = false) {
  const ops = new FakeOps();
  for (const [name, age] of [
    ['Report.pdf', 2],
    ['photo.jpg', 2],
    ['holiday.jpg', 40],
  ] as const) {
    ops.file(`${DOWNLOADS}\\${name}`, KB, NOW.getTime() - age * DAY);
  }
  const settings = SettingsSchema.parse({
    ai: { useAzureOpenAi: false },
    tools,
    guardian: { readOnly },
  });
  const hive = createHiveTools({
    files: fakeSearchPort().port,
    settings: () => settings,
    changes: changesDeps({ ops, now: () => NOW.getTime() }),
  });
  const services = createFakeServices(allCommands, { tools: hive.services });
  let counter = 0;
  const logger = createFakeLogger();
  const service = new AssistantService({
    engine: createCommandEngine({ modules: allCommands, logger }),
    getServices: () => services,
    getSettings: () => settings,
    logger,
    streamer: null,
    emitStream: () => {},
    now: () => NOW,
    newId: () => {
      counter += 1;
      return `id-${String(counter)}`;
    },
  });
  return { service, ops, services };
}

const status = (card: Card | undefined): StatusCard => {
  if (card?.kind !== 'status') throw new Error(`not a status card: ${card?.kind ?? 'none'}`);
  return card;
};

describe('asking the bar how to sort a folder', () => {
  it('suggests a way, lists what each way would make, and moves nothing', async () => {
    const { service, ops } = setup();
    const result = await service.submit('how should I organize my downloads?', 'text');
    const card = status(result.cards[0]);
    expect(card.title).toBe('Suggested for Downloads: sort by kind of file');
    expect(card.detail).toBe(
      'The 3 files are of 2 kinds, so a folder for each keeps like with like. Nothing was changed.',
    );
    expect(card.actions).toEqual([
      { type: 'command', label: 'Sort by kind', text: 'organize my downloads by type' },
      { type: 'command', label: 'Sort by month', text: 'organize my downloads by month' },
      {
        type: 'command',
        label: 'Sort by kind and month',
        text: 'organize my downloads by type and month',
      },
    ]);
    expect((result.cards[1] as TextCard).markdown).toBe(
      [
        '- By kind of file \u00b7 2 folders: **Images** 2, **Documents** 1',
        '- By month \u00b7 2 folders: **2026-11** 2, **2026-10** 1',
        '- By kind of file and month \u00b7 3 folders: `Documents\\2026-11` 1, `Images\\2026-10` 1, `Images\\2026-11` 1',
      ].join('\n'),
    );
    expect(ops.log).toEqual([]);
  });

  it('gives buttons that sort, after the same preview and yes as any sorting', async () => {
    const { service, ops, services } = setup();
    const asked = vi.spyOn(services.confirm, 'request');
    const first = await service.submit('how should I organize my downloads', 'text');
    const buttons = status(first.cards[0]).actions ?? [];
    const titles: string[] = [];
    for (const button of buttons) {
      if (button.type !== 'command') throw new Error('not a command button');
      const preview = await service.submit(button.text, 'chip');
      titles.push(status(preview.cards[0]).title);
      expect(ops.log).toEqual([]);
    }
    expect(titles).toEqual([
      'Sort Downloads by kind of file',
      'Sort Downloads by month',
      'Sort Downloads by kind of file and month',
    ]);
    // Each preview asked whether to move the files: nothing is moved until that is answered with a yes.
    expect(asked).toHaveBeenCalledTimes(3);
  });

  it('says that organizing files is off until it is switched on, and is let through in read-only mode', async () => {
    const off = setup({});
    const refused = await off.service.submit('how should I organize my downloads', 'text');
    expect(status(refused.cards[0]).title).toBe('Organizing files is off');
    const looking = setup({ fileChanges: true }, true);
    const answered = await looking.service.submit('how should I organize my downloads', 'text');
    expect(status(answered.cards[0]).title).toBe('Suggested for Downloads: sort by kind of file');
    expect(looking.ops.log).toEqual([]);
  });

  it('asks which folder, with a button that asks the same about each', async () => {
    const { service } = setup();
    const result = await service.submit('how should I organize my files', 'text');
    const card = status(result.cards[0]);
    expect(card.title).toBe('Which folder should I look at?');
    const asked = (card.actions ?? []).map((action) =>
      action.type === 'command' ? idFor(action.text) : null,
    );
    expect(asked.length).toBeGreaterThan(0);
    expect(new Set(asked)).toEqual(new Set(['suggest-organization']));
  });
});
