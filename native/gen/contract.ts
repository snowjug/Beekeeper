/**
 * What the Rust app takes from the TypeScript so that the two cannot drift: who may call which channel, what each window is
 * given of the settings, and the settings' defaults. Written to JSON by generate.mjs; the native CI checks it is current.
 */
import { EVENT_CHANNELS, INVOKE_CHANNELS, keepsBacklog } from '../../src/shared/ipc/channels';
import { ACCENT_PRESETS } from '../../src/shared/appearance/accent';
import { HTTP_STATUSES, WINDOW_CODES, WINDOW_NAMES, WINDOW_WORDS } from '../../src/shared/failure';
import { SettingsSchema } from '../../src/shared/settings';
import { KEYS_SAVED, SETTINGS_FIELDS } from '../../src/shared/settingsViews';
import {
  ASSISTANT_BAR_WIDTH,
  ASSISTANT_BOTTOM_MARGIN,
  ASSISTANT_MAX_HEIGHT,
  ASSISTANT_WINDOW_PADDING,
} from '../../src/shared/windows';

export default {
  channels: {
    invoke: INVOKE_CHANNELS,
    events: Object.fromEntries(
      Object.entries(EVENT_CHANNELS).map(([channel, roles]) => [
        channel,
        { roles, backlog: keepsBacklog(channel) },
      ]),
    ),
  },
  'settings-views': { fields: SETTINGS_FIELDS, keysSaved: KEYS_SAVED },
  'settings-defaults': SettingsSchema.parse({}),
  // The words that a page may write into the log (failureFromWindow).
  failure: {
    names: [...WINDOW_NAMES],
    codes: [...WINDOW_CODES],
    statuses: [...HTTP_STATUSES],
    words: [...WINDOW_WORDS],
  },
  appearance: {
    accents: Object.fromEntries(Object.entries(ACCENT_PRESETS).map(([id, a]) => [id, a.hex])),
    assistant: {
      width: ASSISTANT_BAR_WIDTH,
      padding: ASSISTANT_WINDOW_PADDING,
      maxHeight: ASSISTANT_MAX_HEIGHT,
      bottomMargin: ASSISTANT_BOTTOM_MARGIN,
    },
  },
};
