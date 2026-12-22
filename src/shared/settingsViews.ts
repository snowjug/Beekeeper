/**
 * What each window is given of the settings. The settings window is given all of it. Every other window is given the
 * fields that its page reads and nothing else: the settings hold the standing instructions, the addresses of the models,
 * the allow-list of Guardian, the weather location and the folders of the user, and a page that shows none of these has
 * no use for them, nor for the hint of a key. The lists below are the one place that says what a page reads. The type that
 * a page is given is made from its list, so that reading a field that is not in it does not compile.
 */
import { SETTINGS_SECTIONS } from './settings';
import type { SecretsView, Settings, SettingsSection, SettingsView } from './settings';
import type { WindowRole } from './windows';

/** Every window but the settings window is given a part of the settings. */
export type PartialViewRole = Exclude<WindowRole, 'settings'>;

type Plain<Section> = {
  [K in keyof Section]: Section[K] extends string | number | boolean ? K : never;
}[keyof Section];
/** A list names fields that hold a text, a number or a flag: what is a list or a group of fields is not handed over whole. */
type FieldLists = { readonly [S in SettingsSection]?: readonly Plain<Settings[S]>[] };
type KeyNames = readonly (keyof Omit<SecretsView, 'llmKeys'>)[];

/** The fields of each section that the page of each window reads. */
export const SETTINGS_FIELDS = {
  assistant: {
    voice: [
      'microphoneAllowed',
      'ttsEnabled',
      'ttsVoiceUri',
      'ttsRate',
      'pushToTalk',
      'earcons',
      'bargeIn',
      'liveConversation',
      'sttEngine',
      'ttsEngine',
      'whisperModel',
      'micDeviceId',
      'elevenLabsVoiceId',
      'azureVoice',
    ],
    hotkeys: ['assistant'],
    ai: ['useAzureSpeech'],
    // The card that points out what was noticed (ME-14) goes when one of these is turned off.
    memory: ['learn', 'suggestions'],
    // The bar lists matches as the person types only while this is on (TO-01).
    tools: ['palette'],
  },
  circle: { voice: ['ttsEngine', 'ttsVoiceUri', 'ttsRate'] },
  studio: { capture: ['shutterSound'], voice: ['earcons'] },
  onboarding: {
    voice: [
      'microphoneAllowed',
      'micDeviceId',
      'wakeWord',
      'wakePhrase',
      'pushToTalk',
      'ttsEnabled',
      'language',
      'sttEngine',
      'ttsEngine',
      'whisperModel',
    ],
    hotkeys: ['assistant', 'circle', 'capture', 'dictation'],
  },
  edgeGlow: {},
  worker: {},
  pin: {},
  dictation: {},
} as const satisfies { readonly [R in PartialViewRole]: FieldLists };

/**
 * The keys of which a window is told whether there is one, as a yes or a no: its page decides by that whether a service
 * can be used, and shows no hint of the key.
 */
export const KEYS_SAVED = {
  assistant: ['speechKey', 'elevenLabsKey'],
} as const satisfies { readonly [R in PartialViewRole]?: KeyNames };

type Element<T> = T extends readonly (infer E)[] ? E : never;
type Listed<R extends PartialViewRole> = (typeof SETTINGS_FIELDS)[R];
type Fields<R extends PartialViewRole> = {
  [S in keyof Listed<R> & SettingsSection]: Pick<
    Settings[S],
    Element<Listed<R>[S]> & keyof Settings[S]
  >;
};
type Saved<R extends PartialViewRole> = R extends keyof typeof KEYS_SAVED
  ? { keysSaved: { [K in Element<(typeof KEYS_SAVED)[R]> & string]: boolean } }
  : unknown;

/** What the window of a role is given of the settings. */
export type SettingsViewFor<R extends WindowRole> = R extends 'settings'
  ? SettingsView
  : R extends PartialViewRole
    ? Fields<R> & Saved<R>
    : never;

function narrow(role: WindowRole, view: SettingsView): unknown {
  if (role === 'settings') return view;
  const lists: FieldLists = SETTINGS_FIELDS[role];
  const given: Record<string, unknown> = {};
  for (const section of SETTINGS_SECTIONS) {
    const names = lists[section];
    if (names === undefined) continue;
    const source = view[section] as unknown as Record<string, unknown>;
    const part: Record<string, unknown> = {};
    for (const name of names) part[String(name)] = source[String(name)];
    given[section] = part;
  }
  const keys: { readonly [R in PartialViewRole]?: KeyNames } = KEYS_SAVED;
  const saved = keys[role];
  if (saved !== undefined) {
    given['keysSaved'] = Object.fromEntries(
      saved.map((name) => [name, view.secrets[name] !== null]),
    );
  }
  return given;
}

/** The part of the settings that the window of `role` is given: the settings window the view itself, every other a new object. */
export function viewFor<R extends WindowRole>(role: R, view: SettingsView): SettingsViewFor<R> {
  return narrow(role, view) as SettingsViewFor<R>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Whether a value is the whole settings view, which is what `viewFor` takes. */
export function isSettingsView(value: unknown): value is SettingsView {
  return (
    isRecord(value) &&
    isRecord(value['secrets']) &&
    SETTINGS_SECTIONS.every((section) => isRecord(value[section]))
  );
}
