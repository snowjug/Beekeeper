/**
 * What the window of each role may change of the settings. The settings window may change all that a change can carry. The
 * other window that has the channel, the onboarding window, may change the fields that its page changes and no others: a page
 * that was made to send more, or a message made by hand, changes none of the rest (not the standing instructions, the
 * addresses of the models, the policy of Guardian). The type of a change that a page sends is made from its list, so that a
 * field that is not in it does not compile either.
 */
import type { INVOKE_CHANNELS } from './ipc/channels';
import type { Settings, SettingsPatch, SettingsSection } from './settings';
import type { WindowRole } from './windows';

type Changeable = Exclude<SettingsSection, 'hotkeys'>;
type WriteLists = { readonly [S in Changeable]?: readonly (keyof Settings[S])[] };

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
 * is, whatever its value is: a name with no value puts the field back to its default. A window that has no list may change none.
 */
export function refusedFields(
  role: WindowRole,
  change: Readonly<Record<string, unknown>>,
): string[] {
  if (role === 'settings') return [];
  const lists: Readonly<Partial<Record<WindowRole, Readonly<Record<string, readonly string[]>>>>> =
    SETTINGS_WRITES;
  const allowed: Readonly<Record<string, readonly string[]>> = lists[role] ?? {};
  const refused: string[] = [];
  for (const [section, fields] of Object.entries(change)) {
    if (fields === undefined) continue;
    if (typeof fields !== 'object' || fields === null) {
      refused.push(section);
      continue;
    }
    const names = allowed[section] ?? [];
    for (const field of Object.keys(fields)) {
      if (!names.includes(field)) refused.push(`${section}.${field}`);
    }
  }
  return refused;
}
