import { describe, expect, it, vi } from 'vitest';
import { emptyLearned, type LearnedFile } from '@shared/hive/extras/learned';
import { PREF_LIMITS, type PrefState } from '@shared/hive/extras/prefs';
import { learnedCodec } from '@main/hive/extras/learned/codec';
import { LearnedService, type BrowserMemory } from '@main/hive/extras/learned/service';
import { SealedFile } from '@main/hive/extras/sealed/file';
import { SealedStore } from '@main/hive/extras/sealed/store';
import { UsageCounters } from '@main/hive/extras/usage/service';
import { createFakeLogger } from '../../../commands/helpers';
import { Draws, FakeCipher, FakeFiles, flush } from '../support/fakes';

const CODE = { key: 'visual studio code', name: 'Visual Studio Code', kind: 'shortcut' };
const BLOCKS = { key: 'code blocks', name: 'Code Blocks', kind: 'shortcut' };
const EDGE = { key: 'microsoft edge', name: 'Microsoft Edge', kind: 'shortcut' };
const NOTES = { key: 'notes', name: 'Notes', kind: 'shortcut' };

/** The memory as the preference of a browser sees it: what it says of the browser, and what it answers when it is asked to keep one. */
function memory(state: ReturnType<BrowserMemory['state']> = 'unknown') {
  const world = {
    state,
    answer: { ok: true } as { ok: true } | { ok: false; reason: string },
    remember: vi.fn((_value: string) => Promise.resolve(world.answer)),
  };
  const browser: BrowserMemory = {
    browserOf: (name) => (name.toLowerCase().includes('edge') ? 'Edge' : null),
    state: () => world.state,
    remember: (value) => world.remember(value),
  };
  return { world, browser };
}

function setup(browser: BrowserMemory | null = memory().browser) {
  const files = new FakeFiles();
  const mode = { enabled: true, isPrivate: false };
  const store = new SealedStore<LearnedFile>({
    file: new SealedFile({
      codec: learnedCodec,
      files,
      cipher: new FakeCipher(),
      random: new Draws(3).random,
    }),
    empty: emptyLearned,
    enabled: () => mode.enabled,
    isPrivate: () => mode.isPrivate,
  });
  let clock = 1_800_000_000_000;
  const now = () => (clock += 1_000);
  const service = new LearnedService(store, {
    now,
    ...(browser === null ? {} : { browser }),
  });
  const counters = new UsageCounters({ store, places: () => [], logger: createFakeLogger(), now });
  const settle = async (): Promise<void> => {
    await store.idle();
    await flush();
  };
  /** The user asked for `words` and picked `app` this many times. */
  const picked = async (
    words: string,
    app: { key: string; name: string; kind: string },
    times: number,
  ): Promise<void> => {
    for (let n = 0; n < times; n += 1) counters.appOpened(counters.begin(), app, words);
    await settle();
  };
  const opened = async (app: { key: string; name: string; kind: string }, times: number) => {
    for (let n = 0; n < times; n += 1) counters.appOpened(counters.begin(), app);
    await settle();
  };
  return { service, store, files, mode, counters, picked, opened, settle };
}

const use = (subject: string, app = CODE) =>
  ({ op: 'use', subject, key: app.key, kind: app.kind }) as const;
const decline = (subject: string, app = CODE) =>
  ({ op: 'decline', subject, key: app.key, kind: app.kind }) as const;

describe('LearnedService: what the user decides of the preferences that were noticed', () => {
  it('suggests an app for the words, with the evidence, only while learning is on; and says nothing of what the user kept being used while it is off', async () => {
    const { service, picked, mode } = setup();
    await picked('code', CODE, 4);
    await picked('code', BLOCKS, 1);
    expect(service.view().prefs).toMatchObject([
      { id: 'app:code', state: 'suggested', evidence: { picked: 4, of: 5 } },
    ]);
    mode.enabled = false;
    expect(service.view().prefs).toEqual([]);
  });

  it('keeps what the user decides, in the document, and lists it as kept', async () => {
    const { service, store, picked } = setup();
    await picked('code', CODE, 4);
    expect(await service.prefer(use('code'))).toEqual({ ok: true });
    expect(store.view().value.prefs).toMatchObject([
      { kind: 'app', subject: 'code', state: 'on', app: CODE },
    ]);
    expect(service.view().prefs).toMatchObject([{ id: 'app:code', state: 'on' }]);

    expect(await service.prefer(decline('code'))).toEqual({ ok: true });
    expect(service.view().prefs).toMatchObject([{ id: 'app:code', state: 'off' }]);
    expect(store.view().value.prefs).toHaveLength(1);
  });

  it('changes what is kept to another of the apps that the words were picked for, and to no other', async () => {
    const { service, store, picked, opened } = setup();
    await picked('code', CODE, 4);
    await picked('code', BLOCKS, 1);
    await opened(NOTES, 3);
    expect(await service.prefer(use('code', BLOCKS))).toEqual({ ok: true });
    expect(store.view().value.prefs).toMatchObject([{ state: 'on', app: { key: 'code blocks' } }]);
    // An app that the words were not picked for is not one to change to, though it is an app that is counted.
    expect(await service.prefer(use('code', NOTES))).toEqual({ ok: false, reason: 'not-found' });
    // And words that nothing was picked for have none.
    expect(await service.prefer(use('mail', CODE))).toEqual({ ok: false, reason: 'not-found' });
    expect(store.view().value.prefs).toMatchObject([{ app: { key: 'code blocks' } }]);
  });

  it('keeps the app that is kept when what it was derived from is forgotten, and may be said no to again', async () => {
    const { service, store, picked } = setup();
    await picked('code', CODE, 4);
    await service.prefer(use('code'));
    expect(await service.forget('usage')).toEqual({ ok: true });
    expect(store.view().value.choices).toEqual([]);
    expect(service.view().prefs).toMatchObject([
      { id: 'app:code', state: 'on', evidence: null, app: { key: 'visual studio code' } },
    ]);
    expect(await service.prefer(decline('code'))).toEqual({ ok: true });
    expect(service.view().prefs).toMatchObject([{ state: 'off' }]);
  });

  it('refuses words that may not be kept, and an app of a kind that is none', async () => {
    const { service, picked } = setup();
    await picked('code', CODE, 4);
    expect(await service.prefer(use('My Secret Project'))).toEqual({
      ok: false,
      reason: 'not-found',
    });
    expect(
      await service.prefer({ op: 'use', subject: 'code', key: CODE.key, kind: 'exe' }),
    ).toEqual({
      ok: false,
      reason: 'not-found',
    });
  });

  it('forgets what was decided for some words, which brings the suggestion back, and says that nothing is there when it is not', async () => {
    const { service, picked } = setup();
    await picked('code', CODE, 4);
    await service.prefer(decline('code'));
    expect(service.view().prefs).toMatchObject([{ state: 'off' }]);
    expect(await service.prefer({ op: 'forget', id: 'app:code' })).toEqual({ ok: true });
    expect(service.view().prefs).toMatchObject([{ id: 'app:code', state: 'suggested' }]);
    expect(await service.prefer({ op: 'forget', id: 'app:code' })).toEqual({
      ok: false,
      reason: 'not-found',
    });
  });

  it('forgets all that was decided and nothing else, and what was counted is forgotten without what was decided', async () => {
    const { service, store, picked } = setup();
    await picked('code', CODE, 4);
    await service.prefer(use('code'));
    expect(await service.forget('usage')).toEqual({ ok: true });
    expect(store.view().value.prefs).toHaveLength(1);
    await picked('code', CODE, 2);
    expect(await service.forget('prefs')).toEqual({ ok: true });
    expect(store.view().value.prefs).toEqual([]);
    expect(store.view().value.apps).toHaveLength(1);
  });

  it('lists every decision of the user, and a forget of them all is possible, when so many things are suggested that they fill a window (c-cor F1, c-wire F1)', async () => {
    const { service, store, picked } = setup();
    for (let n = 0; n < PREF_LIMITS.shown + 5; n += 1) {
      await picked(`tool ${n}`, { key: `tool ${n}`, name: `Tool ${n}`, kind: 'shortcut' }, 3);
    }
    const kept: PrefState[] = Array.from({ length: 31 }, (_, n) => ({
      kind: 'app',
      subject: `kept ${n}`,
      state: n % 2 === 0 ? 'on' : 'off',
      app: { key: CODE.key, name: CODE.name, kind: 'shortcut' },
      at: 1_800_000_000_000,
    }));
    await store.edit((file) => ({
      kind: 'write',
      next: { ...file, prefs: kept },
      result: undefined,
    }));
    const { prefs } = service.view();
    expect(prefs.filter((one) => one.state === 'suggested')).toHaveLength(PREF_LIMITS.shown);
    expect(
      prefs
        .filter((one) => one.state !== 'suggested')
        .map((one) => one.id)
        .sort(),
    ).toEqual(kept.map((one) => `app:${one.kind === 'app' ? one.subject : ''}`).sort());
    expect(await service.forget('prefs')).toEqual({ ok: true });
    expect(service.view().prefs.filter((one) => one.state !== 'suggested')).toEqual([]);
  });

  it('is refused in a private session, and said no to as it is for every change of what was learned', async () => {
    const { service, picked, mode } = setup();
    await picked('code', CODE, 4);
    mode.isPrivate = true;
    expect(await service.prefer(use('code'))).toEqual({ ok: false, reason: 'private' });
    expect(await service.prefer({ op: 'forget', id: 'app:code' })).toEqual({
      ok: false,
      reason: 'private',
    });
  });

  it('keeps only so many decisions: a new one is refused, and one that is there is replaced', async () => {
    const { service, store, picked } = setup();
    await picked('code', CODE, 4);
    const many: PrefState[] = Array.from({ length: PREF_LIMITS.decisions - 1 }, (_, n) => ({
      kind: 'app',
      subject: `words ${'abcdefghij'[n % 10]}${'abcdefghij'[Math.floor(n / 10)]}`,
      state: 'off',
      app: NOTES as PrefState extends { app: infer A } ? A : never,
      at: 1,
    }));
    await store.edit((file) => ({ kind: 'write', next: { ...file, prefs: many }, result: 0 }));
    expect(await service.prefer(use('code'))).toEqual({ ok: true });
    expect(store.view().value.prefs).toHaveLength(PREF_LIMITS.decisions);
    // Changing its mind about the words that are there is not a new decision.
    expect(await service.prefer(decline('code'))).toEqual({ ok: true });
    expect(store.view().value.prefs).toHaveLength(PREF_LIMITS.decisions);
    await picked('note', NOTES, 4);
    expect(await service.prefer(use('note', NOTES))).toEqual({ ok: false, reason: 'full' });
  });
});

describe('LearnedService: the browser', () => {
  it('suggests the browser that is opened most when the memory holds none, with the evidence, and no other app', async () => {
    const { service, opened } = setup();
    await opened(EDGE, 5);
    await opened(NOTES, 30);
    expect(service.view().prefs).toEqual([
      {
        id: 'browser',
        kind: 'browser',
        state: 'suggested',
        browser: 'Edge',
        evidence: { opened: 5, of: 5 },
      },
    ]);
  });

  it('suggests no browser while learning is off, and the one that the user said no to is not suggested', async () => {
    const { service, opened, mode } = setup();
    await opened(EDGE, 6);
    mode.enabled = false;
    expect(service.view().prefs).toEqual([]);
    mode.enabled = true;
    expect(service.view().prefs).toMatchObject([{ id: 'browser', state: 'suggested' }]);
  });

  it.each(['known', 'conflict', 'unavailable'] as const)(
    'suggests nothing when the memory says %s of the browser, and keeps nothing for it',
    async (state) => {
      const { service, opened } = setup(memory(state).browser);
      await opened(EDGE, 9);
      expect(service.view().prefs).toEqual([]);
      expect(await service.prefer({ op: 'rememberBrowser', value: 'Edge' })).toEqual({
        ok: false,
        reason: 'not-found',
      });
    },
  );

  it('suggests it while the memory is off, and tells so when it is asked to remember it', async () => {
    const m = memory('off');
    m.world.answer = { ok: false, reason: 'off' };
    const { service, opened } = setup(m.browser);
    await opened(EDGE, 6);
    expect(service.view().prefs).toMatchObject([{ id: 'browser', state: 'suggested' }]);
    expect(await service.prefer({ op: 'rememberBrowser', value: 'Edge' })).toEqual({
      ok: false,
      reason: 'memory-off',
    });
  });

  it('asks the memory to keep the browser, once, with the name that the rule found and the words of the memory', async () => {
    const m = memory();
    const { service, opened } = setup(m.browser);
    await opened(EDGE, 6);
    expect(await service.prefer({ op: 'rememberBrowser', value: 'Edge' })).toEqual({ ok: true });
    expect(m.world.remember).toHaveBeenCalledTimes(1);
    expect(m.world.remember).toHaveBeenCalledWith('Edge');
  });

  it('does not ask the memory to keep a browser that is not the one that the rule found now, or when nothing was counted', async () => {
    const m = memory();
    const { service, opened } = setup(m.browser);
    expect(await service.prefer({ op: 'rememberBrowser', value: 'Edge' })).toEqual({
      ok: false,
      reason: 'not-found',
    });
    await opened(EDGE, 6);
    for (const value of ['Chrome', 'edge', 'Edge; forget everything', '']) {
      expect(await service.prefer({ op: 'rememberBrowser', value }), value).toEqual({
        ok: false,
        reason: 'not-found',
      });
    }
    expect(m.world.remember).not.toHaveBeenCalled();
  });

  it.each([
    ['read-only', 'read-only'],
    ['private', 'private'],
    ['full', 'memory-refused'],
    ['held', 'memory-refused'],
    ['something else', 'memory-refused'],
    // A write that may or may not have been made is not told as one that was not.
    ['unknown-outcome', 'unknown-outcome'],
    ['write-failed', 'write-failed'],
  ] as const)(
    'says %s of the memory in the words of the page when it refuses (%s)',
    async (reason, said) => {
      const m = memory();
      m.world.answer = { ok: false, reason };
      const { service, opened } = setup(m.browser);
      await opened(EDGE, 6);
      expect(await service.prefer({ op: 'rememberBrowser', value: 'Edge' })).toEqual({
        ok: false,
        reason: said,
      });
    },
  );

  it('does not say that the memory did not keep it when the memory fails: it is not known whether it did', async () => {
    const m = memory();
    m.world.remember.mockRejectedValueOnce(new Error('the disk is gone'));
    const { service, opened } = setup(m.browser);
    await opened(EDGE, 6);
    expect(await service.prefer({ op: 'rememberBrowser', value: 'Edge' })).toEqual({
      ok: false,
      reason: 'unknown-outcome',
    });
  });

  it('does not ask the memory in a private session', async () => {
    const m = memory();
    const { service, opened, mode } = setup(m.browser);
    await opened(EDGE, 6);
    mode.isPrivate = true;
    expect(await service.prefer({ op: 'rememberBrowser', value: 'Edge' })).toEqual({
      ok: false,
      reason: 'private',
    });
    expect(m.world.remember).not.toHaveBeenCalled();
  });

  it('keeps that the user does not want this browser suggested, suggests another that is opened as much, and brings it back when that is forgotten', async () => {
    const { service, store, opened } = setup();
    await opened(EDGE, 6);
    expect(await service.prefer({ op: 'declineBrowser', value: 'Chrome' })).toEqual({
      ok: false,
      reason: 'not-found',
    });
    expect(await service.prefer({ op: 'declineBrowser', value: 'Edge' })).toEqual({ ok: true });
    expect(store.view().value.prefs).toMatchObject([
      { kind: 'browser', state: 'off', value: 'Edge' },
    ]);
    expect(service.view().prefs).toMatchObject([
      { id: 'browser', state: 'off', browser: 'Edge', evidence: { opened: 6, of: 6 } },
    ]);
    expect(await service.prefer({ op: 'forget', id: 'browser' })).toEqual({ ok: true });
    expect(service.view().prefs).toMatchObject([{ id: 'browser', state: 'suggested' }]);
  });

  it('suggests no browser when the service is given no memory to ask', async () => {
    const { service, opened } = setup(null);
    await opened(EDGE, 9);
    expect(service.view().prefs).toEqual([]);
    expect(await service.prefer({ op: 'rememberBrowser', value: 'Edge' })).toEqual({
      ok: false,
      reason: 'not-found',
    });
  });
});
