/**
 * What runs in the background (DO-07): the programs without a window that load the PC, and those that run from a folder that programs are not usually run from. Notes, and a warning for
 * a file of such a folder with no signature inside it; nothing is offered, and nothing is called harmful: what is said is what was seen.
 */
import type { EvidenceBook } from '@shared/hive/doctor/evidence';
import type {
  BackgroundReading,
  ProgramReading,
  ProgramUse,
  UnusualProgram,
} from '@shared/hive/doctor/readings';
import { formatBytes, formatPercent, programName, slug } from '@shared/hive/doctor/text';
import { THRESHOLDS } from '@shared/hive/doctor/thresholds';
import { citeProgram, citeUnder, type RuleOutput } from './analyze';
import type { ProgramPolicy } from './ports';

export interface BackgroundInput {
  programs: ProgramReading | null;
  background: BackgroundReading | null;
  policy: ProgramPolicy;
  book: EvidenceBook;
}

/** How many programs a finding names one by one, and how many the neutral list names. */
const TOLD = 3;
const LISTED = 5;

const PLACES: Readonly<Record<UnusualProgram['where'], string>> = {
  temp: 'a Temp folder',
  downloads: 'your Downloads folder',
};

const SIGNATURES: Readonly<Record<UnusualProgram['signature'], string>> = {
  present: 'it has a signature inside',
  absent: 'it has no signature inside',
  unknown: 'its signature could not be looked at',
};

const listOf = (parts: readonly string[], others: number): string => {
  const more = others > 0 ? ` and ${others.toString()} more` : '';
  return `${parts.join('; ')}${more}`;
};

function unusualRule(input: BackgroundInput): RuleOutput | null {
  const reading = input.background;
  if (reading === null || reading.programs.length === 0) return null;
  // A file with no signature is said first: it is the one to look at.
  const programs = [...reading.programs].sort(
    (a, b) => Number(b.signature === 'absent') - Number(a.signature === 'absent'),
  );
  const evidence = programs.map((program) =>
    // Two names can be cut to the same id (c-win 111125 F1, c-adv 120211 F1).
    citeUnder(input.book, `bg.${program.where}.${slug(program.name)}`, {
      kind: 'program',
      label: program.name,
      value: `runs from ${PLACES[program.where]}; ${SIGNATURES[program.signature]}`,
      at: reading.at,
    }),
  );
  const unsigned = programs.some((program) => program.signature === 'absent');
  const told = programs
    .slice(0, TOLD)
    .map(
      (program) =>
        `${program.name} runs from ${PLACES[program.where]} and ${SIGNATURES[program.signature]}`,
    );
  const first = programs[0]?.name ?? '';
  const title =
    programs.length === 1
      ? 'A program without a window runs from a Temp or Downloads folder'
      : 'Programs without a window run from a Temp or Downloads folder';
  return {
    finding: {
      id: 'bg-unusual',
      rule: 'bg-unusual',
      severity: unsigned ? 'warning' : 'info',
      title,
      summary: `${listOf(told, programs.length - told.length)}. Installers and updaters do this for a while. If you do not know it, scan it with Windows Security (Virus & threat protection). A signature inside a file proves nothing, and the lack of one proves no harm.`,
      spoken: `${first} is running from a Temp or Downloads folder${unsigned ? ', with no signature inside its file' : ''}. If you do not know it, scan it with Windows Security.`,
      evidence: [...new Set(evidence)],
    },
    drafts: [],
  };
}

/** The programs that are known to have no window, the biggest user of memory first. */
function windowless(programs: ProgramReading | null): ProgramUse[] {
  if (programs === null) return [];
  return programs.programs
    .filter(
      (use) => !use.hasWindow && use.unsureWindow !== true && programName(use.name) === use.name,
    )
    .sort(
      (a, b) => (b.workingSetBytes ?? 0) - (a.workingSetBytes ?? 0) || a.name.localeCompare(b.name),
    );
}

function heavyRule(input: BackgroundInput, uses: readonly ProgramUse[]): RuleOutput | null {
  const total = input.programs?.totalMemoryBytes ?? 0;
  const busy = (use: ProgramUse): boolean => (use.cpuPercent ?? 0) >= THRESHOLDS.offerCpuPoints;
  const big = (use: ProgramUse): boolean =>
    total > 0 && (use.workingSetBytes ?? 0) >= THRESHOLDS.offerMemoryShare * total;
  const heavy = uses
    .filter((use) => busy(use) || big(use))
    .sort((a, b) => (b.cpuPercent ?? 0) - (a.cpuPercent ?? 0));
  if (heavy.length === 0) return null;
  const at = input.programs?.at ?? 0;
  const told = heavy.slice(0, TOLD).map((use) => {
    const share = busy(use)
      ? `${formatPercent(use.cpuPercent ?? 0)} of the processors (in one look of a second)`
      : `${formatBytes(use.workingSetBytes ?? 0)} of memory`;
    const own = input.policy.protectedName(use.name)
      ? ', which belongs to Windows or your security software and which I leave alone'
      : '';
    return `${use.name} uses ${share}${own}`;
  });
  const first = heavy[0]?.name ?? '';
  return {
    finding: {
      id: 'bg-heavy',
      rule: 'bg-heavy',
      severity: 'info',
      title:
        heavy.length === 1
          ? 'A program without a window uses a lot'
          : 'Programs without a window use a lot',
      summary: `${listOf(told, heavy.length - told.length)}.`,
      spoken: `${first} is using a lot in the background.`,
      evidence: [...new Set(heavy.map((use) => citeProgram(input.book, use, at)))],
    },
    drafts: [],
  };
}

/** A neutral list, so that the question of what runs in the background has names. */
function listRule(input: BackgroundInput, uses: readonly ProgramUse[]): RuleOutput | null {
  const listed = uses.filter((use) => use.workingSetBytes !== null).slice(0, LISTED);
  if (listed.length === 0) return null;
  const at = input.programs?.at ?? 0;
  const names = listed.map(
    (use) => `${use.name} (${formatBytes(use.workingSetBytes ?? 0)} of memory)`,
  );
  const first = listed[0]?.name ?? '';
  return {
    finding: {
      id: 'bg-running',
      rule: 'bg-running',
      severity: 'info',
      title: 'Running in the background',
      summary: `The programs without a window that use the most memory: ${names.join('; ')}. There may be more.`,
      spoken: `In the background, ${first} uses the most memory.`,
      evidence: [...new Set(listed.map((use) => citeProgram(input.book, use, at)))],
    },
    drafts: [],
  };
}

/** The findings of the background, the unusual places first. */
export function analyzeBackground(input: BackgroundInput): RuleOutput[] {
  const uses = windowless(input.programs);
  return [unusualRule(input), heavyRule(input, uses), listRule(input, uses)].flatMap(
    (output) => output ?? [],
  );
}
