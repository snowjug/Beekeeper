import { describe, expect, it } from 'vitest';
import { createPlanStore, MAX_PLANS, PLAN_TTL_MS } from '@main/hive/tools/files/changes/store';
import type { FilePlan } from '@main/hive/tools/files/changes/types';

const plan = (id: string, createdAt = 0): FilePlan => ({
  id,
  kind: 'organize',
  strategy: 'by kind of file',
  root: 'C:\\Users\\me\\Downloads',
  rootReal: 'C:\\Users\\me\\Downloads',
  moves: [
    {
      from: 'C:\\Users\\me\\Downloads\\a.pdf',
      to: 'C:\\Users\\me\\Downloads\\Documents\\a.pdf',
      folder: 'Documents',
      was: { id: 'v:1', sizeBytes: 1, modifiedAt: 1 },
    },
  ],
  folders: [{ name: 'Documents', exists: false, count: 1 }],
  skipped: [],
  skippedCount: {},
  looked: 1,
  capped: false,
  createdAt,
});

function setup() {
  const clock = { now: 1_000_000 };
  const store = createPlanStore({ now: () => clock.now });
  return { clock, store };
}

describe('the plans that wait for a yes', () => {
  it('gives a plan to the one who made it, once', () => {
    const { store, clock } = setup();
    store.put(plan('p1', clock.now), 'user');
    expect(store.claim('p1', 'user')).toMatchObject({ ok: true, plan: { id: 'p1' } });
    expect(store.claim('p1', 'user')).toEqual({ ok: false, reason: 'missing' });
  });

  it('keeps a plan for another owner where it is, and does not hand it out', () => {
    const { store, clock } = setup();
    store.put(plan('p1', clock.now), 'task-1');
    expect(store.claim('p1', 'task-2')).toEqual({ ok: false, reason: 'not-yours' });
    expect(store.peek('p1', 'task-2')).toBeNull();
    expect(store.claim('p1', 'task-1')).toMatchObject({ ok: true });
  });

  it('forgets a plan after ten minutes, and says that it expired', () => {
    const { store, clock } = setup();
    store.put(plan('p1', clock.now), 'user');
    clock.now += PLAN_TTL_MS;
    expect(store.peek('p1', 'user')).not.toBeNull();
    clock.now += 1;
    expect(store.peek('p1', 'user')).toBeNull();
    expect(store.claim('p1', 'user')).toEqual({ ok: false, reason: 'expired' });
    expect(store.claim('p1', 'user')).toEqual({ ok: false, reason: 'missing' });
  });

  it('keeps no more than five, and drops the oldest first', () => {
    const { store, clock } = setup();
    for (let n = 0; n < MAX_PLANS + 2; n += 1) store.put(plan(`p${String(n)}`, clock.now), 'user');
    expect(store.peek('p0', 'user')).toBeNull();
    expect(store.peek('p1', 'user')).toBeNull();
    expect(store.peek('p2', 'user')).not.toBeNull();
    expect(store.peek(`p${String(MAX_PLANS + 1)}`, 'user')).not.toBeNull();
  });

  it('forgets a plan ten minutes to the millisecond after it was made, and keeps five at the most, whatever the constants say', () => {
    const { store, clock } = setup();
    store.put(plan('p1', clock.now), 'user');
    clock.now += 10 * 60 * 1000;
    expect(store.peek('p1', 'user')).not.toBeNull();
    clock.now += 1;
    expect(store.peek('p1', 'user')).toBeNull();

    for (let n = 0; n < 6; n += 1) store.put(plan(`q${String(n)}`, clock.now), 'user');
    expect(store.peek('q0', 'user')).toBeNull();
    expect(store.peek('q1', 'user')).not.toBeNull();
    expect(store.peek('q5', 'user')).not.toBeNull();
  });

  it('forgets the plans of one owner, and of nobody else', () => {
    const { store, clock } = setup();
    store.put(plan('a', clock.now), 'task-1');
    store.put(plan('b', clock.now), 'task-2');
    store.forget('task-1');
    expect(store.peek('a', 'task-1')).toBeNull();
    expect(store.peek('b', 'task-2')).not.toBeNull();
    store.clear();
    expect(store.peek('b', 'task-2')).toBeNull();
  });

  it('cannot be changed after it was made, at any depth', () => {
    const { store, clock } = setup();
    store.put(plan('p1', clock.now), 'user');
    const held = store.peek('p1', 'user');
    const first = held?.moves[0];
    expect(held).not.toBeNull();
    if (held === null || first === undefined) return;
    expect(() => {
      first.to = 'C:\\Windows\\System32\\a.pdf';
    }).toThrow(TypeError);
    expect(() => {
      held.moves.push(first);
    }).toThrow(TypeError);
    expect(() => {
      first.was.id = 'other';
    }).toThrow(TypeError);
    expect(held.moves[0]?.to).toBe('C:\\Users\\me\\Downloads\\Documents\\a.pdf');
  });
});
