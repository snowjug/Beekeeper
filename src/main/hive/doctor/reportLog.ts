/**
 * What the doctor keeps of a request for a report that the user may save (DO-15): the newest of each check that was made for it and the fixes that were carried out, in memory only. It
 * is forgotten as what the doctor finds is forgotten: when the request ends, when the doctor is switched off, and after the same time.
 */
import type { CheckRecord, FixRecord, ReportContent } from './report';
import type { Scope } from './proposals';

export const MAX_REPORT_SCOPES = 16;
export const MAX_REPORT_FIXES = 20;

interface ScopeLog {
  checks: Map<string, CheckRecord>;
  fixes: FixRecord[];
}

export class ReportLog {
  private readonly scopes = new Map<Scope, ScopeLog>();

  constructor(private readonly deps: { now: () => number; lifetimeMs: number }) {}

  check(scope: Scope, record: CheckRecord): void {
    this.of(scope).checks.set(`${record.subject}|${record.topic}`, record);
  }

  fix(scope: Scope, record: FixRecord): void {
    const log = this.of(scope);
    log.fixes.push(record);
    if (log.fixes.length > MAX_REPORT_FIXES) log.fixes.shift();
  }

  /** What is kept of the request, without what has been kept too long. */
  read(scope: Scope): ReportContent {
    this.sweep();
    const log = this.scopes.get(scope);
    return log === undefined
      ? { checks: [], fixes: [] }
      : { checks: [...log.checks.values()], fixes: [...log.fixes] };
  }

  forget(scope: Scope): void {
    this.scopes.delete(scope);
  }

  clear(): void {
    this.scopes.clear();
  }

  /** Lets go of everything whose time is over, whether or not anybody asked. */
  sweep(): void {
    const now = this.deps.now();
    const over = (at: number): boolean => now >= at + this.deps.lifetimeMs;
    for (const [scope, log] of this.scopes) {
      for (const [key, record] of log.checks) if (over(record.at)) log.checks.delete(key);
      log.fixes = log.fixes.filter((fix) => !over(fix.at));
      if (log.checks.size === 0 && log.fixes.length === 0) this.scopes.delete(scope);
    }
  }

  /** When the first of what is kept is over, or nothing when nothing is kept. */
  nextExpiry(): number | undefined {
    let first: number | undefined;
    for (const log of this.scopes.values()) {
      for (const at of [
        ...[...log.checks.values()].map((r) => r.at),
        ...log.fixes.map((f) => f.at),
      ]) {
        const ends = at + this.deps.lifetimeMs;
        if (first === undefined || ends < first) first = ends;
      }
    }
    return first;
  }

  private of(scope: Scope): ScopeLog {
    const known = this.scopes.get(scope);
    if (known !== undefined) return known;
    const made: ScopeLog = { checks: new Map(), fixes: [] };
    this.scopes.set(scope, made);
    for (const other of this.scopes.keys()) {
      if (this.scopes.size <= MAX_REPORT_SCOPES) break;
      if (other !== scope) this.scopes.delete(other);
    }
    return made;
  }
}
