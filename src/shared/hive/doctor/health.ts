/**
 * What the health view of Settings > Doctor shows (UX-14, DO-01): figures that are read every few seconds while it is open, and one check that the user asks for. Types only, for the
 * main process and the page.
 */
import type { Severity } from './findings';

/** The figures that are read while the view is open. */
export interface LiveHealth {
  /** How busy the processors were since the last look, 0 to 100, or null when it cannot be told. */
  cpuPercent: number | null;
  memory: { usedBytes: number; totalBytes: number };
  /** The drive that Windows is on, or null when it could not be read. */
  systemDrive: { name: string; freeBytes: number; totalBytes: number } | null;
  /** Seconds since this PC started. */
  uptimeSeconds: number;
}

export interface HealthCheckFinding {
  severity: Severity;
  title: string;
  summary: string;
}

/** Why the view cannot be shown, or a check was not made. */
export type HealthRefusal = 'off' | 'not-allowed' | 'busy' | 'stopped' | 'failed';

/** What the page of the settings is shown of what the doctor remembers (DO-16). */
export interface DoctorMemoryView {
  /** Off (the switch or the doctor), private (nothing is shown in a private session), unreadable (the file cannot be had), or ready. */
  state: 'off' | 'private' | 'unreadable' | 'ready';
  problems: Array<{ label: string; days: number; lastDay: string }>;
  /** The fixes that were measured to help (ME-06), the last first. */
  helped: Array<{ label: string; program: string; forced: boolean; day: string }>;
}

/** What a look at the figures answers. */
export type LiveAnswer = { ok: true; health: LiveHealth } | { ok: false; reason: HealthRefusal };

/** One check that the user asked for, in words. */
export type HealthCheck =
  | {
      ok: true;
      takenAt: number;
      headline: string;
      findings: HealthCheckFinding[];
      figures: Array<{ label: string; value: string }>;
      /** What could not be read, in words. */
      unread: string[];
    }
  | { ok: false; reason: HealthRefusal };
