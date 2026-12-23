/**
 * What the window of each role may change of the settings. The settings window may change all that a change can carry. The
 * other window that has the channel, the onboarding window, may change the fields that its page changes and no others, and of
 * two of them only the values that its page offers: a page that was made to send more, or a message made by hand, changes none
 * of the rest (not the standing instructions, the addresses of the models, the policy of Guardian, nor the choice of a speech
 * engine in the cloud). The type of a change that a page sends is made from its list, so that a field that is not in it does
 * not compile either.
 */
import type { INVOKE_CHANNELS } from './ipc/channels';
import type { Settings, SettingsPatch, SettingsSection } from './settings';
import type { WindowRole } from './windows';

type Changeable = Exclude<SettingsSection, 'hotkeys'>;
type WriteLists = { readonly [S in Changeable]?: readonly (keyof Settings[S])[] };
/** The values that a field may be given, for the fields whose values are not all of them to give. */
type ValueLists = {
  readonly [S in Changeable]?: { readonly [F in keyof Settings[S]]?: readonly Settings[S][F][] };
};

/** The roles that may change the settings but the settings window: one that is given the channel needs a list below. */
type Writer = Exclude<(typeof INVOKE_CHANNELS)['settings:update'][number], 'settings'>;

/** The fields of each section that the page of each window changes. */
export const SETTINGS_WRITES = {
  onboarding: {
    voice: [
      'wakeWord',
      'pushToTalk',
      'ttsEnabled',
      'language',
      'sttEngine',
      'ttsEngine',
      'whisperModel',
    ],
  },
} as const satisfies { readonly [R in Writer]: WriteLists };

/**
 * The values that the page of each window may give to a field of its list when they are not all of them: the welcome page
 * offers the speech engines that run on this PC (Whisper or Vosk to listen, the natural voice or the voice of Windows to
 * speak), and a change to an engine in the cloud (Azure, ElevenLabs) is the settings window's to make, with the key that it
 * needs and the words that tell what leaves this PC. A field that has no list here takes any value that the settings take.
 */
export const SETTINGS_VALUES = {
  onboarding: {
    voice: { sttEngine: ['whisper', 'offline'], ttsEngine: ['natural', 'system'] },
  },
} as const satisfies { readonly [R in Writer]?: ValueLists };

/**
 * What no window may set, whatever its role: the only values that a window may give these fields (a name with no value puts the field back to its default, which is always one of them). The project
 * folder of agents is chosen with a dialog of the main process (`hive:chooseProjectFolder`), so that a page can take it away and nothing more.
 */
export const MAIN_ONLY_VALUES = {
  ai: { developerFolder: [''] },
} as const satisfies ValueLists;

type Element<T> = T extends readonly (infer E)[] ? E : never;
type Listed<R extends Writer> = (typeof SETTINGS_WRITES)[R];

/** What the window of a role may change: the settings window all that a change carries, another the fields of its list. */
export type SettingsPatchFor<R extends WindowRole> = R extends 'settings'
  ? SettingsPatch
  : R extends Writer
    ? {
        [S in keyof Listed<R> & Changeable]?: Partial<
          Pick<Settings[S], Element<Listed<R>[S]> & keyof Settings[S]>
        >;
      }
    : never;

/**
 * The fields of a change, as `section.field`, that the window of `role` may not change. A field is in a change when its name
 * is, whatever its value is: a name with no value puts the field back to its default. A field that the window may change only
 * to some values (see `SETTINGS_VALUES`, and `MAIN_ONLY_VALUES` for every window) is also in the change when its value is not one of them; a name with no value is
 * not, since the default of such a field is one of them. A window that has no list may change none.
 */
export function refusedFields(
  role: WindowRole,
  change: Readonly<Record<string, unknown>>,
): string[] {
  if (role === 'settings') return mainOnly(change);
  const lists: Readonly<Partial<Record<WindowRole, Readonly<Record<string, readonly string[]>>>>> =
    SETTINGS_WRITES;
  const offers: Readonly<
    Partial<
      Record<WindowRole, Readonly<Record<string, Readonly<Record<string, readonly unknown[]>>>>>
    >
  > = SETTINGS_VALUES;
  const allowed: Readonly<Record<string, readonly string[]>> = lists[role] ?? {};
  const refused: string[] = [];
  for (const [section, fields] of Object.entries(change)) {
    if (fields === undefined) continue;
    if (typeof fields !== 'object' || fields === null) {
      refused.push(section);
      continue;
    }
    const names = allowed[section] ?? [];
    const values = offers[role]?.[section] ?? {};
    for (const [field, value] of Object.entries(fields as Record<string, unknown>)) {
      const only = values[field];
      const wrongValue = only !== undefined && value !== undefined && !only.includes(value);
      if (!names.includes(field) || wrongValue) refused.push(`${section}.${field}`);
    }
  }
  return refused;
}

/** The fields of a change that carry a value that only the main process may give them. */
function mainOnly(change: Readonly<Record<string, unknown>>): string[] {
  const held: Readonly<Record<string, Readonly<Record<string, readonly unknown[]>>>> =
    MAIN_ONLY_VALUES;
  return Object.entries(change).flatMap(([section, fields]) => {
    if (typeof fields !== 'object' || fields === null) return [];
    return Object.entries(fields as Record<string, unknown>)
      .filter(([field, value]) => {
        const only = held[section]?.[field];
        return only !== undefined && value !== undefined && !only.includes(value);
      })
      .map(([field]) => `${section}.${field}`);
  });
}
