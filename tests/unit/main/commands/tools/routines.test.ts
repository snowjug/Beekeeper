/**
 * Meetings and the routine of a day from the bar (TO-17): the words that reach the command and those that do not, a meeting from its start to its summary, the end of a day, and what is done with the
 * switch off. The state of the meeting is the real one; the notes and the timers are spies.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Card, NoteItem, StatusCard, TextCard } from '@shared/cards';
import { StoreLockedError } from '@shared/storeLocked';
import { allCommands, createCommandEngine } from '@main/commands';
import { createRoutines, MEETING_MAX_MS } from '@main/hive/tools/routines/service';
import type { TimerRecord } from '@main/commands/types';
import { createFakeServices, NOW, parseContext, runContext } from '../helpers';

const engine = createCommandEngine({ modules: allCommands });
const idFor = (text: string): string | null =>
  engine.parse(text, parseContext())?.command.id ?? null;

const status = (card: Card | undefined): StatusCard => {
  if (card?.kind !== 'status') throw new Error('not a status card');
  return card;
};
const text = (card: Card | undefined): TextCard => {
  if (card?.kind !== 'text') throw new Error('not a text card');
  return card;
};
const commands = (card: Card | undefined): string[] =>
  (card?.kind === 'status' || card?.kind === 'text' ? (card.actions ?? []) : []).flatMap(
    (action) => (action.type === 'command' ? [action.text] : []),
  );

const at = (hours: number, days = 0): number =>
  new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() + days, hours).getTime();

const timer = (label: string, endsAt: number): TimerRecord => ({
  id: label,
  type: 'reminder',
  label,
  durationMs: 1,
  startedAt: at(1),
  endsAt,
  state: 'running',
});

function world(on = true) {
  const state = { now: NOW.getTime(), on };
  const routines = createRoutines(() => state.on);
  const spies = {
    add: vi.fn((note: string) => ({ id: 'note-1', text: note, createdAt: NOW.getTime() })),
    list: vi.fn((): { notes: NoteItem[]; total: number } => ({ notes: [], total: 0 })),
    assertNotes: vi.fn(),
    startTimer: vi.fn(() => timer('timer-1', NOW.getTime() + 60_000)),
    schedule: vi.fn(() => timer('timer-2', NOW.getTime() + 60_000)),
    timers: vi.fn((): TimerRecord[] => []),
    cancel: vi.fn(() => true),
  };
  const base = createFakeServices(allCommands);
  const services = createFakeServices(allCommands, {
    notes: { ...base.notes, add: spies.add, list: spies.list, assertReadable: spies.assertNotes },
    timers: {
      ...base.timers,
      startTimer: spies.startTimer,
      schedule: spies.schedule,
      list: spies.timers,
      cancel: spies.cancel,
    },
    tools: {
      files: {
        unavailable: () => null,
        roots: () => [],
        search: () => Promise.reject(new Error('not used')),
        reveal: () => Promise.reject(new Error('not used')),
        open: () => Promise.reject(new Error('not used')),
      },
      routines,
    },
  });
  const say = async (words: string) => {
    const intent = engine.parse(words, parseContext());
    if (intent === null) throw new Error(`Nothing understood "${words}".`);
    return intent.command.run(intent.slots, runContext({ services, now: new Date(state.now) }));
  };
  return { state, routines, spies, say };
}

describe('the words that reach the command', () => {
  it.each([
    'start a meeting',
    'Start a meeting for 30 minutes',
    "I'm in a meeting",
    'meeting mode',
    'meeting note: we ship on Friday',
    'add to the meeting notes budget approved',
    'action item: send the report',
    'add an action item call the venue',
    'show my meeting notes',
    'end the meeting',
    'the meeting is over',
    'wrap up my day',
    'end of day summary',
    'summarize my day',
  ])('"%s"', (words) => {
    expect(idFor(words)).toBe('routines');
  });

  it('does not take what other commands or a question are for', () => {
    for (const words of [
      'take a note buy milk',
      'remind me about the meeting at 3 pm',
      'what are action items',
      'good morning',
      'what does my day look like',
      'start notepad',
      'end focus',
      'stop',
      'summarize budget.docx',
      'meeting note taking apps',
      'start a meeting for later',
    ]) {
      expect(idFor(words), words).not.toBe('routines');
    }
  });
});

describe('a meeting', () => {
  it('saves every line as a note at once, and ends with a summary and a reminder button for each action item', async () => {
    const w = world();
    const started = await w.say('start a meeting for 30 minutes');
    expect(status(started.cards[0]).title).toBe('Meeting started');
    expect(w.spies.startTimer).toHaveBeenCalledWith({
      durationMs: 30 * 60_000,
      label: 'Meeting ends',
    });
    expect(commands(started.cards[0])).toEqual(['focus for 30 minutes', 'end the meeting']);

    await w.say('meeting note: We ship on Friday');
    await w.say('action item: send the report to Priya');
    expect(w.spies.add.mock.calls.map(([note]) => note)).toEqual([
      expect.stringMatching(/^Meeting \d{1,2}:\d{2}\s[AP]M: We ship on Friday$/u),
      expect.stringMatching(/^Action \(meeting \d{1,2}:\d{2}\s[AP]M\): send the report to Priya$/u),
    ]);

    w.state.now += 25 * 60_000;
    const ended = await w.say('end the meeting');
    const summary = text(ended.cards[0]);
    expect(summary.markdown).toContain('(25 minutes)');
    expect(summary.markdown).toContain('**Notes**\n- We ship on Friday');
    expect(summary.markdown).toContain('**Action items**\n- send the report to Priya');
    expect(ended.speech).toBe('The meeting is over: 1 note and 1 action item.');
    expect(commands(summary)).toEqual([
      expect.stringMatching(/^remind me about action item 1 of the \d{1,2}:\d{2}\s[AP]M meeting$/u),
    ]);
    // The button reaches this command, and schedules the exact words for tomorrow at nine.
    const button = commands(summary)[0] ?? '';
    expect(idFor(button)).toBe('routines');
    expect(w.spies.cancel).toHaveBeenCalledWith('timer-1');
    expect(status((await w.say(button)).cards[0]).title).toMatch(
      /^I'll remind you tomorrow at 9:00/,
    );
    expect(w.spies.schedule).toHaveBeenCalledWith({
      at: at(9, 1),
      label: 'send the report to Priya',
      type: 'reminder',
    });
    expect(status((await w.say(button)).cards[0]).title).toBe('That reminder is set already');
    expect(w.spies.schedule).toHaveBeenCalledTimes(1);
    expect((await w.say('end the meeting')).cards.map((card) => status(card).title)).toEqual([
      'No meeting is on',
    ]);
  });

  it('keeps the words of an action item that a reminder sentence would lose, such as "daily"', async () => {
    const w = world();
    await w.say('start a meeting');
    await w.say('action item: review daily numbers at 5pm');
    const [button] = commands((await w.say('end the meeting')).cards[0]);
    await w.say(button ?? '');
    expect(w.spies.schedule).toHaveBeenCalledWith(
      expect.objectContaining({ label: 'review daily numbers at 5pm' }),
    );
  });

  it('keeps a line for the summary when the file of the notes is in use, and does not say that it was saved', async () => {
    const w = world();
    await w.say('start a meeting');
    w.spies.add.mockImplementationOnce(() => {
      throw new StoreLockedError();
    });
    const noted = await w.say('meeting note budget approved');
    expect(status(noted.cards[0]).title).toBe('Meeting note not saved to your notes');
    expect(text((await w.say('show the meeting notes')).cards[0]).markdown).toContain(
      'budget approved',
    );
  });

  it('is a note on its own when no meeting is on', async () => {
    const w = world();
    const noted = await w.say('action item: water the plants');
    expect(status(noted.cards[0]).detail).toContain('no meeting is on');
    expect(w.spies.add).toHaveBeenCalledWith('Action: water the plants');
  });

  it('is over after twelve hours, and only one is on at a time', async () => {
    const w = world();
    await w.say('start a meeting');
    expect(status((await w.say('start a meeting')).cards[0]).title).toBe('A meeting is already on');
    w.state.now += MEETING_MAX_MS + 1;
    expect(status((await w.say('start a meeting')).cards[0]).title).toBe('Meeting started');
  });
});

describe('the end of a day', () => {
  it('says what waits tomorrow and what was noted today, action items first', async () => {
    const w = world();
    w.spies.timers.mockReturnValue([
      timer('Stand-up', at(10, 1)),
      timer('Water', at(17)),
      timer('Far away', at(9, 3)),
    ]);
    w.spies.list.mockReturnValue({
      notes: [
        { id: '1', text: 'milk', createdAt: at(9) },
        { id: '2', text: 'Action: call Sam', createdAt: at(8) },
        { id: '3', text: 'from yesterday', createdAt: at(20, -1) },
      ],
      total: 3,
    });
    const result = await w.say('wrap up my day');
    const { markdown } = text(result.cards[0]);
    expect(markdown).toContain('**Tomorrow**\n- Stand-up at 10:00');
    expect(markdown).toContain('**Still to come today**\n- Water at');
    expect(markdown).toContain('**Noted today**\n- Action: call Sam\n- milk');
    expect(markdown).not.toContain('Far away');
    expect(markdown).not.toContain('yesterday');
    expect(result.speech).toBe('1 reminder or timer for tomorrow. 2 notes today.');
  });

  it('does not say that nothing was noted while the notes cannot be read', async () => {
    const w = world();
    w.spies.assertNotes.mockImplementation(() => {
      throw new StoreLockedError();
    });
    const { markdown } = text((await w.say('wrap up my day')).cards[0]);
    expect(markdown).toContain('I could not read your notes');
  });
});

describe('with the switch off', () => {
  it('saves and starts nothing, and says where to turn it on', async () => {
    const w = world(false);
    for (const words of ['start a meeting for 5 minutes', 'action item: x', 'wrap up my day']) {
      const result = await w.say(words);
      expect(result.cards.map((card) => card.kind === 'status' && card.title)).toContain(
        'Meetings and daily routines is off',
      );
    }
    expect(w.spies.add).not.toHaveBeenCalled();
    expect(w.spies.startTimer).not.toHaveBeenCalled();
    expect(w.routines.meeting(NOW.getTime())).toBeNull();
  });

  it('still ends a meeting that was under way when the switch was turned off', async () => {
    const w = world();
    await w.say('start a meeting');
    w.state.on = false;
    expect(text((await w.say('end the meeting')).cards[0]).title).toBe('Meeting summary');
  });
});
