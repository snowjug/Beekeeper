import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, SETTINGS_SECTIONS, type SettingsView } from '@shared/settings';
import {
  isSettingsView,
  KEYS_SAVED,
  SETTINGS_FIELDS,
  viewFor,
  type PartialViewRole,
} from '@shared/settingsViews';
import { WINDOW_ROLES } from '@shared/windows';
import { loadedView, NEVER_GIVEN } from '../support/loadedSettings';
import { property, type Random } from '../support/property';

const PARTIAL_ROLES = WINDOW_ROLES.filter((role): role is PartialViewRole => role !== 'settings');
const NOTHING_READ: readonly PartialViewRole[] = ['edgeGlow', 'worker', 'pin', 'dictation'];

/** The paths of every value that is not an object, as `section.field`; a list is one value. */
function leaves(value: unknown, prefix = ''): string[] {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return [prefix];
  return Object.entries(value).flatMap(([key, inner]) =>
    leaves(inner, prefix === '' ? key : `${prefix}.${key}`),
  );
}

function valueAt(value: unknown, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (inner, key) =>
        typeof inner === 'object' && inner !== null
          ? (inner as Record<string, unknown>)[key]
          : undefined,
      value,
    );
}

/** What the list of a window says it is given, as paths. */
function listedPaths(role: PartialViewRole): string[] {
  const fields: Record<string, readonly string[]> = SETTINGS_FIELDS[role];
  const keys: Partial<Record<PartialViewRole, readonly string[]>> = KEYS_SAVED;
  return [
    ...Object.entries(fields).flatMap(([section, names]) =>
      names.map((name) => `${section}.${name}`),
    ),
    ...(keys[role] ?? []).map((name) => `keysSaved.${name}`),
  ];
}

describe('what each window is given of the settings', () => {
  it('names only fields that the settings have, once each', () => {
    for (const role of PARTIAL_ROLES) {
      const fields: Record<string, readonly string[]> = SETTINGS_FIELDS[role];
      for (const [section, names] of Object.entries(fields)) {
        expect(SETTINGS_SECTIONS as readonly string[]).toContain(section);
        const known = Object.keys(DEFAULT_SETTINGS[section as keyof typeof DEFAULT_SETTINGS]);
        for (const name of names) expect(known, `${role}: ${section}.${name}`).toContain(name);
        expect(new Set(names).size, `${role}: ${section}`).toBe(names.length);
      }
    }
  });

  it.each(PARTIAL_ROLES)(
    'gives the %s window the fields of its list, as they are, and nothing else',
    (role) => {
      const view = loadedView();
      const given = viewFor(role, view);
      expect(leaves(given).sort()).toEqual(listedPaths(role).sort());
      for (const path of listedPaths(role).filter((one) => !one.startsWith('keysSaved.'))) {
        expect(valueAt(given, path), path).toEqual(valueAt(view, path));
      }
    },
  );

  it.each(PARTIAL_ROLES)(
    'gives the %s window no key, no hint of a key, no instruction, no address of a model and no rule of Guardian',
    (role) => {
      const text = JSON.stringify(viewFor(role, loadedView()));
      for (const word of NEVER_GIVEN)
        expect(text.toLowerCase(), word).not.toContain(word.toLowerCase());
    },
  );

  it.each(NOTHING_READ)(
    'gives the %s window, whose page reads none of it, nothing at all',
    (role) => {
      expect(viewFor(role, loadedView())).toEqual({});
    },
  );

  it('gives the phrase that wakes Beekeeper to the welcome window, whose page shows it, and to no other window', () => {
    const view = loadedView();
    expect(view.voice.wakePhrase).not.toBe('');
    for (const role of PARTIAL_ROLES) {
      const text = JSON.stringify(viewFor(role, view));
      expect(text.includes(view.voice.wakePhrase), role).toBe(role === 'onboarding');
    }
  });

  it('gives the welcome window, of the voice, its preferences, the microphone and the phrase, and nothing more', () => {
    expect(Object.keys(viewFor('onboarding', loadedView()).voice).sort()).toEqual([
      'language',
      'micDeviceId',
      'microphoneAllowed',
      'pushToTalk',
      'sttEngine',
      'ttsEnabled',
      'ttsEngine',
      'wakePhrase',
      'wakeWord',
      'whisperModel',
    ]);
  });

  it('gives the settings window the whole view, as it has always had it', () => {
    const view = loadedView();
    expect(viewFor('settings', view)).toEqual(view);
    expect(JSON.stringify(viewFor('settings', view))).toContain('sentinel-llm');
  });

  it('tells the assistant whether the keys of speech and of ElevenLabs are saved as a yes or a no', () => {
    const view = loadedView();
    expect(viewFor('assistant', view).keysSaved).toEqual({ speechKey: true, elevenLabsKey: true });
    view.secrets.speechKey = null;
    expect(viewFor('assistant', view).keysSaved).toEqual({ speechKey: false, elevenLabsKey: true });
    view.secrets.elevenLabsKey = null;
    expect(viewFor('assistant', view).keysSaved).toEqual({
      speechKey: false,
      elevenLabsKey: false,
    });
  });

  it('is a copy: changing what a window was given changes nothing of the settings', () => {
    const view = loadedView();
    const given = viewFor('assistant', view);
    given.voice.ttsRate = 2;
    given.keysSaved.speechKey = false;
    expect(view.voice.ttsRate).toBe(1);
    expect(view.secrets.speechKey).not.toBeNull();
  });

  it('is told apart from the whole view, which is what is checked before a window is given its part', () => {
    const view = loadedView();
    expect(isSettingsView(view)).toBe(true);
    expect(isSettingsView(viewFor('assistant', view))).toBe(false);
    expect(isSettingsView(viewFor('settings', view))).toBe(true);
    expect(isSettingsView({ ...view, secrets: undefined })).toBe(false);
    expect(isSettingsView({ ...view, guardian: null })).toBe(false);
    for (const other of [null, undefined, 'view', 4, [], [view], {}]) {
      expect(isSettingsView(other)).toBe(false);
    }
  });

  /** The same settings with a value of its own in every place: text that says where it stands, numbers and flags at random. */
  function randomView(random: Random): { view: SettingsView; markers: Map<string, string> } {
    const markers = new Map<string, string>();
    const at = (path: string, key: string | number): string =>
      path === '' ? String(key) : `${path}.${key}`;
    const fill = (value: unknown, path: string): unknown => {
      if (typeof value === 'string') {
        const marker = `@@${path}@@`;
        markers.set(path, marker);
        return `${marker}${random.text(0, 6)}`;
      }
      if (typeof value === 'number') return random.int(0, 9999);
      if (typeof value === 'boolean') return random.chance();
      if (Array.isArray(value)) return value.map((inner, index) => fill(inner, at(path, index)));
      if (typeof value === 'object' && value !== null) {
        return Object.fromEntries(
          Object.entries(value).map(([key, inner]) => [key, fill(inner, at(path, key))]),
        );
      }
      return value;
    };
    const view = fill(loadedView(), '') as SettingsView;
    // A key is saved or it is not: which of the two is the choice of the run.
    for (const name of ['speechKey', 'openAiKey', 'elevenLabsKey'] as const) {
      if (random.chance()) view.secrets[name] = null;
    }
    return { view, markers };
  }

  property(
    'hands a window the values of its list as they are, and not a word, number or flag of any other field',
    (random) => {
      const { view, markers } = randomView(random);
      for (const role of PARTIAL_ROLES) {
        const given = viewFor(role, view);
        const listed = listedPaths(role);
        expect(leaves(given).sort()).toEqual(listed.sort());
        const text = JSON.stringify(given);
        for (const [path, marker] of markers) {
          expect(text.includes(marker), `${role} and ${path}`).toBe(listed.includes(path));
        }
        for (const path of listed.filter((one) => !one.startsWith('keysSaved.'))) {
          expect(valueAt(given, path), `${role} and ${path}`).toBe(valueAt(view, path));
        }
      }
      expect(viewFor('assistant', view).keysSaved).toEqual({
        speechKey: view.secrets.speechKey !== null,
        elevenLabsKey: view.secrets.elevenLabsKey !== null,
      });
    },
    { runs: 60 },
  );
});
