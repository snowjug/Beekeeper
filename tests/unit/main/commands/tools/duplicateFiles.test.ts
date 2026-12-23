import { describe, expect, it } from 'vitest';
import type { Card, StatusCard, TextCard } from '@shared/cards';
import { allCommands, createCommandEngine } from '@main/commands';
import { duplicateFilesCommand } from '@main/commands/tools/duplicateFiles';
import { undoFileChangesCommand } from '@main/commands/tools/organizeFiles';
import type { ConfirmRequest } from '@main/commands/types';
import type { HoldReason, LastChange } from '@main/hive/tools/files/changes/engine';
import type { DuplicatesService } from '@main/hive/tools/services';
import { DOCUMENTS, DOWNLOADS, PICTURES } from '../../hive/tools/support/changesHarness';
import { copiesWorld } from '../../hive/tools/support/copiesHarness';
import { fakeChanges, type FakeChangesOptions } from '../../hive/tools/support/fakeChanges';
import { createFakeServices, matchOf, parseContext, runContext, turn, NOW } from '../helpers';

const engine = createCommandEngine({ modules: allCommands });
const at = (name: string): string => `${DOWNLOADS}\\${name}`;

function world(options: FakeChangesOptions & { held?: HoldReason | null } = {}) {
  const disk = copiesWorld();
  disk.file(at('report.pdf'), 'the report', NOW.getTime() - 3 * 86_400_000);
  disk.file(at('report (1).pdf'), 'the report');
  disk.file(at('report (2).pdf'), 'the report');
  const held = { reason: options.held ?? null };
  const duplicates: DuplicatesService = {
    ...disk.copies,
    unavailable: () => held.reason,
    folders: () => [DOCUMENTS, DOWNLOADS, PICTURES].map((root) => root.split('\\').at(-1) ?? ''),
  };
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
      duplicates,
    },
  });
  return { disk, held, duplicates, fake, services, ctx: runContext({ services }) };
}

const asked = (services: ReturnType<typeof world>['services']): ConfirmRequest[] =>
  (services.confirm.request as unknown as { mock: { calls: ConfirmRequest[][] } }).mock.calls.map(
    ([request]) => request as ConfirmRequest,
  );

const status = (card: Card | undefined): StatusCard => {
  if (card?.kind !== 'status') throw new Error('not a status card');
  return card;
};
const list = (card: Card | undefined): TextCard => {
  if (card?.kind !== 'text') throw new Error('not a list');
  return card;
};

const run = (w: ReturnType<typeof world>, text: string) => {
  const match = matchOf(duplicateFilesCommand, text);
  if (match === null) throw new Error(`not understood: ${text}`);
  return duplicateFilesCommand.run(match.slots, w.ctx);
};

const REQUEST = { kinds: [], keep: 'original', scope: 'copies' };

describe('the words that ask for copies', () => {
  it.each([
    ['find duplicate files in downloads', { ...REQUEST, folder: 'downloads' }],
    ['find duplicates in my documents', { ...REQUEST, folder: 'documents' }],
    ['find duplicate documents', { ...REQUEST, folder: undefined, kinds: ['document'] }],
    [
      'remove duplicate photos in my pictures',
      { ...REQUEST, folder: 'pictures', kinds: ['image'] },
    ],
    ['remove duplicate music on my desktop', { ...REQUEST, folder: 'desktop', kinds: ['audio'] }],
    ['delete all duplicate files in downloads', { ...REQUEST, folder: 'downloads', scope: 'all' }],
    [
      'clean up duplicate videos in downloads, keep the newest',
      { ...REQUEST, folder: 'downloads', kinds: ['video'], keep: 'newest' },
    ],
    [
      'find duplicate files in my downloads folder and keep the oldest one',
      { ...REQUEST, folder: 'downloads', keep: 'oldest' },
    ],
    ['which files are duplicates in downloads?', { ...REQUEST, folder: 'downloads' }],
    ['are there any duplicate photos', { ...REQUEST, folder: undefined, kinds: ['image'] }],
    ['please get rid of the duplicate files', { ...REQUEST, folder: undefined }],
  ])('are understood: "%s"', (text, slots) => {
    expect(matchOf(duplicateFilesCommand, text)?.slots).toEqual(slots);
  });

  it.each([
    'find files named duplicate',
    'remove the double spaces',
    'delete my downloads',
    'what is a duplicate',
    'find duplicate files in c drive',
  ])('are not taken for them: "%s"', (text) => {
    expect(engine.parse(text, parseContext())?.command.id).not.toBe('find-duplicates');
  });
});

describe('a search for copies from the bar', () => {
  it('shows every file that would go and the one that stays, asks, and moves them after the yes', async () => {
    const w = world();
    const result = await run(w, 'find duplicate files in downloads');
    expect(result.cards).toHaveLength(3);
    expect(status(result.cards[0])).toMatchObject({
      title: '2 copies in Downloads',
      detail: expect.stringContaining(
        '2 files in 1 set of copies, 1 KB in all. One file of each set stays. Nothing has been removed.',
      ) as string,
    });
    expect(list(result.cards[1]).markdown).toBe(
      '- Keep `report.pdf` \u00b7 remove `report (1).pdf`, `report (2).pdf` (1 KB each)',
    );
    const [question] = asked(w.services);
    expect(question).toMatchObject({
      action: 'remove-copies',
      title: 'Move 2 copies in Downloads to the Recycle Bin?',
      confirmLabel: 'Move to Recycle Bin',
      danger: true,
    });
    expect(w.disk.bin).toEqual([]);
    await question?.run(new AbortController().signal);
    expect(w.disk.bin).toEqual([at('report (1).pdf'), at('report (2).pdf')]);
    const done = status(question?.outcome?.());
    expect(done).toMatchObject({ title: 'Moved 2 files to the Recycle Bin', tone: 'success' });
    // What is in the Recycle Bin still takes its space: nothing says that it was freed.
    for (const words of [question?.detail, done.detail, status(result.cards[0]).detail]) {
      expect(words).not.toMatch(/\bfreed\b|\bis freed\b|\bwould free\b/);
    }
    expect(question?.detail).toContain('free only once it is emptied');
  });

  it('asks which folder, with words that ask the same of it, and says what can be searched', async () => {
    const w = world();
    const result = await run(w, 'remove all duplicate photos, keep the newest');
    const card = status(result.cards[0]);
    expect(card.title).toBe('Which folder should I look for copies in?');
    expect(card.detail).toBe('I can look in Documents, Downloads, Pictures.');
    const downloads = card.actions?.find((action) => action.label === 'Downloads');
    if (downloads?.type !== 'command') throw new Error('no button');
    expect(matchOf(duplicateFilesCommand, downloads.text)?.slots).toEqual({
      folder: 'downloads',
      kinds: ['image'],
      keep: 'newest',
      scope: 'all',
    });
  });

  it('includes the other folders with the same kinds and the same choice of the file that stays', async () => {
    const w = world();
    w.disk.file(at('new.jpg'), 'a picture!', NOW.getTime() - 86_400_000);
    w.disk.file(at('Trip\\old.jpg'), 'a picture!', NOW.getTime() - 2 * 86_400_000);
    const result = await run(w, 'find duplicate photos in downloads, keep the newest');
    const card = status(result.cards[0]);
    const include = card.actions?.find((action) => action.label === 'Include other folders');
    if (include?.type !== 'command') throw new Error('no button');
    expect(matchOf(duplicateFilesCommand, include.text)?.slots).toEqual({
      folder: 'downloads',
      kinds: ['image'],
      keep: 'newest',
      scope: 'all',
    });
  });

  it('asks nothing in read-only mode, and says why', async () => {
    const w = world({ held: 'read-only' });
    const result = await run(w, 'find duplicate files in downloads');
    expect(status(result.cards[0]).detail).toContain(
      'Read-only mode is on, so nothing can be removed.',
    );
    expect(asked(w.services)).toEqual([]);
  });

  it('says that it is off, and looks at nothing, while it is', async () => {
    const w = world({ held: 'off' });
    let looked = 0;
    w.disk.ops.onCall = () => {
      looked += 1;
    };
    const result = await run(w, 'find duplicate files in downloads');
    expect(status(result.cards[0]).title).toBe('Finding duplicate files is off');
    expect(looked).toBe(0);
  });

  it('says that there is none, without a question', async () => {
    const w = world();
    const result = await run(w, 'find duplicate photos in downloads');
    expect(status(result.cards[0]).title).toBe('No duplicate files in Downloads');
    expect(asked(w.services)).toEqual([]);
  });
});

describe('an undo after copies were removed', () => {
  const sorting: LastChange = {
    id: 'batch-1',
    kind: 'organize',
    at: NOW.getTime() - 60_000,
    root: DOWNLOADS,
    files: 3,
  };

  async function removed(): Promise<ReturnType<typeof world>> {
    const w = world({ last: sorting });
    await run(w, 'find duplicate files in downloads');
    await asked(w.services)[0]?.run(new AbortController().signal);
    return w;
  }

  const undo = (w: ReturnType<typeof world>, text: string, after = 'find-duplicates') => {
    const match = matchOf(undoFileChangesCommand, text, parseContext([turn(after, 'before')]));
    if (match === null) throw new Error(`not an undo: ${text}`);
    return undoFileChangesCommand.run(match.slots, w.ctx);
  };

  it.each(['undo', 'undo that', 'put my files back', 'undo the changes'])(
    'points to the Recycle Bin, and puts no older sorting back: "%s"',
    async (text) => {
      const w = await removed();
      const before = asked(w.services).length;
      const result = await undo(w, text);
      expect(status(result.cards[0]).title).toBe('Those copies are in the Recycle Bin');
      expect(asked(w.services)).toHaveLength(before);
    },
  );

  it('puts a sorting back when the words are about the sorting', async () => {
    const w = await removed();
    const result = await undo(w, 'undo the sorting');
    expect(result.cards[0]?.kind).toBe('confirm');
  });

  it('puts nothing back after a search that removed nothing, when the words say no more', async () => {
    const w = world({ last: sorting });
    await run(w, 'find duplicate files in downloads');
    const result = await undo(w, 'undo');
    expect(status(result.cards[0])).toMatchObject({
      title: 'There is nothing to undo',
      detail: 'No copy was removed.',
    });
  });

  it('puts back a sorting that came after the removal', async () => {
    const w = world({ last: { ...sorting, at: NOW.getTime() + 60_000 } });
    await run(w, 'find duplicate files in downloads');
    await asked(w.services)[0]?.run(new AbortController().signal);
    const result = await undo(w, 'put my files back');
    expect(result.cards[0]?.kind).toBe('confirm');
  });
});
