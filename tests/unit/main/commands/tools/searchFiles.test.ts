import { describe, expect, it, vi } from 'vitest';
import type { ConversationTurn } from '@shared/cards';
import { parseFileQuery } from '@shared/hive/tools/fileQuery';
import { allCommands, createCommandEngine } from '@main/commands';
import { foundFileCommand, searchFilesCommand } from '@main/commands/tools/searchFiles';
import type { FoundFile } from '@main/hive/tools/ports';
import type { Attempt, FileToolsService, SearchOutcome } from '@main/hive/tools/files/service';
import { fakeChanges } from '../../hive/tools/support/fakeChanges';
import { createFakeServices, matchOf, NOW, parseContext, runContext, turn } from '../helpers';

const engine = createCommandEngine({ modules: allCommands });
const idFor = (text: string, turns: readonly ConversationTurn[] = []): string | null =>
  engine.parse(text, parseContext(turns))?.command.id ?? null;

const REPORT: FoundFile = {
  path: 'C:\\Users\\me\\Documents\\Taxes\\tax return 2025.pdf',
  name: 'tax return 2025.pdf',
  folder: 'Documents\\Taxes',
  modifiedAt: new Date(2026, 2, 15).getTime(),
  sizeBytes: 3_000_000,
  kind: 'file',
};
const FOLDER: FoundFile = {
  path: 'C:\\Users\\me\\Documents\\Taxes',
  name: 'Taxes',
  folder: 'Documents',
  modifiedAt: new Date(2026, 2, 15).getTime(),
  sizeBytes: 0,
  kind: 'folder',
};

function fakeFiles(
  options: {
    unavailable?: 'off' | 'denied' | null;
    /** Read-only mode is on: a search goes on, and nothing is opened or shown. */
    readOnly?: boolean;
    found?: FoundFile[];
    open?: Attempt<boolean>;
    reveal?: Attempt<boolean>;
  } = {},
) {
  const refusal = options.unavailable
    ? ({ ok: false, reason: options.unavailable } as const)
    : null;
  const handoffRefusal =
    refusal ?? (options.readOnly === true ? ({ ok: false, reason: 'read-only' } as const) : null);
  const search = vi.fn(
    (query: Parameters<FileToolsService['search']>[0], _limit: number, _signal: AbortSignal) => {
      const outcome: SearchOutcome = {
        query,
        description: 'files named "tax"',
        found: options.found ?? [REPORT, FOLDER],
        truncated: false,
        searched: ['Documents'],
        places: ['Documents', 'Desktop'],
      };
      return Promise.resolve<Attempt<SearchOutcome>>(
        options.unavailable
          ? { ok: false, reason: options.unavailable }
          : { ok: true, value: outcome },
      );
    },
  );
  const open = vi.fn((_path: string, _signal: AbortSignal) =>
    Promise.resolve<Attempt<boolean>>(handoffRefusal ?? options.open ?? { ok: true, value: true }),
  );
  const reveal = vi.fn((_path: string, _signal: AbortSignal) =>
    Promise.resolve<Attempt<boolean>>(
      handoffRefusal ?? options.reveal ?? { ok: true, value: true },
    ),
  );
  const files: FileToolsService = {
    unavailable: () => options.unavailable ?? null,
    roots: () => ['C:\\Users\\me\\Documents'],
    search,
    open,
    reveal,
  };
  return { files, search, open, reveal };
}

function withFiles(options: Parameters<typeof fakeFiles>[0] = {}) {
  const fake = fakeFiles(options);
  const services = createFakeServices(allCommands, {
    tools: { files: fake.files, changes: fakeChanges().service },
  });
  return { ...fake, ctx: runContext({ services }) };
}

/** What the bar remembers of a search, as the turn that follows it. */
const afterSearch = (
  found: readonly FoundFile[] = [REPORT, FOLDER],
  command = 'search-files',
  at = NOW.getTime(),
): ConversationTurn =>
  turn(command, 'find tax', {
    at,
    context: { found: found.map((file) => ({ path: file.path, kind: file.kind ?? 'file' })) },
  });

describe('the words that ask for files and folders', () => {
  it.each([
    'find pdfs about taxes from last month',
    'find large videos in my downloads',
    'find files named budget',
    'find the spreadsheet from last week in documents',
    'where are my tax documents',
    "where's my budget spreadsheet",
    'locate photos from yesterday',
    'look for folders called projects',
    'search for files named invoice',
    'search for my tax documents',
    'search my documents folder for budget',
    'show me my photos from last week',
    'show files from this week in downloads',
    'list my pdfs',
    'find notes.txt',
    'find a presentation about the roadmap',
    // "my" says that they are the user's own, and "of cats" is then part of the name.
    'find my pictures of cats',
  ])('"%s" is for the search', (text) => {
    expect(idFor(text)).toBe('search-files');
  });

  it.each([
    'search for cats',
    'google best pizza',
    'search for pictures of cats',
    'find pictures of cats online',
    'find pictures of cats',
    'find videos about rust',
    'where are songs about love',
    'search the web for pdfs about rust',
    'look up typescript generics',
    'find my phone',
    'where is the nearest pharmacy',
    'show me the weather',
    'show my notes',
    'list my timers',
    'find',
    'search',
    'search for',
    'open notepad',
    'what is the capital of france',
    'play despacito on youtube',
    'search youtube for videos about files',
    // The words of a task that works the screen, which have "file" in them: the Queen takes these.
    'show me where the File menu is in Notepad',
    'where is the file tab',
    'find the open file dialog',
    'find the file explorer shortcut',
    'search for file sharing apps',
    'find the recycle bin on the desktop',
  ])('"%s" is not', (text) => {
    expect(idFor(text)).not.toBe('search-files');
  });

  it('hands over what comes after the verb, and scores a request that names files above the web search that takes "search for"', () => {
    const strong = matchOf(searchFilesCommand, 'search for files named invoice');
    expect(strong).toEqual({ slots: { request: 'files named invoice' }, score: 0.96 });
    const web = engine.parse('search for files named invoice', parseContext());
    expect(web?.command.id).toBe('search-files');
    // A kind of file alone says less than the word for a file: with a verb that nothing else takes it is enough, and with one that something else takes it is not.
    expect(matchOf(searchFilesCommand, 'find photos')?.score).toBe(0.9);
    expect(matchOf(searchFilesCommand, 'search for photos')).toBeNull();
  });
});

describe('what the search does with a request', () => {
  it('reads the words as a request in the time of the PC, asks for ten, and shows what it found, numbered', async () => {
    const { ctx, search } = withFiles();
    const result = await searchFilesCommand.run({ request: 'pdfs about tax from last month' }, ctx);
    const [query, limit] = search.mock.calls[0] ?? [];
    expect(query).toEqual(parseFileQuery('pdfs about tax from last month', NOW));
    expect(limit).toBe(10);
    expect(result.cards.map((card) => card.kind)).toEqual(['status', 'text']);
    expect(result.cards[0]).toMatchObject({ title: 'Found 2 matches' });
    expect(result.speech).toBe('I found 2 matches. They are on the screen.');
    // What the next words mean by a number: the paths and what each is.
    expect(result.context).toEqual({
      found: [
        { path: REPORT.path, kind: 'file' },
        { path: FOLDER.path, kind: 'folder' },
      ],
    });
  });

  it('says that there is nothing, and leaves no list for a number to mean', async () => {
    const { ctx } = withFiles({ found: [] });
    const result = await searchFilesCommand.run({ request: 'files named nothing' }, ctx);
    expect(result.cards[0]).toMatchObject({ title: 'Nothing matches' });
    expect(result.speech).toBe('I found nothing.');
    expect(result.context).toBeUndefined();
  });

  it('asks what to look for when the words ask for everything, and asks the disk nothing', async () => {
    const { ctx, search } = withFiles();
    const result = await searchFilesCommand.run({ request: 'files' }, ctx);
    expect(result.cards[0]).toMatchObject({ title: 'What should I look for?' });
    expect(search).not.toHaveBeenCalled();
  });

  it('is off until the user turns it on: it says so and lists nothing', async () => {
    const { ctx } = withFiles({ unavailable: 'off' });
    const result = await searchFilesCommand.run({ request: 'files named budget' }, ctx);
    expect(result.cards).toHaveLength(1);
    expect(result.cards[0]).toMatchObject({ title: 'Looking for files is off' });
    expect(result.context).toBeUndefined();
  });

  it('says that the permission of Guardian is off, when that is what the service says', async () => {
    const { ctx } = withFiles({ unavailable: 'denied' });
    const result = await searchFilesCommand.run({ request: 'files named budget' }, ctx);
    expect(result.cards[0]).toMatchObject({ tone: 'warning', title: 'Reading your files is off' });
  });

  it('is off where the app gives it no tools at all', async () => {
    const ctx = runContext({ services: createFakeServices(allCommands) });
    const result = await searchFilesCommand.run({ request: 'files named budget' }, ctx);
    expect(result.cards[0]).toMatchObject({ title: 'Looking for files is off' });
  });
});

describe('the words that follow a search', () => {
  const after = (text: string, turns: readonly ConversationTurn[] = [afterSearch()]) =>
    engine.parse(text, parseContext(turns));

  it.each([
    ['open 1', 'open', 1],
    ['open number 2', 'open', 2],
    ['open the first one', 'open', 1],
    ['open the second file', 'open', 2],
    ['open result 2', 'open', 2],
    ['launch #1', 'open', 1],
    ['open 2nd', 'open', 2],
    ['show 1 in explorer', 'reveal', 1],
    ['show the second one in file explorer', 'reveal', 2],
    ['reveal 2 in explorer', 'reveal', 2],
    ['show number 1 in explorer', 'reveal', 1],
  ])('"%s" is the number that it says, to %s', (text, action, number) => {
    const intent = after(text);
    expect(intent?.command.id).toBe('found-file');
    expect(intent?.slots).toMatchObject({
      action,
      number,
      entry:
        number === 1 ? { path: REPORT.path, kind: 'file' } : { path: FOLDER.path, kind: 'folder' },
    });
  });

  it('means "it" only when there is one thing that it can be', () => {
    const one = [afterSearch([REPORT])];
    expect(after('open it', one)?.command.id).toBe('found-file');
    expect(after('show it in explorer', one)?.slots).toMatchObject({ action: 'reveal', number: 1 });
    // After a list of two, "it" is not a number: neither of the two words is taken for one.
    expect(after('open it')?.command.id).not.toBe('found-file');
    expect(after('show it in explorer')?.command.id).not.toBe('found-file');
  });

  it('is not for words that come after anything else, nor after a list that is old', () => {
    expect(idFor('open 2')).not.toBe('found-file');
    expect(
      after('open 2', [turn('weather', 'weather', { context: { found: [] } })])?.command.id,
    ).not.toBe('found-file');
    // Only the answer right before: something said since is what the numbers no longer mean.
    expect(
      after('open 2', [afterSearch(), turn('datetime', 'what time is it')])?.command.id,
    ).not.toBe('found-file');
    const old = afterSearch([REPORT, FOLDER], 'search-files', NOW.getTime() - 11 * 60 * 1000);
    expect(after('open 2', [old])?.command.id).not.toBe('found-file');
    const fresh = afterSearch([REPORT, FOLDER], 'search-files', NOW.getTime() - 9 * 60 * 1000);
    expect(after('open 2', [fresh])?.command.id).toBe('found-file');
    // Ten minutes to the millisecond is still the same list, and a millisecond more is not.
    const edge = afterSearch([REPORT, FOLDER], 'search-files', NOW.getTime() - 10 * 60 * 1000);
    expect(after('open 2', [edge])?.command.id).toBe('found-file');
    const past = afterSearch([REPORT, FOLDER], 'search-files', NOW.getTime() - 10 * 60 * 1000 - 1);
    expect(after('open 2', [past])?.command.id).not.toBe('found-file');
  });

  it('is not fooled by a list in the turn that is not a list of what was found', () => {
    for (const context of [
      { found: 'x' },
      { found: [{ path: 3, kind: 'file' }] },
      { found: [{ path: 'C:\\a', kind: 'program' }] },
      { found: [null] },
      { found: [] },
    ]) {
      const bad = turn('search-files', 'find tax', { context });
      expect(after('open 1', [bad])?.command.id, JSON.stringify(context)).not.toBe('found-file');
    }
  });

  it('still answers "open 3" after "open 2": the list goes on with the answer', async () => {
    const { ctx } = withFiles();
    const result = await foundFileCommand.run(
      {
        action: 'open',
        number: 1,
        entry: { path: REPORT.path, kind: 'file' },
        listed: [{ path: REPORT.path, kind: 'file' }],
      },
      ctx,
    );
    expect(result.context).toEqual({ found: [{ path: REPORT.path, kind: 'file' }] });
    const next = engine.parse(
      'open 1',
      parseContext([turn('found-file', 'open 1', { context: result.context })]),
    );
    expect(next?.command.id).toBe('found-file');
  });

  it('is never in the gallery, where it would be a command with nothing to say', () => {
    expect(foundFileCommand.examples).toEqual([]);
    expect(searchFilesCommand.examples.length).toBeGreaterThanOrEqual(3);
  });
});

describe('what happens to a file that was found', () => {
  const listed = [
    { path: REPORT.path, kind: 'file' as const },
    { path: FOLDER.path, kind: 'folder' as const },
  ];

  it('opens a file with the program that Windows has for it, and says so', async () => {
    const { ctx, open, reveal } = withFiles();
    const result = await foundFileCommand.run(
      { action: 'open', number: 1, entry: listed[0] ?? null, listed },
      ctx,
    );
    expect(open).toHaveBeenCalledWith(REPORT.path, ctx.signal);
    expect(reveal).not.toHaveBeenCalled();
    expect(result.cards[0]).toMatchObject({ tone: 'success', title: 'Opened tax return 2025.pdf' });
    expect(result.autoCloseMs).toBe(1500);
  });

  it('shows a folder in Explorer, and never opens one, whatever was said', async () => {
    const { ctx, open, reveal } = withFiles();
    const result = await foundFileCommand.run(
      { action: 'open', number: 2, entry: listed[1] ?? null, listed },
      ctx,
    );
    expect(open).not.toHaveBeenCalled();
    expect(reveal).toHaveBeenCalledWith(FOLDER.path, ctx.signal);
    expect(result.cards[0]).toMatchObject({ title: 'Showing Taxes in File Explorer' });
  });

  it('shows a file in Explorer when that is what was asked', async () => {
    const { ctx, reveal } = withFiles();
    await foundFileCommand.run(
      { action: 'reveal', number: 1, entry: listed[0] ?? null, listed },
      ctx,
    );
    expect(reveal).toHaveBeenCalledWith(REPORT.path, ctx.signal);
  });

  it('says so when the file could not be opened, and leaves the list as it was', async () => {
    const { ctx } = withFiles({ open: { ok: true, value: false } });
    const result = await foundFileCommand.run(
      { action: 'open', number: 1, entry: listed[0] ?? null, listed },
      ctx,
    );
    expect(result.cards[0]).toMatchObject({
      tone: 'error',
      title: "I couldn't open tax return 2025.pdf",
    });
    expect(result.autoCloseMs).toBeUndefined();
    expect(result.context).toEqual({ found: listed });
  });

  it('says so when there is no such number in the list', async () => {
    const { ctx, open, reveal } = withFiles();
    const result = await foundFileCommand.run(
      { action: 'open', number: 7, entry: null, listed },
      ctx,
    );
    expect(result.cards[0]).toMatchObject({
      title: 'There is no number 7 in that list',
      detail: 'It has 2 entries.',
    });
    expect(open).not.toHaveBeenCalled();
    expect(reveal).not.toHaveBeenCalled();
  });

  it('opens nothing when the feature has been turned off since the search, and says so', async () => {
    const { ctx, open, reveal } = withFiles({ unavailable: 'off' });
    const opened = await foundFileCommand.run(
      { action: 'open', number: 1, entry: listed[0] ?? null, listed },
      ctx,
    );
    const shown = await foundFileCommand.run(
      { action: 'reveal', number: 2, entry: listed[1] ?? null, listed },
      ctx,
    );
    expect(opened.cards[0]).toMatchObject({ title: 'Looking for files is off' });
    expect(shown.cards[0]).toMatchObject({ title: 'Looking for files is off' });
    // The service was asked, as every call is, and it said no: the program of Windows was not handed anything.
    await expect(open.mock.results[0]?.value).resolves.toEqual({ ok: false, reason: 'off' });
    await expect(reveal.mock.results[0]?.value).resolves.toEqual({ ok: false, reason: 'off' });
  });

  it('opens and shows nothing while read-only mode is on, and says so, with the list of the search as it was', async () => {
    const { ctx, search } = withFiles({ readOnly: true });
    const opened = await foundFileCommand.run(
      { action: 'open', number: 1, entry: listed[0] ?? null, listed },
      ctx,
    );
    const shown = await foundFileCommand.run(
      { action: 'reveal', number: 2, entry: listed[1] ?? null, listed },
      ctx,
    );
    expect(opened.cards[0]).toMatchObject({ tone: 'warning', title: 'Read-only mode is on' });
    expect(shown.cards[0]).toMatchObject({ tone: 'warning', title: 'Read-only mode is on' });
    // A search goes on, since it changes nothing.
    const found = await searchFilesCommand.run({ request: 'files named budget' }, ctx);
    expect(search).toHaveBeenCalledTimes(1);
    expect(found.cards[0]).toMatchObject({ tone: 'success' });
  });
});
