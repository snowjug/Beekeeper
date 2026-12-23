import { describe, expect, it } from 'vitest';
import type { ConversationTurn, TextCard } from '@shared/cards';
import { SettingsSchema } from '@shared/settings';
import { allCommands, createCommandEngine } from '@main/commands';
import { searchEverythingCommand } from '@main/commands/tools/searchEverything';
import {
  createUniversalSearch,
  type SearchResults,
  type UniversalSearch,
} from '@main/hive/tools/search/service';
import { createFakeServices, matchOf, parseContext, runContext } from '../helpers';

const engine = createCommandEngine({ modules: allCommands });
const idFor = (text: string, turns: readonly ConversationTurn[] = []): string | null =>
  engine.parse(text, parseContext(turns))?.command.id ?? null;

const RESULTS: SearchResults = {
  files: [
    {
      path: 'C:\\Users\\me\\Documents\\budget [link](https:x).xlsx',
      name: 'budget [link](https:x).xlsx',
      folder: 'Documents',
      modifiedAt: 0,
      sizeBytes: 10,
      kind: 'file',
    },
  ],
  notes: ['Budget review on **Friday**'],
  reminders: [],
  history: [],
  apps: ['Calculator', 'Paint.NET', 'Dashboard'],
  workspaces: ['writing'],
  clipboard: true,
  partial: false,
  skipped: [{ source: 'history', why: 'not-chosen' }],
};

function world(chosen = true, results: SearchResults = RESULTS) {
  const asked: string[] = [];
  const search: UniversalSearch = chosen
    ? {
        chosen: () => ['files', 'notes'],
        search: (query) => {
          asked.push(query);
          return Promise.resolve(results);
        },
      }
    : createUniversalSearch({
        settings: () => SettingsSchema.parse({}),
        files: {
          search: () => Promise.reject(new Error('not used')),
          unavailable: () => null,
        },
      });
  const services = createFakeServices(allCommands, {
    tools: {
      files: {
        unavailable: () => null,
        roots: () => [],
        search: () => Promise.reject(new Error('not used')),
        open: () => Promise.reject(new Error('not used')),
        reveal: () => Promise.reject(new Error('not used')),
      },
      search,
    },
  });
  return { asked, ctx: runContext({ services }) };
}

const run = (w: ReturnType<typeof world>, text: string) => {
  const match = matchOf(searchEverythingCommand, text);
  if (match === null) throw new Error(`not understood: ${text}`);
  return searchEverythingCommand.run(match.slots, w.ctx);
};

describe('the words that search everything', () => {
  it.each([
    ['search everything for budget', 'budget'],
    ['search everywhere for the lease', 'lease'],
    ['search all my stuff for taxes', 'taxes'],
    ['look everywhere for "Q3 plan"', 'q3 plan'],
    ['search my pc for invoices', 'invoices'],
    ['find the quarterly report everywhere', 'quarterly report'],
    ['search for budget everywhere', 'budget'],
    ['universal search for budget', 'budget'],
    ['search everything', ''],
    ['search for budget on my pc', 'budget'],
    ['find the lease on this computer', 'lease'],
    ['search my pc invoices', 'invoices'],
    ['search for salt and pepper everywhere', 'salt and pepper'],
  ])('are understood: "%s"', (text, query) => {
    expect(matchOf(searchEverythingCommand, text)?.slots).toEqual({ query });
    expect(idFor(text)).toBe('search-everything');
  });

  it.each([
    'search for budget',
    'find budget files',
    'search everything for cats on youtube',
    'search the web for songs everywhere',
    'search for how to speed up windows on my pc',
    'search for "salt and pepper everywhere"',
    'what is everywhere',
    'search google for the lease on my pc',
    'open youtube.com on my computer',
    'search for wallpapers for my desktop',
    'where can i find drivers on my computer',
    'tell me how to search my pc',
    'what is the best way to search for files on my computer',
    'do i have drivers on my computer',
  ])('are not taken for them: "%s"', (text) => {
    expect(idFor(text)).not.toBe('search-everything');
  });

  // c-sec 131529 F1, c-wire 135738 F1, c-sec 140927 F1: words that name this PC never go to the web, whatever else they hold, and a verb typed wrong changes nothing.
  it.each([
    'search my pc for "online PRIVATE"',
    'search everything for \u201conline banking\u201d',
    'search my pc for cats on youtube',
    'search everything for the deck and email it to sam',
    'search all my stuff for taxes, then send it to sam',
    'search this computer for the lease',
    'search for payroll everywhere and open it',
    'search my pc for payroll and open it on youtube',
    'search everything for payroll and open it on youtube',
    'search for payroll everywhere then delete it',
    'search my stuff for the weather in paris',
    'search for confidential payroll everywhere and email it to sam',
    'search for confidential payroll everywhere, then send it to sam',
    'search my pc for confidential payroll and open an explainer on youtube',
    'serach my pc for "online PRIVATE"',
    'search my pc about the lease',
    'find and replace everywhere',
    'look through my computer and tell me what is big',
    'search for payroll on my pc afterwards',
    'search for payroll on my pc after that please',
    'search for payroll on my pc after which',
    'find the lease everywhere afterwards',
    'search everything for payroll on my pc on youtube',
    'look up payroll on my computer',
    'search for payroll on my pc for tax purposes',
    'search for payroll everywhere right now',
    'search for payroll on my pc at google',
    'search for payroll on my pc to watch it on youtube',
    'search for payroll everywhere to open it',
    'search for payroll everywhere in order to read it',
    'search for payroll from my pc',
    'search for public recipes then search my pc for confidential payroll',
    'search for public recipes; search my pc for confidential payroll',
    'look up confidential payroll on my pc',
    'search on my pc for confidential payroll',
    // c-cor 145438 F3: a later part that acts on what was found keeps the search here, whatever place is named.
    'search everything for payroll and look it up on youtube',
    'search everything for the lease to read it online',
    'then search everything for payroll',
    'maybe search my pc for payroll',
    'i was hoping you could quickly find the lease on my computer',
  ])('keep "%s" on this PC', (text) => {
    expect(idFor(text)).toBe('search-everything');
  });

  it('take "do a search" as a search, with nothing left undone', () => {
    expect(
      matchOf(searchEverythingCommand, 'do a search on my computer for the lease')?.slots,
    ).toEqual({ query: 'lease' });
  });

  it('look up words in a folder of the user with the file search', () => {
    expect(idFor('look up payroll in my documents')).toBe('search-files');
  });

  it.each([
    'search everything for salt and pepper on youtube',
    'search everything for cats, dogs on youtube',
    // c-adv 175302 F4: "play" after an "and" is a word of the query, not something done with what is found.
    'search everything for plug and play on youtube',
  ])('leave "%s" to the web: its words say where', (text) => {
    expect(engine.parse(text, parseContext())?.command.sendsWords).toBe(true);
  });

  // c-cor 135709 F1, c-adv 141432 F3, c-cor 154153: a search of the user's own folders or of what Beekeeper keeps is never the web's either.
  it.each([
    'search for payroll in my stuff',
    'look up payroll in my documents',
    'search my browser history for payroll',
    'search my clipboard history for thanks',
    'find my payslip in my downloads and youtube it',
    'watch the payroll video on my pc on youtube',
    'stream payroll from my pc at youtube',
    'find my project files named payroll on my pc to open it',
  ])('give "%s" to no command that sends words out', (text) => {
    const winner = engine.parse(text, parseContext())?.command;
    expect(winner?.sendsWords).toBeUndefined();
    expect(winner?.id).not.toBe('web-search');
  });

  it('answer words of this PC that they cannot take apart here, and send nothing', async () => {
    for (const text of [
      'find and replace everywhere',
      'look through my computer and tell me what is big',
    ]) {
      expect(matchOf(searchEverythingCommand, text)?.slots).toEqual({ query: '', unclear: true });
    }
    const result = await run(world(), 'find and replace everywhere');
    expect(result.cards[0]).toMatchObject({ title: 'That is about your own PC' });
  });

  it('search a request of several steps and say that the rest was not done, and take what is in quotes as the words looked for', () => {
    expect(
      matchOf(searchEverythingCommand, 'search everything for the deck and email it to sam'),
    ).toEqual({ slots: { query: 'deck', rest: true }, score: 0.89 });
    expect(
      matchOf(searchEverythingCommand, 'search for payroll everywhere and show it to me'),
    ).toEqual({ slots: { query: 'payroll', rest: true }, score: 0.89 });
    // A search that comes after something else is the one that is done here.
    expect(
      matchOf(searchEverythingCommand, 'search for recipes then search my pc for payroll'),
    ).toEqual({ slots: { query: 'payroll', rest: true }, score: 0.89 });
    expect(matchOf(searchEverythingCommand, 'search my pc for "copy and paste"')?.slots).toEqual({
      query: 'copy and paste',
    });
    expect(matchOf(searchEverythingCommand, 'serach my pc about the lease')?.slots).toEqual({
      query: 'lease',
    });
  });
});

describe('a search of everything from the bar', () => {
  it('says where to choose while no place is chosen', async () => {
    const result = await run(world(false), 'search everything for budget');
    expect(result.cards[0]).toMatchObject({ title: 'Choose where I may search' });
  });

  it('shows what was found as words only, with buttons that other commands take, and "open 1" for the files', async () => {
    const w = world();
    const result = await run(w, 'search everything for budget');
    expect(w.asked).toEqual(['budget']);
    expect(result.cards[0]).toMatchObject({
      title: '6 results for “budget”',
      detail: 'Not searched: what you asked before (not chosen).',
      sensitive: true,
      summary: 'Searched your things',
    });
    const list = result.cards[1] as TextCard;
    expect(list).toMatchObject({ sensitive: true, inertLinks: true });
    expect(list.markdown).toContain('`budget [link](https:x).xlsx`');
    expect(list.markdown).toContain('`Budget review on **Friday**`');
    expect(list.markdown).toContain('press “Search clipboard history”');
    // An app whose name would be read as a website, or as another command ("open dashboard" is Beekeeper's own), gets no button.
    expect(list.actions?.map((action) => action.label)).toEqual([
      'Open Calculator',
      'Start writing',
      'Search clipboard history',
    ]);
    for (const action of list.actions ?? []) {
      expect(action.type === 'command' && idFor(action.text)).toBeTruthy();
    }
    expect(result.context).toEqual({
      found: [{ path: RESULTS.files[0]?.path, kind: 'file' }],
    });
    expect(
      idFor('open 1', [
        {
          id: 't',
          at: w.ctx.now.getTime(),
          text: 'search everything for budget',
          commandId: 'search-everything',
          context: result.context,
        },
      ]),
    ).toBe('found-file');
  });

  it('asks what to look for when no word was given', async () => {
    const result = await run(world(), 'search everything');
    expect(result.cards[0]).toMatchObject({ title: 'What should I look for?' });
  });

  it.each(['thanks', 'for me', 'please', '6" ruler'])(
    'offers a clipboard history search of the very words, "%s"',
    async (query) => {
      const result = await run(world(), `search everything for "${query}"`);
      const list = result.cards[1] as TextCard;
      const action = list.actions?.find((one) => one.label === 'Search clipboard history');
      if (action?.type !== 'command') throw new Error('no button');
      expect(engine.parse(action.text, parseContext())).toMatchObject({
        command: { id: 'clipboard-history' },
        slots: { action: 'list', query },
      });
    },
  );

  it('offers no button for words or a name that would be read as others, and says how else to look', async () => {
    const result = await run(
      world(true, { ...RESULTS, apps: [], workspaces: ['workspace writing'] }),
      `search everything for '6" thanks'`,
    );
    const list = result.cards[1] as TextCard;
    expect(list.actions).toBeUndefined();
    expect(list.markdown).toContain('say “show my clipboard history”');
  });
});
