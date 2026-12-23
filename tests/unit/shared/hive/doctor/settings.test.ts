import { describe, expect, it } from 'vitest';
import { doctorSwitches, DoctorSchema, HISTORY_DAYS } from '@shared/hive/doctor/settings';
import {
  applySettingsPatch,
  DEFAULT_SETTINGS,
  parseStoredSettings,
  SettingsPatchSchema,
  SETTINGS_SECTIONS,
} from '@shared/settings';

const OFF = {
  enabled: false,
  internetChecks: false,
  history: false,
  historyDays: 7,
  monitor: false,
  notify: false,
  remember: false,
};

describe('the settings of the doctor', () => {
  it('are all off at first, and keep seven days of history when it is turned on', () => {
    expect(DEFAULT_SETTINGS.doctor).toEqual(OFF);
    expect(HISTORY_DAYS).toEqual({ min: 1, max: 30, fallback: 7 });
  });

  it('are a section of the settings, so that a patch can name them and an old file still loads', () => {
    expect(SETTINGS_SECTIONS).toContain('doctor');
    expect(parseStoredSettings({ general: { theme: 'dark' } }).doctor).toEqual(OFF);
    expect(parseStoredSettings(null).doctor).toEqual(OFF);
  });

  it('keep what was written, and reset only themselves when the section is not what it should be', () => {
    const written = parseStoredSettings({
      doctor: { enabled: true, history: true, historyDays: 14, notify: true },
    }).doctor;
    expect(written).toEqual({
      ...OFF,
      enabled: true,
      history: true,
      historyDays: 14,
      notify: true,
    });

    const broken = parseStoredSettings({
      general: { theme: 'dark' },
      doctor: { enabled: 'yes', historyDays: 99 },
    });
    expect(broken.general.theme).toBe('dark');
    expect(broken.doctor).toEqual(OFF);
  });

  it('are set by a patch that names them, one field at a time, and the others stay as they were', () => {
    const patch = SettingsPatchSchema.parse({ doctor: { enabled: true } });
    expect(patch).toEqual({ doctor: { enabled: true } });
    const on = applySettingsPatch(DEFAULT_SETTINGS, patch);
    expect(on.doctor).toEqual({ ...OFF, enabled: true });
    const more = applySettingsPatch(on, SettingsPatchSchema.parse({ doctor: { historyDays: 30 } }));
    expect(more.doctor).toEqual({ ...OFF, enabled: true, historyDays: 30 });
    // A patch of another section leaves them as they are.
    const other = applySettingsPatch(
      more,
      SettingsPatchSchema.parse({ general: { units: 'imperial' } }),
    );
    expect(other.doctor).toEqual(more.doctor);
  });

  it.each([
    [{ enabled: 1 }],
    [{ enabled: 'yes' }],
    [{ internetChecks: null }],
    [{ history: 'on' }],
    [{ monitor: 0 }],
    [{ notify: [] }],
    [{ historyDays: 0 }],
    [{ historyDays: 31 }],
    [{ historyDays: 2.5 }],
    [{ historyDays: '7' }],
  ])('refuse the patch %j', (doctor) => {
    expect(SettingsPatchSchema.safeParse({ doctor }).success).toBe(false);
  });

  it('drop a field that they do not have, as every section does, and never apply it', () => {
    const patch = SettingsPatchSchema.parse({ doctor: { enabled: true, invented: true } });
    expect(patch).toEqual({ doctor: { enabled: true } });
    expect(applySettingsPatch(DEFAULT_SETTINGS, patch).doctor).toEqual({ ...OFF, enabled: true });
  });

  it('take the edges of the days that the history keeps', () => {
    expect(DoctorSchema.safeParse({ historyDays: 1 }).success).toBe(true);
    expect(DoctorSchema.safeParse({ historyDays: 30 }).success).toBe(true);
    expect(DoctorSchema.safeParse({ historyDays: 0 }).success).toBe(false);
    expect(DoctorSchema.safeParse({ historyDays: 31 }).success).toBe(false);
  });
});

describe('what the switches of the doctor come to', () => {
  const settings = (patch: Partial<typeof OFF>) => DoctorSchema.parse({ ...OFF, ...patch });

  it('is nothing at all while the doctor is off, whatever the other switches say', () => {
    const everything = settings({
      internetChecks: true,
      history: true,
      monitor: true,
      notify: true,
      remember: true,
    });
    expect(doctorSwitches(everything)).toEqual({
      enabled: false,
      internetChecks: false,
      history: false,
      monitor: false,
      notify: false,
      remember: false,
    });
  });

  it('is each switch as it says once the doctor is on, and a notice needs the watch', () => {
    expect(doctorSwitches(settings({ enabled: true }))).toEqual({
      enabled: true,
      internetChecks: false,
      history: false,
      monitor: false,
      notify: false,
      remember: false,
    });
    expect(doctorSwitches(settings({ enabled: true, remember: true })).remember).toBe(true);
    expect(
      doctorSwitches(settings({ enabled: true, internetChecks: true, history: true })),
    ).toMatchObject({ internetChecks: true, history: true, monitor: false });
    // A notice that is switched on while the watch is off is not given: nothing is watching.
    expect(doctorSwitches(settings({ enabled: true, notify: true })).notify).toBe(false);
    expect(doctorSwitches(settings({ enabled: true, monitor: true, notify: true }))).toMatchObject({
      monitor: true,
      notify: true,
    });
  });
});
