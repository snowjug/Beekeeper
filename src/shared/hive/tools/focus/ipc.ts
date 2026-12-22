/**
 * What a window of Beekeeper may know of focus mode (TO-16): whether it is on, when it ends and what it does of the windows. No name of a program and no word of a notice that was held is in it: the page of
 * Settings that edits the list of programs reads the names from the settings, and the chip of the bar and the tray need none of them.
 */

/** What focus does of the windows: it names none, it has no way to, it keeps them out of the way, it cannot because arranging windows is off or the windows cannot be looked at, or it was stopped. */
export type FocusKeeping =
  'none' | 'unavailable' | 'keeping' | 'windows-off' | 'cannot-look' | 'stopped';

export type FocusView =
  | { active: false }
  | {
      active: true;
      /** When it ends, as the clock of the PC reads it now (a number of milliseconds, as `Date.now`). */
      endsAt: number;
      keeping: FocusKeeping;
    };

/** The programs that have a window on the screen, for the picker of Settings, or why there is no list. */
export type FocusProgramsListing =
  | { ok: true; programs: string[] }
  | { ok: false; reason: 'unavailable' | 'windows-off' | 'cannot-look' | 'no-windows' | 'stopped' };
