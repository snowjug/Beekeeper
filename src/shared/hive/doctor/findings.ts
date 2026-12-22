/** What the doctor says it found: findings that cite their evidence, and the diagnosis that holds them. */
import type { EvidenceRecord } from './evidence';
import type { ProposalView } from './fixes';
import type { Gap } from './readings';

export const SEVERITIES = ['info', 'warning', 'problem'] as const;
export type Severity = (typeof SEVERITIES)[number];

/** The rules of the doctor: a closed list that grows with its slices. */
export const RULES = [
  'memory-full',
  'cpu-busy',
  'disk-low',
  'restart-due',
  'net-offline',
  'net-no-address',
  'net-no-internet',
  'net-no-dns',
  'net-proxy',
  'net-link-slow',
  'net-portal',
  'net-router-silent',
  'net-dns-failing',
  'net-web-failed',
  'net-slow',
  'net-verdict-differs',
  'ev-unexpected-shutdown',
  'ev-bugcheck',
  'ev-disk-failing',
  'ev-disk-retries',
  'ev-hardware-errors',
  'ev-hardware-corrected',
  'ev-display-reset',
  'ev-low-memory',
  'ev-cpu-limited',
  'ev-update-failing',
  'startup-many',
  'startup-optional',
  'sv-core',
  'sv-stopped',
  'sv-disabled',
  'sv-dependency',
  'sv-failures',
  'sv-failures-other',
  'ap-crashes',
  'ap-hangs',
  'ap-many',
  'bg-unusual',
  'bg-heavy',
  'bg-running',
  'trend-memory',
  'trend-cpu',
  'trend-disk',
  'disk-busy',
  'gpu-busy',
] as const;
export type RuleId = (typeof RULES)[number];

export function severityRank(severity: Severity): number {
  return SEVERITIES.indexOf(severity);
}

export interface Finding {
  /** The rule, or the rule and what it is about. */
  id: string;
  rule: RuleId;
  severity: Severity;
  /** One line: "Memory is almost full". */
  title: string;
  /** One or two plain sentences with the numbers. */
  summary: string;
  /** The same for a voice: shorter, with no abbreviation and no id, and with the one thing that matters first. */
  spoken: string;
  /** The ids of the records that led to it: at least one, and every one is in the evidence of the diagnosis. */
  evidence: string[];
  /** The ids of the fixes that are offered for it. */
  fixes: string[];
}

export interface Diagnosis {
  id: string;
  /** Epoch milliseconds when the PC was read. */
  takenAt: number;
  /** The most serious first. */
  findings: Finding[];
  /** What the findings cite, and the figures that were read besides, in the order that they were made. */
  evidence: EvidenceRecord[];
  proposals: ProposalView[];
  /** What could not be read. */
  gaps: Gap[];
}
