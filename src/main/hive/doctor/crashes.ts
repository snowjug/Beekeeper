/**
 * The rules for the programs that crashed or stopped responding (DO-05): pure functions over what the doctor read of the Application log (the name of the file of a program, how often,
 * on how many days, when last, and for a crash the code of the exception). A program is told when it did so several times; a few times are only evidence. A record is what Windows
 * recorded in the past, any program can write to that log, and nothing is offered: the doctor changes no program.
 */
import { lookupValue } from '@shared/hive/doctor/errors';
import type { EvidenceBook } from '@shared/hive/doctor/evidence';
import type { Finding, Severity } from '@shared/hive/doctor/findings';
import type { CrashKind } from '@shared/hive/doctor/crashes';
import type { CrashesReading } from '@shared/hive/doctor/readings';
import { formatAgo } from '@shared/hive/doctor/text';
import { THRESHOLDS } from '@shared/hive/doctor/thresholds';
import type { RuleOutput } from './analyze';

export interface CrashesInput {
  /** What was read of the Application log, or null when it could not be read at all. */
  crashes: CrashesReading | null;
  book: EvidenceBook;
}

/** How many programs a finding tells one by one, and how many are recorded as evidence: the others are counted. */
const SHOWN = 3;
const RECORDED = 10;

/** The records of one program and one kind, put together. */
interface Tally {
  kind: CrashKind;
  name: string;
  count: number;
  days: Set<number>;
  lastAt: number;
  codes: Map<string, number>;
}

const WORDS: Readonly<Record<CrashKind, { one: string; many: string; did: string }>> = {
  crash: { one: 'crash', many: 'crashes', did: 'crashing' },
  hang: { one: 'time it stopped responding', many: 'times it stopped responding', did: 'freezing' },
};

const times = (count: number, kind: CrashKind): string =>
  `${count.toString()} ${count === 1 ? WORDS[kind].one : WORDS[kind].many}`;

const days = (count: number): string => `${count.toString()} ${count === 1 ? 'day' : 'days'}`;

function namesOf(names: readonly string[]): string {
  const shown = names.slice(0, SHOWN);
  const more = names.length - shown.length;
  if (more > 0) return `${shown.join(', ')} and ${more.toString()} more`;
  return shown.length < 2
    ? (shown[0] ?? '')
    : `${shown.slice(0, -1).join(', ')} and ${shown.at(-1) ?? ''}`;
}

/** The code that a program crashed with most often, or nothing. */
const mostOften = (codes: ReadonlyMap<string, number>): string | undefined =>
  [...codes].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0];

/** The same in a record of the evidence, which keeps it however few the crashes were (c-adv 062706 F9). */
const topCode = (codes: ReadonlyMap<string, number>): string => {
  const code = mostOften(codes);
  return code === undefined ? '' : `, code ${code}`;
};

/** What is said of the programs that a finding does not tell one by one: how many of them the evidence has (it has the ten that failed most), and how many it does not. */
function restOf(rest: readonly Tally[], recorded: ReadonlyMap<Tally, string>): string {
  const cited = rest.filter((tally) => recorded.has(tally)).length;
  const left = rest.length - cited;
  if (left === 0) return `${cited.toString()} more are in the evidence.`;
  if (cited === 0) return `${left.toString()} more are not listed.`;
  return `${cited.toString()} more are in the evidence, and ${left.toString()} others are not listed.`;
}

/** The code that a program crashed with most often, in the words of the table of errors when it is there. */
function codeWords(codes: ReadonlyMap<string, number>): string {
  const code = mostOften(codes);
  if (code === undefined) return '';
  const found = lookupValue(Number.parseInt(code.slice(2), 16), false);
  // An exception is a status of the kernel: a code that the table has as something else is not explained as that.
  if (found.kind !== 'found' || found.entry.space !== 'ntstatus') {
    return ` Most often with the code ${code}.`;
  }
  return ` Most often with the code ${code} (${found.entry.name}): ${found.entry.words}`;
}

/** The programs of the groups, by kind, the ones that did it most first. A name in another case is the same program; a group with no name is counted and told apart. */
function tallies(crashes: CrashesReading): { named: Tally[]; unnamed: number } {
  const byKey = new Map<string, Tally>();
  let unnamed = 0;
  for (const group of crashes.groups) {
    if (group.program === null) {
      unnamed += group.count;
      continue;
    }
    const key = `${group.kind}|${group.program.toLowerCase()}`;
    const tally = byKey.get(key) ?? {
      kind: group.kind,
      name: group.program,
      count: 0,
      days: new Set<number>(),
      lastAt: 0,
      codes: new Map<string, number>(),
    };
    tally.count += group.count;
    for (const day of group.days) tally.days.add(day);
    tally.lastAt = Math.max(tally.lastAt, group.lastAt);
    if (group.code !== null) {
      tally.codes.set(group.code, (tally.codes.get(group.code) ?? 0) + group.count);
    }
    byKey.set(key, tally);
  }
  const named = [...byKey.values()].sort(
    (a, b) => b.count - a.count || b.days.size - a.days.size || a.name.localeCompare(b.name),
  );
  return { named, unnamed };
}

/**
 * What was read, with the gap of a log that was read only in part: a query that reached its limit, or one that did not answer though no gap was said (c-adv 062706 F7). A check
 * that found nothing must not then say that there was nothing.
 */
export function withCutCrashes(crashes: CrashesReading): CrashesReading {
  if (!crashes.cut && !crashes.unread) return crashes;
  if (crashes.gaps.some((gap) => gap.part === 'application-log')) return crashes;
  const code = crashes.unread ? 'failed' : 'partial';
  return { ...crashes, gaps: [...crashes.gaps, { part: 'application-log', code }] };
}

export function analyzeCrashes(input: CrashesInput): RuleOutput[] {
  const { crashes, book } = input;
  if (crashes === null) return [];
  const at = crashes.at;
  const { named, unnamed } = tallies(crashes);
  const partial = crashes.cut || crashes.unread || crashes.others > 0;
  const least = partial ? 'at least ' : '';
  const window = `in the last ${days(crashes.windowDays)}`;
  const total = (kind: CrashKind): number =>
    crashes.groups
      .filter((group) => group.kind === kind)
      .reduce((sum, group) => sum + group.count, 0);
  const all = total('crash') + total('hang') + crashes.others;
  // Nothing was read at all: there is no record that says there was nothing.
  if (crashes.unread && all === 0 && crashes.groups.length === 0) return [];

  const logId = book.cite({
    id: 'ap.log',
    kind: 'crash',
    label: 'What Windows recorded of programs that crashed or froze',
    value:
      all === 0
        ? `${partial ? 'none found in what was read' : 'none'} ${window}`
        : `${least}${times(total('crash'), 'crash')} and ${times(total('hang'), 'hang')}${
            unnamed + crashes.others > 0 ? ', some by programs that are not told apart' : ''
          }, ${window}`,
    at,
  });
  const recorded = new Map<Tally, string>();
  named.slice(0, RECORDED).forEach((tally, index) => {
    recorded.set(
      tally,
      book.cite({
        id: `ap.${tally.kind}.${(index + 1).toString()}`,
        kind: 'crash',
        label: `${tally.name} ${WORDS[tally.kind].did}`,
        value: `${least}${times(tally.count, tally.kind)} on ${days(tally.days.size)}, the last ${formatAgo((at - tally.lastAt) / 1000)}${topCode(tally.codes)}`,
        at,
      }),
    );
  });

  const outputs: RuleOutput[] = [];
  const add = (finding: Omit<Finding, 'fixes'>): void => {
    outputs.push({ finding, drafts: [] });
  };
  for (const kind of ['crash', 'hang'] as const) {
    const again = named.filter(
      (tally) => tally.kind === kind && tally.count >= THRESHOLDS.crashes.times,
    );
    if (again.length === 0) continue;
    const severity: Severity = again.some(
      (tally) => tally.days.size >= THRESHOLDS.crashes.problemDays,
    )
      ? 'problem'
      : 'warning';
    const names = again.map((tally) => tally.name);
    const lines = again.slice(0, SHOWN).map((tally) => {
      const told = `${tally.name}: ${least}${times(tally.count, kind)} on ${days(tally.days.size)}, the last ${formatAgo((at - tally.lastAt) / 1000)}.`;
      return `${told}${codeWords(tally.codes)}`;
    });
    if (again.length > SHOWN) lines.push(restOf(again.slice(SHOWN), recorded));
    const one = again.length === 1;
    const verb = kind === 'crash' ? 'crashing' : 'freezing';
    add({
      id: kind === 'crash' ? 'ap-crashes' : 'ap-hangs',
      rule: kind === 'crash' ? 'ap-crashes' : 'ap-hangs',
      severity,
      title: one
        ? `${names[0] ?? 'A program'} keeps ${verb}`
        : `${again.length.toString()} programs keep ${verb}`,
      summary: [
        ...lines,
        `Update ${one ? 'it' : 'them'} and the driver of your graphics card, and restart the PC; if it goes on, repair or reinstall ${one ? 'it' : 'them'}.`,
        'This is what Windows recorded in the past, and any program can write to that log.',
      ].join(' '),
      spoken: `${namesOf(names)} ${one ? 'keeps' : 'keep'} ${verb}. Update ${one ? 'it' : 'them'}, and restart the PC.`,
      evidence: [logId, ...again.flatMap((tally) => recorded.get(tally) ?? [])],
    });
  }

  const programs = new Set(named.map((tally) => tally.name.toLowerCase())).size;
  if (programs >= SHOWN && all >= THRESHOLDS.crashes.many) {
    add({
      id: 'ap-many',
      rule: 'ap-many',
      severity: 'warning',
      title: 'Many programs have crashed or frozen',
      summary: `${least.charAt(0).toUpperCase()}${least.slice(1)}${all.toString()} crashes and freezes of ${programs.toString()} or more programs ${window}. When many different programs fail, look at what they share: the memory (Windows Memory Diagnostic), a full or failing drive, the drivers and the security software.`,
      spoken: `Many different programs have crashed or frozen ${window}. That can be the memory, the drive or a driver.`,
      evidence: [logId],
    });
  }
  return outputs;
}
