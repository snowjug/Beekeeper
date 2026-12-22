/**
 * The drives and the graphics processor in a check of the PC (DO-02): a note for one that was very busy in the moment measured, the gaps said, and no offer.
 */
import { describe, expect, it } from 'vitest';
import { parseActivity } from '@main/doctor/replies';
import { describeDiagnosis } from '@shared/hive/doctor/describe';
import type { ActivityReading } from '@shared/hive/doctor/readings';
import { machine, setup, START } from './support';

const signal = () => new AbortController().signal;

const reading = (patch: Partial<ActivityReading> = {}): ActivityReading => ({
  at: START,
  windowMs: 1200,
  disks: [
    { disk: 0, drives: ['C:', 'D:'], busyPercent: 97 },
    { disk: 1, drives: [], busyPercent: 89 },
  ],
  gpu: { percent: 96, programs: [{ name: 'game', percent: 93 }] },
  gaps: [],
  ...patch,
});

const check = async (patch: Partial<ActivityReading> | 'gap') => {
  const s = setup(machine({ programs: [] }));
  s.world.override.activity =
    patch === 'gap'
      ? { status: 'gap', gap: { part: 'activity', code: 'timeout' } }
      : { status: 'ok', data: reading(patch) };
  const found = await s.service.diagnose('task:t1', signal());
  if (!found.ok) throw new Error(found.reason);
  return { s, diagnosis: found.diagnosis };
};

describe('the drives and the graphics processor, in a check of the PC', () => {
  it('notes a drive and the graphics processor that were very busy, each with its record, and offers nothing', async () => {
    const { diagnosis } = await check({});
    const busy = diagnosis.findings.filter((one) => /busy/.test(one.rule));

    expect(busy.map((one) => [one.rule, one.severity])).toEqual([
      ['disk-busy', 'info'],
      ['gpu-busy', 'info'],
    ]);
    expect(busy[0]?.summary).toContain('The drive with C: and D: was busy 97% of the time');
    expect(busy[0]?.summary).toContain('in the 1 second that was measured');
    expect(busy[1]?.summary).toContain('mostly by game');
    expect(diagnosis.proposals).toEqual([]);
    expect(diagnosis.evidence.map((one) => one.id)).toEqual(
      expect.arrayContaining(['disk.busy.0', 'gpu.used', 'gpu.prog.game']),
    );
  });

  it('says nothing of what is not busy, and names two programs that would make the same id apart', async () => {
    const quiet = await check({
      disks: [{ disk: 0, drives: ['C:'], busyPercent: 50 }],
      gpu: { percent: 89, programs: [] },
    });
    expect(quiet.diagnosis.findings.filter((one) => /busy/.test(one.rule))).toEqual([]);

    const twins = await check({
      disks: null,
      gpu: {
        percent: 100,
        programs: [
          { name: 'ApplicationRendererWorkerOne', percent: 60 },
          { name: 'ApplicationRendererWorkerTwo', percent: 40 },
        ],
      },
    });
    expect(twins.diagnosis.evidence.filter((one) => one.id.startsWith('gpu.prog.'))).toHaveLength(
      2,
    );
  });

  // c-cor 141559 F1, c-adv 144934 F4: "mostly" only for the program that did at least half of what the graphics processor did.
  it('does not say that a program that used little of the graphics processor was the one', async () => {
    const { diagnosis } = await check({
      disks: null,
      gpu: {
        percent: 99,
        programs: [
          { name: 'notepad', percent: 10 },
          { name: 'paint', percent: 12 },
        ],
      },
    });
    const gpu = diagnosis.findings.find((one) => one.rule === 'gpu-busy');
    expect(gpu?.summary).toContain('including paint at 12%');
    expect(gpu?.summary).not.toContain('mostly');
    expect(gpu?.summary).not.toContain('the one to look at');
    expect(gpu?.spoken).not.toContain('paint');
  });

  it('says what could not be measured, and keeps the rest of the check', async () => {
    const gone = await check('gap');
    expect(describeDiagnosis(gone.diagnosis, 'pc').text).toContain(
      'how busy the drives and the graphics processor are (it took too long)',
    );
    expect(gone.diagnosis.evidence.map((one) => one.id)).toContain('mem.used');

    const part = await check({ gpu: null, gaps: [{ part: 'gpu', code: 'unavailable' }] });
    expect(part.diagnosis.gaps).toContainEqual({ part: 'gpu', code: 'unavailable' });
    expect(part.diagnosis.findings.map((one) => one.rule)).toContain('disk-busy');
  });

  it('is read by a check and not by the measuring that follows a fix', async () => {
    const s = setup();
    const found = await s.service.diagnose('task:t1', signal());
    if (!found.ok) throw new Error(found.reason);
    expect(s.world.reads).toEqual(['health', 'programs', 'activity']);
    s.world.reads.length = 0;

    await s.service.apply('task:t1', 'f1', { signal: signal(), isPrivate: () => false });

    expect(s.world.reads).not.toContain('activity');
    expect(s.world.reads).toContain('health');
  });
});

describe('the reply of the helper', () => {
  const reply = {
    takenAt: START,
    windowMs: 1010,
    disks: [{ disk: 0, drives: ['C:'], busyPercent: 12.5 }],
    gpu: { percent: 40, programs: [{ name: 'C:\\evil path', percent: 30 }] },
    gaps: [],
  };

  it('keeps a program only under a plain name, and refuses a reply that is not of its shape', () => {
    const read = parseActivity(reply, START);
    expect(read).toMatchObject({ status: 'ok', data: { gpu: { percent: 40, programs: [] } } });
    for (const wrong of [
      { ...reply, disks: [{ disk: 0, drives: ['C:\\'], busyPercent: 1 }] },
      { ...reply, disks: [{ disk: 0, drives: ['C:'], busyPercent: 101 }] },
      { ...reply, extra: 1 },
    ]) {
      expect(parseActivity(wrong, START)).toEqual({
        status: 'gap',
        gap: { part: 'activity', code: 'invalid' },
      });
    }
  });
});
