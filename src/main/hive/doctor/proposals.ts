/**
 * The offers of fixes, and what becomes of each. An offer is a transaction, not a suggestion: it is made by code from what was measured, it never changes
 * (what it is, what it is done to and what is expected of it are frozen when it is made), it belongs to one scope (a task of the Queen, or the page of the health
 * dashboard) and is no one else's, it is good for a while, and it can be taken up once. Taking it up reserves it, before anything is awaited, so that two requests
 * for the same offer cannot both go on; one fix at a time runs in the whole program. A new reading of a scope voids the offers that it made before: an id never
 * comes to mean something else.
 *
 *   offered -> applying -> applied | failed | unknown          (voided and expired are ends that nothing took up)
 *
 * `unknown` is a fix that was cut off, or whose end could not be read: it may be done in part, and it is never tried again by itself.
 */
import type { ProposalDraft, ProposalStatus, ProposalView } from '@shared/hive/doctor/fixes';
import { rootTaskId } from '../../guardian/tree';

/** Whose offers they are: `task:<id>` for a task of the Queen, `dashboard` for the page of the health dashboard. */
export type Scope = string;
export const DASHBOARD_SCOPE: Scope = 'dashboard';
/** The offers belong to the request and not to the task that made them: what a bee found and offered is the Queen's to take up, in the same request. */
export const taskScope = (taskId: string): Scope => `task:${rootTaskId(taskId)}`;

export interface Proposal extends ProposalDraft {
  readonly id: string;
  readonly scope: Scope;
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

export class ProposalBook {
  private readonly scopes = new Map<Scope, ScopeState>();
  private inFlight: { scope: Scope; id: string } | null = null;

  constructor(private readonly deps: ProposalBookDeps) {}

  /** Makes offers of the drafts, in a new reading of the scope: what it offered before, and nobody took up, is voided. */
  offer(scope: Scope, drafts: readonly ProposalDraft[]): Proposal[] {
    const state = this.stateOf(scope);
    state.generation += 1;
    for (const entry of state.entries.values()) {
      if (entry.status === 'offered') this.end(entry, 'voided');
    }
    return this.make(scope, state, drafts);
  }

  /** Adds an offer to the reading that the scope has, and voids nothing: what follows from a fix that was done (forcing a program that did not close). */
  add(scope: Scope, draft: ProposalDraft): Proposal | undefined {
    const state = this.scopes.get(scope);
    if (state === undefined || state.generation === 0) return undefined;
    return this.make(scope, state, [draft])[0];
  }

  private make(scope: Scope, state: ScopeState, drafts: readonly ProposalDraft[]): Proposal[] {
    const now = this.deps.now();
    const made = drafts.map((draft) => {
      state.counter += 1;
      const proposal: Proposal = deepFreeze({
        ...structuredClone(draft),
        id: `f${state.counter.toString()}`,
        scope,
        generation: state.generation,
        createdAt: now,
        expiresAt: now + this.deps.lifetimeMs,
      });
      state.entries.set(proposal.id, { proposal, status: 'offered' });
      return proposal;
    });
    this.trim(state);
    return made;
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

  private trim(state: ScopeState): void {
    for (const [id, entry] of state.entries) {
      if (state.entries.size <= MAX_OFFERS_PER_SCOPE) break;
      if (entry.status !== 'applying') state.entries.delete(id);
    }
  }
}
