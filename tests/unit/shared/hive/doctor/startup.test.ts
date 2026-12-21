import { describe, expect, it } from 'vitest';
import { STARTUP_SOURCES } from '@shared/hive/doctor/readings';
import { KNOWN_STARTUP, SOURCE_NAMES, knownStartup } from '@shared/hive/doctor/startup';
import { programName } from '@shared/hive/doctor/text';

describe('the table of programs whose start with Windows is a convenience', () => {
  it('names each program once, as a plain lower-case image name, with words for what it is and what turning it off costs', () => {
    const names = KNOWN_STARTUP.map((known) => known.program);
    expect(new Set(names).size).toBe(names.length);
    for (const known of KNOWN_STARTUP) {
      expect(known.program, known.program).toMatch(/^[a-z0-9]+$/);
      expect(programName(known.program), known.program).toBe(known.program);
      for (const words of [known.label, known.what, known.costs]) {
        expect(words.length, known.program).toBeGreaterThan(3);
        expect(words, known.program).not.toMatch(/\s{2,}|^\s|\s$/);
      }
      expect(known.costs.endsWith('.'), known.program).toBe(true);
      expect(known.costs, known.program).not.toMatch(/harmless|safe|virus|malware|delete/i);
    }
  });

  it('is small and holds only programs that the user opens by hand when they want them: nothing that keeps files in step, updates a program, or belongs to a driver or a vendor', () => {
    expect(KNOWN_STARTUP.length).toBeLessThanOrEqual(12);
    for (const left of [
      'onedrive',
      'dropbox',
      'googledrivefs',
      'update',
      'discord',
      'teams',
      'securityhealthsystray',
      'msedge',
      'chrome',
      'realtek',
      'nvidia',
      'itunes',
    ]) {
      expect(
        KNOWN_STARTUP.map((known) => known.program),
        left,
      ).not.toContain(left);
    }
  });
});

describe('what the table says of the program that an entry starts', () => {
  it('finds a program whatever the case of its name', () => {
    expect(knownStartup('spotify')?.label).toBe('Spotify');
    expect(knownStartup('Spotify')?.label).toBe('Spotify');
    expect(knownStartup('STEAM')?.label).toBe('Steam');
    expect(knownStartup('EpicGamesLauncher')?.label).toBe('Epic Games Launcher');
  });

  it('finds nothing for a name that is only like one, for nothing, and for what is no name', () => {
    for (const other of [
      'spotifyd',
      'spotify helper',
      'spotify.exe',
      'steamwebhelper',
      'My Spotify',
      '',
      ' ',
      'constructor',
      '__proto__',
      'toString',
      'hasOwnProperty',
    ]) {
      expect(knownStartup(other), other).toBeUndefined();
    }
    for (const value of [null, undefined, 3, {}, [], ['spotify'], true]) {
      expect(knownStartup(value)).toBeUndefined();
    }
  });
});

describe('the words for the places that are read', () => {
  it('has words for each place, once each, and none that the doctor does not read', () => {
    expect(Object.keys(SOURCE_NAMES).sort()).toEqual([...STARTUP_SOURCES].sort());
    const words = STARTUP_SOURCES.map((source) => SOURCE_NAMES[source]);
    expect(new Set(words).size).toBe(words.length);
    for (const source of STARTUP_SOURCES) {
      expect(SOURCE_NAMES[source], source).toMatch(/startup list|Startup folder/i);
    }
  });
});
