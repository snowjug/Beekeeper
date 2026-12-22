import { describe, expect, it } from 'vitest';
import type { Card, StatusCard } from '@shared/cards';
import {
  doNotDisturbCard,
  endedCard,
  endFailureCard,
  extendedCard,
  extendFailureCard,
  notOnCard,
  refusalCard,
  startedCard,
  startFailureCard,
  statusOfCard,
} from '@main/hive/tools/focus/present';
import type { ActiveFocus } from '@main/hive/tools/focus/service';

const MINUTE = 60_000;
const ctx = { newId: () => 'card', now: new Date(2026, 10, 10, 15, 42, 0) };
const status = (card: Card | undefined): StatusCard => {
  if (card?.kind !== 'status') throw new Error('not a status card');
  return card;
};

const at = (ms: number): number => ctx.now.getTime() + ms;
const active = (over: Partial<ActiveFocus> = {}): ActiveFocus => ({
  active: true,
  startedAt: at(0),
  endsAt: at(25 * MINUTE),
  apps: [],
  keeping: 'none',
  ...over,
});
const started = (focus: ActiveFocus, restarted = false): StatusCard =>
  status(startedCard(ctx, focus, { restarted }));

describe('the card that says that focus began', () => {
  it('says how long, that the notices that arrive by themselves are held, that Windows is not switched, and how to end it', () => {
    const card = started(active());
    expect(card.title).toBe('Focus is on for 25 minutes');
    expect(card.detail).toContain('notices that arrive by themselves are held back');
    expect(card.detail).toContain("Windows' Do Not Disturb is not switched on");
    expect(card.detail).toContain('Settings > System > Notifications');
    expect(card.detail).toContain('Say "end focus" to stop.');
    expect(card.actions).toEqual([{ type: 'command', label: 'End focus', text: 'end focus' }]);
    expect(card.icon).toBe('moon');
  });

  it('says that it began again', () => {
    expect(started(active({ endsAt: at(15 * MINUTE) }), true).title).toBe(
      'Focus started again for 15 minutes',
    );
  });

  it('names the programs that are kept minimized, says that a window that is brought back is left alone, and says when that is not done and why', () => {
    const keeping = started(active({ apps: ['slack', 'Discord'], keeping: 'keeping' }));
    expect(keeping.detail).toContain('`slack` and `Discord` are kept minimized');
    expect(keeping.detail).toContain('bring a window back yourself and it is left alone');
    expect(
      started(active({ apps: ['slack', 'Discord', 'winword'], keeping: 'keeping' })).detail,
    ).toContain('`slack`, `Discord` and `winword` are kept minimized');
    expect(started(active({ apps: ['slack'], keeping: 'keeping' })).detail).toContain(
      '`slack` is kept minimized',
    );
    const off = started(active({ apps: ['slack'], keeping: 'windows-off' }));
    expect(off.detail).toContain('Arranging windows is off, so no program is kept minimized');
    expect(off.detail).toContain('"Arrange my windows"');
    expect(started(active({ apps: ['slack'], keeping: 'unavailable' })).detail).toContain(
      'No program is kept minimized: arranging windows is not there',
    );
    expect(started(active({ apps: ['slack'], keeping: 'cannot-look' })).detail).toContain(
      'The windows cannot be looked at now, so no program is kept minimized for the moment',
    );
    expect(started(active({ apps: ['slack'], keeping: 'stopped' })).detail).toContain(
      'Keeping windows out of the way was stopped',
    );
    expect(started(active()).detail).toContain(
      'Name the programs to keep minimized in Settings > Tools > Focus',
    );
  });

  it('keeps the names of the programs out of what the history of the bar keeps of the answer', () => {
    const card = started(active({ apps: ['slack'], keeping: 'keeping' }));
    expect(card.summary).toBe('Focus is on for 25 minutes');
    expect(card.title).not.toContain('slack');
  });

  it('shows a program by its name as a code span, so that a name is never markup', () => {
    const card = started(active({ apps: ['*bold* [x](y)'], keeping: 'keeping' }));
    expect(card.detail).toContain('`*bold* [x](y)`');
  });
});

describe('the card that answers "do not disturb"', () => {
  it('says that Windows cannot be switched by a program, what focus mode does and does not, and offers to start it for the time that was said: nothing is started by the words', () => {
    const card = status(doNotDisturbCard(ctx, { durationMs: 60 * MINUTE, unavailable: null }));
    expect(card.title).toBe('I cannot switch on Do Not Disturb in Windows');
    expect(card.detail).toContain('Settings > System > Notifications');
    expect(card.detail).toContain("holds Beekeeper's own notices");
    expect(card.detail).toContain('does not stop the notices of other programs');
    expect(card.actions).toEqual([
      { type: 'command', label: 'Start focus for 1 hour', text: 'focus for 60 minutes' },
    ]);
    expect(card.summary).toBe('I cannot switch on Do Not Disturb in Windows');
  });

  it('offers 25 minutes when no time was said, and no button when focus mode is off or read-only mode is on, and says why', () => {
    expect(status(doNotDisturbCard(ctx, { unavailable: null })).actions).toEqual([
      { type: 'command', label: 'Start focus for 25 minutes', text: 'focus for 25 minutes' },
    ]);
    const off = status(doNotDisturbCard(ctx, { unavailable: 'off' }));
    expect(off.actions).toBeUndefined();
    expect(off.detail).toContain('Turn on "Focus mode" in Settings > Tools > Focus to use it');
    const readOnly = status(doNotDisturbCard(ctx, { unavailable: 'read-only' }));
    expect(readOnly.actions).toBeUndefined();
    expect(readOnly.detail).toContain('Read-only mode is on');
  });

  it('counts the time up to whole minutes as what is left of a focus is, says "1 minute" in the singular, and makes the button and the words that it sends one time', () => {
    const one = status(doNotDisturbCard(ctx, { durationMs: MINUTE, unavailable: null }));
    expect(one.actions).toEqual([
      { type: 'command', label: 'Start focus for 1 minute', text: 'focus for 1 minute' },
    ]);
    const part = status(doNotDisturbCard(ctx, { durationMs: MINUTE + 1_000, unavailable: null }));
    expect(part.actions).toEqual([
      { type: 'command', label: 'Start focus for 2 minutes', text: 'focus for 2 minutes' },
    ]);
    const long = status(doNotDisturbCard(ctx, { durationMs: 90 * MINUTE, unavailable: null }));
    expect(long.actions).toEqual([
      { type: 'command', label: 'Start focus for 1 hour 30 minutes', text: 'focus for 90 minutes' },
    ]);
  });

  it('offers a time that focus may last, and not one that it may not', () => {
    const long = status(doNotDisturbCard(ctx, { durationMs: 12 * 60 * MINUTE, unavailable: null }));
    expect(long.actions).toEqual([
      { type: 'command', label: 'Start focus for 25 minutes', text: 'focus for 25 minutes' },
    ]);
    const short = status(doNotDisturbCard(ctx, { durationMs: 10_000, unavailable: null }));
    expect(short.actions).toEqual([
      { type: 'command', label: 'Start focus for 25 minutes', text: 'focus for 25 minutes' },
    ]);
  });
});

describe('the cards that say how focus stands', () => {
  it('says what is left and until when', () => {
    const card = status(statusOfCard(ctx, active({ endsAt: at(12 * MINUTE + 1) }), at(0)));
    expect(card.title).toBe('13 minutes of focus left');
    expect(card.detail).toContain('It ends at 3:54 PM.');
  });

  it('says that a stop ended the keeping of the windows, when it did', () => {
    const card = status(statusOfCard(ctx, active({ apps: ['slack'], keeping: 'stopped' }), at(0)));
    expect(card.detail).toContain('Keeping windows out of the way was stopped');
  });

  it('says that it is not on, and for "do not disturb" says what Beekeeper does not do', () => {
    expect(status(notOnCard(ctx, { doNotDisturb: false })).title).toBe('Focus is not on');
    const dnd = status(notOnCard(ctx, { doNotDisturb: true }));
    expect(dnd.detail).toContain('does not change the Do Not Disturb of Windows');
    expect(dnd.detail).toContain('Settings > System > Notifications');
  });

  it('says how long it ran and how many notices it held back', () => {
    const none = status(
      endedCard(ctx, { reason: 'user', ranMs: 7 * MINUTE, held: { count: 0 }, private: false }),
    );
    expect(none.title).toBe('Focus ended after 7 minutes');
    expect(none.detail).toBeUndefined();
    const some = status(
      endedCard(ctx, { reason: 'user', ranMs: 7 * MINUTE, held: { count: 3 }, private: false }),
    );
    expect(some.detail).toBe('3 notices were held back.');
    const one = status(
      endedCard(ctx, { reason: 'user', ranMs: 0, held: { count: 1 }, private: false }),
    );
    expect(one.title).toBe('Focus ended');
    expect(one.detail).toBe('1 notice was held back.');
  });

  it('says what is left after it was extended', () => {
    const card = status(extendedCard(ctx, active({ endsAt: at(35 * MINUTE) }), at(0)));
    expect(card.title).toBe('Focus has 35 minutes left');
  });
});

describe('the cards that say why focus cannot do what was asked', () => {
  it('says that it is off, and where to turn it on, and that read-only mode is on', () => {
    expect(status(refusalCard(ctx, 'off')).title).toBe('Focus mode is off');
    expect(status(refusalCard(ctx, 'off')).detail).toContain(
      'Turn on "Focus mode" in Settings > Tools > Focus',
    );
    expect(status(refusalCard(ctx, 'read-only')).title).toBe('Read-only mode is on');
    expect(status(startFailureCard(ctx, 'off')).title).toBe('Focus mode is off');
    expect(status(extendFailureCard(ctx, 'read-only')).title).toBe('Read-only mode is on');
  });

  it('says that the time is too short or too long, and what the limits are', () => {
    expect(status(startFailureCard(ctx, 'short')).title).toBe('Focus lasts a minute at the least');
    expect(status(startFailureCard(ctx, 'long')).title).toBe('Focus lasts eight hours at the most');
    expect(status(extendFailureCard(ctx, 'short')).title).toBe(
      'Focus is extended by a minute at the least',
    );
    expect(status(extendFailureCard(ctx, 'long')).detail).toBe(
      'A focus is eight hours at the most, all of it together.',
    );
  });

  it('says that there is no focus to extend, and how to begin one', () => {
    const card = status(extendFailureCard(ctx, 'not-on'));
    expect(card.title).toBe('Focus is not on');
    expect(card.detail).toBe(
      'There is nothing to extend. Say "focus for 25 minutes" to begin one.',
    );
  });

  it('says that ending focus needs no leave: it is the same card for a focus that was not on', () => {
    expect(status(endFailureCard(ctx)).title).toBe('Focus is not on');
  });
});
