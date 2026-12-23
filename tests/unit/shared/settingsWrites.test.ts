import { describe, expect, it } from 'vitest';
import { canInvoke } from '@shared/ipc/channels';
import { DEFAULT_SETTINGS, VoiceSchema } from '@shared/settings';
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

  it('include a project folder that a window names, whatever its role: a folder is chosen with a dialog of the main process, and a window may only take it away', () => {
    expect(refusedFields('settings', { ai: { developerFolder: 'C:\\code' } })).toEqual([
      'ai.developerFolder',
    ]);
    expect(
      refusedFields('settings', { ai: { developerFolder: '', agentDeveloper: true } }),
    ).toEqual([]);
    expect(refusedFields('settings', { ai: { developerFolder: undefined } })).toEqual([]);
    expect(refusedFields('onboarding', { ai: { developerFolder: '' } })).toEqual([
      'ai.developerFolder',
    ]);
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

/**
 * The engines for speech that run on this PC, and the ones that go to a cloud service (with a key of the user's, and words of
 * the settings that say what leaves the PC). Every engine of the settings is one or the other.
 */
const LOCAL_STT = ['whisper', 'offline'];
const CLOUD_STT = ['azure'];
const LOCAL_TTS = ['natural', 'system'];
const CLOUD_TTS = ['elevenlabs', 'azure'];

describe('the values that a window may give to the fields of its list', () => {
  const voice = (fields: Record<string, unknown>): Record<string, unknown> => ({ voice: fields });

  it('are told for every speech engine of the settings as one that runs on this PC or one that goes to the cloud: a new engine is a decision, and not a default', () => {
    expect([...LOCAL_STT, ...CLOUD_STT].sort()).toEqual(
      [...VoiceSchema.shape.sttEngine.unwrap().options].sort(),
    );
    expect([...LOCAL_TTS, ...CLOUD_TTS].sort()).toEqual(
      [...VoiceSchema.shape.ttsEngine.unwrap().options].sort(),
    );
  });

  it('are, for the onboarding window, the engines that run on this PC, to listen and to speak', () => {
    for (const sttEngine of LOCAL_STT) {
      for (const ttsEngine of LOCAL_TTS) {
        expect(
          refusedFields('onboarding', voice({ sttEngine, ttsEngine })),
          `${sttEngine} and ${ttsEngine}`,
        ).toEqual([]);
      }
    }
  });

  it.each(CLOUD_STT)('are not %s, to listen with, for the onboarding window', (engine) => {
    expect(refusedFields('onboarding', voice({ sttEngine: engine }))).toEqual(['voice.sttEngine']);
  });

  it.each(CLOUD_TTS)('are not %s, to speak with, for the onboarding window', (engine) => {
    expect(refusedFields('onboarding', voice({ ttsEngine: engine }))).toEqual(['voice.ttsEngine']);
  });

  it('name the field of the engine, and no other of the page, when a change has both', () => {
    expect(
      refusedFields('onboarding', {
        voice: { wakeWord: true, ttsEngine: 'azure', language: 'hi' },
        ai: { instructions: 'be brief' },
      }),
    ).toEqual(['voice.ttsEngine', 'ai.instructions']);
  });

  it('leave a field that is named with no value to its default, which is an engine that runs on this PC', () => {
    expect(
      refusedFields('onboarding', voice({ sttEngine: undefined, ttsEngine: undefined })),
    ).toEqual([]);
    expect(LOCAL_STT).toContain(DEFAULT_SETTINGS.voice.sttEngine);
    expect(LOCAL_TTS).toContain(DEFAULT_SETTINGS.voice.ttsEngine);
  });

  it.each([5, null, '', 'Azure', ' whisper', 'whisper ', true, {}, ['whisper']])(
    'are not taken for %j, which is no engine at all, for either field',
    (value) => {
      expect(refusedFields('onboarding', voice({ sttEngine: value, ttsEngine: value }))).toEqual([
        'voice.sttEngine',
        'voice.ttsEngine',
      ]);
    },
  );

  it('are all of them for the settings window: the engines in the cloud are its to choose', () => {
    for (const sttEngine of [...LOCAL_STT, ...CLOUD_STT]) {
      for (const ttsEngine of [...LOCAL_TTS, ...CLOUD_TTS]) {
        expect(refusedFields('settings', voice({ sttEngine, ttsEngine }))).toEqual([]);
      }
    }
  });

  it('leave the fields of the page that have no list of values free for any value that the settings take', () => {
    expect(
      refusedFields('onboarding', voice({ language: 'hi', whisperModel: 'base', wakeWord: true })),
    ).toEqual([]);
  });

  property(
    'are refused for an engine field exactly when its value is one that goes to the cloud, whichever engines a change carries',
    (random) => {
      const fields: Record<string, unknown> = {};
      const cloud: string[] = [];
      if (random.chance()) {
        const engine = random.pick([...LOCAL_STT, ...CLOUD_STT]);
        fields['sttEngine'] = engine;
        if (CLOUD_STT.includes(engine)) cloud.push('voice.sttEngine');
      }
      if (random.chance()) {
        const engine = random.pick([...LOCAL_TTS, ...CLOUD_TTS]);
        fields['ttsEngine'] = engine;
        if (CLOUD_TTS.includes(engine)) cloud.push('voice.ttsEngine');
      }
      expect(refusedFields('onboarding', voice(fields))).toEqual(cloud);
    },
  );
});
