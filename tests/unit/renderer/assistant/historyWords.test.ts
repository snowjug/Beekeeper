/** The words of the list of the saved requests in the bar (ME-03, ME-09): the days, the clock times, the counts and what is said of a delete. They are made of numbers and of fixed words, and of nothing that was asked. */
import { describe, expect, it } from 'vitest';
import {
  briefly,
  clockOf,
  confirmWords,
  conversationWords,
  dayLabel,
  deletedWords,
  rangeOf,
  shownWords,
  taskWords,
} from '@renderer/assistant/history/words';

describe('taskWords: how a task went', () => {
  it.each([
    [{ state: 'running', steps: 0 }, 'Task under way'],
    [{ state: 'done', steps: 0 }, 'Task done'],
    [{ state: 'done', steps: 1 }, 'Task done in 1 step'],
    [{ state: 'failed', steps: 0 }, 'Task failed'],
    [{ state: 'failed', steps: 2 }, 'Task failed after 2 steps'],
    [{ state: 'stopped', steps: 1 }, 'Task stopped after 1 step'],
  ] as const)('%j is "%s"', (task, words) => {
    expect(taskWords(task)).toBe(words);
  });
});

const local = (year: number, month: number, day: number, hour = 12, minute = 0): number =>
  new Date(year, month - 1, day, hour, minute).getTime();

describe('dayLabel: the day of a group of requests, in words', () => {
  const now = local(2026, 12, 22, 12);

  it('says Today and Yesterday, and the date of the others, with the year only when it is not this year', () => {
    expect(dayLabel('2026-12-22', now, 'en-US')).toBe('Today');
    expect(dayLabel('2026-12-21', now, 'en-US')).toBe('Yesterday');
    expect(dayLabel('2026-12-20', now, 'en-US')).toBe('Sunday, December 20');
    expect(dayLabel('2025-12-20', now, 'en-US')).toBe('Saturday, December 20, 2025');
  });

  it('knows yesterday across the end of a month and of a year, at any hour of today', () => {
    expect(dayLabel('2026-12-31', local(2027, 1, 1, 0, 5), 'en-US')).toBe('Yesterday');
    expect(dayLabel('2026-02-28', local(2026, 3, 1, 23, 59), 'en-US')).toBe('Yesterday');
    expect(dayLabel('2026-03-01', local(2026, 3, 1, 23, 59), 'en-US')).toBe('Today');
    expect(dayLabel('2026-02-27', local(2026, 3, 1, 23, 59), 'en-US')).not.toBe('Yesterday');
  });

  it('says a day that is not tomorrow either: a day after today is its date', () => {
    expect(dayLabel('2026-12-23', now, 'en-US')).toBe('Wednesday, December 23');
  });
});

describe('clockOf and rangeOf: the times of a conversation', () => {
  it('writes the time of day of a moment, and nothing for a moment that no date can hold', () => {
    expect(clockOf(local(2026, 12, 22, 9, 5), 'en-US')).toMatch(/^9:05\sAM$/);
    expect(clockOf(local(2026, 12, 22, 21, 40), 'en-US')).toMatch(/^9:40\sPM$/);
    expect(clockOf(Number.NaN, 'en-US')).toBe('');
    expect(clockOf(8.64e15 + 1, 'en-US')).toBe('');
  });

  it('writes one time when the first and the last are in the same minute, and the two with a dash when they are not', () => {
    const a = local(2026, 12, 22, 9, 5);
    expect(rangeOf(a, a + 30_000, 'en-US')).toBe(clockOf(a, 'en-US'));
    const b = local(2026, 12, 22, 9, 40);
    expect(rangeOf(a, b, 'en-US')).toBe(`${clockOf(a, 'en-US')} – ${clockOf(b, 'en-US')}`);
  });
});

describe('the counts', () => {
  it('says how many requests and conversations are shown, and says no requests for none', () => {
    expect(shownWords(0, 0)).toBe('No requests.');
    expect(shownWords(1, 1)).toBe('1 request.');
    expect(shownWords(5, 5)).toBe('5 requests.');
    expect(shownWords(5, 2)).toBe('5 requests in 2 conversations.');
    expect(shownWords(2, 1)).toBe('2 requests in 1 conversation.');
  });

  it('says how many of a conversation are shown when some are not', () => {
    expect(conversationWords(3, 3)).toBe('3 requests');
    expect(conversationWords(2, 3)).toBe('2 of 3 requests');
    expect(conversationWords(1, 2)).toBe('1 of 2 requests');
  });

  it('asks about all the requests of a conversation, and says how many of them a filter or the search hides', () => {
    expect(confirmWords(3, 0)).toBe('Delete the 3 requests of this conversation?');
    expect(confirmWords(3, 1)).toBe(
      'Delete the 3 requests of this conversation? 1 is hidden by the search or the filter.',
    );
    expect(confirmWords(4, 2)).toBe(
      'Delete the 4 requests of this conversation? 2 are hidden by the search or the filter.',
    );
  });
});

describe('deletedWords: what is told of a delete', () => {
  it('says deleted when the file says so, with how many', () => {
    expect(deletedWords(1, true)).toBe('Deleted 1 request.');
    expect(deletedWords(3, true)).toBe('Deleted 3 requests.');
    expect(deletedWords(0, true)).toBe('Those requests were already deleted.');
  });

  it('does not say deleted when the file does not yet: it says what was done and what is left to do', () => {
    const said = deletedWords(2, false);
    expect(said).toBe(
      'Removed 2 requests from the list, but the file on this PC has not been updated yet. Beekeeper tries again by itself.',
    );
    expect(said).not.toMatch(/Deleted/);
    expect(deletedWords(0, false)).toBe(
      'Those requests were already removed from the list, but the file on this PC has not been updated yet. Beekeeper tries again by itself.',
    );
  });
});

describe('briefly: a request in the name of a button', () => {
  it('keeps a short text as it is, puts the blanks of a long one in one line, and cuts it with an ellipsis', () => {
    expect(briefly('open notepad')).toBe('open notepad');
    expect(briefly('  open\n  notepad\t now ')).toBe('open notepad now');
    expect(briefly('a'.repeat(60))).toBe('a'.repeat(60));
    expect(briefly('a'.repeat(61))).toBe(`${'a'.repeat(59)}…`);
    expect(briefly('x'.repeat(10), 5)).toBe('xxxx…');
  });

  it('never cuts a letter that is two units long in half', () => {
    const text = '😀'.repeat(70);
    const cut = briefly(text);
    expect(Array.from(cut)).toHaveLength(60);
    expect(cut.endsWith('…')).toBe(true);
    expect(cut).not.toMatch(/[\ud800-\udbff]$/);
  });
});
