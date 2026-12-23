import { describe, expect, it } from 'vitest';
import {
  applyPatch,
  deepEqual,
  isNoopPatch,
  patchOf,
  settingsOf,
} from '@renderer/settings/lib/patch';
import { makeView } from './support';

describe('patchOf', () => {
  it('builds a patch with exactly one key of one section', () => {
    expect(patchOf('general', 'theme', 'dark')).toEqual({ general: { theme: 'dark' } });
    expect(patchOf('voice', 'ttsRate', 1.4)).toEqual({ voice: { ttsRate: 1.4 } });
  });
});

describe('settingsOf', () => {
  it('names each setting that a patch holds by its section and its key', () => {
    expect(settingsOf(patchOf('memory', 'enabled', true))).toEqual(['memory.enabled']);
    expect(settingsOf(patchOf('guardian', 'readOnly', true))).toEqual(['guardian.readOnly']);
    expect(settingsOf(patchOf('workflows', 'enabled', true))).toEqual(['workflows.enabled']);
  });

  it('names every key of every section that the patch holds, and nothing that it does not', () => {
    const named = settingsOf({
      memory: { enabled: true, useWithCloud: false },
      privacy: { saveHistory: false },
      voice: {},
    });
    expect([...named].sort()).toEqual([
      'memory.enabled',
      'memory.useWithCloud',
      'privacy.saveHistory',
    ]);
    expect(settingsOf({})).toEqual([]);
  });
});

describe('applyPatch', () => {
  it('overlays the patch without mutating the original or touching other sections', () => {
    const view = makeView((draft) => {
      draft.secrets.speechKey = '\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u20221a2b';
    });
    const next = applyPatch(view, { general: { theme: 'light' }, privacy: { saveHistory: false } });

    expect(next.general.theme).toBe('light');
    expect(next.general.units).toBe(view.general.units);
    expect(next.privacy.saveHistory).toBe(false);
    expect(next.secrets).toBe(view.secrets);
    expect(next.hotkeys).toBe(view.hotkeys);
    expect(view.general.theme).toBe('system');
    expect(view.privacy.saveHistory).toBe(true);
  });

  it('replaces a nested object as a whole, exactly like the main process does', () => {
    const next = applyPatch(makeView(), {
      general: { weatherLocation: { mode: 'manual', city: 'Oslo' } },
    });
    expect(next.general.weatherLocation).toEqual({ mode: 'manual', city: 'Oslo' });
  });

  it('applies a Guardian patch, replacing the list of app rules as a whole', () => {
    const view = makeView((draft) => {
      draft.guardian.appRules = [{ app: 'notepad', access: 'allow' }];
    });
    const next = applyPatch(view, {
      guardian: { autonomy: 'allow-list', appRules: [{ app: 'chrome', access: 'ask' }] },
    });
    expect(next.guardian.autonomy).toBe('allow-list');
    expect(next.guardian.appRules).toEqual([{ app: 'chrome', access: 'ask' }]);
    expect(next.guardian.readOnly).toBe(false);
    expect(view.guardian.appRules).toEqual([{ app: 'notepad', access: 'allow' }]);
  });

  it('applies a patch of the memory, one switch at a time', () => {
    const view = makeView();
    const on = applyPatch(view, patchOf('memory', 'enabled', true));
    expect(on.memory).toEqual({
      enabled: true,
      useWithCloud: false,
      learn: false,
      suggestions: false,
    });
    const cloud = applyPatch(on, patchOf('memory', 'useWithCloud', true));
    expect(cloud.memory).toEqual({
      enabled: true,
      useWithCloud: true,
      learn: false,
      suggestions: false,
    });
    expect(view.memory).toEqual({
      enabled: false,
      useWithCloud: false,
      learn: false,
      suggestions: false,
    });
  });
});

describe('applyPatch, for the switches of the workflows', () => {
  it('applies one switch at a time, and sends nothing for what is already so', () => {
    const view = makeView();
    expect(view.workflows).toEqual({ enabled: false, history: false, offers: false });
    const on = applyPatch(view, patchOf('workflows', 'enabled', true));
    expect(on.workflows).toEqual({ enabled: true, history: false, offers: false });
    const history = applyPatch(on, patchOf('workflows', 'history', true));
    expect(history.workflows).toEqual({ enabled: true, history: true, offers: false });
    expect(view.workflows.enabled).toBe(false);
    expect(isNoopPatch(on, patchOf('workflows', 'enabled', true))).toBe(true);
    expect(isNoopPatch(view, patchOf('workflows', 'enabled', true))).toBe(false);
  });
});

describe('isNoopPatch', () => {
  const view = makeView((draft) => {
    draft.general.weatherLocation = { mode: 'manual', city: 'Oslo' };
  });

  it.each([
    ['an unchanged primitive', { general: { theme: 'system' } }, true],
    ['a changed primitive', { general: { theme: 'dark' } }, false],
    [
      'an equal nested object',
      { general: { weatherLocation: { city: 'Oslo', mode: 'manual' } } },
      true,
    ],
    [
      'a changed nested object',
      { general: { weatherLocation: { mode: 'manual', city: 'Rome' } } },
      false,
    ],
    ['an empty patch', {}, true],
    ['an empty section', { voice: {} }, true],
    ['an unchanged memory switch', { memory: { enabled: false } }, true],
    ['a changed memory switch', { memory: { enabled: true } }, false],
    ['a changed switch of the use with a cloud model', { memory: { useWithCloud: true } }, false],
  ] as const)('%s', (_name, patch, expected) => {
    expect(isNoopPatch(view, patch)).toBe(expected);
  });
});

describe('deepEqual', () => {
  it('compares primitives, arrays and plain objects structurally', () => {
    expect(deepEqual(1, 1)).toBe(true);
    expect(deepEqual({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toBe(true);
    expect(deepEqual({ a: 1 }, { a: 1, b: undefined })).toBe(false);
    expect(deepEqual([1, 2], [1, 2, 3])).toBe(false);
    expect(deepEqual(null, {})).toBe(false);
    expect(deepEqual([], {})).toBe(false);
  });
});
