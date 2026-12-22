/**
 * The offers of fixes, and what becomes of each. An offer is a transaction, not a suggestion: it is made by code from what was measured, it never changes
 * (what it is, what it is done to and what is expected of it are frozen when it is made), it belongs to one scope (a task of the Queen, or the page of the health
 * dashboard) and is no one else's, it is good for a while, and it can be taken up once. Taking it up reserves it, before anything is awaited, so that two requests
 * for the same offer cannot both go on; one fix at a time runs in the whole program. A new reading of a scope voids the offers that it made before, except the ones that it offers
 * again (the same effect keeps its id, so that an answer that was given to it still holds): an id never comes to mean another effect.
 *
 *   offered -> applying -> applied | failed | unknown          (voided and expired are ends that nothing took up)
 *
 * `unknown` is a fix that was cut off, or whose end could not be read: it may be done in part, and it is never tried again by itself.
 */
import { createHash } from 'node:crypto';
import type { ProposalDraft, ProposalStatus, ProposalView } from '@shared/hive/doctor/fixes';
import { rootTaskId } from '../../guardian/tree';

/** Whose offers they are: `task:<id>` for a task of the Queen, `dashboard` for the page of the health dashboard. */
export type Scope = string;
export const DASHBOARD_SCOPE: Scope = 'dashboard';
/** The offers belong to the request and not to the task that made them: what a bee found and offered is the Queen's to take up, in the same request. */
export const taskScope = (taskId: string): Scope => `task:${rootTaskId(taskId)}`;

/** Which kind of check made an offer: a newer check of a group voids the standing offers of that group, and no other (a check of the PC does not void what a check of the startup entries offered). */
export type OfferGroup = 'pc' | 'startup';

export interface Proposal extends ProposalDraft {
  readonly id: string;
  readonly scope: Scope;
  readonly group: OfferGroup;
  /** Which reading of the scope made it: the first is 1. */
  readonly generation: number;
  readonly createdAt: number;
  readonly expiresAt: number;
}

export type Reserved =
  | { ok: true; proposal: Proposal }
  | {
      ok: false;
      /** `unknown`: no such offer in this scope. `expired`: it was good for a while and the while is over. `not-offered`: it was taken up, or voided. `busy`: another fix is under way. */
      reason: 'unknown' | 'expired' | 'not-offered' | 'busy';
      status?: ProposalStatus;
    };

export interface ProposalBookDeps {
  now: () => number;
  /** How long an offer stays good. */
  lifetimeMs: number;
}

/** The most offers that one scope keeps (the oldest are let go), and the most scopes. */
export const MAX_OFFERS_PER_SCOPE = 50;
export const MAX_SCOPES = 16;

interface Entry {
  /** The offer while it can still be taken up or is being: once it is over, nothing of it is kept but that it was (see `redacted`). */
  proposal: Proposal;
  status: ProposalStatus;
}

interface ScopeState {
  counter: number;
  generation: number;
  entries: Map<string, Entry>;
  /** The scope is over while one of its offers was being taken up: it is let go when that ends. */
  forgotten: boolean;
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) deepFreeze(inner);
  }
  return value;
}

export function viewOf(proposal: Proposal, status: ProposalStatus): ProposalView {
  return {
    id: proposal.id,
    kind: proposal.kind,
    title: proposal.title,
    preview: [...proposal.preview],
    evidence: [...proposal.evidence],
    status,
  };
}

/**
 * What is kept of an offer that is over (voided, expired, settled): that it was, and when, and nothing of what it was about. The name of the program, the ids and the start times of
 * its processes, the words that named them and the records that led to it are gone, so that what the doctor read is not in memory beyond the time that it was said to be (c-wire F5).
 */
function redacted(proposal: Proposal): Proposal {
  return deepFreeze({
    id: proposal.id,
    kind: proposal.kind,
    scope: proposal.scope,
    group: proposal.group,
    generation: proposal.generation,
    createdAt: proposal.createdAt,
    expiresAt: proposal.expiresAt,
    title: '',
    preview: [],
    target: { kind: 'programs', name: '', members: [] },
    evidence: [],
    expect: { symptom: null, settleMs: proposal.expect.settleMs },
  });
}

/**
 * What an offer is the effect of: the kind of fix and what it is done to, and nothing of what a reading says of it (the words, the numbers, the evidence, the processes that were running).
 * The same program is the same program whatever the case of its name, and the same startup entry is the one with the same name, kind of value, command and approval (its private identity):
 * an entry that changed is not the one that was looked at.
 */
function effectOf(offer: Pick<ProposalDraft, 'kind' | 'target'>): string {
  const target = offer.target;
  if (target.kind === 'programs')
    return [offer.kind, target.kind, target.name.toLowerCase()].join('|');
  return [
    offer.kind,
    target.kind,
    target.source,
    target.hexName,
    target.valueKind,
    target.fingerprint,
    target.prior,
  ].join('|');
}

/** `effectOf` as a key of a fixed size that says nothing of what it is about: what a "no" to a fix is remembered by. */
export function effectKey(offer: Pick<ProposalDraft, 'kind' | 'target'>): string {
  return createHash('sha256').update(effectOf(offer)).digest('hex');
}

export class ProposalBook {
  private readonly scopes = new Map<Scope, ScopeState>();
  private inFlight: { scope: Scope; id: string } | null = null;

  constructor(private readonly deps: ProposalBookDeps) {}

  /**
   * Makes offers of the drafts, in a new reading of the scope: what its group offered before, and nobody took up, is voided (the offers of the other group stand), except what the new
   * reading offers again: an offer that stands keeps its id when a draft has the same effect (see `effectOf`), and takes what the new reading says of it, so that a "no" that was said to
   * it (kept by the id that was asked) is still the answer, and an id still never means another effect. Room is made first (see `room`) and no more offers are made than fit, the first of
   * the drafts, so that every offer that is told of is in the book.
   */
  offer(scope: Scope, drafts: readonly ProposalDraft[], group: OfferGroup = 'pc'): Proposal[] {
    const state = this.stateOf(scope);
    state.generation += 1;
    const standing = new Map<string, Entry>();
    for (const entry of state.entries.values()) {
      if (this.live(entry) !== 'offered' || entry.proposal.group !== group) continue;
      const key = effectOf(entry.proposal);
      if (!standing.has(key)) standing.set(key, entry);
    }
    // The draft that comes first for an effect has the offer that stands for it; another draft of the same effect is a new offer.
    const kept = new Set<Entry>();
    const carried = drafts.map((draft) => {
      const entry = standing.get(effectOf(draft));
      if (entry === undefined || kept.has(entry)) return undefined;
      kept.add(entry);
      return entry;
    });
    for (const entry of state.entries.values()) {
      if (entry.status === 'offered' && entry.proposal.group === group && !kept.has(entry)) {
        this.end(entry, 'voided');
      }
    }
    const room = this.room(state, carried.filter((entry) => entry === undefined).length, kept);
    // The first of the drafts that fit: what is carried over needs no room, and what is new needs one place each.
    let made = 0;
    let fits = 0;
    while (fits < drafts.length && (carried[fits] !== undefined || made < room)) {
      if (carried[fits] === undefined) made += 1;
      fits += 1;
    }
    // An offer that the cut leaves out of the reading is not told of, and is not left to be taken up.
    carried.slice(fits).forEach((entry) => {
      if (entry !== undefined) this.end(entry, 'voided');
    });
    return drafts
      .slice(0, fits)
      .map((draft, index) => this.make(scope, state, group, draft, carried[index]));
  }

  /** Adds an offer to the reading that the scope has, and voids nothing: what follows from a fix that was done (forcing a program that did not close). */
  add(scope: Scope, draft: ProposalDraft, group: OfferGroup = 'pc'): Proposal | undefined {
    const state = this.scopes.get(scope);
    if (state === undefined || state.generation === 0 || this.room(state, 1) < 1) return undefined;
    return this.make(scope, state, group, draft);
  }

  /** The offer of a draft: a new one with the next id, or (for an offer that stands for the same effect) that one, with what the new reading says of it. */
  private make(
    scope: Scope,
    state: ScopeState,
    group: OfferGroup,
    draft: ProposalDraft,
    carried?: Entry,
  ): Proposal {
    const now = this.deps.now();
    let id = carried?.proposal.id;
    if (id === undefined) {
      state.counter += 1;
      id = `f${state.counter.toString()}`;
    }
    const proposal: Proposal = deepFreeze({
      ...structuredClone(draft),
      id,
      scope,
      group,
      generation: state.generation,
      createdAt: now,
      expiresAt: now + this.deps.lifetimeMs,
    });
    if (carried === undefined) state.entries.set(id, { proposal, status: 'offered' });
    else carried.proposal = proposal;
    return proposal;
  }

  /** The offer of this id in this scope, as it was made while it stands; once it is over only that it was is left of it (see `redacted`). Nothing for an id that this scope never made, whatever another scope has. */
  get(scope: Scope, id: string): Proposal | undefined {
    return this.scopes.get(scope)?.entries.get(id)?.proposal;
  }

  /** Where the offer stands, an offer that is no longer good being told as expired. */
  statusOf(scope: Scope, id: string): ProposalStatus | undefined {
    const entry = this.scopes.get(scope)?.entries.get(id);
    return entry === undefined ? undefined : this.live(entry);
  }

  /** The offers of the scope that stand, in the order that they were made. */
  offered(scope: Scope): ProposalView[] {
    const state = this.scopes.get(scope);
    if (state === undefined) return [];
    return [...state.entries.values()]
      .filter((entry) => this.live(entry) === 'offered')
      .map((entry) => viewOf(entry.proposal, 'offered'));
  }

  /**
   * Takes the offer up: it is `applying` from this moment, to this one request, and no other fix may begin until it is settled. Everything is decided in this one
   * call, before anything is awaited: the request that gets here second is refused.
   */
  reserve(scope: Scope, id: string): Reserved {
    const entry = this.scopes.get(scope)?.entries.get(id);
    if (entry === undefined) return { ok: false, reason: 'unknown' };
    const status = this.live(entry);
    if (status === 'expired') return { ok: false, reason: 'expired', status };
    if (status !== 'offered') return { ok: false, reason: 'not-offered', status };
    if (this.inFlight !== null) return { ok: false, reason: 'busy' };
    entry.status = 'applying';
    this.inFlight = { scope, id };
    return { ok: true, proposal: entry.proposal };
  }

  /** The fix that was taken up is over. Only a fix that is applying can be settled. */
  settle(scope: Scope, id: string, status: 'applied' | 'failed' | 'unknown'): void {
    const state = this.scopes.get(scope);
    const entry = state?.entries.get(id);
    if (state === undefined || entry === undefined || entry.status !== 'applying') return;
    this.end(entry, status);
    if (this.inFlight?.scope === scope && this.inFlight.id === id) this.inFlight = null;
    if (state.forgotten && !this.anyApplying(state)) this.scopes.delete(scope);
  }

  /** A fix is under way anywhere in the program. */
  get applying(): boolean {
    return this.inFlight !== null;
  }

  /** The scope is over (a task ended): what it offered is voided and let go. A fix of it that is still being done is let go when it ends. */
  forget(scope: Scope): void {
    const state = this.scopes.get(scope);
    if (state === undefined) return;
    for (const entry of state.entries.values()) {
      if (entry.status === 'offered') this.end(entry, 'voided');
    }
    if (this.anyApplying(state)) state.forgotten = true;
    else this.scopes.delete(scope);
  }

  /** The doctor was switched off: nothing that was offered may be taken up, and nothing of it is kept. */
  voidAll(): void {
    for (const state of this.scopes.values()) {
      for (const entry of state.entries.values()) {
        if (entry.status === 'offered') this.end(entry, 'voided');
      }
    }
  }

  /** Lets go of every offer whose time is over, whether or not anybody asked about it since. */
  sweep(): void {
    for (const state of this.scopes.values()) {
      for (const entry of state.entries.values()) this.live(entry);
    }
  }

  /** When the first of the offers that stand ends, or nothing when none stands. */
  nextExpiry(): number | undefined {
    let first: number | undefined;
    for (const state of this.scopes.values()) {
      for (const entry of state.entries.values()) {
        if (
          entry.status === 'offered' &&
          (first === undefined || entry.proposal.expiresAt < first)
        ) {
          first = entry.proposal.expiresAt;
        }
      }
    }
    return first;
  }

  /** An offer that nothing took up, or that was taken up, is over: its end is told, and what it was about is let go. */
  private end(entry: Entry, status: ProposalStatus): void {
    entry.status = status;
    entry.proposal = redacted(entry.proposal);
  }

  private live(entry: Entry): ProposalStatus {
    if (entry.status === 'offered' && this.deps.now() >= entry.proposal.expiresAt) {
      this.end(entry, 'expired');
    }
    return entry.status;
  }

  private anyApplying(state: ScopeState): boolean {
    return [...state.entries.values()].some((entry) => entry.status === 'applying');
  }

  private stateOf(scope: Scope): ScopeState {
    const known = this.scopes.get(scope);
    if (known !== undefined) {
      known.forgotten = false;
      return known;
    }
    const created: ScopeState = { counter: 0, generation: 0, entries: new Map(), forgotten: false };
    this.scopes.set(scope, created);
    for (const [other, state] of this.scopes) {
      if (this.scopes.size <= MAX_SCOPES) break;
      if (other !== scope && !this.anyApplying(state)) this.scopes.delete(other);
    }
    return created;
  }

  /**
   * Makes room for the offers that are about to be made, and says how many of them fit (at most `MAX_OFFERS_PER_SCOPE` are kept in a scope): what is over (voided, expired, settled) is
   * let go first, the oldest first, and then the oldest of what still stands, so that a scope that checks one group again and again does not push out the standing offers of the other
   * while it keeps the voided ones. What is being applied is never let go, and neither are the offers in `keep` (the ones that the new reading offers again).
   */
  private room(state: ScopeState, wanted: number, keep: ReadonlySet<Entry> = new Set()): number {
    const fits = Math.min(wanted, MAX_OFFERS_PER_SCOPE);
    for (const standing of [false, true]) {
      for (const [id, entry] of state.entries) {
        if (state.entries.size + fits <= MAX_OFFERS_PER_SCOPE) break;
        const status = this.live(entry);
        if (keep.has(entry) || status === 'applying' || (status === 'offered') !== standing) {
          continue;
        }
        state.entries.delete(id);
      }
    }
    return Math.max(0, Math.min(fits, MAX_OFFERS_PER_SCOPE - state.entries.size));
  }
}
