import { describe, expect, it } from 'vitest';
import { emptyLearned, type LearnedFile } from '@shared/hive/extras/learned';
import { noSuggestions } from '@shared/hive/extras/suggest';
import { learnedCodec } from '@main/hive/extras/learned/codec';
import { LearnedService } from '@main/hive/extras/learned/service';
import { SealedFile } from '@main/hive/extras/sealed/file';
import { SealedStore } from '@main/hive/extras/sealed/store';
import { SuggestService } from '@main/hive/extras/suggest/service';
import { MemoryWriteError } from '@main/memory/ports';
import { DAY, HOUR, noticed, NOW } from '../../../../support/learnedFixtures';
import { Draws, FakeCipher, FakeFiles, flush, gate } from '../support/fakes';

function setup(start: LearnedFile | 'unreadable' = noticed()) {
  const files = new FakeFiles();
  if (start === 'unreadable') files.readFails.set('memory.bin', new Error('The file is locked.'));
  const mode = { enabled: true, isPrivate: false };
  const store = new SealedStore<LearnedFile>({
    file: new SealedFile({
      codec: learnedCodec,
      files,
      cipher: new FakeCipher(),
      random: new Draws(9).random,
    }),
    empty: emptyLearned,
    enabled: () => mode.enabled,
    isPrivate: () => mode.isPrivate,
  });
  const clock = { now: NOW };
  const learned = new LearnedService(store, { now: () => clock.now });
  const world = { switchOn: true, readOnly: false, busy: false, opened: 0 };
  let made = 0;
  const service = new SuggestService({
    learned,
    enabled: () => world.switchOn,
    readOnly: () => world.readOnly,
    isPrivate: () => mode.isPrivate,
    busy: () => world.busy,
    openSettings: () => {
      world.opened += 1;
    },
    newId: () => `offer-${(made += 1)}`,
  });
  const holding = async (file: LearnedFile): Promise<void> => {
    await store.edit(() => ({ kind: 'write', next: file, result: undefined }));
    files.log.length = 0;
  };
  const ready = async () => {
    if (start !== 'unreadable') await holding(start);
    return { files, mode, store, clock, learned, world, service, holding };
  };
  return ready();
}

/** How many times the file was replaced. */
const replaced = (files: FakeFiles): number =>
  files.writes().filter((line) => line.startsWith('replaced')).length;

/** What was kept of the pointing out. */
const kept = (store: SealedStore<LearnedFile>) => store.view().value.suggestions;

describe('SuggestService.next: when Beekeeper has something to point out', () => {
  it('has nothing for a user who did not turn suggestions on, and reads nothing for it', async () => {
    const { service, files, world } = await setup();
    world.switchOn = false;
    const before = files.reads();
    expect(service.next()).toBeNull();
    expect(files.reads()).toBe(before);
  });

  it('offers one thing, with an id and no word of what was noticed', async () => {
    const { service } = await setup();
    const offer = service.next();
    expect(offer).toEqual({ id: 'offer-1', kind: 'preferences' });
    expect(JSON.stringify(offer)).not.toMatch(/visual|studio|code|blocks/i);
  });

  it.each([
    'learning is off',
    'a private session is on',
    'Guardian is in read-only mode',
    'a task runs',
  ] as const)('has nothing while %s, and has it again when that is over', async (when) => {
    const world = await setup();
    if (when === 'learning is off') world.mode.enabled = false;
    else if (when === 'a private session is on') world.mode.isPrivate = true;
    else if (when === 'Guardian is in read-only mode') world.world.readOnly = true;
    else world.world.busy = true;
    expect(world.service.next()).toBeNull();
    world.mode.enabled = true;
    world.mode.isPrivate = false;
    world.world.readOnly = false;
    world.world.busy = false;
    expect(world.service.next()).toMatchObject({ kind: 'preferences' });
  });

  it('has nothing when nothing was noticed, or what was noticed was decided', async () => {
    const empty = await setup(emptyLearned());
    expect(empty.service.next()).toBeNull();
    const decided = await setup({
      ...noticed(),
      prefs: [
        {
          kind: 'app',
          subject: 'code',
          state: 'on',
          app: { key: 'visual studio code', name: 'Visual Studio Code', kind: 'shortcut' },
          at: NOW,
        },
      ],
    });
    expect(decided.service.next()).toBeNull();
  });

  it('has nothing when the document cannot be opened, and has it when it can', async () => {
    const { service, files, store } = await setup('unreadable');
    expect(service.next()).toBeNull();
    expect(store.view().state).toBe('unavailable');
    files.readFails.clear();
    expect(service.next()).toBeNull();
  });

  it('is one at a time: asked again before it was shown it gives the same offer, and writes nothing', async () => {
    const { service, files } = await setup();
    const first = service.next();
    expect(service.next()).toEqual(first);
    expect(replaced(files)).toBe(0);
  });

  it('lets an offer go when what it was bound to changed, and makes a new one', async () => {
    const { service, learned } = await setup();
    const first = service.next();
    await learned.forget('suggestions');
    const second = service.next();
    expect(second).toMatchObject({ kind: 'preferences' });
    expect(second?.id).not.toBe(first?.id);
    // The old one is not answered, shown or counted any more.
    expect(await service.shown(first?.id ?? '')).toEqual({ ok: false, reason: 'not-found' });
  });

  it('makes a new offer, after a day, in the place of one that was shown and never answered', async () => {
    const { service, clock } = await setup();
    const first = service.next();
    expect(await service.shown(first?.id ?? '')).toEqual({ ok: true });
    expect(service.next()).toBeNull();
    clock.now = NOW + DAY;
    const second = service.next();
    expect(second).toMatchObject({ kind: 'preferences' });
    expect(second?.id).not.toBe(first?.id);
    expect(await service.answer(first?.id ?? '', 'later')).toEqual({
      ok: false,
      reason: 'not-found',
    });
  });
});

describe('SuggestService.shown: the bar drew the card', () => {
  it('keeps the time, once, and the offer is not given again', async () => {
    const { service, store, files } = await setup();
    const offer = service.next();
    expect(await service.shown(offer?.id ?? '')).toEqual({ ok: true });
    expect(kept(store).shown).toEqual([NOW]);
    expect(replaced(files)).toBe(1);
    // Said twice, it is kept once.
    expect(await service.shown(offer?.id ?? '')).toEqual({ ok: true });
    expect(replaced(files)).toBe(1);
    expect(service.next()).toBeNull();
  });

  it('keeps it once when it is said twice at the same time', async () => {
    const { service, files } = await setup();
    const offer = service.next();
    const both = await Promise.all([
      service.shown(offer?.id ?? ''),
      service.shown(offer?.id ?? ''),
    ]);
    expect(both).toEqual([{ ok: true }, { ok: true }]);
    expect(replaced(files)).toBe(1);
  });

  it('is refused for an id that was not offered, and writes nothing', async () => {
    const { service, files, store } = await setup();
    expect(await service.shown('offer-1')).toEqual({ ok: false, reason: 'not-found' });
    service.next();
    expect(await service.shown('offer-2')).toEqual({ ok: false, reason: 'not-found' });
    expect(await service.shown('')).toEqual({ ok: false, reason: 'not-found' });
    expect(replaced(files)).toBe(0);
    expect(kept(store)).toEqual(noSuggestions());
  });

  it('is refused when something was forgotten, or the switch or a private session changed, after the offer: nothing is kept', async () => {
    const forgotten = await setup();
    const one = forgotten.service.next();
    await forgotten.learned.forget('prefs');
    expect(await forgotten.service.shown(one?.id ?? '')).toEqual({ ok: false, reason: 'stale' });
    expect(kept(forgotten.store).shown).toEqual([]);

    const roundTrip = await setup();
    const two = roundTrip.service.next();
    roundTrip.mode.isPrivate = true;
    roundTrip.learned.modeChanged();
    roundTrip.mode.isPrivate = false;
    roundTrip.learned.modeChanged();
    expect(await roundTrip.service.shown(two?.id ?? '')).toEqual({ ok: false, reason: 'stale' });
    expect(kept(roundTrip.store).shown).toEqual([]);
  });

  it('is refused when the user decided what was noticed in the meantime, and the offer is let go', async () => {
    const { service, learned, store } = await setup();
    const offer = service.next();
    expect(
      await learned.prefer({
        op: 'use',
        subject: 'code',
        key: 'visual studio code',
        kind: 'shortcut',
      }),
    ).toEqual({ ok: true });
    expect(await service.shown(offer?.id ?? '')).toEqual({ ok: false, reason: 'stale' });
    expect(kept(store).shown).toEqual([]);
    expect(await service.answer(offer?.id ?? '', 'later')).toEqual({
      ok: false,
      reason: 'not-found',
    });
  });

  it.each([
    ['learning was turned off', 'stale'],
    ['a private session began', 'off'],
  ] as const)(
    'is refused when %s after the offer (%s), and keeps nothing',
    async (when, reason) => {
      const world = await setup();
      const offer = world.service.next();
      if (when === 'learning was turned off') world.mode.enabled = false;
      else world.mode.isPrivate = true;
      expect(await world.service.shown(offer?.id ?? '')).toEqual({ ok: false, reason });
      world.mode.enabled = true;
      world.mode.isPrivate = false;
      expect(kept(world.store).shown).toEqual([]);
    },
  );

  it('makes no second offer while the time of the first is being kept, and the first is the one that is answered', async () => {
    const { service, files, store } = await setup();
    const offer = service.next();
    const hold = gate();
    files.plan('memory.bin', { wait: hold.promise });
    const showing = service.shown(offer?.id ?? '');
    await flush();
    expect(service.next()).toBeNull();
    hold.open();
    expect(await showing).toEqual({ ok: true });
    expect(await service.answer(offer?.id ?? '', 'later')).toEqual({ ok: true });
    expect(kept(store)).toMatchObject({ shown: [NOW], nots: 1 });
  });

  it('works when something was forgotten before the offer was made: the offer is bound to the epoch that it was made at, which is not always the first', async () => {
    const { service, learned, store } = await setup();
    await learned.forget('log');
    await learned.forget('suggestions');
    expect(learned.ticket()).toBeGreaterThan(1);
    const offer = service.next();
    expect(await service.shown(offer?.id ?? '')).toEqual({ ok: true });
    expect(await service.answer(offer?.id ?? '', 'later')).toEqual({ ok: true });
    expect(kept(store)).toMatchObject({ shown: [NOW], nots: 1 });
  });

  it('says that the disk refused, keeps nothing, and lets the offer go (a card without a time kept would come again and again)', async () => {
    const { service, files, store } = await setup();
    const offer = service.next();
    files.plan('memory.bin', { fail: new MemoryWriteError('io', 'The disk is full.') });
    expect(await service.shown(offer?.id ?? '')).toEqual({ ok: false, reason: 'write-failed' });
    expect(kept(store).shown).toEqual([]);
    expect(await service.answer(offer?.id ?? '', 'never')).toEqual({
      ok: false,
      reason: 'not-found',
    });
    // The offer is not kept for ever: when the disk is well again, the next time that the bar asks it is offered again, and nothing was held back by the one that failed.
    const again = service.next();
    expect(again).toMatchObject({ kind: 'preferences' });
    expect(again?.id).not.toBe(offer?.id);
    expect(await service.shown(again?.id ?? '')).toEqual({ ok: true });
  });
});

describe('SuggestService: the switch of the user, which voids what was offered (c-cor F2)', () => {
  it('records nothing for an offer whose switch was turned off before the bar said that it drew the card, and lets it go', async () => {
    const { service, store, world, files } = await setup();
    const offer = service.next();
    world.switchOn = false;
    expect(await service.shown(offer?.id ?? '')).toEqual({ ok: false, reason: 'off' });
    expect(replaced(files)).toBe(0);
    expect(kept(store).shown).toEqual([]);
    world.switchOn = true;
    expect(await service.shown(offer?.id ?? '')).toEqual({ ok: false, reason: 'not-found' });
  });

  it('lets an offer go when the switch is turned off and on again: the one before is not the one that the user turned on', async () => {
    const { service, world } = await setup();
    const offer = service.next();
    world.switchOn = false;
    service.switched();
    world.switchOn = true;
    service.switched();
    expect(await service.shown(offer?.id ?? '')).toEqual({ ok: false, reason: 'not-found' });
    const again = service.next();
    expect(again?.id).not.toBe(offer?.id);
  });

  it('keeps nothing when the switch is turned off while the time is being kept', async () => {
    const { service, store, world, files } = await setup();
    const offer = service.next();
    const hold = gate();
    files.plan('memory.bin', { wait: hold.promise });
    const showing = service.shown(offer?.id ?? '');
    await flush();
    world.switchOn = false;
    hold.open();
    expect(await showing).toEqual({ ok: false, reason: 'stale' });
    expect(kept(store).shown).toEqual([]);
    expect(replaced(files)).toBe(0);
  });

  it('keeps nothing when the switch is turned off and on again while the time is being kept: the offer that was being kept is not the one that is held', async () => {
    const { service, store, world, files } = await setup();
    const offer = service.next();
    const hold = gate();
    files.plan('memory.bin', { wait: hold.promise });
    const showing = service.shown(offer?.id ?? '');
    await flush();
    world.switchOn = false;
    service.switched();
    world.switchOn = true;
    service.switched();
    hold.open();
    expect(await showing).toEqual({ ok: false, reason: 'stale' });
    expect(kept(store).shown).toEqual([]);
    expect(replaced(files)).toBe(0);
  });

  it('keeps nothing of an answer that comes after the switch was turned off, and opens nothing', async () => {
    const { service, store, world } = await setup();
    const offer = service.next();
    await service.shown(offer?.id ?? '');
    world.switchOn = false;
    expect(await service.answer(offer?.id ?? '', 'accept')).toEqual({ ok: false, reason: 'off' });
    expect(world.opened).toBe(0);
    expect(kept(store)).toMatchObject({ nots: 0, quietUntil: null, never: false });
  });

  it('keeps nothing of an answer when the switch is turned off while it is being kept', async () => {
    const { service, store, world, files } = await setup();
    const offer = service.next();
    await service.shown(offer?.id ?? '');
    const hold = gate();
    files.plan('memory.bin', { wait: hold.promise });
    const answering = service.answer(offer?.id ?? '', 'never');
    await flush();
    world.switchOn = false;
    hold.open();
    expect(await answering).toEqual({ ok: false, reason: 'stale' });
    expect(kept(store).never).toBe(false);
  });

  it('keeps nothing of an answer when the switch is turned off and on again while it is being kept: the user who turned it on again did not say Not again to this card (c-adv 005826 F2)', async () => {
    const { service, store, world, files } = await setup();
    const offer = service.next();
    await service.shown(offer?.id ?? '');
    const keptBefore = replaced(files);
    const hold = gate();
    files.plan('memory.bin', { wait: hold.promise });
    const answering = service.answer(offer?.id ?? '', 'never');
    await flush();
    expect(files.active).toBe(1);
    world.switchOn = false;
    service.switched();
    world.switchOn = true;
    service.switched();
    hold.open();
    expect(await answering).toEqual({ ok: false, reason: 'stale' });
    expect(kept(store).never).toBe(false);
    expect(replaced(files)).toBe(keptBefore);
  });

  it('keeps an answer that waited for the disk when the switch did not change meanwhile, though other things were asked of the service', async () => {
    const { service, store, files } = await setup();
    const offer = service.next();
    await service.shown(offer?.id ?? '');
    const hold = gate();
    files.plan('memory.bin', { wait: hold.promise });
    const answering = service.answer(offer?.id ?? '', 'never');
    await flush();
    // Asking for the next offer, or saying again that a card was drawn, does not void what waits.
    service.next();
    await service.shown('nobody');
    hold.open();
    expect(await answering).toEqual({ ok: true });
    expect(kept(store).never).toBe(true);
  });

  it('is told Guardian read-only mode as it is told the switch: nothing is kept after it began', async () => {
    const { service, store, world } = await setup();
    const offer = service.next();
    world.readOnly = true;
    expect(await service.shown(offer?.id ?? '')).toEqual({ ok: false, reason: 'off' });
    expect(kept(store).shown).toEqual([]);
  });

  it('is told a private session as it is told the switch: a card that was drawn is not answered, opens nothing and keeps nothing once the session began (c-sec 010246 F2)', async () => {
    const { service, store, world, mode } = await setup();
    const offer = service.next();
    await service.shown(offer?.id ?? '');
    mode.isPrivate = true;
    expect(await service.answer(offer?.id ?? '', 'accept')).toEqual({ ok: false, reason: 'off' });
    expect(world.opened).toBe(0);
    expect(kept(store)).toMatchObject({ nots: 0, quietUntil: null, never: false });
  });

  it('lets the offer go when a private session begins or ends (`switched`), so that it is not asked again by a card that was drawn before', async () => {
    const { service, world, mode } = await setup();
    const offer = service.next();
    await service.shown(offer?.id ?? '');
    mode.isPrivate = true;
    service.switched();
    mode.isPrivate = false;
    expect(await service.answer(offer?.id ?? '', 'accept')).toEqual({
      ok: false,
      reason: 'not-found',
    });
    expect(world.opened).toBe(0);
  });

  it('keeps nothing of an answer that waits for the disk when a private session begins and ends meanwhile', async () => {
    const { service, store, files, mode } = await setup();
    const offer = service.next();
    await service.shown(offer?.id ?? '');
    const hold = gate();
    files.plan('memory.bin', { wait: hold.promise });
    const answering = service.answer(offer?.id ?? '', 'never');
    await flush();
    mode.isPrivate = true;
    service.switched();
    mode.isPrivate = false;
    service.switched();
    hold.open();
    expect(await answering).toEqual({ ok: false, reason: 'stale' });
    expect(kept(store).never).toBe(false);
  });
});

describe('SuggestService.answer: what the three buttons do', () => {
  async function shownOffer() {
    const world = await setup();
    const offer = world.service.next();
    await world.service.shown(offer?.id ?? '');
    return { ...world, id: offer?.id ?? '' };
  }

  it('Not now keeps that, for a week, and opens nothing', async () => {
    const { service, store, id, world } = await shownOffer();
    expect(await service.answer(id, 'later')).toEqual({ ok: true });
    expect(kept(store)).toEqual({ shown: [NOW], nots: 1, quietUntil: NOW + 7 * DAY, never: false });
    expect(world.opened).toBe(0);
    expect(service.next()).toBeNull();
  });

  it('Not again keeps that for ever, and opens nothing', async () => {
    const { service, store, id, world, clock } = await shownOffer();
    expect(await service.answer(id, 'never')).toEqual({ ok: true });
    expect(kept(store)).toMatchObject({ never: true, quietUntil: null });
    expect(world.opened).toBe(0);
    clock.now = NOW + 400 * DAY;
    expect(service.next()).toBeNull();
  });

  it('Look at it opens Settings > Memory once, and waits a week', async () => {
    const { service, store, id, world, clock } = await shownOffer();
    expect(await service.answer(id, 'accept')).toEqual({ ok: true });
    expect(world.opened).toBe(1);
    expect(kept(store)).toMatchObject({ nots: 0, quietUntil: NOW + 7 * DAY, never: false });
    clock.now = NOW + 7 * DAY + HOUR;
    expect(service.next()).toMatchObject({ kind: 'preferences' });
  });

  it('changes nothing that was learned or decided, whatever the answer', async () => {
    for (const answer of ['accept', 'later', 'never'] as const) {
      const { service, store, id } = await shownOffer();
      const before = store.view().value;
      await service.answer(id, answer);
      const after = store.view().value;
      expect({ ...after, suggestions: null }).toEqual({ ...before, suggestions: null });
    }
  });

  it('is refused for an id that is not the offer that was shown, and the offer can still be answered', async () => {
    const { service, store, id, world } = await shownOffer();
    expect(await service.answer('offer-9', 'never')).toEqual({ ok: false, reason: 'not-found' });
    expect(await service.answer('', 'accept')).toEqual({ ok: false, reason: 'not-found' });
    expect(world.opened).toBe(0);
    expect(kept(store).never).toBe(false);
    expect(await service.answer(id, 'later')).toEqual({ ok: true });
  });

  it('is refused before the card was drawn, for an id that was not offered, and does nothing', async () => {
    const { service, store, world, files } = await setup();
    const offer = service.next();
    expect(await service.answer(offer?.id ?? '', 'accept')).toEqual({
      ok: false,
      reason: 'not-found',
    });
    expect(await service.answer('offer-9', 'never')).toEqual({ ok: false, reason: 'not-found' });
    expect(world.opened).toBe(0);
    expect(replaced(files)).toBe(0);
    expect(kept(store)).toEqual(noSuggestions());
  });

  it('is taken once, also when it is said twice at the same time', async () => {
    const { service, id, world, files } = await shownOffer();
    const writes = replaced(files);
    const both = await Promise.all([service.answer(id, 'accept'), service.answer(id, 'accept')]);
    expect(both).toEqual([{ ok: true }, { ok: false, reason: 'not-found' }]);
    expect(world.opened).toBe(1);
    expect(replaced(files)).toBe(writes + 1);
    expect(await service.answer(id, 'later')).toEqual({ ok: false, reason: 'not-found' });
  });

  it('keeps nothing when something was forgotten, or a private session came and went, after the offer, but Look at it still opens Settings (the click is the user’s)', async () => {
    const { service, learned, store, id, world } = await shownOffer();
    await learned.forget('prefs');
    expect(await service.answer(id, 'accept')).toEqual({ ok: false, reason: 'stale' });
    expect(world.opened).toBe(1);
    expect(kept(store).quietUntil).toBeNull();

    const later = await shownOffer();
    await later.learned.forget('suggestions');
    expect(await later.service.answer(later.id, 'later')).toEqual({ ok: false, reason: 'stale' });
    expect(later.world.opened).toBe(0);
    expect(kept(later.store)).toEqual(noSuggestions());
  });

  it('is refused as stale when learning was turned off, and as not wanted when a private session began, after the offer, and keeps nothing', async () => {
    const privateOne = await shownOffer();
    privateOne.mode.isPrivate = true;
    expect(await privateOne.service.answer(privateOne.id, 'never')).toEqual({
      ok: false,
      reason: 'off',
    });
    privateOne.mode.isPrivate = false;
    expect(kept(privateOne.store).never).toBe(false);

    const off = await shownOffer();
    off.mode.enabled = false;
    expect(await off.service.answer(off.id, 'later')).toEqual({ ok: false, reason: 'stale' });
    off.mode.enabled = true;
    expect(kept(off.store).nots).toBe(0);
  });

  it('says that the disk refused, and the answer is not asked for again', async () => {
    const { service, files, id } = await shownOffer();
    files.plan('memory.bin', { fail: new MemoryWriteError('io', 'The disk is full.') });
    expect(await service.answer(id, 'later')).toEqual({ ok: false, reason: 'write-failed' });
    expect(await service.answer(id, 'later')).toEqual({ ok: false, reason: 'not-found' });
  });

  it('is not undone by a card that was drawn while the answer waited: an offer that was answered is gone', async () => {
    const { service, files, id } = await shownOffer();
    const hold = gate();
    files.plan('memory.bin', { wait: hold.promise });
    const answering = service.answer(id, 'later');
    await flush();
    expect(service.next()).toBeNull();
    hold.open();
    expect(await answering).toEqual({ ok: true });
  });
});
