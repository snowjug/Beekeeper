/** IPC channel allow-lists of the PC doctor's health view (zod-free: preload scripts import this file). */
import type { WindowRole } from '../../windows';

type Roles = readonly WindowRole[];

export const DOCTOR_INVOKE = {
  /** The figures of this PC now (processors, memory, the drive of Windows, time since a start). Only the page of the settings asks, while it is open. */
  'doctor:live': ['settings'],
  /** One check of this PC, asked for with a click: the findings and the figures in words. Nothing is offered or changed. */
  'doctor:check': ['settings'],
} as const satisfies Record<string, Roles>;
