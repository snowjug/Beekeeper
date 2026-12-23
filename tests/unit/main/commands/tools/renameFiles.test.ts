import { describe, expect, it } from 'vitest';
import type { Card, ConversationTurn, StatusCard, TextCard } from '@shared/cards';
import { EVERY_FILE } from '@shared/hive/tools/fileRename';
import { allCommands, createCommandEngine } from '@main/commands';
import { organizeFilesCommand, undoFileChangesCommand } from '@main/commands/tools/organizeFiles';
import { renameFilesCommand } from '@main/commands/tools/renameFiles';
import type { ConfirmRequest } from '@main/commands/types';
import type { LastChange } from '@main/hive/tools/files/changes/engine';
import { DOWNLOADS } from '../../hive/tools/support/changesHarness';
import {
  fakeChanges,
  RENAME_PLAN,
  type FakeChangesOptions,
} from '../../hive/tools/support/fakeChanges';
import { createFakeServices, matchOf, NOW, parseContext, runContext, turn } from '../helpers';

const engine = createCommandEngine({ modules: allCommands });
const idFor = (text: string, turns: readonly ConversationTurn[] = []): string | null =>
  engine.parse(text, parseContext(turns))?.command.id ?? null;

function world(options: FakeChangesOptions = {}) {
  const fake = fakeChanges(options);
  const services = createFakeServices(allCommands, {
    tools: {
      files: {
        unavailable: () => null,
        roots: () => [],
        search: () => Promise.reject(new Error('not used')),
        open: () => Promise.reject(new Error('not used')),
        reveal: () => Promise.reject(new Error('not used')),
      },
      changes: fake.service,
    },
  });
  return { ...fake, services, ctx: runContext({ services }) };
}

function asked(services: ReturnType<typeof world>['services']): ConfirmRequest {
  const calls = (services.confirm.request as unknown as { mock: { calls: ConfirmRequest[][] } })
    .mock.calls;
  const [request] = calls.at(-1) ?? [];
  if (request === undefined) throw new Error('nothing was asked');
  return request;
}

const questions = (services: ReturnType<typeof world>['services']): number =>
  (services.confirm.request as unknown as { mock: { calls: unknown[] } }).mock.calls.length;

const status = (card: Card | undefined): StatusCard => {
  if (card?.kind !== 'status') throw new Error('not a status card');
  return card;
};

const REQUEST = 'Rename the photos in my downloads folder: replace "IMG" with "Holiday"';

describe('the words that ask for files to be renamed', () => {
  it.each([
    REQUEST,
    'rename my files in downloads to lowercase',
    'Add "2026-" to the start of the names of my files in documents',
    'rename all the pdfs in documents by adding "2026-" at the start',
  ])('"%s"', (words) => {
    const found = matchOf(renameFilesCommand, words);
    expect(found?.score).toBe(0.96);
    expect(found?.slots).toMatchObject({ ok: true });
    expect(idFor(words)).toBe('rename-files');
  });

  it('is every example that the gallery shows', () => {
    for (const example of renameFilesCommand.examples) {
      expect(idFor(example), example).toBe('rename-files');
    }
  });

  it('takes a request that begins with "rename" and that it cannot read, so as to say what it did not understand, and never to give its words to a model', () => {
    for (const words of [
      'rename my files in downloads',
      'rename my files',
      'rename my files in downloads: frobnicate them',
      'rename my files in downloads: add "x at the start',
    ]) {
      const found = matchOf(renameFilesCommand, words);
      expect(found?.slots, words).toMatchObject({ ok: false });
      expect(found?.score).toBe(0.9);
      expect(idFor(words), words).toBe('rename-files');
    }
  });

  it.each([
    'rename this file to "final"',
    'rename report.docx to "final.docx"',
    'organize my downloads',
    'search for the names of my files in downloads',
    'add "milk" to my shopping list',
    'sort my downloads by month',
    'what is the weather',
  ])('"%s" is not for renaming files', (words) => {
    expect(idFor(words)).not.toBe('rename-files');
  });
});

describe('renaming files from the bar', () => {
  it('plans the names that the words say, for the user, with the words that were typed letter for letter', async () => {
    const { ctx, planRename } = world();
    const found = matchOf(
      renameFilesCommand,
      'Rename my jpg files in downloads: replace "Foo  Bar" with "\u00dcn\u00ef" and number them from 5',
    );
    if (found === null) throw new Error('not matched');
    await renameFilesCommand.run(found.slots, ctx);
    expect(planRename).toHaveBeenCalledTimes(1);
    expect(planRename.mock.calls[0]?.[0]).toEqual({
      folder: 'downloads',
      selection: { kinds: [], extensions: ['jpg'], words: [] },
      steps: [
        { op: 'replace', find: 'Foo  Bar', with: '\u00dcn\u00ef' },
        { op: 'number', start: 5, digits: 1, name: null, order: 'name' },
      ],
    });
    expect(planRename.mock.calls[0]?.[1]).toBe('user');
  });

  it('shows the steps and what the names would become before anything is asked, and asks whether to rename them', async () => {
    const { ctx, services } = world();
    const found = matchOf(renameFilesCommand, REQUEST);
    if (found === null) throw new Error('not matched');
    const result = await renameFilesCommand.run(found.slots, ctx);
    expect(result.pin).toBe(true);
    const [summary, list, question] = result.cards;
    expect(status(summary)).toMatchObject({
      title: 'Rename files in Downloads',
      detail: '3 files would get another name.',
    });
    const markdown = (list as TextCard).markdown;
    expect(markdown).toBe(
      [
        'Steps: replace `IMG` with `Holiday`.',
        '',
        '- `IMG_1.jpg` \u2192 `Holiday_1.jpg`',
        '- `IMG_2.jpg` \u2192 `Holiday_2.jpg`',
        '- `IMG_3.jpg` \u2192 `Holiday_3.jpg`',
      ].join('\n'),
    );
    expect(question?.kind).toBe('confirm');
    expect(asked(services)).toMatchObject({
      action: 'file-changes',
      title: 'Rename 3 files in Downloads?',
      confirmLabel: 'Rename the files',
      danger: false,
    });
    expect(asked(services).detail).toContain('Say "undo" afterwards to put the old names back.');
    expect(result.speech).toBe('Rename 3 files in Downloads? Please confirm on the screen.');
  });

  it('renames only after the yes, the plan that was shown, for the user, and says what came of it', async () => {
    const { ctx, services, apply } = world({
      apply: {
        ok: true,
        batchId: 'b1',
        moved: 3,
        skipped: 0,
        failed: 0,
        stoppedBy: null,
        folders: [],
        undoable: true,
      },
    });
    const found = matchOf(renameFilesCommand, REQUEST);
    if (found === null) throw new Error('not matched');
    await renameFilesCommand.run(found.slots, ctx);
    expect(apply).not.toHaveBeenCalled();
    const request = asked(services);
    await request.run(new AbortController().signal);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply.mock.calls[0]?.slice(0, 2)).toEqual([RENAME_PLAN.id, 'user']);
    const said = status(request.outcome?.());
    expect(said).toMatchObject({ tone: 'success', title: 'Renamed 3 files' });
    expect(said.detail).toBe('Say "undo" to put the old names back.');
    expect(said.actions).toEqual([{ type: 'command', label: 'Undo', text: 'undo the renaming' }]);
  });

  it('says that nothing is to be renamed, and why, without asking anything', async () => {
    const { ctx, services } = world({
      planRename: {
        ok: true,
        plan: { ...RENAME_PLAN, moves: [], skippedCount: { unchanged: 2, taken: 1 } },
      },
    });
    const found = matchOf(renameFilesCommand, REQUEST);
    if (found === null) throw new Error('not matched');
    const result = await renameFilesCommand.run(found.slots, ctx);
    expect(questions(services)).toBe(0);
    expect(status(result.cards[0])).toMatchObject({
      title: 'There is nothing to rename',
      detail:
        'Left as they are: 2 files that the steps leave as they are, 1 file whose new name is taken.',
    });
    expect(result.speech).toBe('There is nothing to rename.');
  });

  it('says that no file was found when there is none that it may rename', async () => {
    const { ctx } = world({ planRename: { ok: true, plan: { ...RENAME_PLAN, moves: [] } } });
    const found = matchOf(renameFilesCommand, REQUEST);
    if (found === null) throw new Error('not matched');
    const result = await renameFilesCommand.run(found.slots, ctx);
    expect(status(result.cards[0]).detail).toBe('I found no file in downloads that I may rename.');
  });

  // c-cor 203836 F2 (P1): part of a folder that holds nothing to rename is not a folder that holds nothing to rename.
  it('says that only part of the folder was looked at, not that there is nothing, when the part holds nothing to rename', async () => {
    const { ctx, services } = world({
      planRename: {
        ok: true,
        plan: {
          ...RENAME_PLAN,
          moves: [],
          capped: true,
          looked: 5000,
          skippedCount: { unchanged: 5000 },
        },
      },
    });
    const found = matchOf(renameFilesCommand, REQUEST);
    if (found === null) throw new Error('not matched');
    const result = await renameFilesCommand.run(found.slots, ctx);
    expect(status(result.cards[0])).toMatchObject({
      title: 'I only looked at part of that folder',
      detail:
        'No file to rename among those I looked at; try a kind, like photos or pdf. Left as they are: 5000 files that the steps leave as they are.',
    });
    expect(result.speech).toBe('I only looked at part of that folder.');
    expect(questions(services)).toBe(0);
  });

  it('says what holds changes back, and plans nothing', async () => {
    for (const [held, title] of [
      ['off', 'Organizing files is off'],
      ['denied', 'Using your files is off'],
      ['read-only', 'Read-only mode is on'],
    ] as const) {
      const { ctx, planRename, services } = world({ unavailable: held });
      const found = matchOf(renameFilesCommand, REQUEST);
      if (found === null) throw new Error('not matched');
      const result = await renameFilesCommand.run(found.slots, ctx);
      expect(status(result.cards[0]).title).toBe(title);
      expect(planRename).not.toHaveBeenCalled();
      expect(questions(services)).toBe(0);
    }
    const none = runContext({ services: createFakeServices(allCommands) });
    const found = matchOf(renameFilesCommand, REQUEST);
    if (found === null) throw new Error('not matched');
    expect(status((await renameFilesCommand.run(found.slots, none)).cards[0]).title).toBe(
      'Organizing files is off',
    );
  });

  it('says why there is no plan when the engine refuses one', async () => {
    const { ctx, services } = world({ planRename: { ok: false, reason: 'bad-request' } });
    const found = matchOf(renameFilesCommand, REQUEST);
    if (found === null) throw new Error('not matched');
    const result = await renameFilesCommand.run(found.slots, ctx);
    expect(status(result.cards[0]).title).toBe('I could not make sense of that');
    expect(questions(services)).toBe(0);
  });

  describe('a request that was not understood', () => {
    it.each([
      ['rename my files', 'Which folder should I rename files in?'],
      ['rename my frobs in downloads: lowercase', 'Which files should I rename?'],
      ['rename my files in downloads', 'What should I change in the names?'],
      ['rename my files in downloads: add "x at the start', 'A quote is not closed'],
    ])(
      '"%s" says what is missing, in words that hold nothing that was typed, and changes nothing',
      async (words, title) => {
        const { ctx, planRename, services } = world();
        const found = matchOf(renameFilesCommand, words);
        if (found === null) throw new Error('not matched');
        const result = await renameFilesCommand.run(found.slots, ctx);
        expect(status(result.cards[0]).title).toBe(title);
        expect(status(result.cards[0]).detail).toContain('Nothing was changed.');
        expect(JSON.stringify(result)).not.toContain('frobs');
        expect(planRename).not.toHaveBeenCalled();
        expect(questions(services)).toBe(0);
      },
    );

    // Nothing of the request is kept, so an example has to be a whole one (c-adv 145301 F2).
    it.each([
      'rename my files',
      'rename my frobs in downloads: lowercase',
      'rename my files in downloads',
    ])('"%s" shows an example that is understood when it is said', async (words) => {
      const { ctx } = world();
      const found = matchOf(renameFilesCommand, words);
      if (found === null) throw new Error('not matched');
      const result = await renameFilesCommand.run(found.slots, ctx);
      const said = /^For example: (.+?)\. /.exec(status(result.cards[0]).detail ?? '')?.[1];
      const intent = engine.parse(said ?? '', parseContext());
      expect(intent?.command.id).toBe('rename-files');
      expect(intent?.slots).toMatchObject({ ok: true });
    });
  });

  it('asks for the everything selection when the words say nothing of which files', async () => {
    const { ctx, planRename } = world();
    const found = matchOf(renameFilesCommand, 'rename my files in downloads to lowercase');
    if (found === null) throw new Error('not matched');
    await renameFilesCommand.run(found.slots, ctx);
    expect(planRename.mock.calls[0]?.[0].selection).toEqual(EVERY_FILE);
  });
});

describe('taking a renaming back', () => {
  const last = (over: Partial<LastChange> = {}): LastChange => ({
    id: 'batch-r',
    kind: 'rename',
    at: NOW.getTime(),
    root: DOWNLOADS,
    files: 3,
    ...over,
  });
  const after = (command: string, at = NOW.getTime()): ConversationTurn[] => [
    turn(command, 'earlier words', { at }),
  ];

  it.each([
    ['undo the renaming', 'rename'],
    ['undo the file renaming', 'rename'],
    ['undo the rename', 'rename'],
    ['undo renaming my downloads', 'rename'],
    ['undo renaming the files in my downloads folder', 'rename'],
    ['revert the last rename', 'rename'],
    ['put the old names back', 'rename'],
    ['restore the original file names', 'rename'],
    ['undo the file sorting', 'organize'],
    ['undo organizing my downloads', 'organize'],
    ['undo the last file changes', undefined],
    ['put my files back', undefined],
  ] as const)('"%s" is about %s', (words, kind) => {
    const found = matchOf(undoFileChangesCommand, words);
    expect(found?.slots).toEqual(kind === undefined ? {} : { kind });
    expect(idFor(words)).toBe('undo-file-changes');
  });

  it('is meant by a bare "undo" right after a renaming, and is about the renaming', () => {
    expect(idFor('undo')).not.toBe('undo-file-changes');
    expect(idFor('undo', after('rename-files'))).toBe('undo-file-changes');
    expect(
      matchOf(undoFileChangesCommand, 'undo', parseContext(after('rename-files')))?.slots,
    ).toEqual({ kind: 'rename' });
    expect(
      matchOf(undoFileChangesCommand, 'undo that', parseContext(after('organize-files')))?.slots,
    ).toEqual({ kind: 'organize' });
    expect(
      matchOf(undoFileChangesCommand, 'undo', parseContext(after('undo-file-changes')))?.slots,
    ).toEqual({});
    expect(idFor('undo', after('rename-files', NOW.getTime() - 31 * 60 * 1000))).not.toBe(
      'undo-file-changes',
    );
  });

  it('asks about the old names, and puts them back for the change that was asked about', async () => {
    const { ctx, services, undo } = world({ last: last() });
    const result = await undoFileChangesCommand.run({}, ctx);
    expect(asked(services)).toMatchObject({
      action: 'file-changes',
      title: 'Put back the old names of 3 files in Downloads?',
      confirmLabel: 'Put the names back',
    });
    expect(asked(services).detail).toContain('keeps the name that it has');
    expect(result.speech).toBe(
      'Put back the old names of 3 files in Downloads? Please confirm on the screen.',
    );
    await asked(services).run(new AbortController().signal);
    expect(undo.mock.calls[0]?.[0]).toBe('batch-r');
  });

  it('says "1 file" for one', async () => {
    const { ctx, services } = world({ last: last({ files: 1 }) });
    await undoFileChangesCommand.run({ kind: 'rename' }, ctx);
    expect(asked(services).title).toBe('Put back the old names of 1 file in Downloads?');
  });

  it('puts back nothing that was not asked about: the words of a sorting do not put back a renaming, nor the other way round', async () => {
    const renamed = world({ last: last() });
    const result = await undoFileChangesCommand.run({ kind: 'organize' }, renamed.ctx);
    expect(status(result.cards[0])).toMatchObject({
      title: 'The last change was a renaming',
      detail: 'Nothing was put back: say "undo" for the last change.',
    });
    expect(questions(renamed.services)).toBe(0);

    const sorted = world({ last: last({ kind: 'organize' }) });
    const other = await undoFileChangesCommand.run({ kind: 'rename' }, sorted.ctx);
    expect(status(other.cards[0]).title).toBe('The last change was a sorting');
    expect(questions(sorted.services)).toBe(0);
  });

  it('asks about the last change, whatever it is, when the words do not say which', async () => {
    const sorted = world({ last: last({ kind: 'organize' }) });
    await undoFileChangesCommand.run({}, sorted.ctx);
    expect(asked(sorted.services).title).toBe('Put back 3 files in Downloads?');
  });

  it('says in its speech what the last change was, and that nothing was put back, when the words are about the other kind of change', async () => {
    const renamed = world({ last: last() });
    const result = await undoFileChangesCommand.run({ kind: 'organize' }, renamed.ctx);
    expect(result.speech).toBe('The last change was a renaming, and nothing was put back.');
    const sorted = world({ last: last({ kind: 'organize' }) });
    const other = await undoFileChangesCommand.run({ kind: 'rename' }, sorted.ctx);
    expect(other.speech).toBe('The last change was a sorting, and nothing was put back.');
  });
});

describe('the words that ask for a change to be put back say which kind of change', () => {
  const kindOf = (words: string) => matchOf(undoFileChangesCommand, words);

  it.each([
    'undo the rename',
    'undo the renames',
    'undo the file renaming',
    'undo the renaming',
    'undo the name change',
    'undo the name changes',
    'put the old names back',
    'put back the old file names',
    'restore the original names',
    'bring back the previous file names',
    'put names back',
    'put the file names back',
    'put my filenames back',
  ])('"%s" is about a renaming', (words) => {
    expect(kindOf(words)?.slots, words).toEqual({ kind: 'rename' });
    expect(kindOf(words)?.score, words).toBe(0.97);
  });

  it.each([
    'undo the sorting',
    'undo the sort',
    'undo the organizing',
    'undo the organisation',
    'undo the tidying',
    'undo the clean up',
    'undo the cleanup',
    'undo the file sorting',
  ])('"%s" is about a sorting', (words) => {
    expect(kindOf(words)?.slots, words).toEqual({ kind: 'organize' });
  });

  it.each(['undo the changes', 'undo the moves', 'put my files back', 'undo the last change'])(
    '"%s" does not say which',
    (words) => {
      expect(kindOf(words)?.slots, words).toEqual({});
    },
  );

  it('keeps the numbers of its commands: sorting 52, undo 53, renaming 54', () => {
    expect([
      organizeFilesCommand.number,
      undoFileChangesCommand.number,
      renameFilesCommand.number,
    ]).toEqual([52, 53, 54]);
  });
});

describe('what the command hands on, and says in its own words', () => {
  const request = 'rename my files in downloads to lowercase';

  it('plans with the signal of the run, so that a stop reaches the planning', async () => {
    const { ctx, planRename } = world();
    const found = matchOf(renameFilesCommand, request);
    if (found === null) throw new Error('not matched');
    await renameFilesCommand.run(found.slots, ctx);
    expect(planRename.mock.calls[0]?.[2]).toBe(ctx.signal);
  });

  it('says what it leaves in the words of a renaming when there is nothing to rename', async () => {
    const { ctx } = world({
      planRename: {
        ok: true,
        plan: { ...RENAME_PLAN, moves: [], skippedCount: { name: 2, taken: 1 } },
      },
    });
    const found = matchOf(renameFilesCommand, request);
    if (found === null) throw new Error('not matched');
    const result = await renameFilesCommand.run(found.slots, ctx);
    expect(status(result.cards[0]).detail).toBe(
      'Left as they are: 2 files whose new names Windows would refuse, 1 file whose new name is taken.',
    );
  });

  it('says how far it got out of the files of the plan when it was stopped', async () => {
    const { ctx, services } = world({
      apply: {
        ok: true,
        batchId: 'b',
        moved: 1,
        skipped: 2,
        failed: 0,
        stoppedBy: 'stop',
        folders: [],
        undoable: true,
      },
    });
    const found = matchOf(renameFilesCommand, request);
    if (found === null) throw new Error('not matched');
    await renameFilesCommand.run(found.slots, ctx);
    const question = asked(services);
    await question.run(new AbortController().signal);
    expect(status(question.outcome?.()).detail).toContain('I was stopped after 1 of 3.');
  });

  it('says what it did not understand of the steps, with a neutral tone, and that the ending of a name never changes', async () => {
    const { ctx } = world();
    const found = matchOf(renameFilesCommand, 'rename my files in downloads: frobnicate them');
    expect(found?.slots).toMatchObject({ ok: false, problem: 'steps' });
    const result = await renameFilesCommand.run(
      found?.slots ?? { ok: false, problem: 'steps', folder: undefined },
      ctx,
    );
    expect(status(result.cards[0])).toMatchObject({
      tone: 'neutral',
      title: 'What should I change in the names?',
    });
    expect(status(result.cards[0]).detail).toMatch(
      /The ending of a name \(\.pdf\) never changes\. Nothing was changed\.$/,
    );
  });
});
