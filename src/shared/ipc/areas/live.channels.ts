/** IPC channel allow-lists of a live conversation (zod-free: preload scripts import this file). */
import type { WindowRole } from '../../windows';

type Roles = readonly WindowRole[];

export const LIVE_INVOKE = {
  /** Whether one can start, and where the microphone's sound would go. The settings window shows it too. */
  'live:status': ['assistant', 'settings'],
  'live:start': ['assistant'],
  'live:audio': ['assistant'],
  'live:played': ['assistant'],
  'live:speech': ['assistant'],
  'live:stop': ['assistant'],
} as const satisfies Record<string, Roles>;

export const LIVE_EVENTS = {
  'live:event': ['assistant'],
} as const satisfies Record<string, Roles>;
