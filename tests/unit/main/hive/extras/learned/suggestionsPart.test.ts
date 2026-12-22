import { describe, expect, it, vi } from 'vitest';
import { emptyLearned, type LearnedFile } from '@shared/hive/extras/learned';
import { noSuggestions, type Suggestions } from '@shared/hive/extras/suggest';
import { learnedCodec } from '@main/hive/extras/learned/codec';
import { LearnedService, type BrowserMemory } from '@main/hive/extras/learned/service';
import { SealedFile } from '@main/hive/extras/sealed/file';
import { SealedStore } from '@main/hive/extras/sealed/store';
import { DAY, HOUR, mixed, noticed, NOW } from '../../../../support/learnedFixtures';
import { Draws, FakeCipher, FakeFiles } from '../support/fakes';

function setup(browser?: BrowserMemory) {
  const files = new FakeFiles();
  const mode = { enabled: true, isPrivate: false };
  const store = new SealedStore<LearnedFile>({
    file: new SealedFile({
      codec: learnedCodec,
      files,
      cipher: new FakeCipher(),
      random: new Draws(5).random,
    }),
    empty: emptyLearned,
    enabled: () => mode.enabled,
    isPrivate: () => mode.isPrivate,
  });
  const clock = { now: NOW };
  const service = new LearnedService(store, {
    now: () => clock.now,
    ...(browser === undefined ? {} : { browser }),
  });
  const holding = async (file: LearnedFile): Promise<void> => {
    await store.edit(() => ({ kind: 'write', next: file, result: undefined }));
    files.log.length = 0;
  };
  return { files, mode, store, clock, service, holding };
}

const kept = (changes: Partial<Suggestions> = {}): Suggestions => ({
  shown: [NOW - 2 * DAY],
  nots: 1,
  quietUntil: NOW + 5 * DAY,
  never: false,
  ...changes,
});

describe('LearnedService.forget("suggestions"): Show suggestions again', () => {
  it('puts back what was kept of the pointing out and nothing else', async () => {
    const { service, store, holding } = setup();
    const log = [{ at: NOW - DAY, action: 'folded' as const, count: 2 }];
    const before: LearnedFile = { ...mixed(), log, suggestions: kept({ never: true, nots: 3 }) };
    await holding(before);
    expect(await service.forget('suggestions')).toEqual({ ok: true });
    expect(store.view().value).toEqual({ ...before, suggestions: noSuggestions() });
  });

  it('writes nothing when nothing is kept of it', async () => {
    const { service, files, holding } = setup();
    await holding(mixed());
    expect(await service.forget('suggestions')).toEqual({ ok: true });
    expect(files.writes()).toEqual([]);
  });

  it('is refused in a private session, which forgets nothing', async () => {
    const { service, store, mode, holding } = setup();
    await holding({ ...mixed(), suggestions: kept() });
    mode.isPrivate = true;
    expect(await service.forget('suggestions')).toEqual({ ok: false, reason: 'private' });
    mode.isPrivate = false;
    expect(store.view().value.suggestions).toEqual(kept());
  });

  it('is not undone by what was begun before it', async () => {
    const { service, store, holding } = setup();
    await holding({ ...mixed(), suggestions: kept() });
    const ticket = service.ticket();
    await service.forget('suggestions');
    expect(service.ticket()).not.toBe(ticket);
    const late = await store.record(
      (file) => ({
        kind: 'write',
        next: { ...file, suggestions: kept({ never: true }) },
        result: undefined,
      }),
      ticket,
    );
    expect(late).toEqual({ ok: false, reason: 'stale' });
    expect(store.view().value.suggestions).toEqual(noSuggestions());
  });

  it('is part of forgetting everything, and the other parts leave it alone', async () => {
    const { service, store, holding } = setup();
    await holding({ ...mixed(), suggestions: kept() });
    for (const part of ['outcomes', 'usage', 'prefs', 'log'] as const) {
      await service.forget(part);
      expect(store.view().value.suggestions).toEqual(kept());
    }
    await service.forget('all');
    expect(store.view().value).toEqual(emptyLearned());
  });
});

describe('LearnedService.view: what the page is told of the pointing out', () => {
  it('says whether anything is kept, whether it is for ever, and when it comes again, by the clock of the service', async () => {
    const { service, clock, holding } = setup();
    await holding({ ...mixed(), suggestions: kept() });
    expect(service.view().suggestions).toEqual({ kept: true, never: false, until: NOW + 5 * DAY });
    clock.now = NOW + 6 * DAY;
    expect(service.view().suggestions).toEqual({ kept: true, never: false, until: null });
    clock.now = NOW + HOUR;
    await service.forget('suggestions');
    expect(service.view().suggestions).toEqual({ kept: false, never: false, until: null });
  });

  it('tells nothing of a document that is not there', () => {
    const { service } = setup();
    expect(service.view().suggestions).toEqual({ kept: false, never: false, until: null });
    expect(service.view().outcomes.total).toBe(0);
  });
});

describe('LearnedService.suggestionDue: whether Beekeeper may point something out', () => {
  it('says yes, with the ticket of what was learned, when something was noticed and not decided', async () => {
    const { service, holding } = setup();
    await holding(noticed());
    expect(service.suggestionDue()).toEqual({ ok: true, ticket: service.ticket() });
  });

  it('says why not, and reads no file, while learning is off and in a private session', () => {
    const { service, mode, files } = setup();
    mode.enabled = false;
    expect(service.suggestionDue()).toEqual({ ok: false, why: 'off' });
    mode.enabled = true;
    mode.isPrivate = true;
    expect(service.suggestionDue()).toEqual({ ok: false, why: 'private' });
    expect(files.reads()).toBe(0);
  });

  it('says that nothing was noticed for a document that is not there, and that it cannot be had for one that cannot be read', () => {
    const absent = setup();
    expect(absent.service.suggestionDue()).toEqual({ ok: false, why: 'nothing' });
    const locked = setup();
    locked.files.readFails.set('memory.bin', new Error('The file is locked.'));
    expect(locked.service.suggestionDue()).toEqual({ ok: false, why: 'unavailable' });
  });

  it('says the reason of the rule when it is not due, and writes nothing', async () => {
    const { service, holding, files } = setup();
    await holding({ ...noticed(), suggestions: kept({ shown: [NOW - HOUR], quietUntil: null }) });
    expect(service.suggestionDue()).toEqual({ ok: false, why: 'day' });
    expect(files.writes()).toEqual([]);
  });

  it('asks the memory nothing: a browser is not noticed here, and the memory that the user asked Beekeeper to keep is not read', async () => {
    const memory = {
      browserOf: vi.fn(() => null),
      state: vi.fn(() => 'unknown' as const),
      remember: vi.fn(() => Promise.resolve({ ok: true as const })),
    };
    const { service, holding } = setup(memory);
    await holding(noticed());
    service.suggestionDue();
    await service.recordShown(service.ticket());
    await service.recordAnswer('later', service.ticket());
    expect(memory.browserOf).not.toHaveBeenCalled();
    expect(memory.state).not.toHaveBeenCalled();
    expect(memory.remember).not.toHaveBeenCalled();
  });
});
