import { describe, expect, it } from 'vitest';
import { EvidenceBook } from '@shared/hive/doctor/evidence';
import type { HealthReading, ProgramReading, ProgramUse } from '@shared/hive/doctor/readings';
import { THRESHOLDS } from '@shared/hive/doctor/thresholds';
import { analyze, type AnalysisInput, type RuleOutput } from '@main/hive/doctor/analyze';
import { property, TROUBLE, type Random } from '../../../support/property';
import {
  GIB,
  healthOf,
  machine,
  policy,
  programsOf,
  programsOfTarget,
  START,
  type Machine,
} from './support';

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

  // c-wire F3 (P1): the programs that were found were cited only by a finding, and a finding needs a figure over its limit: at an ordinary load the check said nothing of which program uses
  // the most, though that is what "what is using my memory?" asks (DO-06).
  describe('says which programs use the most, also when nothing is wrong', () => {
    const idle = (programs: Machine['programs']) => run(machine({ programs, baseBytes: 2 * GIB }));
    const programIds = (book: EvidenceBook): string[] =>
      book
        .records()
        .filter((record) => record.kind === 'program')
        .map((record) => record.id);

    it('records the heaviest by memory and by processor, with their figures, and offers nothing', () => {
      const { outputs, book } = idle([
        program('Code', 1.2, 4),
        program('chrome', 2.5, 9),
        program('Slack', 0.4, 1),
      ]);
      expect(outputs).toEqual([]);
      expect(programIds(book)).toEqual(['prog.chrome', 'prog.code', 'prog.slack']);
      expect(book.get('prog.chrome')).toMatchObject({
        kind: 'program',
        label: 'chrome',
        value: '2.5 GB in 1 process, 9% of the processors',
      });
    });

    it('holds to the three heaviest by memory and the three by processor, each once, and no more', () => {
      const many = Array.from({ length: 12 }, (_, index) =>
        program(`app${index.toString()}`, 0.1 + index / 100, index),
      );
      const { book } = idle(many);
      const ids = programIds(book);
      expect(ids.length).toBeLessThanOrEqual(6);
      // The most memory: app11, app10, app9. The most processor: the same, since both grow with the number.
      expect(ids).toEqual(['prog.app11', 'prog.app10', 'prog.app9']);
      const apart = idle([
        program('big', 3, 0),
        program('busy', 0.1, 30),
        program('mid', 1, 1),
        program('mid2', 0.9, 1),
        program('mid3', 0.8, 1),
        program('busy2', 0.1, 20),
        program('busy3', 0.1, 15),
        program('quiet', 0.1, 0),
      ]);
      expect(programIds(apart.book).sort()).toEqual(
        ['prog.big', 'prog.busy', 'prog.busy2', 'prog.busy3', 'prog.mid', 'prog.mid2'].sort(),
      );
    });

    it('records no program that has no figure, and none when the programs could not be read', () => {
      const world = machine({
        programs: [program('known', 1), program('unknown', 0)],
        baseBytes: 2 * GIB,
      });
      const reading = programsOf(world, START);
      const blank = reading.programs.map((use) =>
        use.name === 'unknown' ? { ...use, workingSetBytes: null, cpuPercent: null } : use,
      );
      const { book } = run(world, { programs: { ...reading, programs: blank } });
      expect(programIds(book)).toEqual(['prog.known']);
      const unread = run(machine(), { programs: null });
      expect(programIds(unread.book)).toEqual([]);
    });

    it('does not take a program for one that uses the memory when it holds none, or for one that uses the processor when it uses less than one percent of it', () => {
      // Only one program of the three that the processor list has room for uses it: the others, that use none or next to none, are not put in to fill it.
      const processor = idle([
        program('big1', 3, 0),
        program('big2', 2.5, 0),
        program('big3', 2, 0),
        program('busy', 0.1, 5),
        program('aaa', 0.05, 0.4),
        program('bbb', 0.05, 0),
      ]);
      expect(programIds(processor.book).sort()).toEqual([
        'prog.big1',
        'prog.big2',
        'prog.big3',
        'prog.busy',
      ]);
      // Only one program holds memory: the one that holds none is not put in the list of those that use it.
      const memory = idle([program('known', 1, 2), program('nothing', 0, 0)]);
      expect(programIds(memory.book)).toEqual(['prog.known']);
    });

    it('cites a program once when a finding cites it as well, under the same id', () => {
      const { outputs, book } = run(
        machine({
          baseBytes: 3.5 * GIB,
          programs: [program('chrome', 9.8, 1), program('Code', 0.3)],
        }),
      );
      expect(only(outputs, 'memory-full').finding.evidence).toContain('prog.chrome');
      expect(programIds(book).filter((id) => id === 'prog.chrome')).toHaveLength(1);
      expect(programIds(book)).toContain('prog.code');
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

  // c-cor 155537 F3.
  it('says, of a program with more processes than one fix takes up, that some may stay', () => {
    const world = machine();
    const reading = programsOf(world, START);
    const { outputs } = run(world, {
      programs: {
        ...reading,
        programs: reading.programs.map((use) => ({ ...use, membersCut: use.name === 'chrome' })),
      },
    });
    const draft = only(outputs, 'memory-full').drafts[0];
    expect(draft?.target).toMatchObject({ name: 'chrome', more: true });
    expect(draft?.preview.at(-1)).toContain('more processes than one fix takes up (32)');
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
    const [first] = drafts;
    if (first === undefined) throw new Error('no draft');
    expect(programsOfTarget(first.target).members.map((member) => member.pid)).toEqual([
      4100, 4202,
    ]);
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

  it('does not say that no program stands out when the programs could not be read', () => {
    const health = healthOf(machine({ programs: [], baseCpu: 85 }), START);
    const [output] = analyze({ health, programs: null, policy, book: new EvidenceBook() });
    expect(output?.finding.summary).toContain('Which programs use it could not be read.');
    expect(output?.finding.summary).not.toContain('stands out');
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

describe('a drive that is running out of room', () => {
  const withDrives = (...drives: Array<[string, number, number]>): HealthReading => ({
    ...healthOf(machine({ programs: [] }), START),
    disks: drives.map(([drive, freeGiB, totalGiB]) => ({
      drive,
      freeBytes: freeGiB * GIB,
      totalBytes: totalGiB * GIB,
    })),
  });
  const severity = (free: number, total: number): string | undefined =>
    analyze({
      health: withDrives(['C:', free, total]),
      programs: null,
      policy,
      book: new EvidenceBook(),
    }).filter((output) => output.finding.rule === 'disk-low')[0]?.finding.severity;

  it.each([
    // A big drive that is nearly full in percent still has room: both the percent and the gigabytes must be low.
    [200, 2000, undefined],
    [150, 2000, undefined],
    [24, 500, 'warning'],
    [26, 500, undefined],
    [51, 500, undefined],
    [49, 500, undefined],
    [11, 500, 'warning'],
    [9, 500, 'problem'],
    [19, 200, 'warning'],
    [20, 200, undefined],
    [9.5, 100, 'warning'],
    [4, 100, 'problem'],
    // A small drive that is down to a couple of gigabytes is in a bad way, though it is a few percent of it.
    [1.9, 30, 'problem'],
    [2.1, 30, 'warning'],
    [2.1, 4000, 'problem'],
  ])('is judged on the room that is left: %s GB of %s GB free is %s', (free, total, expected) => {
    expect(severity(free, total)).toBe(expected);
  });

  it('says how much is left, that the user is to look at what takes the room, and offers nothing', () => {
    const book = new EvidenceBook();
    const outputs = analyze({
      health: withDrives(['C:', 12, 476]),
      programs: null,
      policy,
      book,
    });
    expect(book.get('disk.c')).toMatchObject({
      kind: 'metric',
      label: 'Drive C: free space',
      value: '12 GB of 476 GB (3%)',
    });
    const { finding, drafts } = only(outputs, 'disk-low');
    expect(drafts).toEqual([]);
    expect(finding).toMatchObject({
      id: 'disk-low.c',
      severity: 'warning',
      title: 'Drive C: is getting full',
      evidence: ['disk.c'],
    });
    expect(finding.summary).toContain('Only 12 GB of 476 GB is free (3%).');
    expect(finding.summary).toContain('Settings > System > Storage');
    expect(finding.spoken).toBe('Drive C: is getting full: 3 percent is free on drive C.');
  });

  it('is one finding for each drive that is low, with an id of its own, and a record of every drive that was read', () => {
    const book = new EvidenceBook();
    const outputs = analyze({
      health: withDrives(['C:', 6, 476], ['D:', 900, 1000], ['E:', 1, 2000]),
      programs: null,
      policy,
      book,
    });
    const found = outputs.filter((output) => output.finding.rule === 'disk-low');
    expect(found.map((output) => [output.finding.id, output.finding.severity])).toEqual([
      ['disk-low.c', 'problem'],
      ['disk-low.e', 'problem'],
    ]);
    expect(book.get('disk.d')).toMatchObject({
      kind: 'metric',
      label: 'Drive D: free space',
      value: '900 GB of 1000 GB (90%)',
    });
    expect(found[0]?.finding.title).toBe('Drive C: is almost full');
  });

  it('leaves out a drive that has nothing in it, or a name that is not a letter, and does not take a number that is not one for a measurement', () => {
    const health: HealthReading = {
      ...withDrives(['C:', 100, 500]),
      disks: [
        { drive: 'C:', freeBytes: Number.NaN, totalBytes: 500 * GIB },
        { drive: 'D:', freeBytes: 0, totalBytes: 0 },
        { drive: '1:', freeBytes: 1, totalBytes: 100 * GIB },
        { drive: '', freeBytes: 1, totalBytes: 100 * GIB },
      ],
    };
    const book = new EvidenceBook();
    expect(
      analyze({ health, programs: null, policy, book }).filter(
        (one) => one.finding.rule === 'disk-low',
      ),
    ).toEqual([]);
    expect(book.has('disk.c')).toBe(false);
    expect(book.has('disk.d')).toBe(false);
  });
});

describe('a PC that has not been restarted', () => {
  const after = (seconds: number | null): { rule: string; severity: string }[] => {
    const health: HealthReading = {
      ...healthOf(machine({ programs: [] }), START),
      uptimeSeconds: seconds,
    };
    return analyze({ health, programs: null, policy, book: new EvidenceBook() })
      .filter((output) => output.finding.rule === 'restart-due')
      .map((output) => ({ rule: output.finding.rule, severity: output.finding.severity }));
  };

  it('is told at the edges of the limits, and not a second before', () => {
    expect(after(THRESHOLDS.uptime.note - 1)).toEqual([]);
    expect(after(THRESHOLDS.uptime.note)).toEqual([{ rule: 'restart-due', severity: 'info' }]);
    expect(after(THRESHOLDS.uptime.warn - 1)).toEqual([{ rule: 'restart-due', severity: 'info' }]);
    expect(after(THRESHOLDS.uptime.warn)).toEqual([{ rule: 'restart-due', severity: 'warning' }]);
  });

  it('says how long, that a shutdown that is fast is no restart, and offers nothing', () => {
    const book = new EvidenceBook();
    const outputs = analyze({
      health: { ...healthOf(machine({ programs: [] }), START), uptimeSeconds: 21 * 86_400 },
      programs: null,
      policy,
      book,
    });
    const { finding, drafts } = only(outputs, 'restart-due');
    expect(drafts).toEqual([]);
    expect(finding.evidence).toEqual(['sys.uptime']);
    expect(finding.summary).toContain('on for 21 days without a restart');
    expect(finding.summary).toContain('A shutdown that is fast does not count as one.');
    expect(book.get('sys.uptime')).toMatchObject({
      kind: 'metric',
      value: '21 days since the last restart',
    });
  });

  it('records how long it has been on also when that is nothing to speak of, and says nothing when it is not known', () => {
    const book = new EvidenceBook();
    expect(
      analyze({
        health: { ...healthOf(machine({ programs: [] }), START), uptimeSeconds: 3 * 3600 },
        programs: null,
        policy,
        book,
      }).filter((output) => output.finding.rule === 'restart-due'),
    ).toEqual([]);
    expect(book.get('sys.uptime')?.value).toBe('3 hours since the last restart');
    expect(after(null)).toEqual([]);
    expect(after(-5)).toEqual([]);
    expect(after(Number.NaN)).toEqual([]);
  });
});

describe('what could not be read', () => {
  it('gives no finding for a part that is not known, and does not take it for a bad one', () => {
    const health: HealthReading = {
      ...healthOf(machine(), START),
      cpu: null,
      memory: null,
      disks: [],
      uptimeSeconds: null,
    };
    const book = new EvidenceBook();
    expect(analyze({ health, programs: programsOf(machine(), START), policy, book })).toEqual([]);
    // Nothing is recorded of a part that is not known: only the programs, which were read.
    expect(book.records().filter((record) => record.kind !== 'program')).toEqual([]);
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
          const members = programsOfTarget(draft.target).members;
          expect(members.length).toBeGreaterThan(0);
          for (const member of members) {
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
