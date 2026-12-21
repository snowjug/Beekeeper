import { describe, expect, it } from 'vitest';
import {
  MAX_OFFERS_PER_SCOPE,
  MAX_SCOPES,
  ProposalBook,
  DASHBOARD_SCOPE,
  taskScope,
  type Reserved,
} from '@main/hive/doctor/proposals';
import { property } from '../../../support/property';
import { closeDraft, FakeClock } from './support';

const LIFETIME = 30 * 60_000;

function setup() {
  const clock = new FakeClock();
  const book = new ProposalBook({ now: clock.read, lifetimeMs: LIFETIME });
  return { clock, book };
}

const refusal = (reserved: Reserved) => (reserved.ok ? null : reserved.reason);

describe('the offers of fixes', () => {
  it('are numbered in the scope that made them, one after another, and are of that scope only', () => {
    const { book } = setup();
    const task = taskScope('t1');
    const [first, second] = book.offer(task, [closeDraft(), closeDraft({ title: 'Close Code' })]);
    expect([first?.id, second?.id]).toEqual(['f1', 'f2']);
    expect(first).toMatchObject({ scope: task, generation: 1 });
    // What an offer is does not change; where it stands is the book's.
    expect(first).not.toHaveProperty('status');
    expect(book.get(task, 'f1')).toBe(first);
    // The same id in another scope is nothing of this one's, and nothing of this one is reachable from there.
    expect(book.get(taskScope('t2'), 'f1')).toBeUndefined();
    expect(book.get(DASHBOARD_SCOPE, 'f1')).toBeUndefined();
    expect(refusal(book.reserve(taskScope('t2'), 'f1'))).toBe('unknown');
    book.offer(DASHBOARD_SCOPE, [closeDraft({ title: 'Close Edge' })]);
    expect(book.get(DASHBOARD_SCOPE, 'f1')?.title).toBe('Close Edge');
    expect(book.get(task, 'f1')?.title).toBe('Close Chrome');
  });

  it('go on counting in the next reading of the scope, so that an id never comes to mean something else', () => {
    const { book } = setup();
    const task = taskScope('t1');
    book.offer(task, [closeDraft()]);
    const [again] = book.offer(task, [closeDraft({ title: 'Close Chrome again' })]);
    expect(again).toMatchObject({ id: 'f2', generation: 2, title: 'Close Chrome again' });
    expect(book.statusOf(task, 'f1')).toBe('voided');
    expect(book.statusOf(task, 'f2')).toBe('offered');
    expect(refusal(book.reserve(task, 'f1'))).toBe('not-offered');
    expect(book.offered(task).map((view) => view.id)).toEqual(['f2']);
  });

  it('cannot be changed by whoever made the draft, or by whoever reads the offer', () => {
    const { book } = setup();
    const draft = closeDraft();
    const [offer] = book.offer(taskScope('t1'), [draft]);
    if (offer === undefined) throw new Error('no offer');
    // The draft that was handed in is not the offer: changing it later changes nothing.
    if (draft.target.kind === 'programs') draft.target.members = [{ pid: 1, startedAt: 1 }];
    draft.title = 'Close the registry';
    expect(offer.title).toBe('Close Chrome');
    expect(offer.target.members.map((member) => member.pid)).toEqual([4100, 4188]);
    // The offer itself is frozen, all the way down.
    expect(Object.isFrozen(offer)).toBe(true);
    expect(Object.isFrozen(offer.target)).toBe(true);
    expect(Object.isFrozen(offer.target.members)).toBe(true);
    expect(Object.isFrozen(offer.expect.symptom)).toBe(true);
    expect(() => {
      (offer as { title: string }).title = 'x';
    }).toThrow(TypeError);
    expect(() => {
      (offer.target.members[0] as { pid: number }).pid = 4;
    }).toThrow(TypeError);
    // What a person is shown is a copy: writing in it does not reach the offer.
    const [view] = book.offered(taskScope('t1'));
    view?.preview.push('and it is free');
    expect(book.get(taskScope('t1'), 'f1')?.preview).toHaveLength(2);
  });

  it('are taken up once: the first request gets it, and the next one is told that it is under way, and then that it is done', () => {
    const { book } = setup();
    const task = taskScope('t1');
    book.offer(task, [closeDraft()]);
    const first = book.reserve(task, 'f1');
    expect(first.ok).toBe(true);
    expect(book.statusOf(task, 'f1')).toBe('applying');
    expect(book.reserve(task, 'f1')).toEqual({
      ok: false,
      reason: 'not-offered',
      status: 'applying',
    });
    book.settle(task, 'f1', 'applied');
    expect(book.statusOf(task, 'f1')).toBe('applied');
    expect(book.reserve(task, 'f1')).toEqual({
      ok: false,
      reason: 'not-offered',
      status: 'applied',
    });
  });

  it('are taken up by one request only when two come in the same moment', () => {
    const { book } = setup();
    const task = taskScope('t1');
    book.offer(task, [closeDraft()]);
    const answers = [book.reserve(task, 'f1'), book.reserve(task, 'f1')];
    expect(answers.filter((answer) => answer.ok)).toHaveLength(1);
  });

  it('are not taken up while another fix runs, anywhere, and are when it is over', () => {
    const { book } = setup();
    book.offer(taskScope('t1'), [closeDraft()]);
    book.offer(DASHBOARD_SCOPE, [closeDraft({ title: 'Close Edge' })]);
    expect(book.reserve(taskScope('t1'), 'f1').ok).toBe(true);
    expect(book.applying).toBe(true);
    expect(book.reserve(DASHBOARD_SCOPE, 'f1')).toEqual({ ok: false, reason: 'busy' });
    // The one that was refused is still offered.
    expect(book.statusOf(DASHBOARD_SCOPE, 'f1')).toBe('offered');
    book.settle(taskScope('t1'), 'f1', 'failed');
    expect(book.applying).toBe(false);
    expect(book.reserve(DASHBOARD_SCOPE, 'f1').ok).toBe(true);
  });

  it('end after their time: an offer is told as expired, and cannot be taken up', () => {
    const { book, clock } = setup();
    const task = taskScope('t1');
    book.offer(task, [closeDraft(), closeDraft({ title: 'Close Code' })]);
    clock.advance(LIFETIME - 1);
    expect(book.statusOf(task, 'f1')).toBe('offered');
    clock.advance(1);
    expect(book.statusOf(task, 'f1')).toBe('expired');
    expect(book.reserve(task, 'f1')).toEqual({ ok: false, reason: 'expired', status: 'expired' });
    expect(book.offered(task)).toEqual([]);
  });

  it('are the end of what was reserved: a fix that is applying does not expire, and a settled one stays settled', () => {
    const { book, clock } = setup();
    const task = taskScope('t1');
    book.offer(task, [closeDraft()]);
    book.reserve(task, 'f1');
    clock.advance(LIFETIME * 3);
    expect(book.statusOf(task, 'f1')).toBe('applying');
    book.settle(task, 'f1', 'unknown');
    clock.advance(LIFETIME);
    expect(book.statusOf(task, 'f1')).toBe('unknown');
  });

  it.each([
    'f0',
    'f99',
    '',
    'F1',
    '__proto__',
    'constructor',
    'toString',
    'hasOwnProperty',
    'f1 ',
    'f1\u0000',
  ])('know nothing of the id %j', (id) => {
    const { book } = setup();
    book.offer(taskScope('t1'), [closeDraft()]);
    expect(refusal(book.reserve(taskScope('t1'), id))).toBe('unknown');
    expect(book.get(taskScope('t1'), id)).toBeUndefined();
    expect(book.statusOf(taskScope('t1'), id)).toBeUndefined();
  });

  it('are settled only while they are applying, and only in the scope that took them up', () => {
    const { book } = setup();
    const task = taskScope('t1');
    book.offer(task, [closeDraft()]);
    book.offer(DASHBOARD_SCOPE, [closeDraft()]);
    book.settle(task, 'f1', 'applied');
    expect(book.statusOf(task, 'f1')).toBe('offered');
    book.reserve(task, 'f1');
    book.settle(DASHBOARD_SCOPE, 'f1', 'applied');
    expect(book.statusOf(task, 'f1')).toBe('applying');
    expect(book.statusOf(DASHBOARD_SCOPE, 'f1')).toBe('offered');
    book.settle(task, 'f1', 'applied');
    book.settle(task, 'f1', 'failed');
    expect(book.statusOf(task, 'f1')).toBe('applied');
  });

  it('are let go with the scope that made them, and a fix of it that is still running is let go when it ends', () => {
    const { book } = setup();
    const task = taskScope('t1');
    book.offer(task, [closeDraft(), closeDraft({ title: 'Close Code' })]);
    book.reserve(task, 'f1');
    book.forget(task);
    // The one that was not taken up is voided; the one that runs goes on until it is settled.
    expect(book.statusOf(task, 'f2')).toBe('voided');
    expect(book.statusOf(task, 'f1')).toBe('applying');
    book.settle(task, 'f1', 'applied');
    expect(book.statusOf(task, 'f1')).toBeUndefined();
    expect(book.get(task, 'f2')).toBeUndefined();
    // A scope that has nothing running is let go at once.
    book.offer(DASHBOARD_SCOPE, [closeDraft()]);
    book.forget(DASHBOARD_SCOPE);
    expect(book.get(DASHBOARD_SCOPE, 'f1')).toBeUndefined();
  });

  it('are all voided when the doctor is switched off, and what runs is left to be ended by its own signal', () => {
    const { book } = setup();
    book.offer(taskScope('t1'), [closeDraft(), closeDraft()]);
    book.offer(DASHBOARD_SCOPE, [closeDraft()]);
    book.reserve(taskScope('t1'), 'f1');
    book.voidAll();
    expect(book.statusOf(taskScope('t1'), 'f1')).toBe('applying');
    expect(book.statusOf(taskScope('t1'), 'f2')).toBe('voided');
    expect(book.statusOf(DASHBOARD_SCOPE, 'f1')).toBe('voided');
    expect(refusal(book.reserve(DASHBOARD_SCOPE, 'f1'))).toBe('not-offered');
  });

  it('are kept in a number that does not grow: the oldest go, and one that runs is never one of them', () => {
    const { book } = setup();
    const task = taskScope('t1');
    book.offer(task, [closeDraft()]);
    book.reserve(task, 'f1');
    for (let round = 0; round < MAX_OFFERS_PER_SCOPE + 10; round += 1)
      book.offer(task, [closeDraft()]);
    expect(book.statusOf(task, 'f1')).toBe('applying');
    const last = MAX_OFFERS_PER_SCOPE + 11;
    expect(book.statusOf(task, `f${last.toString()}`)).toBe('offered');
    expect(book.statusOf(task, 'f2')).toBeUndefined();
  });

  it('are kept for a number of scopes that does not grow, the oldest scope going first and a scope that runs a fix never', () => {
    const { book } = setup();
    book.offer(taskScope('first'), [closeDraft()]);
    book.reserve(taskScope('first'), 'f1');
    for (let index = 0; index < MAX_SCOPES + 4; index += 1) {
      book.offer(taskScope(`later-${index.toString()}`), [closeDraft()]);
    }
    expect(book.statusOf(taskScope('first'), 'f1')).toBe('applying');
    expect(book.statusOf(taskScope('later-0'), 'f1')).toBeUndefined();
    expect(book.statusOf(taskScope(`later-${(MAX_SCOPES + 3).toString()}`), 'f1')).toBe('offered');
  });

  // c-wire F5 (P1): PRIVACY.md says that what the doctor read is gone when the doctor is switched off and within half an hour. The offers only changed their status: the name of the
  // program and the ids and start times of its processes were still in memory, and could be read, until the task that made them ended (which a paused task does not).
  describe('what is kept of an offer that is over', () => {
    const NOTHING_OF_IT = (kept: unknown): void => {
      const written = JSON.stringify(kept);
      for (const word of ['chrome', 'Chrome', '4100', '4188', 'mem.used', 'prog.chrome']) {
        expect(written, word).not.toContain(word);
      }
    };

    it('is nothing of the program once the doctor is switched off, whatever the offer was', () => {
      const { book } = setup();
      const task = taskScope('t1');
      book.offer(task, [closeDraft()]);
      book.voidAll();
      expect(book.statusOf(task, 'f1')).toBe('voided');
      const kept = book.get(task, 'f1');
      expect(kept).toMatchObject({ id: 'f1', kind: 'close-app', title: '', evidence: [] });
      expect(kept?.target).toEqual({ kind: 'programs', name: '', members: [] });
      NOTHING_OF_IT(kept);
    });

    it('is nothing of the program once a newer reading voided it, and what stands is whole', () => {
      const { book } = setup();
      const task = taskScope('t1');
      book.offer(task, [closeDraft()]);
      book.offer(task, [closeDraft()]);
      NOTHING_OF_IT(book.get(task, 'f1'));
      expect(book.get(task, 'f2')?.target).toMatchObject({ name: 'chrome' });
      expect(book.get(task, 'f2')?.title).toBe('Close Chrome');
    });

    it('is nothing of the program once its time is over, whether anybody asked after it or not', () => {
      const { book, clock } = setup();
      const task = taskScope('t1');
      book.offer(task, [closeDraft()]);
      clock.advance(LIFETIME - 1);
      book.sweep();
      expect(book.get(task, 'f1')?.title).toBe('Close Chrome');
      clock.advance(1);
      // Nobody asked about the offer: the sweep is what lets it go.
      book.sweep();
      NOTHING_OF_IT(book.get(task, 'f1'));
      expect(book.statusOf(task, 'f1')).toBe('expired');
      expect(refusal(book.reserve(task, 'f1'))).toBe('expired');
    });

    it('is nothing of the program once a fix is settled, and is whole while it is applying', () => {
      const { book } = setup();
      const task = taskScope('t1');
      book.offer(task, [closeDraft()]);
      const reserved = book.reserve(task, 'f1');
      expect(book.get(task, 'f1')?.target).toMatchObject({ name: 'chrome' });
      book.settle(task, 'f1', 'unknown');
      NOTHING_OF_IT(book.get(task, 'f1'));
      expect(book.statusOf(task, 'f1')).toBe('unknown');
      // What the one that took it up holds is its own: the end of the offer does not take it away.
      expect(reserved.ok && reserved.proposal.target.name).toBe('chrome');
    });

    it('says when the next offer ends, and nothing when none stands', () => {
      const { book, clock } = setup();
      expect(book.nextExpiry()).toBeUndefined();
      const task = taskScope('t1');
      book.offer(task, [closeDraft()]);
      clock.advance(1000);
      book.offer(DASHBOARD_SCOPE, [closeDraft()]);
      expect(book.nextExpiry()).toBe(clock.read() - 1000 + LIFETIME);
      book.voidAll();
      expect(book.nextExpiry()).toBeUndefined();
    });
  });

  property(
    'never lets two fixes run at once, never takes up what is not offered, and never goes back',
    (random) => {
      const { book, clock } = setup();
      const scopes = ['task:a', 'task:b', DASHBOARD_SCOPE];
      const rank: Record<string, number> = {
        offered: 0,
        applying: 1,
        applied: 2,
        failed: 2,
        unknown: 2,
      };
      const last = new Map<string, number>();
      for (let step = 0; step < 60; step += 1) {
        const scope = random.pick(scopes);
        const id = `f${random.int(1, 6).toString()}`;
        switch (random.int(0, 6)) {
          case 0:
            book.offer(
              scope,
              random.list(1, 3, () => closeDraft()),
            );
            break;
          case 1: {
            const before = book.statusOf(scope, id);
            const taken = book.reserve(scope, id);
            if (taken.ok) expect(before).toBe('offered');
            else expect(taken.reason).not.toBe(undefined);
            break;
          }
          case 2:
            book.settle(scope, id, random.pick(['applied', 'failed', 'unknown'] as const));
            break;
          case 3:
            book.forget(scope);
            break;
          case 4:
            book.voidAll();
            break;
          default:
            clock.advance(random.int(0, LIFETIME));
        }
        const running = scopes.flatMap((one) =>
          [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20].filter(
            (number) => book.statusOf(one, `f${number.toString()}`) === 'applying',
          ),
        );
        expect(running.length).toBeLessThanOrEqual(1);
        expect(book.applying).toBe(running.length === 1);
        for (const one of scopes) {
          for (let number = 1; number <= 20; number += 1) {
            const key = `${one}/${number.toString()}`;
            const status = book.statusOf(one, `f${number.toString()}`);
            if (status === undefined) {
              last.delete(key);
              continue;
            }
            const now = rank[status] ?? 3;
            // An offer that stands only moves forward: it is never offered again after it was taken up.
            if (now < 3 && last.has(key) && (last.get(key) ?? 0) >= 1) {
              expect(now).toBeGreaterThanOrEqual(last.get(key) ?? 0);
            }
            last.set(key, now);
          }
        }
      }
    },
  );
});
