import { describe, expect, it } from 'vitest';
import {
  EVENT_AREAS,
  EVENT_LEVELS,
  PROVIDER_SHAPE,
  WATCHED_PROVIDERS,
  takesLevel,
  watchedEvent,
  watchedPairs,
  watchedProvider,
} from '@shared/hive/doctor/events';
import {
  CAUSE_ADVICE,
  STOP_CAUSES,
  STOP_CODES,
  normalStopCode,
  stopCodeOf,
} from '@shared/hive/doctor/stopcodes';

describe('the table of what the doctor looks for in the system log', () => {
  it('names each provider once, in a plain shape, and each id once for its provider', () => {
    const names = WATCHED_PROVIDERS.map((watched) => watched.provider.toLowerCase());
    expect(new Set(names).size).toBe(names.length);
    for (const watched of WATCHED_PROVIDERS) {
      expect(watched.provider, watched.provider).toMatch(PROVIDER_SHAPE);
      const ids = watched.events.map((event) => event.id);
      expect(new Set(ids).size, watched.provider).toBe(ids.length);
      for (const event of watched.events) {
        expect(Number.isInteger(event.id) && event.id > 0 && event.id < 65536).toBe(true);
        expect(EVENT_AREAS).toContain(event.area);
        expect(event.levels.length).toBeGreaterThan(0);
        for (const level of event.levels) expect(EVENT_LEVELS).toContain(level);
      }
    }
  });

  it('is small: the log is asked once for each id, which is the budget of the check, and no provider is asked for more than its share of ids', () => {
    expect(WATCHED_PROVIDERS.length).toBeLessThanOrEqual(16);
    for (const watched of WATCHED_PROVIDERS) expect(watched.events.length).toBeLessThanOrEqual(8);
    expect(watchedPairs().length).toBeLessThanOrEqual(24);
  });

  it('has every area, so that no rule is left without a pair that could feed it', () => {
    const areas = new Set(watchedPairs().map((pair) => pair.area));
    expect([...areas].sort()).toEqual([...EVENT_AREAS].sort());
  });

  // c-win F2 (P1): event 15 is "the device is not ready for access yet" and is no retry; event 51 is an error during a paging operation (what a failing drive or a cable does).
  it('keeps a drive that is not ready (disk 15) out of the table, and a paging error (disk 51) with the signs of a failing drive and not with the retries', () => {
    expect(watchedEvent('disk', 15)).toBeUndefined();
    expect(watchedEvent('disk', 51)).toMatchObject({ area: 'disk' });
    const idsOf = (area: string) =>
      watchedPairs()
        .filter((pair) => pair.area === area)
        .map((pair) => `${pair.provider}:${pair.id.toString()}`);
    expect(idsOf('disk')).toEqual(['disk:7', 'disk:11', 'disk:52', 'disk:51', 'Ntfs:55']);
    expect(idsOf('retries')).toEqual(['disk:153', 'storahci:129', 'stornvme:129']);
  });

  it('finds a pair whatever the case of the name of its provider, and none that is not in the table', () => {
    expect(watchedEvent('Microsoft-Windows-Kernel-Power', 41)).toMatchObject({ area: 'shutdown' });
    expect(watchedEvent('microsoft-windows-kernel-power', 41)).toMatchObject({ area: 'shutdown' });
    expect(watchedEvent('DISK', 153)).toMatchObject({ area: 'retries' });
    expect(watchedEvent('disk', 7)).toMatchObject({ area: 'disk' });
    // The same id of another provider, and another id of the same provider, are not the pair.
    expect(watchedEvent('EventLog', 41)).toBeUndefined();
    expect(watchedEvent('Microsoft-Windows-Kernel-Power', 6008)).toBeUndefined();
    expect(watchedEvent('DistributedCOM', 10016)).toBeUndefined();
    expect(watchedEvent(undefined, 41)).toBeUndefined();
    expect(watchedEvent('disk', '7')).toBeUndefined();
    expect(watchedProvider('nobody')).toBeUndefined();
    expect(watchedProvider('Disk')?.provider).toBe('disk');
  });

  it('takes a level only where the pair allows it: a Kernel-Power 41 that is not a critical one is no unexpected shutdown', () => {
    const power = watchedEvent('Microsoft-Windows-Kernel-Power', 41);
    if (power === undefined) throw new Error('no such pair');
    expect(takesLevel(power, 'critical')).toBe(true);
    for (const level of ['error', 'warning', 'information', 'verbose', 4, undefined, null]) {
      expect(takesLevel(power, level), String(level)).toBe(false);
    }
    // The level says whether a hardware error was corrected: all three are taken for it.
    const hardware = watchedEvent('Microsoft-Windows-WHEA-Logger', 18);
    if (hardware === undefined) throw new Error('no such pair');
    for (const level of EVENT_LEVELS) expect(takesLevel(hardware, level)).toBe(true);
  });

  it('asks only for the stop code of a blue screen, and of no other pair', () => {
    const withCode = WATCHED_PROVIDERS.flatMap((watched) =>
      watched.events.filter((event) => event.stopCode === true).map(() => watched.provider),
    );
    expect(withCode).toEqual(['Microsoft-Windows-WER-SystemErrorReporting']);
    expect(watchedEvent('Microsoft-Windows-WER-SystemErrorReporting', 1001)).toMatchObject({
      area: 'bugcheck',
      stopCode: true,
    });
  });

  it('never watches the Security log or the entries that are in every PC and mean nothing (DistributedCOM 10016)', () => {
    const providers = WATCHED_PROVIDERS.map((watched) => watched.provider.toLowerCase());
    expect(providers).not.toContain('distributedcom');
    expect(providers.some((name) => name.includes('security'))).toBe(false);
  });
});

describe('the stop codes of Windows that the doctor can say something plain about', () => {
  it('has each code once, in the one shape, with a name, a cause that has advice and words for a person', () => {
    const codes = STOP_CODES.map((known) => known.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const known of STOP_CODES) {
      expect(known.code).toMatch(/^0x[0-9a-f]{8}$/);
      expect(known.name).toMatch(/^[A-Z][A-Z0-9_]+$/);
      expect(STOP_CAUSES).toContain(known.cause);
      expect(known.words.length).toBeGreaterThan(40);
      expect(known.words.endsWith('.')).toBe(true);
      expect(CAUSE_ADVICE[known.cause].length).toBeGreaterThan(40);
    }
    for (const cause of STOP_CAUSES) expect(CAUSE_ADVICE[cause]).toBeTruthy();
  });

  it('holds the codes that a home PC meets most, with the names that Microsoft documents for them', () => {
    const names = Object.fromEntries(STOP_CODES.map((known) => [known.code, known.name]));
    expect(names['0x0000000a']).toBe('IRQL_NOT_LESS_OR_EQUAL');
    expect(names['0x0000003b']).toBe('SYSTEM_SERVICE_EXCEPTION');
    expect(names['0x00000050']).toBe('PAGE_FAULT_IN_NONPAGED_AREA');
    expect(names['0x000000d1']).toBe('DRIVER_IRQL_NOT_LESS_OR_EQUAL');
    expect(names['0x000000ef']).toBe('CRITICAL_PROCESS_DIED');
    expect(names['0x00000116']).toBe('VIDEO_TDR_FAILURE');
    expect(names['0x00000124']).toBe('WHEA_UNCORRECTABLE_ERROR');
    expect(names['0x00000133']).toBe('DPC_WATCHDOG_VIOLATION');
  });

  it('keeps a code in one way, whatever the case or the padding, and refuses what is no hex code', () => {
    expect(normalStopCode('0xA')).toBe('0x0000000a');
    expect(normalStopCode('0x0000000A')).toBe('0x0000000a');
    expect(normalStopCode(' 0x133 ')).toBe('0x00000133');
    expect(normalStopCode('0xC000021A')).toBe('0xc000021a');
    for (const bad of [
      '',
      '0x',
      '133',
      '0x123456789',
      '0xg1',
      '0x13 3',
      '0x133;calc',
      'DPC_WATCHDOG_VIOLATION',
      '0x13\n3',
      null,
      undefined,
      133,
    ]) {
      expect(normalStopCode(bad), String(bad)).toBeNull();
    }
  });

  it('tells a code that it knows, and nothing for one that it does not', () => {
    expect(stopCodeOf('0x133')).toMatchObject({
      name: 'DPC_WATCHDOG_VIOLATION',
      cause: 'driver',
    });
    expect(stopCodeOf('0x00000124')?.cause).toBe('hardware');
    expect(stopCodeOf('0x00000999')).toBeNull();
    expect(stopCodeOf('nonsense')).toBeNull();
  });
});
