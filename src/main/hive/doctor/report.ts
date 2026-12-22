/**
 * The diagnostic report that the user may save (DO-15): the checks that the doctor made for the request and the fixes that it carried out, in the same plain words as they were told,
 * each in a block of its own so that nothing in them is read as Markdown. Pure: what goes in is what was found, and the report says that it is a record and no proof.
 */
import { describeDiagnosis, type CheckSubject } from '@shared/hive/doctor/describe';
import type { Diagnosis } from '@shared/hive/doctor/findings';

export interface CheckRecord {
  subject: CheckSubject;
  /** The part that the check was about, when it has parts (a check of the services), or empty. */
  topic: string;
  /** Epoch milliseconds when it was made. */
  at: number;
  diagnosis: Diagnosis;
  /** When the diagnosis was told with what is remembered: whether that was forgotten since, and the check without it. */
  memory?: { changed: () => boolean; plain: Diagnosis };
}

export interface FixRecord {
  title: string;
  at: number;
  /** What was told of it: what was done, and whether it was seen to help. */
  text: string;
}

export interface ReportContent {
  checks: readonly CheckRecord[];
  fixes: readonly FixRecord[];
}

const two = (value: number): string => value.toString().padStart(2, '0');

/** "2026-12-22 06:40", in the time of this PC. */
export function localStamp(at: number): string {
  const date = new Date(at);
  return `${date.getFullYear().toString()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`;
}

/** The name of the file of a report made now: no two made in different seconds have the same one. */
export function reportName(at: number): string {
  const date = new Date(at);
  return `Beekeeper report ${localStamp(at).replace(':', '')}${two(date.getSeconds())}.md`;
}

/** The text in a block that nothing in it can end: the fence is longer than any run of backticks in it. */
function block(text: string): string {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((run) => run[0].length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}text\n${text}\n${fence}`;
}

/** What a check told, without the ids of the offers: they mean something only in the request that made them. */
function told(record: CheckRecord): string {
  const { diagnosis } = record;
  return describeDiagnosis(
    {
      ...diagnosis,
      findings: diagnosis.findings.map((finding) => ({ ...finding, fixes: [] })),
      proposals: [],
    },
    record.subject,
  ).text;
}

export function buildReport(content: ReportContent, madeAt: number): string {
  const parts: string[] = [
    '# Beekeeper diagnostic report',
    `Made on ${localStamp(madeAt)}. A record of what Beekeeper read on this PC for one request, and of the fixes that it carried out when you agreed. It says what was read and is not proof of what is wrong. It can hold the names of programs and services of this PC: look at it before you send it to anyone.`,
  ];
  for (const record of [...content.checks].sort((a, b) => a.at - b.at)) {
    const topic = record.topic === '' || record.topic === 'all' ? '' : ` (${record.topic})`;
    parts.push(`## Check${topic}, ${localStamp(record.at)}`, block(told(record)));
  }
  if (content.fixes.length > 0) {
    parts.push('## Fixes that were carried out');
    for (const fix of content.fixes) {
      parts.push(`### ${localStamp(fix.at)}`, block(`${fix.title}\n\n${fix.text}`));
    }
  }
  return `${parts.join('\n\n')}\n`;
}
