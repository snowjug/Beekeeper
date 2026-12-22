/**
 * What the doctor remembers of a task (DO-16, ME-06), and what it says of what it remembers. The kinds of problem that a task's checks found, and the fixes that were measured to
 * help, are held until the task ends, and written only then, so that a task that became private on the way leaves nothing; what was forgotten or switched off meanwhile is not
 * written back (the store's ticket). Nothing is recalled in private.
 */
import type { Diagnosis, Finding, RuleId } from '@shared/hive/doctor/findings';
import {
  daysAgo,
  recall,
  withHelped,
  withSeen,
  type DoctorHistory,
  type HelpedFix,
} from '@shared/hive/doctor/history';
import type { MetricKey } from '@shared/hive/doctor/readings';
import type { SealedStore } from '../extras/sealed/store';
import type { Scope } from './proposals';

export type HistoryStore = Pick<SealedStore<DoctorHistory>, 'view' | 'record' | 'epoch'>;

/** How many tasks are held at once: more is not a use of the program. */
const MAX_TASKS = 32;

/** The kind of problem that a measured figure is about: a fix that moved the figure helped with that one, and with no other that was told beside it. */
const RULE_OF_METRIC: Readonly<Record<MetricKey, RuleId>> = {
  'memory-used-percent': 'memory-full',
  'cpu-percent': 'cpu-busy',
};

/** A fix that was measured to help: the closing of a program, asked or forced. */
export interface Helped {
  metric: MetricKey;
  kind: 'close-app' | 'force-close-app';
  program: string;
}

interface Held {
  rules: Set<RuleId>;
  helped: Helped[];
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

/** Said "after", never "because": what was measured is what followed. */
const after = (helped: HelpedFix, now: number): string =>
  ` Before, it got better after ${helped.program} was ${helped.kind === 'force-close-app' ? 'forced to close' : 'closed'} (${daysAgo(helped.day, now)}).`;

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
        const { otherDays, helped } = recall(history, finding.rule, now);
        const said =
          (otherDays === 0 ? '' : earlier(otherDays)) + (helped ? after(helped, now) : '');
        return said === '' ? finding : { ...finding, summary: finding.summary + said };
      }),
    };
  }

  /** What a check of a task found, held until the task ends. */
  note(scope: Scope, diagnosis: Diagnosis, isPrivate: () => boolean): void {
    const rules = diagnosis.findings.filter(worth).map((finding) => finding.rule);
    const held = this.hold(scope, rules.length > 0, isPrivate);
    if (held !== undefined) for (const rule of rules) held.rules.add(rule);
  }

  /** A fix of a task that was measured to help, held until the task ends. */
  noteHelped(scope: Scope, fix: Helped, isPrivate: () => boolean): void {
    this.hold(scope, true, isPrivate)?.helped.push(fix);
  }

  /** The task is over: what its checks found is written, unless it was private or what it was noted under has changed. */
  async settle(scope: Scope): Promise<void> {
    const held = this.tasks.get(scope);
    if (held === undefined) return;
    this.tasks.delete(scope);
    if (held.isPrivate()) return;
    await this.deps.store.record<void>(
      (current) => {
        const now = this.deps.now();
        let next = withSeen(current, [...held.rules], now) ?? current;
        for (const { metric, kind, program } of held.helped) {
          next = withHelped(next, { rules: [RULE_OF_METRIC[metric]], kind, program }, now) ?? next;
        }
        return next === current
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

  /** What is held of a task, begun when there is something to note and it may be kept. */
  private hold(scope: Scope, something: boolean, isPrivate: () => boolean): Held | undefined {
    const held = this.tasks.get(scope);
    if (held !== undefined) {
      held.isPrivate = isPrivate;
      return held;
    }
    if (!something || isPrivate() || this.history() === null) return undefined;
    const begun: Held = {
      rules: new Set(),
      helped: [],
      ticket: this.deps.store.epoch,
      isPrivate,
    };
    this.tasks.set(scope, begun);
    for (const other of this.tasks.keys()) {
      if (this.tasks.size <= MAX_TASKS) break;
      this.tasks.delete(other);
    }
    return begun;
  }

  private history(): DoctorHistory | null {
    const view = this.deps.store.view();
    const readable = view.state === 'ready' || view.state === 'absent';
    return view.enabled && !view.private && readable ? view.value : null;
  }
}
