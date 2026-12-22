/**
 * The plans that were made and not yet agreed to: in memory only, for a short while, and a few at a time. A plan is made by one owner (the user's own command, or one task of the Queen)
 * and can be applied by that owner only, once: the one who claims it takes it out of the store, so that nothing is applied twice and a plan that was shown to the user is
 * the plan that is applied (it is never changed after it was made).
 */
import type { FilePlan } from './types';

export const PLAN_TTL_MS = 10 * 60 * 1000;
export const MAX_PLANS = 5;

/** What a store keeps: a plan of changes to files, whatever it changes. */
export interface Planned {
  id: string;
  createdAt: number;
}

export type Claim<T extends Planned = FilePlan> =
  { ok: true; plan: T } | { ok: false; reason: 'missing' | 'expired' | 'not-yours' };

interface Held<T> {
  plan: T;
  owner: string;
}

/** A plan is data that was shown to the user: whoever holds it cannot change it. */
function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) deepFreeze(inner);
  }
  return value;
}

export interface PlanStore<T extends Planned = FilePlan> {
  /** Keeps the plan for its owner. The oldest plan goes when there are too many. */
  put(plan: T, owner: string): void;
  /** The plan, for showing, and not for applying; null when it is not there (any more) or is not this owner's. */
  peek(id: string, owner: string): T | null;
  /** Takes the plan out of the store for its owner, once. A plan of another owner stays where it is. */
  claim(id: string, owner: string): Claim<T>;
  /** Forgets every plan of the owner (a task that ended, a private session that began). */
  forget(owner: string): void;
  clear(): void;
}

export function createPlanStore<T extends Planned = FilePlan>(deps: {
  now: () => number;
  ttlMs?: number;
  max?: number;
}): PlanStore<T> {
  const ttl = deps.ttlMs ?? PLAN_TTL_MS;
  const max = deps.max ?? MAX_PLANS;
  const held = new Map<string, Held<T>>();

  const fresh = (entry: Held<T>): boolean => deps.now() - entry.plan.createdAt <= ttl;
  const sweep = (): void => {
    for (const [id, entry] of held) if (!fresh(entry)) held.delete(id);
  };

  return {
    put(plan, owner) {
      sweep();
      held.set(plan.id, { plan: deepFreeze(plan), owner });
      // Maps keep the order of insertion: the first is the oldest.
      while (held.size > max) {
        const oldest = held.keys().next();
        if (oldest.done) break;
        held.delete(oldest.value);
      }
    },

    peek(id, owner) {
      const entry = held.get(id);
      if (entry === undefined || entry.owner !== owner || !fresh(entry)) return null;
      return entry.plan;
    },

    claim(id, owner) {
      const entry = held.get(id);
      if (entry === undefined) return { ok: false, reason: 'missing' };
      if (entry.owner !== owner) return { ok: false, reason: 'not-yours' };
      held.delete(id);
      if (!fresh(entry)) return { ok: false, reason: 'expired' };
      return { ok: true, plan: entry.plan };
    },

    forget(owner) {
      for (const [id, entry] of held) if (entry.owner === owner) held.delete(id);
    },

    clear() {
      held.clear();
    },
  };
}
