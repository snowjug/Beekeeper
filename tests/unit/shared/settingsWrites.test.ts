import { describe, expect, it } from 'vitest';
import { canInvoke } from '@shared/ipc/channels';
import { DEFAULT_SETTINGS } from '@shared/settings';
import { SETTINGS_FIELDS } from '@shared/settingsViews';
import { refusedFields, SETTINGS_WRITES } from '@shared/settingsWrites';
import { WINDOW_ROLES } from '@shared/windows';
import { CHANGEABLE_FIELDS, changeOf } from '../support/loadedSettings';
import { property } from '../support/property';

/** What the page of the onboarding window changes: its voice preferences (useSettings.ts), and not the microphone. */
const OF_ONBOARDING = [
  'voice.wakeWord',
  'voice.pushToTalk',
  'voice.ttsEnabled',
  'voice.language',
  'voice.sttEngine',
  'voice.ttsEngine',
  'voice.whisperModel',
];

const LISTS: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> =
  SETTINGS_WRITES;
const READS: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> =
  SETTINGS_FIELDS;
const DEFAULTS: Readonly<Record<string, Readonly<Record<string, unknown>>>> = DEFAULT_SETTINGS;

function pathsOf(role: string): string[] {
  return Object.entries(LISTS[role] ?? {}).flatMap(([section, names]) =>
    names.map((name) => `${section}.${name}`),
  );
}

describe('what each window may change of the settings', () => {
  it('has a list for every window that has the channel but the settings window, and for no other', () => {
    const writers = WINDOW_ROLES.filter(
      (role) => role !== 'settings' && canInvoke(role, 'settings:update'),
    );
    expect(Object.keys(SETTINGS_WRITES).sort()).toEqual([...writers].sort());
  });

  it('names only fields that a change can carry, once each', () => {
    for (const role of Object.keys(SETTINGS_WRITES)) {
      const listed = pathsOf(role);
      expect(new Set(listed).size, role).toBe(listed.length);
      for (const path of listed) {
        const [section = '', field = ''] = path.split('.');
        expect(Object.keys(DEFAULTS[section] ?? {}), `${role}: ${path}`).toContain(field);
        expect(CHANGEABLE_FIELDS, `${role}: ${path}`).toContain(path);
      }
    }
  });

  it('lists nothing that the page of the window does not read: it changes what it shows', () => {
    for (const role of Object.keys(SETTINGS_WRITES)) {
      for (const [section, names] of Object.entries(LISTS[role] ?? {})) {
        for (const name of names) {
          expect(READS[role]?.[section] ?? [], `${role}: ${section}.${name}`).toContain(name);
        }
      }
    }
  });

  it('is, for the onboarding window, the voice preferences of its page and nothing else', () => {
    expect(pathsOf('onboarding').sort()).toEqual([...OF_ONBOARDING].sort());
  });
});

describe('the fields of a change that a window may not change', () => {
  it('are none for the settings window, whatever the change carries, also a field named with no value', () => {
    expect(refusedFields('settings', changeOf(CHANGEABLE_FIELDS))).toEqual([]);
    expect(refusedFields('settings', { guardian: { appRules: undefined } })).toEqual([]);
  });

  it('are, for the onboarding window, every field that a change can carry but the ones of its page', () => {
    expect(refusedFields('onboarding', changeOf(OF_ONBOARDING))).toEqual([]);
    expect(refusedFields('onboarding', changeOf(CHANGEABLE_FIELDS))).toEqual(
      CHANGEABLE_FIELDS.filter((path) => !OF_ONBOARDING.includes(path)),
    );
    for (const path of CHANGEABLE_FIELDS) {
      expect(refusedFields('onboarding', changeOf([path])), path).toEqual(
        OF_ONBOARDING.includes(path) ? [] : [path],
      );
    }
  });

  it('include a field that is named with no value, since that puts it back to its default', () => {
    expect(refusedFields('onboarding', { guardian: { appRules: undefined } })).toEqual([
      'guardian.appRules',
    ]);
    expect(refusedFields('onboarding', { voice: { wakeWord: undefined } })).toEqual([]);
  });

  it('include a section that is not a set of fields, and leave out one that has no field or is not given', () => {
    expect(refusedFields('onboarding', { voice: true })).toEqual(['voice']);
    expect(refusedFields('onboarding', { voice: null })).toEqual(['voice']);
    expect(refusedFields('onboarding', { ai: {}, voice: undefined })).toEqual([]);
  });

  it.each(WINDOW_ROLES.filter((role) => role !== 'settings' && role !== 'onboarding'))(
    'are all of them for the %s window, which has no list',
    (role) => {
      expect(refusedFields(role, changeOf(CHANGEABLE_FIELDS))).toEqual([...CHANGEABLE_FIELDS]);
    },
  );

  property(
    'are the fields outside the list of the window, whichever fields a change carries',
    (random) => {
      const carried = random.list(0, 12, () => random.pick(CHANGEABLE_FIELDS));
      const change = changeOf(carried);
      const outside = Object.entries(change).flatMap(([section, values]) =>
        Object.keys(values)
          .map((field) => `${section}.${field}`)
          .filter((path) => !OF_ONBOARDING.includes(path)),
      );
      expect(refusedFields('onboarding', change)).toEqual(outside);
      expect(refusedFields('settings', change)).toEqual([]);
    },
  );
});
