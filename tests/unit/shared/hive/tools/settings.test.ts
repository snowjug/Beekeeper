import { describe, expect, it } from 'vitest';
import {
  applySettingsPatch,
  DEFAULT_SETTINGS,
  parseStoredSettings,
  SettingsPatchSchema,
  SETTINGS_SECTIONS,
} from '@shared/settings';
import { TOOLS_SWITCHES } from '@shared/hive/tools/settings';

const SWITCHES_OFF = Object.fromEntries(TOOLS_SWITCHES.map((name) => [name, false]));
const ALL_OFF = { ...SWITCHES_OFF, downloadRules: [] };

describe('the switches of the everyday tools', () => {
  it('are all off in a fresh install and in a settings file from before they existed', () => {
    expect(DEFAULT_SETTINGS.tools).toEqual(ALL_OFF);
    expect(parseStoredSettings({}).tools).toEqual(ALL_OFF);
    expect(parseStoredSettings({ general: { theme: 'dark' } }).tools).toEqual(ALL_OFF);
    // An old file with every other section still loads as it was written.
    expect(parseStoredSettings({ general: { theme: 'dark' } }).general.theme).toBe('dark');
  });

  it('have one switch for each thing that the tools may do, and keep what the user switched on', () => {
    expect([...TOOLS_SWITCHES].sort()).toEqual(
      [
        'clipboardAi',
        'clipboardHistory',
        'clipboardKeepOnDisk',
        'cloudText',
        'fileChanges',
        'files',
        'focus',
        'routines',
        'windows',
        'workspaces',
      ].sort(),
    );
    const stored = parseStoredSettings({ tools: { files: true, focus: true } }).tools;
    expect(stored).toEqual({ ...ALL_OFF, files: true, focus: true });
  });

  it('reset only their own section when what was written is not a switch', () => {
    const stored = parseStoredSettings({
      general: { theme: 'light' },
      tools: { files: 'yes', windows: true },
    });
    expect(stored.tools).toEqual(ALL_OFF);
    expect(stored.general.theme).toBe('light');
  });

  it('are set by a patch that names them, and nothing else changes', () => {
    const patch = SettingsPatchSchema.parse({ tools: { clipboardHistory: true } });
    expect(patch).toEqual({ tools: { clipboardHistory: true } });
    const next = applySettingsPatch(DEFAULT_SETTINGS, patch);
    expect(next.tools).toEqual({ ...ALL_OFF, clipboardHistory: true });
    expect(next.memory).toEqual(DEFAULT_SETTINGS.memory);
    // Another section's patch leaves them as they were.
    const kept = applySettingsPatch(next, SettingsPatchSchema.parse({ memory: { enabled: true } }));
    expect(kept.tools.clipboardHistory).toBe(true);
  });

  it('refuse a patch with a value that is no switch, or a switch that does not exist', () => {
    expect(SettingsPatchSchema.safeParse({ tools: { files: 1 } }).success).toBe(false);
    expect(SettingsPatchSchema.safeParse({ tools: { files: 'on' } }).success).toBe(false);
    // A patch is a closed object: a name that is not a section is refused, so a typo cannot be written.
    expect(SettingsPatchSchema.safeParse({ tool: { files: true } }).success).toBe(false);
  });

  it('are a section that is listed, so that a bad value in it is reset on its own', () => {
    expect(SETTINGS_SECTIONS).toContain('tools');
  });
});

describe('the rules for sorting the Downloads folder', () => {
  const invoices = { folder: 'Invoices', extensions: ['pdf'], nameContains: ['invoice'] };

  it('are none in a fresh install, and are not a switch', () => {
    expect(DEFAULT_SETTINGS.tools.downloadRules).toEqual([]);
    expect(parseStoredSettings({}).tools.downloadRules).toEqual([]);
    expect(TOOLS_SWITCHES).not.toContain('downloadRules');
    expect(TOOLS_SWITCHES).toContain('fileChanges');
  });

  it('are kept as they were written, and the switches are kept with them', () => {
    const stored = parseStoredSettings({
      tools: { fileChanges: true, downloadRules: [invoices] },
    }).tools;
    expect(stored.downloadRules).toEqual([invoices]);
    expect(stored.fileChanges).toBe(true);
    expect(stored.files).toBe(false);
  });

  it('are set whole by a patch that names them, and nothing else changes', () => {
    const patch = SettingsPatchSchema.parse({ tools: { downloadRules: [invoices] } });
    expect(patch).toEqual({ tools: { downloadRules: [invoices] } });
    const next = applySettingsPatch(DEFAULT_SETTINGS, patch);
    expect(next.tools).toEqual({ ...ALL_OFF, downloadRules: [invoices] });
    const cleared = applySettingsPatch(
      next,
      SettingsPatchSchema.parse({ tools: { downloadRules: [] } }),
    );
    expect(cleared.tools.downloadRules).toEqual([]);
    const turned = applySettingsPatch(next, SettingsPatchSchema.parse({ tools: { files: true } }));
    expect(turned.tools.downloadRules).toEqual([invoices]);
  });

  it('refuse a patch with a rule that is none: a path, a rule that says nothing, twenty-one of them', () => {
    const refused = (rules: unknown): boolean =>
      !SettingsPatchSchema.safeParse({ tools: { downloadRules: rules } }).success;
    expect(refused([{ folder: '..\\Elsewhere', extensions: ['pdf'] }])).toBe(true);
    expect(refused([{ folder: 'Everything' }])).toBe(true);
    expect(refused('Invoices')).toBe(true);
    const many = Array.from({ length: 21 }, (_, n) => ({ ...invoices, folder: `F${String(n)}` }));
    expect(refused(many)).toBe(true);
    expect(refused(many.slice(0, 20))).toBe(false);
  });

  it('reset their own section, and no other, when a stored rule is bad', () => {
    const stored = parseStoredSettings({
      general: { theme: 'light' },
      tools: { files: true, downloadRules: [{ folder: 'a/b', extensions: ['pdf'] }] },
    });
    expect(stored.tools).toEqual(ALL_OFF);
    expect(stored.general.theme).toBe('light');
  });
});
