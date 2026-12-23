/**
 * The meeting under way (TO-17): when it began, how long it was meant to be, and what was noted in it. It lives in memory only: every note and action item is saved as an ordinary note when it is said,
 * so that nothing is lost when Beekeeper is closed, and what is here is what the summary at the end is made of. Its switch is Settings > Tools > "Meetings and daily routines".
 */
import { randomBytes } from 'node:crypto';

export const MAX_MEETING_LINES = 200;
/** A meeting that began longer ago than this was never ended, and is over. */
export const MEETING_MAX_MS = 12 * 60 * 60_000;

export type MeetingLineKind = 'note' | 'action';

export interface MeetingLine {
  kind: MeetingLineKind;
  text: string;
}

export interface Meeting {
  startedAt: number;
  plannedMs: number | null;
  /** The timer that says when the planned length is over, when one was started. */
  timerId: string | null;
  lines: readonly MeetingLine[];
}

export interface Routines {
  unavailable(): 'off' | null;
  /** The meeting under way, or null. One that began more than twelve hours ago is over. */
  meeting(now: number): Meeting | null;
  /** Begins a meeting, in place of one that is over. */
  start(meeting: Omit<Meeting, 'lines'>): void;
  add(now: number, line: MeetingLine): 'added' | 'full' | 'none';
  /** Ends the meeting and gives it, with the words that the buttons of its summary name it by, or null when none is under way. */
  end(now: number): (Meeting & { ref: string }) | null;
  /**
   * An action item of the meeting that ended last (counted from 1), so that a button of its summary can set a reminder of its exact words: null when that meeting is gone (another ended since, or
   * Beekeeper was started again). `set` says that the reminder was set already.
   */
  actionItem(ref: string, number: number): { text: string; set: boolean } | null;
  markReminded(ref: string, number: number): void;
}

/** When a meeting began, as its notes and summary say it ("3:00 PM"). */
export const meetingLabel = (startedAt: number): string =>
  new Date(startedAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

/**
 * What the buttons of a summary name its meeting by ("Dec 22 3:00 PM #2-3fa9c2"): when it began, a number that no other meeting of this run has, since a time of day comes again, and within
 * the repeated hour of a change of the clocks the same day and time do too (c-cor 161353 F1, c-sec 182918 F1, c-adv 183835 F3), and a token of this run, since the buttons are kept with the
 * history and pressed again after a restart, when the numbers begin anew (c-adv 202553 F1).
 */
const meetingRef = (startedAt: number, number: number, run: string): string => {
  const day = new Date(startedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  return `${day} ${meetingLabel(startedAt)} #${number.toString()}-${run}`;
};

export function createRoutines(enabled: () => boolean): Routines {
  let held: (Omit<Meeting, 'lines'> & { lines: MeetingLine[] }) | null = null;
  let ended: { ref: string; actions: string[]; reminded: Set<number> } | null = null;
  let endings = 0;
  const run = randomBytes(3).toString('hex');
  const current = (now: number) => {
    if (held !== null && now - held.startedAt > MEETING_MAX_MS) held = null;
    return held;
  };
  const same = (ref: string): typeof ended =>
    ended !== null &&
    ended.ref.replace(/\s+/g, ' ').toLowerCase() === ref.replace(/\s+/g, ' ').toLowerCase()
      ? ended
      : null;
  return {
    unavailable: () => (enabled() ? null : 'off'),
    meeting: current,
    start(meeting) {
      held = { ...meeting, lines: [] };
    },
    add(now, line) {
      const meeting = current(now);
      if (meeting === null) return 'none';
      if (meeting.lines.length >= MAX_MEETING_LINES) return 'full';
      meeting.lines.push(line);
      return 'added';
    },
    end(now) {
      const meeting = current(now);
      held = null;
      if (meeting === null) return null;
      endings += 1;
      const ref = meetingRef(meeting.startedAt, endings, run);
      ended = {
        ref,
        actions: meeting.lines.filter((line) => line.kind === 'action').map((line) => line.text),
        reminded: new Set(),
      };
      return { ...meeting, ref };
    },
    actionItem(ref, number) {
      const meeting = same(ref);
      const text = meeting?.actions[number - 1];
      return meeting === null || text === undefined
        ? null
        : { text, set: meeting.reminded.has(number) };
    },
    markReminded(ref, number) {
      same(ref)?.reminded.add(number);
    },
  };
}
