/**
 * The settings of the PC doctor (HiveDoctor): each has a default, so a settings file from before it loads, and every switch is off until
 * the user turns it on. What a switch means is in the words of its page (Settings > Doctor) and in PRIVACY.md.
 */
import { z } from 'zod';

/** How many days of samples the history keeps: the fewest, the most, and what it keeps when the user does not say. */
export const HISTORY_DAYS = { min: 1, max: 30, fallback: 7 } as const;

export const DoctorSchema = z.object({
  /** The PC doctor itself: its tools for the Queen, its commands and its health page. Nothing of it is offered while this is off. */
  enabled: z.boolean().default(false),
  /**
   * The tests of the internet connection that contact a Microsoft address (the one that Windows itself uses to tell whether you are online).
   * Without them the doctor tells what Windows itself knows of the connection, and sends nothing.
   */
  internetChecks: z.boolean().default(false),
  /** A local record of samples (numbers, and the names of the programs that used the most) from which trends are read. It is deleted from the same page. */
  history: z.boolean().default(false),
  historyDays: z
    .number()
    .int()
    .min(HISTORY_DAYS.min)
    .max(HISTORY_DAYS.max)
    .default(HISTORY_DAYS.fallback),
  /** Watching the PC in the background: samples for the history, and the notices below. */
  monitor: z.boolean().default(false),
  /** A notice when the monitor finds a problem, silent and at most one a day. */
  notify: z.boolean().default(false),
  /** Remembering, on this PC and sealed, which kinds of problem its checks found, to say when one comes back (DO-16). It goes to the model that plans a task with what a check found. */
  remember: z.boolean().default(false),
});

export type DoctorSettings = z.infer<typeof DoctorSchema>;

/** What is really on: a switch that depends on another does nothing while that one is off, whatever it says. */
export interface DoctorSwitches {
  enabled: boolean;
  internetChecks: boolean;
  history: boolean;
  monitor: boolean;
  notify: boolean;
  remember: boolean;
}

export function doctorSwitches(settings: DoctorSettings): DoctorSwitches {
  const { enabled } = settings;
  const monitor = enabled && settings.monitor;
  return {
    enabled,
    internetChecks: enabled && settings.internetChecks,
    history: enabled && settings.history,
    monitor,
    notify: monitor && settings.notify,
    remember: enabled && settings.remember,
  };
}
