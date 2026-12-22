/**
 * What the history of this PC shows over time (DO-11), said as findings of a check: what kept happening while Beekeeper watched, never a promise of what will.
 */
import type { EvidenceBook } from '@shared/hive/doctor/evidence';
import { formatBytes } from '@shared/hive/doctor/text';
import { TRENDS, type Trends } from '@shared/hive/doctor/trends';
import type { RuleOutput } from './analyze';

const percent = (share: number): string => `${Math.round(share * 100).toString()}%`;

const roughly = (days: number): string =>
  days < 14
    ? `${Math.max(1, Math.round(days)).toString()} ${Math.round(days) <= 1 ? 'day' : 'days'}`
    : `${Math.round(days / 7).toString()} weeks`;

export function trendRules(trends: Trends, at: number, book: EvidenceBook): RuleOutput[] {
  const outputs: RuleOutput[] = [];
  const { day, drive } = trends;
  if (day !== null) {
    const hours = `${Math.round(day.hours).toString()} hours`;
    if (day.memoryShare >= TRENDS.memoryShare) {
      const record = book.cite({
        id: 'trend.memory',
        kind: 'metric',
        label: 'Memory over the last day',
        value: `${TRENDS.memoryHigh.toString()}% full or more in ${percent(day.memoryShare)} of the ${hours} watched`,
        at,
      });
      outputs.push({
        finding: {
          id: 'trend-memory',
          rule: 'trend-memory',
          severity: 'warning',
          title: 'Memory is often almost full',
          summary: `Memory was ${TRENDS.memoryHigh.toString()}% full or more in ${percent(day.memoryShare)} of the ${hours} that Beekeeper watched in the last day.`,
          spoken: 'Over the last day your memory was often almost full.',
          evidence: [record],
        },
        drafts: [],
      });
    }
    if (day.cpuShare !== null && day.cpuShare >= TRENDS.cpuShare) {
      const record = book.cite({
        id: 'trend.cpu',
        kind: 'metric',
        label: 'Processor over the last day',
        value: `${TRENDS.cpuHigh.toString()}% busy or more in ${percent(day.cpuShare)} of the ${hours} watched`,
        at,
      });
      outputs.push({
        finding: {
          id: 'trend-cpu',
          rule: 'trend-cpu',
          severity: 'info',
          title: 'The processor is often busy',
          summary: `The processor was ${TRENDS.cpuHigh.toString()}% busy or more in ${percent(day.cpuShare)} of the ${hours} that Beekeeper watched in the last day.`,
          spoken: 'Over the last day your processor was often busy.',
          evidence: [record],
        },
        drafts: [],
      });
    }
  }
  if (drive !== null) {
    const record = book.cite({
      id: 'trend.drive',
      kind: 'metric',
      label: 'Drive of Windows over time',
      value: `${formatBytes(drive.lostBytes)} less free in ${drive.days.toString()} days of records, ${formatBytes(drive.freeBytes)} free`,
      at,
    });
    outputs.push({
      finding: {
        id: 'trend-disk',
        rule: 'trend-disk',
        severity: 'warning',
        title: 'The drive of Windows is filling up',
        summary: `It lost ${formatBytes(drive.lostBytes)} over ${drive.days.toString()} days of records, usually about ${formatBytes(drive.perDayBytes)} a day. At that rate the ${formatBytes(drive.freeBytes)} that are free are gone in about ${roughly(drive.fullInDays)}. Windows Settings > System > Storage shows what takes the room.`,
        spoken: `The drive of Windows is filling up: at this rate it is full in about ${roughly(drive.fullInDays)}.`,
        evidence: [record],
      },
      drafts: [],
    });
  }
  return outputs;
}
