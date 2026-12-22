/**
 * The check of what runs in the background (DO-07): what is said of the programs without a window, through the tool that the Queen has and the service behind it.
 */
import { describe, expect, it } from 'vitest';
import { EvidenceBook } from '@shared/hive/doctor/evidence';
import { kitOfTool, QUEEN_ONLY_TOOLS } from '@shared/hive/agents/kits';
import { wantsBackground, wantsDoctor } from '@shared/hive/doctor/intent';
import type { BackgroundReading, ProgramReading, ProgramUse } from '@shared/hive/doctor/readings';
import { analyzeBackground } from '@main/hive/doctor/background';
import { BACKGROUND_TOOL, createDoctorTools } from '@main/hive/doctor/tools';
import { queenWorld } from '../agents/support/queen';
import { asks, says, textOf } from '../agents/support/world';
import { START, machine, policy, setup } from './support';

const GIB = 1024 ** 3;

const use = (name: string, over: Partial<ProgramUse> = {}): ProgramUse => ({
  name,
  count: 1,
  cpuPercent: 0,
  workingSetBytes: 0.2 * GIB,
  hasWindow: false,
  members: [{ pid: 10, startedAt: START - 1000, hasWindow: false }],
  membersCut: false,
  ...over,
});

const programs = (list: ProgramUse[]): ProgramReading => ({
  at: START,
  windowMs: 1000,
  cores: 8,
  totalMemoryBytes: 16 * GIB,
  programs: list,
  cut: false,
  gaps: [],
});

const background = (over: Partial<BackgroundReading> = {}): BackgroundReading => ({
  at: START,
  programs: [],
  unread: 0,
  cut: false,
  gaps: [],
  ...over,
});

const run = (list: ProgramUse[], found = background()) => {
  const book = new EvidenceBook();
  const findings = analyzeBackground({
    programs: programs(list),
    background: found,
    policy,
    book,
  }).map((output) => output.finding);
  return { book, findings, rule: (id: string) => findings.find((finding) => finding.id === id) };
};

describe('what is said of the background', () => {
  it('lists the biggest programs that have no window for sure, as a note, and says nothing of one that may have one', () => {
    const { findings, rule } = run([
      use('indexer', { workingSetBytes: 0.5 * GIB }),
      use('chrome', { hasWindow: true, workingSetBytes: 9 * GIB }),
      use('maybe', { unsureWindow: true, workingSetBytes: 8 * GIB }),
    ]);
    expect(findings.map((finding) => [finding.id, finding.severity])).toEqual([
      ['bg-running', 'info'],
    ]);
    expect(rule('bg-running')?.summary).toContain('indexer (512 MB of memory)');
    expect(rule('bg-running')?.summary).not.toMatch(/chrome|maybe/);
  });

  it('tells a program that loads the PC in the background, the ones of Windows and of security too, which it leaves alone', () => {
    const { rule } = run([
      use('updater', { cpuPercent: 35 }),
      use('MsMpEng', { workingSetBytes: 2 * GIB }),
      use('quiet', { cpuPercent: 19, workingSetBytes: 1.2 * GIB }),
    ]);
    const heavy = rule('bg-heavy');
    expect(heavy?.severity).toBe('info');
    expect(heavy?.summary).toBe(
      'updater uses 35% of the processors (in one look of a second); MsMpEng uses 2 GB of memory, which belongs to Windows or your security software and which I leave alone.',
    );
  });

  it('warns only of a file with no signature inside it in a Temp or Downloads folder, says that neither proves anything, and offers nothing', () => {
    const signed = run(
      [],
      background({ programs: [{ name: 'setup', where: 'temp', signature: 'present' }] }),
    );
    expect(signed.rule('bg-unusual')?.severity).toBe('info');
    const unsigned = run(
      [],
      background({
        programs: [
          { name: 'setup', where: 'temp', signature: 'present' },
          { name: 'tool', where: 'downloads', signature: 'absent' },
        ],
      }),
    );
    const found = unsigned.rule('bg-unusual');
    expect(found?.severity).toBe('warning');
    expect(
      found?.summary.startsWith(
        'tool runs from your Downloads folder and it has no signature inside',
      ),
    ).toBe(true);
    expect(found?.summary).toContain('proves no harm');
    expect(found?.summary).not.toMatch(/virus:|malware|malicious/i);
    expect(unsigned.book.get('bg.downloads.tool')?.value).toBe(
      'runs from your Downloads folder; it has no signature inside',
    );
    expect(found).not.toHaveProperty('fixes');
  });
});

describe('the tool of the background', () => {
  it('is for a question of what runs in the background, and not for music or a picture', () => {
    for (const text of [
      'what is running in the background',
      "what's going on in the background",
      'show me the background processes',
      'is something odd running',
      'is anything running in the background',
    ]) {
      expect(wantsBackground(text), text).toBe(true);
      expect(wantsDoctor(text), text).toBe(true);
    }
    for (const text of [
      'play some music in the background',
      'change my background picture',
      'what is running in the background of my phone',
      'is there a virus running in the background',
    ]) {
      expect(wantsBackground(text), text).toBe(false);
    }
  });

  it('is the Queen’s alone, reads the programs and the two folders after asking once, and tells what it saw', async () => {
    expect(QUEEN_ONLY_TOOLS).toContain(BACKGROUND_TOOL);
    expect(kitOfTool(BACKGROUND_TOOL)).toBeNull();
    const s = setup(machine());
    s.world.override.background = {
      status: 'ok',
      data: background({ programs: [{ name: 'tool', where: 'temp', signature: 'absent' }] }),
    };
    const built = queenWorld({
      turns: [asks(BACKGROUND_TOOL, {}), says('Done.')],
      families: [createDoctorTools({ service: s.service, enabled: () => true })],
    });
    await built.say('what is running in the background');
    const told = built.requests.at(-1)?.messages.map(textOf).join('\n') ?? '';
    expect(told).toContain('Background check');
    expect(told).toContain('tool runs from a Temp folder and it has no signature inside');
    expect(s.world.reads).toEqual(['programs', 'background']);
  });

  it('says what could not be read, and never that the background is quiet', async () => {
    const s = setup(machine());
    s.world.override.background = {
      status: 'gap',
      gap: { part: 'background', code: 'unsupported' },
    };
    s.world.override.programs = { status: 'gap', gap: { part: 'programs', code: 'failed' } };
    const result = await s.service.diagnoseBackground(new AbortController().signal);
    expect(result).toMatchObject({
      ok: true,
      diagnosis: {
        findings: [],
        gaps: [
          { part: 'programs', code: 'failed' },
          { part: 'background', code: 'unsupported' },
        ],
      },
    });
  });
});
