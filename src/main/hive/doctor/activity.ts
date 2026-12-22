/**
 * How busy the drives and the graphics processor were in a moment (DO-02). Notes only: one moment says what was, and not that it is always so. Nothing is offered.
 */
import type { EvidenceBook } from '@shared/hive/doctor/evidence';
import type { ActivityReading, DriveActivity } from '@shared/hive/doctor/readings';
import { formatPercent, slug } from '@shared/hive/doctor/text';
import { THRESHOLDS } from '@shared/hive/doctor/thresholds';
import { citeUnder, type RuleOutput } from './analyze';

const moment = (windowMs: number): string =>
  `${Math.max(1, Math.round(windowMs / 1000)).toString()} ${Math.round(windowMs / 1000) <= 1 ? 'second' : 'seconds'}`;

const driveName = (drive: DriveActivity): string =>
  drive.drives.length === 0
    ? 'A drive with no letter'
    : `The drive with ${drive.drives.join(' and ')}`;

export function activityRules(reading: ActivityReading | null, book: EvidenceBook): RuleOutput[] {
  if (reading === null) return [];
  const outputs: RuleOutput[] = [];
  const over = moment(reading.windowMs);
  for (const drive of reading.disks ?? []) {
    if (drive.busyPercent < THRESHOLDS.activity.drive) continue;
    const name = driveName(drive);
    const record = book.cite({
      id: `disk.busy.${drive.disk.toString()}`,
      kind: 'metric',
      label: name,
      value: `${formatPercent(drive.busyPercent)} busy over ${over}`,
      at: reading.at,
    });
    outputs.push({
      finding: {
        id: `disk-busy.${drive.disk.toString()}`,
        rule: 'disk-busy',
        severity: 'info',
        title: 'A drive was very busy',
        summary: `${name} was busy ${formatPercent(drive.busyPercent)} of the time in the ${over} that was measured. A drive that stays busy makes the PC slow: Task Manager > Performance shows whether it is still so, and Processes which program reads or writes a lot.`,
        spoken: 'A drive was very busy just now.',
        evidence: [record],
      },
      drafts: [],
    });
  }
  const gpu = reading.gpu;
  if (gpu !== null && gpu.percent >= THRESHOLDS.activity.gpu) {
    const evidence = [
      book.cite({
        id: 'gpu.used',
        kind: 'metric',
        label: 'Graphics processor',
        value: `${formatPercent(gpu.percent)} busy over ${over}`,
        at: reading.at,
      }),
      ...gpu.programs.map((program) =>
        citeUnder(book, `gpu.prog.${slug(program.name)}`, {
          kind: 'program',
          label: program.name,
          value: `${formatPercent(program.percent)} of the graphics processor`,
          at: reading.at,
        }),
      ),
    ];
    // "Mostly" only for the program with the most, and only when that is at least half of what the processor did (c-cor 141559 F1, c-adv 144934 F4).
    const top = [...gpu.programs].sort((a, b) => b.percent - a.percent)[0];
    const mostly = top !== undefined && top.percent * 2 >= gpu.percent;
    const by =
      top === undefined
        ? ''
        : mostly
          ? `, mostly by ${top.name}`
          : `, including ${top.name} at ${formatPercent(top.percent)}`;
    const next = mostly
      ? 'that program is the one to look at'
      : 'Task Manager > Processes shows what uses it';
    outputs.push({
      finding: {
        id: 'gpu-busy',
        rule: 'gpu-busy',
        severity: 'info',
        title: 'The graphics processor was very busy',
        summary: `The graphics processor was ${formatPercent(gpu.percent)} busy in the ${over} that was measured${by}. That is normal while a game, a video or a 3D program runs; if nothing of the kind is running, ${next}.`,
        spoken: `The graphics processor was very busy just now${mostly ? by : ''}.`,
        evidence,
      },
      drafts: [],
    });
  }
  return outputs;
}
