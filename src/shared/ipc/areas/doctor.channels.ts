/** IPC channel allow-lists of the PC doctor's health view (zod-free: preload scripts import this file). */
import type { WindowRole } from '../../windows';

type Roles = readonly WindowRole[];

export const DOCTOR_INVOKE = {
  /** The figures of this PC now (processors, memory, the drive of Windows, time since a start). Only the page of the settings asks, while it is open. */
  'doctor:live': ['settings'],
  /** One check of this PC, asked for with a click: the findings and the figures in words. Nothing is offered or changed. */
  'doctor:check': ['settings'],
  /** Whether such a check is under way: it goes on when its page is left or its window closed. */
  'doctor:checkUnderWay': ['settings'],
  /** Waits for the check that is under way, or else gives what the last one found (kept half an hour); null when what it holds was let go meanwhile. */
  'doctor:pendingCheck': ['settings'],
  /** What the doctor remembers of its checks: the kinds of problem and on how many days. */
  'doctor:memory': ['settings'],
  /** Forgets all of it. */
  'doctor:forgetMemory': ['settings'],
  /** Whether a history of how busy this PC is was to be deleted and could not be. */
  'doctor:history': ['settings'],
  /** Tries that deletion again. It does nothing when there is none to finish. */
  'doctor:removeHistory': ['settings'],
} as const satisfies Record<string, Roles>;

export const DOCTOR_EVENTS = {
  /** What the doctor keeps changed (what it remembers, or a history that could not be deleted): the page asks for it again. It carries nothing of it. */
  'doctor:memoryChanged': ['settings'],
} as const satisfies Record<string, Roles>;
