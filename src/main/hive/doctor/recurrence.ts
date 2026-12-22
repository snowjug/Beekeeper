/**
 * What the doctor remembers of a task (DO-16), and what it says of what it remembers. The kinds of problem that a task's checks found are held until the task ends, and written
 * only then, so that a task that became private on the way leaves nothing; what was forgotten or switched off meanwhile is not written back (the store's ticket). Nothing is
 * recalled in private.
 */
import type { Diagnosis, Finding, RuleId } from '@shared/hive/doctor/findings';
import { recall, withSeen, type DoctorHistory } from '@shared/hive/doctor/history';
import type { SealedStore } from '../extras/sealed/store';
import type { Scope } from './proposals';

export type HistoryStore = Pick<SealedStore<DoctorHistory>, 'view' | 'record' | 'epoch'>;

/** How many tasks are held at once: more is not a use of the program. */
const MAX_TASKS = 32;

interface Held {
  rules: Set<RuleId>;
  /** The store's epoch when the first check of the task noted something. */
  ticket: number;
  isPrivate: () => boolean;
}

/** The findings that are worth remembering: not the notes. */
const worth = (finding: Finding): boolean => finding.severity !== 'info';

const earlier = (days: number): string =>
  days === 1
    ? ' An earlier check on another day of the last month found this too.'
    : ` Earlier checks on ${days.toString()} other days of the last month found this too.`;

export class Recurrence {
  private readonly tasks = new Map<Scope, Held>();

  constructor(private readonly deps: { store: HistoryStore; now: () => number }) {}

  /** The diagnosis with what earlier checks found said in its findings, or as it is when nothing may be said (off, private, unreadable). */
  recall(diagnosis: Diagnosis, secret: boolean): Diagnosis {
    const history = secret ? null : this.history();
    if (history === null) return diagnosis;
    const now = this.deps.now();
    return {
      ...diagnosis,
      findings: diagnosis.findings.map((finding) => {
        if (!worth(finding)) return finding;
        const { otherDays } = recall(history, finding.rule, now);
        return otherDays === 0
          ? finding
          : { ...finding, summary: finding.summary + earlier(otherDays) };
      }),
    };
  }

  /** What a check of a task found, held until the task ends. */
  note(scope: Scope, diagnosis: Diagnosis, isPrivate: () => boolean): void {
    const rules = diagnosis.findings.filter(worth).map((finding) => finding.rule);
    const held = this.tasks.get(scope);
    if (held !== undefined) {
      for (const rule of rules) held.rules.add(rule);
      held.isPrivate = isPrivate;
      return;
    }
    if (rules.length === 0 || isPrivate() || this.history() === null) return;
    this.tasks.set(scope, { rules: new Set(rules), ticket: this.deps.store.epoch, isPrivate });
    for (const other of this.tasks.keys()) {
      if (this.tasks.size <= MAX_TASKS) break;
      this.tasks.delete(other);
    }
  }

  /** The task is over: what its checks found is written, unless it was private or what it was noted under has changed. */
  async settle(scope: Scope): Promise<void> {
    const held = this.tasks.get(scope);
    if (held === undefined) return;
    this.tasks.delete(scope);
    if (held.isPrivate()) return;
    await this.deps.store.record<void>(
      (current) => {
        const next = withSeen(current, [...held.rules], this.deps.now());
        return next === null
          ? { kind: 'same', result: undefined }
          : { kind: 'write', next, result: undefined };
      },
      held.ticket,
      () => !held.isPrivate(),
    );
  }

  /** What is held is let go unwritten (the doctor switched off). */
  drop(): void {
    this.tasks.clear();
  }

  private history(): DoctorHistory | null {
    const view = this.deps.store.view();
    const readable = view.state === 'ready' || view.state === 'absent';
    return view.enabled && !view.private && readable ? view.value : null;
  }
}
