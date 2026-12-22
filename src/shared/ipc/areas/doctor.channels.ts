/** IPC channel allow-lists of the PC doctor's health view (zod-free: preload scripts import this file). */
import type { WindowRole } from '../../windows';

type Roles = readonly WindowRole[];

export const DOCTOR_INVOKE = {
  /** The figures of this PC now (processors, memory, the drive of Windows, time since a start). Only the page of the settings asks, while it is open. */
  'doctor:live': ['settings'],
  /** One check of this PC, asked for with a click: the findings and the figures in words. Nothing is offered or changed. */
  'doctor:check': ['settings'],
  /** What the doctor remembers of its checks: the kinds of problem and on how many days. */
  'doctor:memory': ['settings'],
  /** Forgets all of it. */
  'doctor:forgetMemory': ['settings'],
} as const satisfies Record<string, Roles>;

export const DOCTOR_EVENTS = {
  /** What the doctor remembers changed: the page asks for it again. It carries nothing of it. */
  'doctor:memoryChanged': ['settings'],
} as const satisfies Record<string, Roles>;
