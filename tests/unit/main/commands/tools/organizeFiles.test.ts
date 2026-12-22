import { describe, expect, it } from 'vitest';
import type { Card, ConversationTurn, StatusCard, TextCard } from '@shared/cards';
import { allCommands, createCommandEngine } from '@main/commands';
import { organizeFilesCommand, undoFileChangesCommand } from '@main/commands/tools/organizeFiles';
import type { ConfirmRequest } from '@main/commands/types';
import type { LastChange } from '@main/hive/tools/files/changes/engine';
import { undoneCard } from '@main/hive/tools/files/changes/present';
import {
  changesWorld,
  DAY,
  DOCUMENTS,
  DOWNLOADS,
  KB,
  NOW as DISK_NOW,
} from '../../hive/tools/support/changesHarness';
import {
  fakeChanges,
  SAMPLE_PLAN,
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

/** The question that a command asked, as the fake confirmation service kept it: the last one, or the one that was asked at `index`. */
function asked(services: ReturnType<typeof world>['services'], index = -1): ConfirmRequest {
  const calls = (services.confirm.request as unknown as { mock: { calls: ConfirmRequest[][] } })
    .mock.calls;
  const [request] = calls.at(index) ?? [];
  if (request === undefined) throw new Error('nothing was asked');
  return request;
}

const status = (card: Card | undefined): StatusCard => {
  if (card?.kind !== 'status') throw new Error('not a status card');
  return card;
};

/** How many questions were asked: the confirmation service of the fakes is a mock. */
function questions(services: ReturnType<typeof world>['services']): number {
  return (services.confirm.request as unknown as { mock: { calls: unknown[] } }).mock.calls.length;
}

describe('the words that ask for a folder to be sorted', () => {
  it.each([
    ['organize my downloads', { folder: 'downloads', strategy: undefined }],
    ['organise my downloads', { folder: 'downloads', strategy: undefined }],
    ['sort my downloads', { folder: 'downloads', strategy: undefined }],
    ['sort my downloads by month', { folder: 'downloads', strategy: 'month' }],
    ['sort my downloads by date', { folder: 'downloads', strategy: 'month' }],
    ['organize my downloads by type', { folder: 'downloads', strategy: 'kind' }],
    [
      'organize my downloads by file type and month',
      { folder: 'downloads', strategy: 'kind-and-month' },
    ],
    ['organize my pictures by type and date', { folder: 'pictures', strategy: 'kind-and-month' }],
    ['tidy up my desktop', { folder: 'desktop', strategy: undefined }],
    ['clean up my documents folder', { folder: 'documents', strategy: undefined }],
    ['please organize the downloads folder', { folder: 'downloads', strategy: undefined }],
    ['organize my photos', { folder: 'pictures', strategy: undefined }],
    ['arrange my docs by month', { folder: 'documents', strategy: 'month' }],
    ['clear up my downloads', { folder: 'downloads', strategy: undefined }],
    ['organize my downloads by my rules', { folder: 'downloads', strategy: 'rules' }],
    ['sort my downloads with my rules', { folder: 'downloads', strategy: 'rules' }],
    ['sort my downloads using my rules', { folder: 'downloads', strategy: 'rules' }],
    ['organize my downloads by rule', { folder: 'downloads', strategy: 'rules' }],
    ['tidy up my downloads by my download rules', { folder: 'downloads', strategy: 'rules' }],
    ['organize my downloads by my rules and type', { folder: 'downloads', strategy: 'rules' }],
    ['organize my documents by my rules', { folder: 'documents', strategy: 'rules' }],
  ])('"%s"', (words, slots) => {
    const found = matchOf(organizeFilesCommand, words);
    expect(found?.slots).toEqual(slots);
    expect(found?.score).toBe(0.96);
    expect(idFor(words)).toBe('organize-files');
  });

  it('asks which folder when the words say files and no folder', () => {
    for (const words of [
      'organize my files',
      'sort my files',
      'tidy up my folders',
      'clean up my stuff',
    ]) {
      const found = matchOf(organizeFilesCommand, words);
      expect(found?.slots, words).toEqual({ folder: undefined, strategy: undefined });
      expect(found?.score).toBe(0.9);
    }
  });

  // c-cor 155459 F4: how to sort, said with "my files", is kept for the folder that is then chosen.
  it.each([
    ['organize my files by month', 'month', 'organize my downloads by month'],
    ['sort my stuff by type and date', 'kind-and-month', 'organize my downloads by type and month'],
    ['tidy up my folders using my rules', 'rules', 'organize my downloads by my rules'],
    ['sort my files by type', 'kind', 'organize my downloads by type'],
  ])(
    'keeps how to sort, of "%s", in the buttons that ask which folder',
    async (words, strategy, said) => {
      const found = matchOf(organizeFilesCommand, words);
      expect(found?.slots).toEqual({ folder: undefined, strategy });
      expect(idFor(words)).toBe('organize-files');
      if (found === null) throw new Error('not matched');
      const { ctx } = world();
      const [card] = (await organizeFilesCommand.run(found.slots, ctx)).cards;
      const button = status(card).actions?.find((action) => action.label === 'Downloads');
      expect(button).toMatchObject({ type: 'command', text: said });
      expect(matchOf(organizeFilesCommand, said)?.slots).toEqual({ folder: 'downloads', strategy });
    },
  );

  it.each([
    'organize my life',
    'sort my notes',
    'clean up the recycle bin',
    'clean out the trash',
    'organize my downloads and then email the report',
    'organize my downloads by color',
    'organize my files by color',
    'sort my downloads by',
    'organize',
    'downloads',
    'what is in my downloads',
    'find files in downloads',
    'open my downloads',
    'organize my downloads folder tomorrow',
    'sort the list alphabetically',
    'sort my downloads with a hammer',
    'organize my downloads by my rules and month',
    'sort my downloads by the rulebook',
  ])('"%s" is not for sorting a folder', (words) => {
    expect(idFor(words)).not.toBe('organize-files');
  });
});

describe('which way a folder is sorted', () => {
  const sorted = async (
    slots: { folder: string; strategy: 'kind' | 'month' | 'kind-and-month' | 'rules' | undefined },
    hasRules: boolean,
  ) => {
    const { ctx, plan } = world({ hasRules });
    await organizeFilesCommand.run(slots, ctx);
    return plan.mock.calls.at(-1)?.[0].strategy;
  };

  it('is by the rules of the user for Downloads when the words do not say and there are rules, and by kind of file otherwise', async () => {
    expect(await sorted({ folder: 'downloads', strategy: undefined }, true)).toBe('rules');
    expect(await sorted({ folder: 'downloads', strategy: undefined }, false)).toBe('kind');
    expect(await sorted({ folder: 'documents', strategy: undefined }, true)).toBe('kind');
    expect(await sorted({ folder: 'pictures', strategy: undefined }, false)).toBe('kind');
  });

  it('is what the words say, rules or not: by type with rules is by type, and by the rules is by the rules', async () => {
    expect(await sorted({ folder: 'downloads', strategy: 'kind' }, true)).toBe('kind');
    expect(await sorted({ folder: 'downloads', strategy: 'month' }, true)).toBe('month');
    expect(await sorted({ folder: 'downloads', strategy: 'rules' }, true)).toBe('rules');
    expect(await sorted({ folder: 'downloads', strategy: 'rules' }, false)).toBe('rules');
    expect(await sorted({ folder: 'documents', strategy: 'rules' }, true)).toBe('rules');
  });

  it('says what the engine says when there are no rules to sort by, or they are asked for another folder', async () => {
    const none = world({ plan: { ok: false, reason: 'no-rules' } });
    const result = await organizeFilesCommand.run(
      { folder: 'downloads', strategy: 'rules' },
      none.ctx,
    );
    expect(status(result.cards[0]).title).toBe('You have no rules yet');
    expect(questions(none.services)).toBe(0);
    const elsewhere = world({ plan: { ok: false, reason: 'rules-elsewhere' } });
    expect(
      status(
        (await organizeFilesCommand.run({ folder: 'documents', strategy: 'rules' }, elsewhere.ctx))
          .cards[0],
      ).title,
    ).toBe('Your rules are for Downloads');
  });
});

describe('sorting a folder', () => {
  it('shows what it would do and asks, and moves nothing before the click', async () => {
    const { ctx, plan, apply, services } = world();
    const result = await organizeFilesCommand.run({ folder: 'downloads', strategy: 'kind' }, ctx);
    expect(plan).toHaveBeenCalledWith(
      { folder: 'downloads', strategy: 'kind' },
      'user',
      ctx.signal,
    );
    expect(apply).not.toHaveBeenCalled();
    const [summary, list, question] = result.cards;
    expect(status(summary)).toMatchObject({
      title: 'Sort Downloads by kind of file',
      detail: '7 files into 6 folders. Left where they are: 1 folder, 1 hidden file.',
    });
    expect(list).toMatchObject({ kind: 'text' });
    expect(question).toMatchObject({ kind: 'confirm', action: 'file-changes', danger: false });
    const request = asked(services);
    expect(request).toMatchObject({
      action: 'file-changes',
      title: 'Move 7 files into 6 folders in Downloads?',
      confirmLabel: 'Move the files',
      danger: false,
    });
    expect(request.detail).toContain('Nothing is replaced or deleted');
    expect(result).toMatchObject({ pin: true });
    expect(result.speech).toContain('Move 7 files into 6 folders in Downloads?');
  });

  it('lists a few names of each folder, as code spans and not as anything that a name could say', async () => {
    const { ctx } = world();
    const result = await organizeFilesCommand.run({ folder: 'downloads', strategy: 'kind' }, ctx);
    const list = result.cards[1] as TextCard;
    expect(list.markdown).toContain('- **Images** \u00b7 2 files: `holiday.jpg`, `cat.png`');
    expect(list.markdown).toContain(
      '- **Documents** \u00b7 1 file \u00b7 new folder: `Q3 report.docx`',
    );
    // The first card is what the history keeps: it holds no name of a file.
    expect(JSON.stringify(result.cards[0])).not.toMatch(/holiday|Q3 report|budget|setup\.exe/);
  });

  it('applies the plan that it showed, once, when the question is answered, and says what it did in place of "Done"', async () => {
    const { ctx, apply, services } = world();
    await organizeFilesCommand.run({ folder: 'downloads', strategy: 'kind' }, ctx);
    const request = asked(services);
    // Nothing to say before it ran.
    expect(request.outcome?.()).toBeUndefined();
    await request.run(new AbortController().signal);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith('plan-1', 'user', expect.any(AbortSignal));
    const said = status(request.outcome?.());
    expect(said).toMatchObject({ tone: 'success', title: 'Moved 7 files' });
    expect(said.detail).toContain('Say "undo" to put them back.');
    expect(said.actions).toEqual([{ type: 'command', label: 'Undo', text: 'undo the sorting' }]);
  });

  it('says that nothing was moved when the stop came, and how far it got', async () => {
    const { ctx, services } = world({
      apply: {
        ok: true,
        batchId: 'b',
        moved: 3,
        skipped: 4,
        failed: 0,
        stoppedBy: 'stop',
        folders: ['Images'],
        undoable: true,
      },
    });
    await organizeFilesCommand.run({ folder: 'downloads', strategy: 'kind' }, ctx);
    const request = asked(services);
    await request.run(new AbortController().signal);
    const said = status(request.outcome?.());
    expect(said.title).toBe('Moved 3 files');
    expect(said.detail).toContain('I was stopped after 3 of 7.');
    expect(said.detail).not.toContain('changed since the preview');
  });

  it('says what it left because it changed, and what a program had open', async () => {
    const { ctx, services } = world({
      apply: {
        ok: true,
        batchId: 'b',
        moved: 4,
        skipped: 2,
        failed: 1,
        stoppedBy: null,
        folders: ['Images'],
        undoable: true,
      },
    });
    await organizeFilesCommand.run({ folder: 'downloads', strategy: 'kind' }, ctx);
    const request = asked(services);
    await request.run(new AbortController().signal);
    const said = status(request.outcome?.());
    expect(said.detail).toContain('2 files changed since the preview and stayed where they were.');
    expect(said.detail).toContain('1 file could not be moved (a program has it open, perhaps).');
  });

  it.each([
    ['held', { ok: false, reason: 'held', held: 'read-only' } as const, 'Read-only mode is on'],
    ['expired', { ok: false, reason: 'expired' } as const, 'That plan is out of date'],
    ['missing', { ok: false, reason: 'missing' } as const, 'That plan is out of date'],
    ['no record', { ok: false, reason: 'no-record' } as const, 'I changed nothing'],
    ['stopped', { ok: false, reason: 'stopped' } as const, 'Stopped'],
    ['protected', { ok: false, reason: 'protected' } as const, 'That folder is not as it was'],
    [
      'failed',
      { ok: false, reason: 'failed', message: 'C:\\secret\\path was locked' } as const,
      'Something went wrong',
    ],
  ])('tells why nothing was moved when the engine says %s', async (_why, refused, title) => {
    const { ctx, services } = world({ apply: refused });
    await organizeFilesCommand.run({ folder: 'downloads', strategy: 'kind' }, ctx);
    const request = asked(services);
    await request.run(new AbortController().signal);
    const said = status(request.outcome?.());
    expect(said.title).toBe(title);
    // What the disk said, which can hold a path, is never shown.
    expect(JSON.stringify(said)).not.toContain('secret');
  });

  it('offers to undo after a failure that may have moved some files', async () => {
    const { ctx, services } = world({ apply: { ok: false, reason: 'failed' } });
    await organizeFilesCommand.run({ folder: 'downloads', strategy: 'kind' }, ctx);
    const request = asked(services);
    await request.run(new AbortController().signal);
    expect(status(request.outcome?.()).actions).toEqual([
      { type: 'command', label: 'Undo', text: 'undo the sorting' },
    ]);
  });
});

describe('when sorting cannot be done', () => {
  it.each([
    ['off', 'Organizing files is off', 'Settings > Tools'],
    ['denied', 'Using your files is off', 'Settings > Guardian'],
    ['read-only', 'Read-only mode is on', 'Settings > Guardian'],
  ] as const)('says so, and what to do, when it is %s', async (held, title, where) => {
    const { ctx, plan, services } = world({ unavailable: held });
    const result = await organizeFilesCommand.run({ folder: 'downloads', strategy: 'kind' }, ctx);
    expect(status(result.cards[0]).title).toBe(title);
    expect(status(result.cards[0]).detail).toContain(where);
    expect(plan).not.toHaveBeenCalled();
    expect(questions(services)).toBe(0);
  });

  it('is off where the app gives it no tools at all', async () => {
    const services = createFakeServices(allCommands, {});
    const result = await organizeFilesCommand.run(
      { folder: 'downloads', strategy: 'kind' },
      runContext({ services }),
    );
    expect(status(result.cards[0]).title).toBe('Organizing files is off');
  });

  it('asks which folder, with a button for each, when the words did not say', async () => {
    const { ctx, plan } = world();
    const result = await organizeFilesCommand.run({ folder: undefined, strategy: undefined }, ctx);
    const card = status(result.cards[0]);
    expect(card.title).toBe('Which folder should I sort?');
    expect(card.detail).toBe('I can sort Documents, Downloads, Pictures.');
    expect(card.actions).toEqual([
      { type: 'command', label: 'Documents', text: 'organize my documents' },
      { type: 'command', label: 'Downloads', text: 'organize my downloads' },
      { type: 'command', label: 'Pictures', text: 'organize my pictures' },
    ]);
    expect(plan).not.toHaveBeenCalled();
  });

  it('says that there is nothing to sort, and asks nothing', async () => {
    const empty = { ...SAMPLE_PLAN, moves: [], folders: [] };
    const { ctx, services } = world({ plan: { ok: true, plan: empty } });
    const result = await organizeFilesCommand.run({ folder: 'downloads', strategy: 'kind' }, ctx);
    expect(status(result.cards[0]).title).toBe('There is nothing to sort');
    expect(questions(services)).toBe(0);
  });

  it.each([
    [{ ok: false, reason: 'no-such-folder' } as const, "I don't sort that folder"],
    [{ ok: false, reason: 'protected' } as const, 'That folder is protected'],
    [{ ok: false, reason: 'not-local' } as const, 'That folder is not on this PC'],
    [{ ok: false, reason: 'unreadable' } as const, 'I could not read that folder'],
    [{ ok: false, reason: 'stopped' } as const, 'Stopped'],
    [{ ok: false, reason: 'held', held: 'off' } as const, 'Organizing files is off'],
  ])('says why there is no plan: %j', async (refused, title) => {
    const { ctx, services } = world({ plan: refused });
    const result = await organizeFilesCommand.run({ folder: 'downloads', strategy: 'kind' }, ctx);
    expect(status(result.cards[0]).title).toBe(title);
    expect(questions(services)).toBe(0);
  });

  it('says that the plan was only the first part of a folder, when it was', async () => {
    const { ctx } = world({ plan: { ok: true, plan: { ...SAMPLE_PLAN, capped: true } } });
    const result = await organizeFilesCommand.run({ folder: 'downloads', strategy: 'kind' }, ctx);
    expect(status(result.cards[0]).detail).toContain('first part of the folder');
  });
});

describe('the words that take the last sorting back', () => {
  const afterSort = (at = NOW.getTime(), command = 'organize-files'): ConversationTurn[] => [
    turn(command, 'organize my downloads', { at }),
  ];

  it.each([
    'undo the file sorting',
    'undo the sorting',
    'undo the last file changes',
    'undo the last change',
    'undo my last file move',
    'revert the sorting',
    'undo organizing my downloads',
    'undo sorting my downloads',
    'undo the organization of my downloads',
    'undo the sorting of my downloads folder',
    'put my files back',
    'put the files back',
    'please put my downloads back',
    'put my files back where they were',
  ])('"%s", at any time', (words) => {
    expect(idFor(words)).toBe('undo-file-changes');
    expect(matchOf(undoFileChangesCommand, words)?.score).toBe(0.97);
  });

  it.each(['undo', 'undo that', 'undo it', 'please undo'])(
    '"%s" means it only right after a sorting',
    (words) => {
      expect(idFor(words)).not.toBe('undo-file-changes');
      expect(idFor(words, afterSort())).toBe('undo-file-changes');
      expect(idFor(words, afterSort(NOW.getTime(), 'undo-file-changes'))).toBe('undo-file-changes');
      // Something else was said since, or a long time has passed.
      expect(idFor(words, [...afterSort(), turn('datetime', 'what time is it')])).not.toBe(
        'undo-file-changes',
      );
      expect(idFor(words, afterSort(NOW.getTime() - 31 * 60 * 1000))).not.toBe('undo-file-changes');
      expect(idFor(words, afterSort(NOW.getTime() - 30 * 60 * 1000))).toBe('undo-file-changes');
    },
  );

  it.each([
    'undo the volume',
    'undo my last note',
    'put my phone back',
    'put it back',
    'undo changes to the document',
  ])('"%s" is for nothing of this', (words) => {
    expect(idFor(words, afterSort())).not.toBe('undo-file-changes');
  });
});

describe('taking the last sorting back', () => {
  it('asks first, with what it would put back and where', async () => {
    const { ctx, undo, services } = world();
    const result = await undoFileChangesCommand.run({}, ctx);
    expect(undo).not.toHaveBeenCalled();
    expect(result.cards).toHaveLength(1);
    expect(result.cards[0]).toMatchObject({
      kind: 'confirm',
      action: 'file-changes',
      danger: false,
    });
    expect(asked(services)).toMatchObject({
      title: 'Put back 7 files in Downloads?',
      confirmLabel: 'Put them back',
    });
    expect(result).toMatchObject({ pin: true });
  });

  it('puts the files back when it is answered, and says how many and what stayed', async () => {
    const { ctx, undo, services } = world({
      undo: { ok: true, restored: 5, left: 2, stoppedBy: null },
    });
    await undoFileChangesCommand.run({}, ctx);
    const request = asked(services);
    expect(request.outcome?.()).toBeUndefined();
    await request.run(new AbortController().signal);
    expect(undo).toHaveBeenCalledTimes(1);
    const said = status(request.outcome?.());
    expect(said).toMatchObject({ tone: 'success', title: 'Put back 5 files' });
    expect(said.detail).toBe(
      '2 files stayed where they are: changed since, or not there any more.',
    );
  });

  it('asks the engine to put back the change that the question was about, and no other one, whichever is the last when it is answered', async () => {
    let current: LastChange = {
      id: 'batch-a',
      kind: 'organize',
      at: NOW.getTime(),
      root: DOWNLOADS,
      files: 3,
    };
    const { ctx, undo, services } = world({ last: () => current });
    await undoFileChangesCommand.run({}, ctx);
    // Another change was made, and a second question was asked about that one.
    current = {
      id: 'batch-b',
      kind: 'organize',
      at: NOW.getTime() + 1,
      root: DOCUMENTS,
      files: 5,
    };
    await undoFileChangesCommand.run({}, ctx);
    expect(asked(services, 0).title).toBe('Put back 3 files in Downloads?');
    expect(asked(services, 1).title).toBe('Put back 5 files in Documents?');

    const signal = new AbortController().signal;
    // Answered in the other order, and after the change had moved on: each says what it was about.
    await asked(services, 1).run(signal);
    await asked(services, 0).run(signal);
    expect(undo.mock.calls.map((call) => call[0])).toEqual(['batch-b', 'batch-a']);
  });

  it('says that it is not the last change any more, when the engine says so', async () => {
    const { ctx, services } = world({ undo: { ok: false, reason: 'not-the-last' } });
    await undoFileChangesCommand.run({}, ctx);
    const request = asked(services);
    await request.run(new AbortController().signal);
    expect(status(request.outcome?.())).toMatchObject({
      tone: 'warning',
      title: 'That is not the last change any more',
    });
  });

  it('says so when a stop came in the middle, and that saying it again goes on', async () => {
    const { ctx, services } = world({
      undo: { ok: true, restored: 3, left: 0, stoppedBy: 'stop' },
    });
    await undoFileChangesCommand.run({}, ctx);
    const request = asked(services);
    await request.run(new AbortController().signal);
    expect(status(request.outcome?.()).detail).toContain('say "undo" again');
  });

  it.each([
    [{ ok: false, reason: 'nothing' } as const, 'There is nothing to undo'],
    [{ ok: false, reason: 'held', held: 'read-only' } as const, 'Read-only mode is on'],
    [{ ok: false, reason: 'stopped' } as const, 'Stopped'],
    [{ ok: false, reason: 'no-record' } as const, 'I changed nothing'],
    [{ ok: false, reason: 'failed', message: 'D:\\x' } as const, 'Something went wrong'],
    [{ ok: false, reason: 'moved' } as const, 'That folder is not as it was'],
    [{ ok: false, reason: 'protected' } as const, 'That folder is not as it was'],
    [{ ok: true, restored: 0, left: 3, stoppedBy: null } as const, 'No file was put back'],
  ])('tells what came of it: %j', async (outcome, title) => {
    const { ctx, services } = world({ undo: outcome });
    await undoFileChangesCommand.run({}, ctx);
    const request = asked(services);
    await request.run(new AbortController().signal);
    const said = status(request.outcome?.());
    expect(said.title).toBe(title);
    expect(JSON.stringify(said)).not.toContain('D:');
  });

  // c-wire 182529 F1: an undo that was held back before it took away the folders that the sorting made is offered again for them.
  it('offers another undo, with a yes of its own, for the folders that an interrupted one left', async () => {
    const disk = changesWorld();
    disk.ops.file(`${DOWNLOADS}\\a.pdf`, KB, DISK_NOW - DAY);
    const planned = await disk.changes.plan(
      { folder: 'downloads', strategy: 'kind' },
      'user',
      disk.signal,
    );
    if (!planned.ok) throw new Error(planned.reason);
    await disk.changes.apply(planned.plan.id, 'user', disk.signal);
    const services = createFakeServices(allCommands, {
      tools: {
        files: {
          unavailable: () => null,
          roots: () => [],
          search: () => Promise.reject(new Error('not used')),
          open: () => Promise.reject(new Error('not used')),
          reveal: () => Promise.reject(new Error('not used')),
        },
        changes: {
          ...disk.changes,
          unavailable: () => null,
          folders: () => ['Downloads'],
          hasRules: () => false,
        },
      },
    });
    const ctx = runContext({ services });
    // Read-only mode comes as the last file is put back.
    disk.ops.afterMove = () => {
      disk.hold.reason = 'read-only';
    };
    await undoFileChangesCommand.run({}, ctx);
    const first = asked(services);
    await first.run(disk.signal);
    expect(status(first.outcome?.()).detail).toBe(
      'Some empty folders that the sorting made are still there: say "undo" again to remove them.',
    );
    disk.hold.reason = null;
    disk.ops.afterMove = null;
    await undoFileChangesCommand.run({}, ctx);
    const second = asked(services);
    expect(second).toMatchObject({
      title: 'Remove the empty folders that the sorting made in Downloads?',
      confirmLabel: 'Remove the folders',
    });
    expect(disk.ops.has(`${DOWNLOADS}\\Documents`)).toBe(true);
    await second.run(disk.signal);
    expect(disk.ops.has(`${DOWNLOADS}\\Documents`)).toBe(false);
    expect(status(second.outcome?.())).toMatchObject({ title: 'Nothing more to put back' });
  });

  it('says that folders are still there when an undo of folders alone is stopped', () => {
    const card = undoneCard(
      runContext(),
      { ok: true, restored: 0, left: 0, stoppedBy: null },
      'left',
    );
    expect(status(card)).toMatchObject({
      title: 'Some empty folders are still there',
      detail: 'Say "undo" again to remove the folders that the sorting made.',
    });
  });

  it('says that there is nothing to undo, and asks nothing, when there is nothing', async () => {
    const { ctx, services } = world({ last: null });
    const result = await undoFileChangesCommand.run({}, ctx);
    expect(status(result.cards[0]).title).toBe('There is nothing to undo');
    expect(questions(services)).toBe(0);
  });

  it('is held back when something holds changes back, and off where there are no tools', async () => {
    const held = world({ unavailable: 'read-only' });
    expect(status((await undoFileChangesCommand.run({}, held.ctx)).cards[0]).title).toBe(
      'Read-only mode is on',
    );
    expect(questions(held.services)).toBe(0);
    const none = createFakeServices(allCommands, {});
    expect(
      status((await undoFileChangesCommand.run({}, runContext({ services: none }))).cards[0]).title,
    ).toBe('Organizing files is off');
  });

  it('says "1 file" for one, and what folder', async () => {
    const { ctx, services } = world({
      last: { id: 'batch-1', kind: 'organize', at: NOW.getTime(), root: DOWNLOADS, files: 1 },
    });
    await undoFileChangesCommand.run({}, ctx);
    expect(asked(services).title).toBe('Put back 1 file in Downloads?');
  });
});
