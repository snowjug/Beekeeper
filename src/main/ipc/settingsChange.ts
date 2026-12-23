import { refusedFields } from '@shared/settingsWrites';
import type { WindowRole } from '@shared/windows';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The fields, as `section.field`, of what the window of `role` sent on `channel` that it may not change; none for a channel
 * that changes no setting. What is not a change is refused whole.
 */
export function refusedChange(channel: string, role: WindowRole, input: unknown): string[] {
  if (channel !== 'settings:update') return [];
  return isRecord(input) ? refusedFields(role, input) : ['settings'];
}
