/**
 * What the Rust app takes from the TypeScript so that the two cannot drift: who may call which channel, what each window is
 * given of the settings, and the settings' defaults. Written to JSON by generate.mjs; the native CI checks it is current.
 */
import { EVENT_CHANNELS, INVOKE_CHANNELS, keepsBacklog } from '../../src/shared/ipc/channels';
import { SettingsSchema } from '../../src/shared/settings';
import { KEYS_SAVED, SETTINGS_FIELDS } from '../../src/shared/settingsViews';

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
};
