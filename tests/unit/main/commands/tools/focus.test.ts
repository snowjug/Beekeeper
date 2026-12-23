/**
 * Focus mode from the bar: the words that reach the command, what it answers to a start, an extension, an end and a question, what it does with the switch off and in read-only mode, and how it leaves
 * words that are about something else to the commands that would have taken them. The service is the real one, over a PC that a test sets up.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Card, StatusCard } from '@shared/cards';
import { allCommands, createCommandEngine } from '@main/commands';
import type { InstalledApp } from '@main/system/types';
import { createFakeServices, createFakeSystem, NOW, parseContext, runContext } from '../helpers';
import { focusWorld, MINUTE } from '../../hive/tools/focus/support';
import { listed } from '../../hive/tools/windows/support';
import { found, shortcut } from '../../hive/tools/workspaces/support';

const engine = createCommandEngine({ modules: allCommands });
const idFor = (text: string): string | null =>
  engine.parse(text, parseContext())?.command.id ?? null;

const status = (card: Card | undefined): StatusCard => {
  if (card?.kind !== 'status') throw new Error('not a status card');
  return card;
};
const titles = (cards: readonly Card[]): string[] =>
  cards.map((card) => (card.kind === 'status' ? card.title : card.kind));

/** A PC with the commands of the bar over the real focus service. */
function world(
  options: {
    focus?: boolean;
    apps?: Parameters<typeof found>[0][];
    /** The PC that focus works on: the windows that are open, the programs that were named, and whether arranging windows is off. */
    pc?: Parameters<typeof focusWorld>[0];
  } = {},
) {
  const held = focusWorld(options.pc);
  // The clock of the bar and the clock of focus are one.
  held.clock.now = NOW.getTime();
  const launchApp = vi.fn((_app: InstalledApp) => Promise.resolve());
  const system = createFakeSystem({
    findApps: vi.fn((query: string) =>
      Promise.resolve(
        (options.apps ?? [])
          .filter((app) => app.name.toLowerCase() === query.toLowerCase())
          .map((app) => found(app)),
      ),
    ),
    launchApp,
  });
  const services = createFakeServices(allCommands, {
    system,
    tools: {
      files: {
        unavailable: () => null,
        roots: () => [],
        search: () => Promise.reject(new Error('not used')),
        reveal: () => Promise.reject(new Error('not used')),
        open: () => Promise.reject(new Error('not used')),
      },
      ...(options.focus === false ? {} : { focus: held.focus }),
    },
  });
  const say = async (words: string) => {
    const intent = engine.parse(words, parseContext());
    if (intent === null) throw new Error(`Nothing understood "${words}".`);
    return intent.command.run(
      intent.slots,
      runContext({ services, now: NOW, signal: held.signal }),
    );
  };
  return { ...held, services, system, launchApp, say };
}

describe('the words that reach the command', () => {
  it.each([
    'focus for 25 minutes',
    'start focus mode',
    'do not disturb for an hour',
    'end focus',
    'how long is left in focus mode',
    'extend focus by 10 minutes',
  ])('"%s"', (words) => {
    expect(idFor(words)).toBe('focus');
  });

  it('does not take a time with a sign in front of it, so that no focus is begun or put off for the time without it', () => {
    for (const words of ['Focus for -.5 hours', 'Extend focus by (-25) minutes']) {
      expect(idFor(words), words).not.toBe('focus');
    }
  });

  it('does not take what other commands are for', () => {
    for (const words of [
      'focus on notepad',
      'bring chrome into focus',
      'set a timer for 25 minutes',
      'stop',
      'stop the music',
      'how long is left on my timer',
      'open focus assist',
      'start my writing workspace',
    ]) {
      expect(idFor(words), words).not.toBe('focus');
    }
  });
});

describe('starting focus', () => {
  it('begins it for the time that was said, tells how, and closes the bar after a while', async () => {
    const w = world();
    const result = await w.say('focus for 25 minutes');
    expect(status(result.cards[0]).title).toBe('Focus is on for 25 minutes');
    expect(result.speech).toBe('Focus is on for 25 minutes.');
    expect(result.autoCloseMs).toBeGreaterThan(0);
    expect(w.focus.status()).toMatchObject({
      active: true,
      endsAt: NOW.getTime() + 25 * MINUTE,
    });
  });

  it('says in the card that answers a start that arranging windows is off, and not that a program is kept minimized, when it is: the default', async () => {
    const w = world({
      pc: { windows: [listed('1', 'slack.exe')], policy: { apps: ['slack'] }, windowsOff: true },
    });
    const result = await w.say('focus for 25 minutes');
    const detail = status(result.cards[0]).detail ?? '';
    expect(detail).toContain('Arranging windows is off, so no program is kept minimized');
    expect(detail).not.toContain('kept minimized: bring a window back');
    expect(w.focus.status()).toMatchObject({ keeping: 'windows-off' });
    // And with it on, the card says what is done.
    const on = world({ pc: { windows: [listed('1', 'slack.exe')], policy: { apps: ['slack'] } } });
    expect(status((await on.say('focus for 25 minutes')).cards[0]).detail).toContain(
      '`slack` is kept minimized',
    );
  });

  it('begins it for 25 minutes when no time was said, and begins it again from now when it is on', async () => {
    const w = world();
    expect(status((await w.say('start focus mode')).cards[0]).title).toBe(
      'Focus is on for 25 minutes',
    );
    const again = await w.say('focus for 10 minutes');
    expect(status(again.cards[0]).title).toBe('Focus started again for 10 minutes');
    expect(w.focus.status()).toMatchObject({ endsAt: NOW.getTime() + 10 * MINUTE });
  });

  it('says what "do not disturb" is here, and begins nothing by those words: Windows cannot be switched by a program, and focus mode is another thing that the person may begin with a button', async () => {
    const w = world();
    const result = await w.say('do not disturb for an hour');
    const card = status(result.cards[0]);
    expect(card.title).toBe('I cannot switch on Do Not Disturb in Windows');
    expect(card.actions).toEqual([
      { type: 'command', label: 'Start focus for 1 hour', text: 'focus for 60 minutes' },
    ]);
    expect(result.speech).toBe(
      'I cannot switch on Do Not Disturb in Windows. Focus mode holds my own notices instead.',
    );
    expect(w.focus.status()).toEqual({ active: false });
    // The button says "focus for 60 minutes": that is the way to begin it.
    const pressed = await w.say('focus for 60 minutes');
    expect(status(pressed.cards[0]).title).toBe('Focus is on for 1 hour');
  });

  it('tells "do not disturb" the same where focus mode is off or read-only mode is on, with no button: it is not left to the other commands', async () => {
    const w = world();
    w.policy.enabled = false;
    const off = await w.say('turn on do not disturb');
    expect(titles(off.cards)).toEqual(['I cannot switch on Do Not Disturb in Windows']);
    expect(status(off.cards[0]).actions).toBeUndefined();
    expect(status(off.cards[0]).detail).toContain('Turn on "Focus mode"');
    const none = world({ focus: false });
    expect(titles((await none.say('turn on do not disturb')).cards)).toEqual([
      'I cannot switch on Do Not Disturb in Windows',
    ]);
    // Read-only mode: the words begin nothing, so they are answered, and the card says why there is no button.
    const readOnly = world();
    readOnly.policy.readOnly = true;
    const held = status((await readOnly.say('turn on do not disturb')).cards[0]);
    expect(held.title).toBe('I cannot switch on Do Not Disturb in Windows');
    expect(held.actions).toBeUndefined();
    expect(held.detail).toContain('Read-only mode is on');
  });

  it('offers the time that was said, counted up to whole minutes as what is left is, and begins that time when the button is pressed', async () => {
    const w = world();
    const card = status((await w.say('do not disturb for 90 seconds')).cards[0]);
    expect(card.actions).toEqual([
      { type: 'command', label: 'Start focus for 2 minutes', text: 'focus for 2 minutes' },
    ]);
    const pressed = await w.say('focus for 2 minutes');
    expect(status(pressed.cards[0]).title).toBe('Focus is on for 2 minutes');
    const one = status((await world().say('do not disturb for a minute')).cards[0]);
    expect(one.actions).toEqual([
      { type: 'command', label: 'Start focus for 1 minute', text: 'focus for 1 minute' },
    ]);
  });

  it('says that a time is too short or too long, and does not begin', async () => {
    const w = world();
    const short = await w.say('focus for 30 seconds');
    expect(status(short.cards[0]).title).toBe('Focus lasts a minute at the least');
    expect(short.failed).toBe(true);
    const long = await w.say('focus for 9 hours');
    expect(status(long.cards[0]).title).toBe('Focus lasts eight hours at the most');
    expect(w.focus.status()).toEqual({ active: false });
  });
});

describe('asking about focus, extending it and ending it', () => {
  it('says how long is left, and that it is not on', async () => {
    const w = world();
    expect(status((await w.say('how long is left in focus mode')).cards[0]).title).toBe(
      'Focus is not on',
    );
    await w.say('focus for 25 minutes');
    const left = await w.say('how long is left in focus mode');
    expect(status(left.cards[0]).title).toBe('25 minutes of focus left');
    expect(left.speech).toBe('25 minutes of focus left.');
  });

  it('puts the end later, and says when there is nothing to put later', async () => {
    const w = world();
    expect(status((await w.say('extend focus by 10 minutes')).cards[0]).title).toBe(
      'Focus is not on',
    );
    await w.say('focus for 25 minutes');
    const extended = await w.say('extend focus by 10 minutes');
    expect(status(extended.cards[0]).title).toBe('Focus has 35 minutes left');
    const too = await w.say('extend focus by 8 hours');
    expect(status(too.cards[0]).title).toBe('That is too long');
    expect(too.failed).toBe(true);
  });

  it('ends it, says how many notices it held back, and says that it is not on when it was not', async () => {
    const w = world();
    await w.say('focus for 25 minutes');
    w.notifier.notify({ title: 'Update', body: 'ready', kind: 'informational' });
    const ended = await w.say('end focus');
    expect(status(ended.cards[0]).detail).toBe('1 notice was held back.');
    expect(ended.speech).toBe('Focus ended.');
    expect(w.focus.status()).toEqual({ active: false });
    const again = await w.say('end focus');
    expect(status(again.cards[0]).title).toBe('Focus is not on');
    expect(again.speech).toBe('Focus is not on.');
  });

  it('says, for "turn off do not disturb" when focus is not on, that Windows is not changed by it', async () => {
    const w = world();
    const result = await w.say('turn off do not disturb');
    expect(status(result.cards[0]).detail).toContain(
      'does not change the Do Not Disturb of Windows',
    );
  });
});

describe('with the switch off, in read-only mode, and where there is no focus mode', () => {
  it('says that it is off and where to turn it on, and starts nothing', async () => {
    const w = world();
    w.policy.enabled = false;
    const result = await w.say('focus for 25 minutes');
    expect(titles(result.cards)).toEqual(['Focus mode is off']);
    expect(status(result.cards[0]).detail).toContain(
      'Turn on "Focus mode" in Settings > Tools > Focus',
    );
    expect(w.focus.status()).toEqual({ active: false });
    expect(titles((await w.say('extend focus by 10 minutes')).cards)).toEqual([
      'Focus mode is off',
    ]);
  });

  it('leaves the words to the command that would have taken them when it is off: "start focus mode" may be the name of a program', async () => {
    const w = world({ apps: [shortcut('Focus Mode', 'focusmode')] });
    w.policy.enabled = false;
    const result = await w.say('start focus mode');
    expect(w.launchApp).toHaveBeenCalledTimes(1);
    expect(titles(result.cards)).not.toContain('Focus mode is off');
    expect(w.focus.status()).toEqual({ active: false });
  });

  it('says first that no program was found, and then that focus mode is off, when nothing took the words', async () => {
    const w = world();
    w.policy.enabled = false;
    const result = await w.say('start focus mode');
    expect(result.failed).toBe(true);
    expect(titles(result.cards)).toHaveLength(2);
    expect(titles(result.cards)[1]).toBe('Focus mode is off');
  });

  it('does not begin in read-only mode, and says so, but can be ended and asked about', async () => {
    const w = world();
    await w.say('focus for 25 minutes');
    w.policy.readOnly = true;
    expect(status((await w.say('how long is left in focus mode')).cards[0]).title).toBe(
      '25 minutes of focus left',
    );
    expect(status((await w.say('end focus')).cards[0]).title).toBe('Focus ended');
    expect(status((await w.say('focus for 25 minutes')).cards[0]).title).toBe(
      'Read-only mode is on',
    );
    expect(w.focus.status()).toEqual({ active: false });
  });

  it('says that it is off where there is no focus mode at all, and that it is not on', async () => {
    const w = world({ focus: false });
    expect(titles((await w.say('focus for 25 minutes')).cards)).toContain('Focus mode is off');
    expect(titles((await w.say('end focus')).cards)).toEqual(['Focus is not on']);
    expect(titles((await w.say('how long is left in focus mode')).cards)).toEqual([
      'Focus is not on',
    ]);
    expect(titles((await w.say('extend focus by 5 minutes')).cards)).toEqual(['Focus mode is off']);
  });
});
