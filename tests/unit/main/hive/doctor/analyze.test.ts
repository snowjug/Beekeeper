import { describe, expect, it } from 'vitest';
import { EvidenceBook } from '@shared/hive/doctor/evidence';
import type { HealthReading, ProgramReading, ProgramUse } from '@shared/hive/doctor/readings';
import { THRESHOLDS } from '@shared/hive/doctor/thresholds';
import { analyze, type AnalysisInput, type RuleOutput } from '@main/hive/doctor/analyze';
import { property, TROUBLE, type Random } from '../../../support/property';
import { GIB, healthOf, machine, policy, programsOf, START, type Machine } from './support';

function run(world: Machine, patch: Partial<AnalysisInput> = {}) {
  const book = new EvidenceBook();
  const outputs = analyze({
    health: healthOf(world, START),
    programs: programsOf(world, START),
    policy,
    book,
    ...patch,
  });
  return { book, outputs };
}

const only = (outputs: RuleOutput[], rule: string): RuleOutput => {
  const found = outputs.find((output) => output.finding.rule === rule);
  if (found === undefined) throw new Error(`no finding for ${rule}`);
  return found;
};

/** A program on a machine, as a test says it: its name, its memory in GB and its share of the processors. */
const program = (
  name: string,
  gigabytes: number,
  cpuPercent = 1,
  extra: Partial<Machine['programs'][number]> = {},
): Machine['programs'][number] => ({
  name,
  workingSetBytes: gigabytes * GIB,
  cpuPercent,
  hasWindow: true,
  pids: [7000 + name.length],
  startedAt: START - 1_000_000,
  ...extra,
});

describe('a PC that is fine', () => {
  it('has no finding, and says what it looked at: the figures are recorded all the same', () => {
    const { outputs, book } = run(
      machine({ programs: [program('Code', 1.2)], baseBytes: 2 * GIB }),
    );
    expect(outputs).toEqual([]);
    expect(book.get('mem.used')).toMatchObject({
      kind: 'metric',
      label: 'Memory in use',
      value: '20% (3.2 GB of 16 GB)',
    });
    expect(book.get('cpu.busy')).toMatchObject({
      label: 'Processor busy',
      value: '7% on 8 processors',
    });
  });

  it('is told at the edges of the limits, and not a point before', () => {
    const at = (usedPercent: number): HealthReading => {
      const health = healthOf(machine({ programs: [] }), START);
      return {
        ...health,
        memory: {
          totalBytes: 16 * GIB,
          availableBytes: 16 * GIB * (1 - usedPercent / 100),
          usedPercent,
          commitPercent: null,
        },
      };
    };
    const severity = (usedPercent: number): string | undefined =>
      analyze({ health: at(usedPercent), programs: null, policy, book: new EvidenceBook() })[0]
        ?.finding.severity;
    expect(severity(THRESHOLDS.memory.warn - 0.1)).toBeUndefined();
    expect(severity(THRESHOLDS.memory.warn)).toBe('warning');
    expect(severity(THRESHOLDS.memory.problem - 0.1)).toBe('warning');
    expect(severity(THRESHOLDS.memory.problem)).toBe('problem');
  });
});

describe('memory that is almost full', () => {
  it('says how much, what uses the most, and offers to close it, citing what led to it', () => {
    const { outputs, book } = run(machine());
    const { finding, drafts } = only(outputs, 'memory-full');
    expect(finding).toMatchObject({
      id: 'memory-full',
      severity: 'problem',
      title: 'Memory is almost full',
    });
    expect(finding.summary).toBe(
      '93% of the memory is in use (14.9 GB of 16 GB). chrome uses the most: 9.8 GB in 3 processes. Code uses 1.2 GB.',
    );
    expect(finding.spoken).toBe(
      'Memory is almost full: 93 percent is in use. chrome uses the most, about 9.8 gigabytes.',
    );
    expect(finding.evidence).toEqual(['mem.used', 'prog.chrome', 'prog.code']);
    expect(book.get('prog.chrome')).toMatchObject({
      kind: 'program',
      label: 'chrome',
      value: '9.8 GB in 3 processes, 4% of the processors',
    });
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({
      kind: 'close-app',
      title: 'Close chrome',
      evidence: ['mem.used', 'prog.chrome'],
      target: {
        kind: 'programs',
        name: 'chrome',
        members: [
          { pid: 4100, startedAt: START - 3_600_000 },
          { pid: 4188, startedAt: START - 3_600_000 },
          { pid: 4202, startedAt: START - 3_600_000 },
        ],
      },
    });
    const symptom = drafts[0]?.expect.symptom;
    expect(symptom).toMatchObject({ metric: 'memory-used-percent', noise: 3 });
    expect(symptom?.before).toBeCloseTo(93.1, 1);
    expect(symptom?.expected).toBeCloseTo(61.25, 1);
    expect(drafts[0]?.preview.at(-1)).toBe('Anything in it that is not saved may be lost.');
  });

  it('calls it a warning before it is a problem, and in other words', () => {
    const { outputs } = run(machine({ baseBytes: 1 * GIB, programs: [program('Code', 12.8)] }));
    expect(only(outputs, 'memory-full').finding).toMatchObject({
      severity: 'warning',
      title: 'Memory is getting full',
    });
  });

  it('cites how much has been promised too, when that is high', () => {
    const health = healthOf(machine(), START);
    const { book, outputs } = run(machine(), {
      health:
        health.memory === null
          ? health
          : { ...health, memory: { ...health.memory, commitPercent: 88 } },
    });
    expect(only(outputs, 'memory-full').finding.evidence).toContain('mem.commit');
    expect(book.get('mem.commit')?.value).toBe('88% of what Windows can promise');
    const quiet = run(machine(), {
      health:
        health.memory === null
          ? health
          : { ...health, memory: { ...health.memory, commitPercent: 40 } },
    });
    expect(quiet.book.has('mem.commit')).toBe(false);
  });

  it('does not offer to close a program that it leaves alone, and says so, and offers the next one that may be closed', () => {
    const world = machine({
      baseBytes: 1 * GIB,
      programs: [
        program('MsMpEng', 7, 1, { hasWindow: false }),
        program('Code', 5.5),
        program('Notepad', 0.1),
      ],
    });
    const { outputs } = run(world);
    const { finding, drafts } = only(outputs, 'memory-full');
    expect(finding.summary).toContain('MsMpEng uses the most: 7 GB.');
    expect(finding.summary).toContain('It is a program that I leave alone.');
    expect(drafts.map((draft) => draft.title)).toEqual(['Close Code']);
  });

  it.each([
    ['no window to close', { hasWindow: false }, 'chrome'],
    ['a process of Beekeeper itself among them', { pids: [4100, 999] }, 'chrome'],
    ['a protected name', { name: 'svchost' }, 'svchost'],
  ])('does not offer a program with %s', (_what, change, name) => {
    const world = machine({
      baseBytes: 3.5 * GIB,
      programs: [program(name, 9.8, 4, change), program('Code', 1.2)],
    });
    const { drafts } = only(run(world).outputs, 'memory-full');
    expect(drafts.map((draft) => draft.target.name)).not.toContain(name);
  });

  it('holds back a program that holds too little of the memory to be worth closing', () => {
    const world = machine({
      baseBytes: 13.5 * GIB,
      programs: [program('Code', 1.2), program('Notepad', 0.1)],
    });
    const { outputs } = run(world);
    expect(only(outputs, 'memory-full').drafts).toEqual([]);
    // Eight in a hundred of 16 GB is 1.28 GB: the edge.
    const edge = machine({ baseBytes: 13.5 * GIB, programs: [program('Code', 0.08 * 16)] });
    expect(only(run(edge).outputs, 'memory-full').drafts).toHaveLength(1);
    const under = machine({ baseBytes: 13.5 * GIB, programs: [program('Code', 0.08 * 16 - 0.01)] });
    expect(only(run(under).outputs, 'memory-full').drafts).toEqual([]);
  });

  it('touches only the processes whose start Windows told, and offers nothing when none is told', () => {
    const base = machine().programs[0] as Machine['programs'][number];
    const withoutStart = run(
      machine({ baseBytes: 5.1 * GIB, programs: [{ ...base, startedAt: null }] }),
    );
    expect(only(withoutStart.outputs, 'memory-full').drafts).toEqual([]);

    const reading = programsOf(machine(), START);
    const mixed: ProgramReading = {
      ...reading,
      programs: reading.programs.map((use) =>
        use.name === 'chrome'
          ? {
              ...use,
              members: use.members.map((member, index) =>
                index === 1 ? { ...member, startedAt: null } : member,
              ),
            }
          : use,
      ),
    };
    const { drafts } = only(run(machine(), { programs: mixed }).outputs, 'memory-full');
    expect(drafts[0]?.target.members.map((member) => member.pid)).toEqual([4100, 4202]);
  });

  it('ignores a program whose name is no plain name: nothing is said of it, cited or offered', () => {
    const hostile = machine({
      programs: [program('chr\u200bome', 9.8, 4), program('Code', 1.2)],
    });
    const { outputs, book } = run(hostile);
    const found = only(outputs, 'memory-full');
    expect(found.finding.summary).not.toMatch(/chr/);
    expect(found.drafts.map((draft) => draft.target.name)).not.toContain('chr\u200bome');
    expect(book.records().some((record) => record.label.includes('chr'))).toBe(false);
  });

  it('gives each program an id of its own, also when two names would make the same one', () => {
    const world = machine({
      baseBytes: 1 * GIB,
      programs: [program('a b', 7), program('a-b', 6)],
    });
    const { finding } = only(run(world).outputs, 'memory-full');
    expect(new Set(finding.evidence).size).toBe(finding.evidence.length);
    expect(finding.evidence).toEqual(['mem.used', 'prog.a-b', 'prog.a-b-2']);
  });
});

describe('a processor that is busy', () => {
  it('names the program that uses the most, and offers to close it when that is a lot', () => {
    const world = machine({
      baseBytes: 1 * GIB,
      programs: [program('Handbrake', 1.5, 70), program('Code', 1.2, 14)],
    });
    const { finding, drafts } = only(run(world).outputs, 'cpu-busy');
    expect(finding).toMatchObject({ severity: 'warning', title: 'The processor is busy' });
    expect(finding.summary).toBe(
      '90% of the processor is busy right now (8 processors). Handbrake uses the most: 70% of it.',
    );
    expect(finding.evidence).toEqual(['cpu.busy', 'prog.handbrake']);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]?.expect.symptom).toMatchObject({
      metric: 'cpu-percent',
      before: 90,
      expected: 70,
      noise: 10,
    });
  });

  it('says that no program stands out, and offers nothing, when none does', () => {
    const world = machine({
      baseCpu: 85,
      baseBytes: 1 * GIB,
      programs: [program('Code', 1.2, 2), program('chrome', 3, 3)],
    });
    const { finding, drafts } = only(run(world).outputs, 'cpu-busy');
    expect(finding.summary).toContain('No single program stands out.');
    expect(finding.evidence).toEqual(['cpu.busy']);
    expect(drafts).toEqual([]);
  });

  it('is a problem when it is very busy, and offers nothing for a program that it leaves alone', () => {
    const world = machine({
      baseCpu: 2,
      baseBytes: 1 * GIB,
      programs: [program('MsMpEng', 0.4, 95, { hasWindow: false })],
    });
    const { finding, drafts } = only(run(world).outputs, 'cpu-busy');
    expect(finding.severity).toBe('problem');
    expect(finding.title).toBe('The processor is very busy');
    expect(finding.summary).toContain(
      'MsMpEng uses the most: 95% of it. It is a program that I leave alone.',
    );
    expect(drafts).toEqual([]);
  });

  it('is judged on the limits, to the point', () => {
    const at = (percent: number): string | undefined => {
      const health = healthOf(machine({ programs: [], baseCpu: 0 }), START);
      return analyze({
        health: health.cpu === null ? health : { ...health, cpu: { ...health.cpu, percent } },
        programs: null,
        policy,
        book: new EvidenceBook(),
      })[0]?.finding.severity;
    };
    expect(at(THRESHOLDS.cpu.warn - 0.1)).toBeUndefined();
    expect(at(THRESHOLDS.cpu.warn)).toBe('warning');
    expect(at(THRESHOLDS.cpu.problem)).toBe('problem');
  });
});

describe('what could not be read', () => {
  it('gives no finding for a part that is not known, and does not take it for a bad one', () => {
    const health: HealthReading = { ...healthOf(machine(), START), cpu: null, memory: null };
    const book = new EvidenceBook();
    expect(analyze({ health, programs: programsOf(machine(), START), policy, book })).toEqual([]);
    expect(book.size).toBe(0);
    expect(analyze({ health: null, programs: null, policy, book })).toEqual([]);
  });

  it('still tells what the memory is without the list of programs, and offers nothing', () => {
    const { outputs } = run(machine(), { programs: null });
    const { finding, drafts } = only(outputs, 'memory-full');
    expect(finding.summary).toBe('93% of the memory is in use (14.9 GB of 16 GB).');
    expect(drafts).toEqual([]);
  });

  it('does not take a number that is not one for a measurement', () => {
    const health = healthOf(machine(), START);
    const broken: HealthReading = {
      ...health,
      cpu: health.cpu === null ? null : { ...health.cpu, percent: Number.NaN },
      memory:
        health.memory === null ? null : { ...health.memory, usedPercent: Number.POSITIVE_INFINITY },
    };
    expect(run(machine(), { health: broken }).outputs).toEqual([]);
  });
});

function randomMachine(random: Random): Machine {
  const names = [
    'chrome',
    'Code',
    'svchost',
    'MsMpEng',
    'Handbrake',
    'explorer',
    'beekeeper',
    'slack',
    'a b',
    'a-b',
    'chr\u200bome',
    '',
    'x'.repeat(70),
  ];
  // A reading holds a program once, as the real one does: its processes are grouped under the name.
  const taken = new Set<string>();
  const programs: Machine['programs'] = [];
  for (const name of random.list(0, 8, () => random.pick(names))) {
    if (taken.has(name)) continue;
    taken.add(name);
    programs.push({
      name,
      workingSetBytes: random.int(0, 20_000) * 1024 * 1024,
      cpuPercent: random.int(0, 100),
      hasWindow: random.chance(0.7),
      pids: random.list(1, 4, () => random.pick([999, random.int(100, 9000)])),
      startedAt: random.chance(0.85) ? START - random.int(1000, 1_000_000_000) : null,
    });
  }
  return {
    totalBytes: random.int(4, 64) * GIB,
    baseBytes: random.int(0, 8) * GIB,
    baseCpu: random.int(0, 70),
    cores: random.int(1, 32),
    uptimeSeconds: random.int(0, 40 * 86_400),
    programs,
  };
}

describe('whatever the PC is like', () => {
  property(
    'every finding and every offer cites records that exist, and an offer touches only what it may',
    (random) => {
      const world = randomMachine(random);
      const programs = programsOf(world, START);
      const { outputs, book } = run(world, { programs });
      const seen = new Map<string, ProgramUse>(programs.programs.map((use) => [use.name, use]));
      for (const { finding, drafts } of outputs) {
        expect(finding.evidence.length).toBeGreaterThan(0);
        for (const id of finding.evidence) expect(book.has(id), id).toBe(true);
        expect(finding.summary + finding.spoken + finding.title).not.toMatch(/[\p{Cc}\p{Cf}]/u);
        expect(finding.summary).not.toMatch(/NaN|undefined|null|Infinity/);
        for (const draft of drafts) {
          expect(draft.evidence.length).toBeGreaterThan(0);
          for (const id of draft.evidence) expect(book.has(id), id).toBe(true);
          expect(policy.protectedName(draft.target.name)).toBe(false);
          const use = seen.get(draft.target.name);
          expect(use, draft.target.name).toBeDefined();
          expect(use?.hasWindow).toBe(true);
          expect(draft.target.members.length).toBeGreaterThan(0);
          for (const member of draft.target.members) {
            expect(policy.isSelf(member.pid)).toBe(false);
            expect(Number.isFinite(member.startedAt)).toBe(true);
            expect(
              use?.members.some(
                (one) => one.pid === member.pid && one.startedAt === member.startedAt,
              ),
            ).toBe(true);
          }
          const symptom = draft.expect.symptom;
          expect(symptom?.expected).toBeGreaterThan(0);
          expect(symptom?.expected).toBeLessThanOrEqual(100);
          expect(draft.title + draft.preview.join(' ')).not.toMatch(/[\p{Cc}\p{Cf}]/u);
        }
      }
      expect(Array.from(TROUBLE).length).toBeGreaterThan(0);
    },
  );
});
