import { SETTINGS_VIEW_EVENTS, SETTINGS_VIEW_INVOKES } from '@shared/ipc/schemas';
import { isSettingsView, viewFor } from '@shared/settingsViews';
import type { WindowRole } from '@shared/windows';

const INVOKES: readonly string[] = SETTINGS_VIEW_INVOKES;
const EVENTS: readonly string[] = SETTINGS_VIEW_EVENTS;

/** The part of the settings that `role` is given. Anything but the whole view is refused: nothing is handed over unchecked. */
function given(role: WindowRole, value: unknown): unknown {
  if (!isSettingsView(value)) throw new Error('The settings view was expected');
  return viewFor(role, value);
}

/**
 * What is told of the app, as far as the window of `role` is given it: where the data of the user is kept holds their name,
 * and only the settings window shows it. Anything but the information is refused to the others: nothing is handed over unchecked.
 */
function infoFor(role: WindowRole, value: unknown): unknown {
  if (role === 'settings') return value;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('The information about the app was expected');
  }
  const info: Record<string, unknown> = { ...value };
  delete info['userDataPath'];
  return info;
}

/** What the window of `role` is answered on `channel`: what the handler returned, or its part of the settings view or of the app info. */
export function answerFor(channel: string, role: WindowRole, output: unknown): unknown {
  if (channel === 'app:info') return infoFor(role, output);
  return INVOKES.includes(channel) ? given(role, output) : output;
}

/** What the window of `role` is sent on `channel`: the payload, or its part of the settings view. */
export function payloadFor(channel: string, role: WindowRole, payload: unknown): unknown {
  return EVENTS.includes(channel) ? given(role, payload) : payload;
}
