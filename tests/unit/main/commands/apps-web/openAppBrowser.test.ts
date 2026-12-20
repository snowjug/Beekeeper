import { describe, expect, it } from 'vitest';
import type { StatusCard } from '@shared/cards';
import { openAppCommand } from '@main/commands/apps-web/open-app';
import type { MemoryService } from '@main/commands/types';
import type { BrowserPreference } from '@main/memory/typed';
import type { AppMatch } from '@main/system/types';
import { createHarness, match, runCommand, scoreOf, slotsOf } from './support';

const hit = (name: string, score = 0.97): AppMatch => ({
  app: { name, key: name.toLowerCase(), kind: 'shortcut', target: `C:\\Start Menu\\${name}.lnk` },
  score,
});

/** A memory that says what a test says that it says. */
function remembers(preference: BrowserPreference): MemoryService & { asked: number } {
  const service = {
    asked: 0,
    browser(): BrowserPreference {
      service.asked += 1;
      return preference;
    },
  };
  return service;
}

const statusOf = (cards: readonly { kind: string }[]): StatusCard => {
  const card = cards[0];
  if (card?.kind !== 'status') throw new Error(`not a status card: ${JSON.stringify(card)}`);
  return card as StatusCard;
};

describe('open-app, for the browser of the user: what is a request for it', () => {
  it.each([
    'open my browser',
    'open the browser',
    'open browser',
    'launch my browser',
    'open my default browser',
    'open web browser',
    'open my favourite browser',
    'start my browser',
    'run the browser',
  ])('takes "%s" for a request that is certain', (text) => {
    expect(slotsOf(openAppCommand, text)).not.toBeNull();
    expect(scoreOf(openAppCommand, text)).toBe(0.93);
  });

  it('is as careful with a typo in the verb as it is with a name that it knows', () => {
    expect(scoreOf(openAppCommand, 'opne my browser')).toBe(0.85);
  });

  it.each([
    ['open browser history', 0.62],
    ['open discord', 0.62],
    ['start discord', 0.52],
    ['open edge browser', 0.93],
    ['open my chrome browser', 0.93],
  ])(
    'scores "%s" as it did before: it is no request for the browser of the user',
    (text, score) => {
      expect(scoreOf(openAppCommand, text)).toBe(score);
    },
  );

  it('still opens "open edge" as the app that it is named', () => {
    expect(match(openAppCommand, 'open edge')?.slots).toEqual({ query: 'edge' });
    expect(scoreOf(openAppCommand, 'open edge')).toBe(0.93);
  });
});

describe('open-app, for the browser of the user: what it opens', () => {
  it('opens the browser that the memory says, by its name, as it would open any app of that name', async () => {
    const memory = remembers({ state: 'known', browser: 'Edge' });
    const harness = createHarness({
      memory,
      system: {
        findApps: () => Promise.resolve([hit('Microsoft Edge')]),
        launchApp: () => Promise.resolve(),
      },
    });
    const result = await runCommand(openAppCommand, { query: 'browser' }, harness);
    expect(harness.system.findApps).toHaveBeenCalledOnce();
    expect(harness.system.findApps.mock.calls[0]?.[0]).toBe('Edge');
    expect(harness.system.launchApp).toHaveBeenCalledOnce();
    expect(harness.ui.openExternal).not.toHaveBeenCalled();
    expect(statusOf(result.cards).title).toBe('Opening Microsoft Edge');
    expect(result.speech).toBe('Opening Microsoft Edge.');
    expect(result.failed).toBeUndefined();
  });

  it('reads the memory when it runs, and not before: what was taught in between is used', async () => {
    let browser: BrowserPreference = { state: 'unknown' };
    const memory: MemoryService = { browser: () => browser };
    const harness = createHarness({
      memory,
      system: {
        findApps: () => Promise.resolve([hit('Google Chrome')]),
        launchApp: () => Promise.resolve(),
      },
    });
    const first = await runCommand(openAppCommand, { query: 'browser' }, harness);
    expect(harness.system.launchApp).not.toHaveBeenCalled();
    expect(statusOf(first.cards).title).toBe('Opening the Windows default browser');
    browser = { state: 'known', browser: 'Chrome' };
    const second = await runCommand(openAppCommand, { query: 'my browser' }, harness);
    expect(harness.system.launchApp).toHaveBeenCalledOnce();
    expect(statusOf(second.cards).title).toBe('Opening Google Chrome');
  });

  it('says so, and opens nothing else, when the browser that the memory says is not on this PC', async () => {
    const harness = createHarness({
      memory: remembers({ state: 'known', browser: 'Opera' }),
      system: { findApps: () => Promise.resolve([]) },
    });
    const result = await runCommand(openAppCommand, { query: 'browser' }, harness);
    const card = statusOf(result.cards);
    expect(card.title).toBe("I couldn't find Opera");
    expect(card.detail).toBe(
      'You told me that it is your browser, and it does not look installed on this PC. Tell me another one: "remember that my browser is Edge".',
    );
    expect(result.failed).toBe(true);
    expect(result.speech).toBe("I couldn't find Opera, your browser.");
    expect(harness.system.launchApp).not.toHaveBeenCalled();
    expect(harness.ui.openExternal).not.toHaveBeenCalled();
  });

  it('asks which, with a button for each, when two browsers are remembered: none is taken', async () => {
    const memory = remembers({ state: 'conflict', browsers: ['Chrome', 'Edge'] });
    const harness = createHarness({ memory });
    const result = await runCommand(openAppCommand, { query: 'browser' }, harness);
    const card = statusOf(result.cards);
    expect(card.title).toBe('Which browser?');
    expect(card.detail).toBe(
      'I remember Chrome and Edge as your browser. Say "what do you remember" and forget the one that is wrong.',
    );
    expect(card.actions).toEqual([
      { type: 'command', label: 'Open Chrome', text: 'open chrome' },
      { type: 'command', label: 'Open Edge', text: 'open edge' },
    ]);
    expect(result.speech).toBe('Which browser? I remember Chrome and Edge.');
    expect(result.failed).toBe(true);
    expect(result.pin).toBe(true);
    expect(harness.system.findApps).not.toHaveBeenCalled();
    expect(harness.system.launchApp).not.toHaveBeenCalled();
    expect(harness.ui.openExternal).not.toHaveBeenCalled();
  });

  it.each([
    [
      'it does not know it yet',
      { state: 'unknown' } as const,
      'I do not know your browser yet. Say "remember that my browser is Edge", and I will open it next time.',
    ],
    [
      'the memory is off',
      { state: 'off' } as const,
      'Memory is off, so I do not know your browser. Turn it on in Settings > Memory and say "remember that my browser is Edge".',
    ],
    [
      'the memory cannot be read',
      { state: 'unavailable' } as const,
      'I cannot read my memory right now, so I do not know your browser.',
    ],
  ])('says so before it opens the Windows default, when %s', async (_why, state, detail) => {
    const harness = createHarness({ memory: remembers(state) });
    const result = await runCommand(openAppCommand, { query: 'browser' }, harness);
    expect(harness.ui.openExternal).toHaveBeenCalledOnce();
    expect(harness.ui.openExternal).toHaveBeenCalledWith('https://www.bing.com/');
    expect(harness.system.findApps).not.toHaveBeenCalled();
    const card = statusOf(result.cards);
    expect(card.title).toBe('Opening the Windows default browser');
    expect(card.detail).toBe(detail);
    expect(card.tone).toBe('neutral');
    expect(result.speech).toBe('I do not know your browser yet: opening the Windows default.');
    expect(result.failed).toBeUndefined();
    // The card carries words to be read: it does not go away by itself, as the card of an app that was opened does.
    expect(result.autoCloseMs).toBeUndefined();
  });

  it('knows nothing of the browser, and says so, where there is no memory at all', async () => {
    const harness = createHarness();
    const result = await runCommand(openAppCommand, { query: 'browser' }, harness);
    expect(harness.ui.openExternal).toHaveBeenCalledWith('https://www.bing.com/');
    const card = statusOf(result.cards);
    expect(card.title).toBe('Opening the Windows default browser');
    expect(card.detail).toBe(
      'I do not know your browser yet. Say "remember that my browser is Edge", and I will open it next time.',
    );
  });

  it('says that the browser could not be opened when Windows refuses the address', async () => {
    const harness = createHarness({ openExternal: false, memory: remembers({ state: 'unknown' }) });
    const result = await runCommand(openAppCommand, { query: 'browser' }, harness);
    expect(result.failed).toBe(true);
    expect(statusOf(result.cards).tone).toBe('error');
  });

  it('keeps what the user said out of what is spoken: only the names of browsers that are known are', async () => {
    const harness = createHarness({
      memory: remembers({ state: 'conflict', browsers: ['Edge', 'Brave'] }),
    });
    const result = await runCommand(openAppCommand, { query: 'browser' }, harness);
    expect(result.speech).toBe('Which browser? I remember Edge and Brave.');
  });

  it('names three browsers with commas and one "and", with a button for each', async () => {
    const harness = createHarness({
      memory: remembers({ state: 'conflict', browsers: ['Brave', 'Chrome', 'Edge'] }),
    });
    const result = await runCommand(openAppCommand, { query: 'default browser' }, harness);
    expect(result.speech).toBe('Which browser? I remember Brave, Chrome and Edge.');
    expect(statusOf(result.cards).actions?.map((action) => action.label)).toEqual([
      'Open Brave',
      'Open Chrome',
      'Open Edge',
    ]);
  });

  it('opens nothing for a request for the browser of a step that was checked: the check did not know which', async () => {
    const memory = remembers({ state: 'known', browser: 'Edge' });
    const harness = createHarness({ memory });
    const result = await runCommand(openAppCommand, { query: 'browser', expect: null }, harness);
    expect(result.failed).toBe(true);
    expect(statusOf(result.cards).title).toBe('I do not know which browser to open');
    expect(harness.system.findApps).not.toHaveBeenCalled();
    expect(harness.system.launchApp).not.toHaveBeenCalled();
    expect(harness.ui.openExternal).not.toHaveBeenCalled();
    expect(memory.asked).toBe(0);
  });

  it('does not look at the memory for the name of an app, whatever it is', async () => {
    const memory = remembers({ state: 'known', browser: 'Edge' });
    const harness = createHarness({
      memory,
      system: {
        findApps: () => Promise.resolve([hit('Notepad')]),
        launchApp: () => Promise.resolve(),
      },
    });
    await runCommand(openAppCommand, { query: 'notepad' }, harness);
    await runCommand(openAppCommand, { query: 'edge browser' }, harness);
    expect(memory.asked).toBe(0);
    expect(harness.system.findApps.mock.calls.map((call) => call[0])).toEqual([
      'notepad',
      'edge browser',
    ]);
  });
});
