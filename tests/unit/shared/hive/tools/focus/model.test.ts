import { describe, expect, it } from 'vitest';
import {
  clampFocusMs,
  DEFAULT_FOCUS_MS,
  FocusAppsSchema,
  focusKey,
  hasLetterOrDigit,
  leftWords,
  MAX_FOCUS_APPS,
  MAX_FOCUS_MS,
  MAX_PICKABLE_PROGRAMS,
  MIN_FOCUS_MS,
  minutesLeft,
  pickablePrograms,
} from '@shared/hive/tools/focus/model';
import { programIdentity, sameProgram } from '@shared/hive/tools/windows/program';

const MINUTE = 60_000;

describe('how long a focus may be', () => {
  it('is 25 minutes when no time is said, at least a minute and at most eight hours', () => {
    expect(DEFAULT_FOCUS_MS).toBe(25 * MINUTE);
    expect(MIN_FOCUS_MS).toBe(MINUTE);
    expect(MAX_FOCUS_MS).toBe(8 * 60 * MINUTE);
  });

  it('takes a time from a minute to eight hours as it is, and says which end a time that is not one is past', () => {
    expect(clampFocusMs(MINUTE)).toEqual({ ok: true, ms: MINUTE });
    expect(clampFocusMs(90 * MINUTE)).toEqual({ ok: true, ms: 90 * MINUTE });
    expect(clampFocusMs(MAX_FOCUS_MS)).toEqual({ ok: true, ms: MAX_FOCUS_MS });
    expect(clampFocusMs(MINUTE - 1)).toEqual({ ok: false, reason: 'short' });
    expect(clampFocusMs(0)).toEqual({ ok: false, reason: 'short' });
    expect(clampFocusMs(MAX_FOCUS_MS + 1)).toEqual({ ok: false, reason: 'long' });
    for (const bad of [Number.NaN, -5, Number.POSITIVE_INFINITY]) {
      expect(clampFocusMs(bad), String(bad)).toMatchObject({ ok: false });
    }
  });
});

describe('what is left of a focus, in words', () => {
  it('counts whole minutes up, so that the last minute is "1 minute" until it is over', () => {
    expect(minutesLeft(25 * MINUTE)).toBe(25);
    expect(minutesLeft(24 * MINUTE + 1)).toBe(25);
    expect(minutesLeft(1)).toBe(1);
    expect(minutesLeft(0)).toBe(0);
    expect(minutesLeft(-1000)).toBe(0);
  });

  it('says minutes, an hour and minutes, and less than a minute', () => {
    expect(leftWords(25 * MINUTE)).toBe('25 minutes');
    expect(leftWords(MINUTE)).toBe('1 minute');
    expect(leftWords(59_000)).toBe('1 minute');
    expect(leftWords(60 * MINUTE)).toBe('1 hour');
    expect(leftWords(61 * MINUTE)).toBe('1 hour 1 minute');
    expect(leftWords(150 * MINUTE)).toBe('2 hours 30 minutes');
    expect(leftWords(8 * 60 * MINUTE)).toBe('8 hours');
    expect(leftWords(0)).toBe('less than a minute');
  });
});

describe('the programs that focus keeps out of the way', () => {
  it('names a program by the key that a name has: its file name as a person writes it, whatever its case or ".exe", and with its punctuation kept', () => {
    expect(focusKey('Slack')).toBe('slack');
    expect(focusKey(' slack.EXE ')).toBe('slack');
    expect(focusKey('ms-teams')).toBe('ms-teams');
    expect(focusKey('Notepad++')).toBe('notepad++');
    // A program that has a mark in its name is not the program without it.
    expect(focusKey('notepad++')).not.toBe(focusKey('notepad'));
    expect(focusKey('ms-teams')).not.toBe(focusKey('msteams'));
    // Windows takes a letter with an accent written in one piece and written in two for two file names.
    expect(focusKey('cafe\u0301.exe')).not.toBe(focusKey('caf\u00e9'));
  });

  it('is the identity that every tool that picks windows by program has: the list of focus and the windows that a workspace or the keeper takes tell a program apart in the same way', () => {
    expect(focusKey).toBe(programIdentity);
    for (const name of ['Slack', 'slack.exe', 'Notepad++', 'ms-teams', 'cafe\u0301']) {
      expect(sameProgram(name, `${focusKey(name)}.exe`), name).toBe(true);
    }
    expect(sameProgram('notepad', 'notepad++.exe')).toBe(false);
    expect(hasLetterOrDigit('...')).toBe(false);
    expect(hasLetterOrDigit('7zip')).toBe(true);
  });

  it('takes none to ten programs by their names, as a workspace names a program', () => {
    expect(FocusAppsSchema.parse([])).toEqual([]);
    expect(FocusAppsSchema.parse([' slack ', 'Discord'])).toEqual(['slack', 'Discord']);
    const ten = Array.from({ length: MAX_FOCUS_APPS }, (_unused, index) => `app${String(index)}`);
    expect(FocusAppsSchema.parse(ten)).toHaveLength(MAX_FOCUS_APPS);
    expect(FocusAppsSchema.safeParse([...ten, 'one-more']).success).toBe(false);
  });

  it('refuses what is no name of a program: a path, a switch, nothing, a line that is not one', () => {
    for (const bad of [
      'C:\\Windows\\notepad.exe',
      'a/b',
      '"slack"',
      'slack --flag?',
      '',
      '   ',
      'two\nlines',
      'zero\u200Bwidth',
      'x'.repeat(61),
    ]) {
      expect(FocusAppsSchema.safeParse([bad]).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('refuses the same program twice, however it is written', () => {
    expect(FocusAppsSchema.safeParse(['Slack', 'slack.exe']).success).toBe(false);
    expect(FocusAppsSchema.safeParse([' SLACK ', 'slack']).success).toBe(false);
    expect(FocusAppsSchema.safeParse(['slack', 'discord']).success).toBe(true);
  });

  it('takes two names that differ by a mark for two programs: "notepad" is not "notepad++", and "ms-teams" is not "msteams"', () => {
    expect(FocusAppsSchema.safeParse(['notepad', 'notepad++']).success).toBe(true);
    expect(FocusAppsSchema.safeParse(['ms-teams', 'msteams']).success).toBe(true);
    expect(FocusAppsSchema.safeParse(['Microsoft Teams', 'microsoft-teams']).success).toBe(true);
  });

  it('refuses a name with no letter and no digit, which no program is called and which would be kept for nothing, and takes a name in any alphabet', () => {
    for (const bad of ['-', '...', '.exe', ' ! ', '(◔)']) {
      expect(FocusAppsSchema.safeParse([bad]).success, bad).toBe(false);
    }
    expect(FocusAppsSchema.parse(['Яндекс', '日本語', 'café'])).toEqual([
      'Яндекс',
      '日本語',
      'café',
    ]);
  });
});

describe('the programs that the picker of Settings offers', () => {
  it('are the names of the files of the windows that are open, in lower case and without ".exe", once each, in order of name', () => {
    expect(
      pickablePrograms(['Slack.exe', 'WINWORD.EXE', 'slack.exe', 'C:\\Apps\\Zoom.exe', 'discord']),
    ).toEqual(['discord', 'slack', 'winword', 'zoom']);
  });

  it('leave out a window of a program that cannot be told and a name that no list may hold, and each program is in the list once however its file is written, and a program that differs by a mark is another', () => {
    expect(
      pickablePrograms([
        null,
        '',
        'a:b.exe',
        'x'.repeat(80),
        'ms-teams.exe',
        'MS-Teams.EXE',
        'msteams',
        'notepad.exe',
        'notepad++.exe',
        '---.exe',
        '(◔).exe',
        'ok',
      ]),
    ).toEqual(['ms-teams', 'msteams', 'notepad', 'notepad++', 'ok']);
  });

  it('are at most as many as the picker can show, the first by name', () => {
    const many = Array.from(
      { length: MAX_PICKABLE_PROGRAMS + 20 },
      (_unused, index) => `app${String(1000 + index)}.exe`,
    );
    const picked = pickablePrograms(many);
    expect(picked).toHaveLength(MAX_PICKABLE_PROGRAMS);
    expect(picked[0]).toBe('app1000');
    expect(picked.at(-1)).toBe(`app${String(1000 + MAX_PICKABLE_PROGRAMS - 1)}`);
  });

  it('keep the whole name of a file that a shorter name would take for another, so that each name picked is the program of its own file and no other', () => {
    const files = ['tool.exe', 'tool.exe.exe', 'caf\u00e9.exe', 'cafe\u0301.exe', 'word .exe'];
    const picked = pickablePrograms(files);
    expect(picked).toEqual(['cafe\u0301', 'caf\u00e9', 'tool', 'tool.exe.exe', 'word .exe']);
    for (const name of picked) {
      expect(
        files.filter((file) => sameProgram(name, file)),
        name,
      ).toHaveLength(1);
    }
    expect(FocusAppsSchema.safeParse(picked).success).toBe(true);
  });

  it('leave out a file whose name a list would keep as another: spaces in front of it are cut off where a name is kept', () => {
    expect(pickablePrograms([' tool.exe', '  .exe'])).toEqual([]);
  });

  it('are the names that the list of programs takes: every one of them is a name of a program', () => {
    for (const name of pickablePrograms(['Slack.exe', 'Visual Studio Code.exe', 'a.b.exe'])) {
      expect(FocusAppsSchema.safeParse([name]).success, name).toBe(true);
    }
  });
});
