/**
 * The rules of the doctor: pure functions over what was read, each giving a finding with the evidence that led to it and, where a fix would help, a draft of the
 * offer. A rule cites only what the evidence book handed out, says what it found in plain words with the numbers, and never offers a fix for a program that it must
 * not touch. Nothing here reads the PC, asks a model or changes anything.
 */
import type { EvidenceBook } from '@shared/hive/doctor/evidence';
import type { ProgramTarget, ProposalDraft } from '@shared/hive/doctor/fixes';
import type { Finding, Severity } from '@shared/hive/doctor/findings';
import {
  MAX_MEMBERS,
  type HealthReading,
  type ProgramReading,
  type ProgramUse,
} from '@shared/hive/doctor/readings';
import {
  formatBytes,
  formatDuration,
  formatPercent,
  programName,
  slug,
  spokenBytes,
} from '@shared/hive/doctor/text';
import { THRESHOLDS } from '@shared/hive/doctor/thresholds';
import type { ProgramPolicy } from './ports';

export interface AnalysisInput {
  health: HealthReading | null;
  programs: ProgramReading | null;
  policy: ProgramPolicy;
  book: EvidenceBook;
}

export interface RuleOutput {
  finding: Omit<Finding, 'fixes'>;
  drafts: ProposalDraft[];
}

const finite = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value);

function severityFor(value: number, limits: { warn: number; problem: number }): Severity | null {
  if (value >= limits.problem) return 'problem';
  if (value >= limits.warn) return 'warning';
  return null;
}

/** The programs that have a name that can be told, the biggest first by what `by` says, those that could not be read last. */
function ranked(
  programs: ProgramReading | null,
  by: (use: ProgramUse) => number | null,
): ProgramUse[] {
  if (programs === null) return [];
  const named = programs.programs.filter((use) => programName(use.name) === use.name);
  return [...named].sort((a, b) => {
    const x = by(a);
    const y = by(b);
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    return y - x || a.name.localeCompare(b.name);
  });
}

const processes = (count: number): string =>
  `${count.toString()} ${count === 1 ? 'process' : 'processes'}`;

/** Records under the id `base`, or with a number after it when another record holds that: two names can be made the same id (a space and a dash). */
export function citeUnder(
  book: EvidenceBook,
  base: string,
  record: Omit<Parameters<EvidenceBook['cite']>[0], 'id'>,
): string {
  for (let attempt = 1; ; attempt += 1) {
    const id = attempt === 1 ? base : `${base}-${attempt.toString()}`;
    const known = book.get(id);
    if (known === undefined || (known.label === record.label && known.value === record.value)) {
      return book.cite({ id, ...record });
    }
  }
}

/** Records a program, under an id that is its own. */
export function citeProgram(book: EvidenceBook, use: ProgramUse, at: number): string {
  const memory = finite(use.workingSetBytes)
    ? formatBytes(use.workingSetBytes)
    : 'memory not known';
  const processor = finite(use.cpuPercent)
    ? `, ${formatPercent(use.cpuPercent)} of the processors`
    : '';
  return citeUnder(book, `prog.${slug(use.name)}`, {
    kind: 'program',
    label: use.name,
    value: `${memory} in ${processes(use.count)}${processor}`,
    at,
  });
}

/** Said of a program with more processes than one fix takes up (c-cor 155537 F3). */
const tooMany = (use: ProgramUse): string[] =>
  use.membersCut
    ? [`It has more processes than one fix takes up (${MAX_MEMBERS.toString()}), so some may stay.`]
    : [];

const targetOf = (
  use: ProgramUse,
  members: Array<{ pid: number; startedAt: number }>,
): ProgramTarget => ({
  kind: 'programs',
  name: use.name,
  members,
  ...(use.membersCut ? { more: true } : {}),
});

/** The processes of a program that a fix may be asked to close, or null when the program is not one to offer for closing. */
function closable(
  use: ProgramUse,
  policy: ProgramPolicy,
): Array<{ pid: number; startedAt: number }> | null {
  if (policy.protectedName(use.name)) return null;
  if (use.members.some((member) => policy.isSelf(member.pid))) return null;
  // A process whose start time Windows would not say cannot be told from another that has its id later: it is left alone.
  const known = use.members.flatMap((member) =>
    member.startedAt === null
      ? []
      : [{ pid: member.pid, startedAt: member.startedAt, hasWindow: member.hasWindow }],
  );
  if (known.length === 0 || !known.some((member) => member.hasWindow)) return null;
  return known.slice(0, MAX_MEMBERS).map(({ pid, startedAt }) => ({ pid, startedAt }));
}

function memoryRule(input: AnalysisInput, memoryId: string): RuleOutput | null {
  const memory = input.health?.memory;
  if (
    !memory ||
    !finite(memory.usedPercent) ||
    !finite(memory.totalBytes) ||
    memory.totalBytes <= 0
  ) {
    return null;
  }
  const severity = severityFor(memory.usedPercent, THRESHOLDS.memory);
  if (severity === null) return null;
  const at = input.health?.at ?? 0;
  const evidence = [memoryId];
  if (finite(memory.commitPercent) && memory.commitPercent >= THRESHOLDS.memory.warn) {
    evidence.push(
      input.book.cite({
        id: 'mem.commit',
        kind: 'metric',
        label: 'Memory promised to programs',
        value: `${formatPercent(memory.commitPercent)} of what Windows can promise`,
        at,
      }),
    );
  }

  const byMemory = ranked(input.programs, (use) =>
    finite(use.workingSetBytes) ? use.workingSetBytes : null,
  );
  const top = byMemory.filter((use) => finite(use.workingSetBytes)).slice(0, 2);
  const topIds = top.map((use) => citeProgram(input.book, use, input.programs?.at ?? at));
  evidence.push(...topIds);

  const lead = top[0];
  const used = formatBytes(memory.totalBytes - memory.availableBytes);
  const sentences = [
    `${formatPercent(memory.usedPercent)} of the memory is in use (${used} of ${formatBytes(memory.totalBytes)}).`,
  ];
  if (lead !== undefined && finite(lead.workingSetBytes)) {
    const more = lead.count > 1 ? ` in ${processes(lead.count)}` : '';
    sentences.push(`${lead.name} uses the most: ${formatBytes(lead.workingSetBytes)}${more}.`);
    if (input.policy.protectedName(lead.name)) {
      sentences.push('It is a program that I leave alone.');
    }
  }
  const second = top[1];
  if (second !== undefined && finite(second.workingSetBytes)) {
    sentences.push(`${second.name} uses ${formatBytes(second.workingSetBytes)}.`);
  }

  // The fix is offered for the biggest program that may be closed, when it holds enough of the memory to matter.
  const drafts: ProposalDraft[] = [];
  const pick = byMemory.flatMap((use) => {
    const members = closable(use, input.policy);
    return members === null || !finite(use.workingSetBytes)
      ? []
      : [{ use, members, bytes: use.workingSetBytes }];
  })[0];
  if (pick !== undefined && pick.bytes >= THRESHOLDS.offerMemoryShare * memory.totalBytes) {
    drafts.push({
      kind: 'close-app',
      title: `Close ${pick.use.name}`,
      preview: [
        `Asks ${pick.use.name} to close, the way the X button of its window does.`,
        `Memory in use would come down by about ${formatBytes(pick.bytes)}.`,
        'Anything in it that is not saved may be lost.',
        ...tooMany(pick.use),
      ],
      target: targetOf(pick.use, pick.members),
      evidence: [memoryId, citeProgram(input.book, pick.use, input.programs?.at ?? at)],
      expect: {
        settleMs: THRESHOLDS.settleMs,
        symptom: {
          metric: 'memory-used-percent',
          before: memory.usedPercent,
          // What a program holds can be counted twice (what it shares with another is in both), and what is freed cannot be more than what is in use.
          expected: Math.min((pick.bytes / memory.totalBytes) * 100, memory.usedPercent),
          noise: THRESHOLDS.noise['memory-used-percent'],
        },
      },
    });
  }

  const title = severity === 'problem' ? 'Memory is almost full' : 'Memory is getting full';
  const spokenLead =
    lead !== undefined && finite(lead.workingSetBytes)
      ? ` ${lead.name} uses the most, about ${spokenBytes(lead.workingSetBytes)}.`
      : '';
  return {
    finding: {
      id: 'memory-full',
      rule: 'memory-full',
      severity,
      title,
      summary: sentences.join(' '),
      spoken: `${title}: ${formatPercent(memory.usedPercent).replace('%', ' percent')} is in use.${spokenLead}`,
      evidence: [...new Set(evidence)],
    },
    drafts,
  };
}

function cpuRule(input: AnalysisInput, cpuId: string): RuleOutput | null {
  const cpu = input.health?.cpu;
  if (!cpu || !finite(cpu.percent)) return null;
  const severity = severityFor(cpu.percent, THRESHOLDS.cpu);
  if (severity === null) return null;
  const at = input.health?.at ?? 0;
  const evidence = [cpuId];

  const byCpu = ranked(input.programs, (use) => (finite(use.cpuPercent) ? use.cpuPercent : null));
  const lead = byCpu[0];
  const standsOut = lead !== undefined && finite(lead.cpuPercent) && lead.cpuPercent >= 5;
  const sentences = [
    `${formatPercent(cpu.percent)} of the processor is busy right now (${cpu.cores.toString()} processors).`,
  ];
  if (standsOut) {
    evidence.push(citeProgram(input.book, lead, input.programs?.at ?? at));
    sentences.push(`${lead.name} uses the most: ${formatPercent(lead.cpuPercent ?? 0)} of it.`);
    if (input.policy.protectedName(lead.name))
      sentences.push('It is a program that I leave alone.');
  } else if (lead !== undefined && finite(lead.cpuPercent)) {
    sentences.push('No single program stands out.');
  } else {
    // Nothing of the programs was read: that none stands out is not known.
    sentences.push('Which programs use it could not be read.');
  }

  const drafts: ProposalDraft[] = [];
  const pick = byCpu.flatMap((use) => {
    const members = closable(use, input.policy);
    return members === null || !finite(use.cpuPercent)
      ? []
      : [{ use, members, share: use.cpuPercent }];
  })[0];
  if (pick !== undefined && pick.share >= THRESHOLDS.offerCpuPoints) {
    drafts.push({
      kind: 'close-app',
      title: `Close ${pick.use.name}`,
      preview: [
        `Asks ${pick.use.name} to close, the way the X button of its window does.`,
        `It uses ${formatPercent(pick.share)} of the processor, and that would stop.`,
        'Anything in it that is not saved may be lost.',
        ...tooMany(pick.use),
      ],
      target: targetOf(pick.use, pick.members),
      evidence: [cpuId, citeProgram(input.book, pick.use, input.programs?.at ?? at)],
      expect: {
        settleMs: THRESHOLDS.settleMs,
        symptom: {
          metric: 'cpu-percent',
          before: cpu.percent,
          expected: Math.min(pick.share, cpu.percent),
          noise: THRESHOLDS.noise['cpu-percent'],
        },
      },
    });
  }

  const title = severity === 'problem' ? 'The processor is very busy' : 'The processor is busy';
  const spokenLead = standsOut ? ` ${lead.name} uses the most.` : '';
  return {
    finding: {
      id: 'cpu-busy',
      rule: 'cpu-busy',
      severity,
      title,
      summary: sentences.join(' '),
      spoken: `${title}: ${formatPercent(cpu.percent).replace('%', ' percent')} right now.${spokenLead}`,
      evidence: [...new Set(evidence)],
    },
    drafts,
  };
}

/** How many programs are recorded for the memory and for the processor, each, whether or not anything is wrong: the heaviest. */
export const TOP_PROGRAMS = 3;

/**
 * The programs that use the most are recorded whether or not a figure is over its limit, so that a check at an ordinary load can still say which program uses the memory or the
 * processor (what "what is using my memory?" asks, DO-06): each once, under an id of its own, with its figures. A program that has no figure is not recorded, and a program that
 * uses less than one percent of the processors is not one that uses the processor. They come after what the rules cited, which are recorded under the same ids.
 */
function recordTopPrograms(input: AnalysisInput, at: number): void {
  const when = input.programs?.at ?? at;
  const top = (by: (use: ProgramUse) => number | null): ProgramUse[] =>
    ranked(input.programs, by)
      .filter((use) => by(use) !== null)
      .slice(0, TOP_PROGRAMS);
  const byMemory = top((use) =>
    finite(use.workingSetBytes) && use.workingSetBytes > 0 ? use.workingSetBytes : null,
  );
  const byProcessor = top((use) =>
    finite(use.cpuPercent) && use.cpuPercent >= 1 ? use.cpuPercent : null,
  );
  for (const use of [...byMemory, ...byProcessor]) citeProgram(input.book, use, when);
}

/** A drive's room, as one finding: the drive is low when it has little left and little left of what it holds. */
export function diskSeverity(freeBytes: number, totalBytes: number): Severity | null {
  const limits = THRESHOLDS.disk;
  const freePercent = (freeBytes / totalBytes) * 100;
  if (
    freeBytes < limits.criticalBytes ||
    (freePercent < limits.problemPercent && freeBytes < limits.problemBytes)
  ) {
    return 'problem';
  }
  if (freePercent < limits.warnPercent && freeBytes < limits.warnBytes) return 'warning';
  return null;
}

/** "C:" as a person says it to a voice: "C". */
const spokenDrive = (drive: string): string => drive.replace(':', '');

/**
 * One finding for each drive that is running out of room, with the room as evidence for every drive that was read. Nothing is offered: what takes the room is for the
 * user to look at (the doctor does not delete files), and the summary says where.
 */
function diskRules(input: AnalysisInput, at: number): RuleOutput[] {
  const outputs: RuleOutput[] = [];
  for (const disk of input.health?.disks ?? []) {
    if (!finite(disk.totalBytes) || !finite(disk.freeBytes) || disk.totalBytes <= 0) continue;
    const letter = disk.drive.slice(0, 1).toLowerCase();
    if (!/^[a-z]$/.test(letter)) continue;
    const freePercent = (disk.freeBytes / disk.totalBytes) * 100;
    const evidenceId = input.book.cite({
      id: `disk.${letter}`,
      kind: 'metric',
      label: `Drive ${disk.drive} free space`,
      value: `${formatBytes(disk.freeBytes)} of ${formatBytes(disk.totalBytes)} (${formatPercent(freePercent)})`,
      at,
    });
    const severity = diskSeverity(disk.freeBytes, disk.totalBytes);
    if (severity === null) continue;
    const title =
      severity === 'problem'
        ? `Drive ${disk.drive} is almost full`
        : `Drive ${disk.drive} is getting full`;
    outputs.push({
      finding: {
        id: `disk-low.${letter}`,
        rule: 'disk-low',
        severity,
        title,
        summary: `Only ${formatBytes(disk.freeBytes)} of ${formatBytes(disk.totalBytes)} is free (${formatPercent(freePercent)}). Windows needs room to work in, and a drive this full slows the PC down. What takes the room is for you to look at: Settings > System > Storage shows it.`,
        spoken: `${title}: ${formatPercent(freePercent).replace('%', ' percent')} is free on drive ${spokenDrive(disk.drive)}.`,
        evidence: [evidenceId],
      },
      drafts: [],
    });
  }
  return outputs;
}

/** How long the PC has been on, as evidence, and a note when it has been on for a long time without a restart: a shutdown that is fast does not restart Windows. */
function uptimeRule(input: AnalysisInput, at: number): RuleOutput | null {
  const uptime = input.health?.uptimeSeconds;
  if (!finite(uptime) || uptime < 0) return null;
  const evidenceId = input.book.cite({
    id: 'sys.uptime',
    kind: 'metric',
    label: 'On for',
    value: `${formatDuration(uptime)} since the last restart`,
    at,
  });
  if (uptime < THRESHOLDS.uptime.note) return null;
  const severity: Severity = uptime >= THRESHOLDS.uptime.warn ? 'warning' : 'info';
  const title = 'The PC has not been restarted for a while';
  return {
    finding: {
      id: 'restart-due',
      rule: 'restart-due',
      severity,
      title,
      summary: `It has been on for ${formatDuration(uptime)} without a restart. A restart clears what builds up in the memory and lets updates finish. A shutdown that is fast does not count as one.`,
      spoken: `${title}: it has been on for ${formatDuration(uptime)}.`,
      evidence: [evidenceId],
    },
    drafts: [],
  };
}

/**
 * The findings of what was read, with the drafts of the fixes that would help. The figures that a person asks about (memory, processor, the room on the drives, how long the
 * PC has been on) are recorded whether or not anything is wrong with them, so that "nothing looks wrong" can say what it looked at; so are the programs that use the most.
 */
export function analyze(input: AnalysisInput): RuleOutput[] {
  const at = input.health?.at ?? 0;
  const memory = input.health?.memory;
  const cpu = input.health?.cpu;
  const memoryId =
    memory &&
    finite(memory.usedPercent) &&
    finite(memory.totalBytes) &&
    finite(memory.availableBytes)
      ? input.book.cite({
          id: 'mem.used',
          kind: 'metric',
          label: 'Memory in use',
          value: `${formatPercent(memory.usedPercent)} (${formatBytes(memory.totalBytes - memory.availableBytes)} of ${formatBytes(memory.totalBytes)})`,
          at,
        })
      : null;
  const cpuId =
    cpu && finite(cpu.percent)
      ? input.book.cite({
          id: 'cpu.busy',
          kind: 'metric',
          label: 'Processor busy',
          value: `${formatPercent(cpu.percent)} on ${cpu.cores.toString()} processors`,
          at,
        })
      : null;
  const outputs: RuleOutput[] = [];
  if (memoryId !== null) {
    const found = memoryRule(input, memoryId);
    if (found !== null) outputs.push(found);
  }
  if (cpuId !== null) {
    const found = cpuRule(input, cpuId);
    if (found !== null) outputs.push(found);
  }
  outputs.push(...diskRules(input, at));
  const restart = uptimeRule(input, at);
  if (restart !== null) outputs.push(restart);
  recordTopPrograms(input, at);
  return outputs;
}
