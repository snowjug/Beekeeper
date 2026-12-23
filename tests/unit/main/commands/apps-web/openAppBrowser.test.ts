import { describe, expect, it } from 'vitest';
import type { StatusCard } from '@shared/cards';
import { browserMatches, openAppCommand } from '@main/commands/apps-web/open-app';
import type { MemoryService } from '@main/commands/types';
import type { BrowserPreference } from '@main/memory/typed';
import { rankApps } from '@main/system/appRanking';
import type { AppMatch, InstalledApp } from '@main/system/types';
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
    // What is said aloud may go to a voice in the cloud, and the browser that the memory says is the memory's to give only when the user allows that: it is on the
    // card, which is for the user, and not in the words that are spoken (c-wire 024704 F1).
    expect(result.speech).toBe('Opening your browser.');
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
    expect(statusOf(first.cards).title).toBe('I do not know your browser yet');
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
      'You told me that it is your browser, and it does not look installed on this PC. To change it, say "what do you remember" and forget that one, and then tell me another: "remember that my browser is Edge".',
    );
    expect(result.failed).toBe(true);
    expect(result.speech).toBe("I couldn't find your browser.");
    expect(harness.system.launchApp).not.toHaveBeenCalled();
    expect(harness.ui.openExternal).not.toHaveBeenCalled();
  });

  // c-sec 032628 F3 (P0) and c-cor 032508 F2: the speech of a launch that failed ("Sorry, I couldn't open Microsoft Edge.") named the browser that the memory says, and what is
  // spoken may go to a voice in the cloud. The card is for the user and keeps the name; what is spoken says "your browser". A browser that the user named is spoken as it was.
  it.each([
    ['an error that names the program', new Error('Microsoft Edge could not be started.')],
    ['an error that says nothing', new Error('')],
  ])(
    'speaks "your browser", and not its name, when the launch of the browser that the memory says fails with %s',
    async (_what, failure) => {
      const harness = createHarness({
        memory: remembers({ state: 'known', browser: 'Edge' }),
        system: {
          findApps: () => Promise.resolve([hit('Microsoft Edge')]),
          launchApp: () => Promise.reject(failure),
        },
      });
      const result = await runCommand(openAppCommand, { query: 'browser' }, harness);
      expect(harness.system.launchApp).toHaveBeenCalledOnce();
      expect(result.failed).toBe(true);
      expect(result.speech).toBe("Sorry, I couldn't open your browser.");
      expect(result.speech).not.toContain('Edge');
      expect(statusOf(result.cards).title).toBe("I couldn't open Microsoft Edge");
    },
  );

  it('speaks the name of an app that the user named when its launch fails, as it did', async () => {
    const harness = createHarness({
      memory: remembers({ state: 'known', browser: 'Edge' }),
      system: {
        findApps: () => Promise.resolve([hit('Microsoft Edge')]),
        launchApp: () => Promise.reject(new Error('')),
      },
    });
    const result = await runCommand(openAppCommand, { query: 'edge' }, harness);
    expect(result.failed).toBe(true);
    expect(result.speech).toBe("Sorry, I couldn't open Microsoft Edge.");
  });

  // c-wire 024704 F1 (P0): what is said aloud may go to a voice in the cloud, and the browser that the memory says is the memory's to give only when the user allows that.
  // The cards, which are for the user, say which browser; the words that are spoken never do, in any answer that comes of the memory.
  it.each([
    [
      'one app that comes close to it',
      [hit('Opera', 0.7)],
      'Did you mean Opera?',
      'Which one did you mean?',
    ],
    [
      'more than one app that comes close to it',
      [hit('Opera', 0.8), hit('Opera Browser', 0.79)],
      'Which one did you mean?',
      'Which one did you mean?',
    ],
  ])(
    'asks which one is meant, aloud, without naming the browser that the memory says, when %s',
    async (_what, apps, title, spoken) => {
      const harness = createHarness({
        memory: remembers({ state: 'known', browser: 'Opera' }),
        system: { findApps: () => Promise.resolve(apps) },
      });
      const result = await runCommand(openAppCommand, { query: 'browser' }, harness);
      expect(statusOf(result.cards).title).toBe(title);
      expect(result.speech).toBe(spoken);
      expect(result.failed).toBe(true);
      expect(harness.system.launchApp).not.toHaveBeenCalled();
    },
  );

  it('speaks an app that the user named as it always did: no memory is in it', async () => {
    const harness = createHarness({
      memory: remembers({ state: 'known', browser: 'Edge' }),
      system: {
        findApps: () => Promise.resolve([hit('Notepad')]),
        launchApp: () => Promise.resolve(),
      },
    });
    const result = await runCommand(openAppCommand, { query: 'notepad' }, harness);
    expect(result.speech).toBe('Opening Notepad.');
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
    expect(result.speech).toBe('Which browser? I remember more than one.');
    expect(result.failed).toBe(true);
    expect(result.pin).toBe(true);
    expect(harness.system.findApps).not.toHaveBeenCalled();
    expect(harness.system.launchApp).not.toHaveBeenCalled();
    expect(harness.ui.openExternal).not.toHaveBeenCalled();
  });

  // c-docs 112251 F1 (P0): the default settings have the memory off, and "open my browser" then opened https://www.bing.com/ on its own: a page of Microsoft that nobody asked for, and PRIVACY.md did not
  // say so. Nothing is opened now: the card says so and offers the Windows default as a button, which opens it when it is pressed.
  const OFFER =
    ' Nothing was opened. The button opens the Windows default browser on bing.com, a web page of Microsoft.';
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
  ])(
    'opens nothing, says why, and offers the Windows default as a button, when %s',
    async (_why, state, detail) => {
      const harness = createHarness({ memory: remembers(state) });
      const result = await runCommand(openAppCommand, { query: 'browser' }, harness);
      expect(harness.ui.openExternal).not.toHaveBeenCalled();
      expect(harness.system.findApps).not.toHaveBeenCalled();
      expect(harness.system.launchApp).not.toHaveBeenCalled();
      const card = statusOf(result.cards);
      expect(card.title).toBe('I do not know your browser yet');
      expect(card.detail).toBe(`${detail}${OFFER}`);
      expect(card.tone).toBe('warning');
      expect(card.actions).toEqual([
        {
          type: 'url',
          label: 'Open the Windows default browser',
          url: 'https://www.bing.com/',
        },
      ]);
      expect(result.speech).toBe('I do not know your browser yet, so I have not opened anything.');
      // It did not do what was asked, a task is told so, and the card waits to be read and pressed: it does not go away by itself.
      expect(result.failed).toBe(true);
      expect(result.pin).toBe(true);
      expect(result.autoCloseMs).toBeUndefined();
    },
  );

  it('opens nothing where there is no memory at all, which is what the default settings come to', async () => {
    const harness = createHarness();
    const result = await runCommand(openAppCommand, { query: 'browser' }, harness);
    expect(harness.ui.openExternal).not.toHaveBeenCalled();
    expect(harness.system.launchApp).not.toHaveBeenCalled();
    const card = statusOf(result.cards);
    expect(card.title).toBe('I do not know your browser yet');
    expect(card.detail).toBe(
      `I do not know your browser yet. Say "remember that my browser is Edge", and I will open it next time.${OFFER}`,
    );
    expect(card.actions?.map((action) => action.type)).toEqual(['url']);
  });

  it('keeps what the user said and the browsers that the memory keeps out of what is spoken: the card says which, and the words that are spoken say only that there are more than one', async () => {
    const harness = createHarness({
      memory: remembers({ state: 'conflict', browsers: ['Edge', 'Brave'] }),
    });
    const result = await runCommand(openAppCommand, { query: 'browser' }, harness);
    expect(result.speech).toBe('Which browser? I remember more than one.');
    expect(statusOf(result.cards).detail).toContain('Edge and Brave');
  });

  it('names three browsers with commas and one "and", with a button for each, on the card', async () => {
    const harness = createHarness({
      memory: remembers({ state: 'conflict', browsers: ['Brave', 'Chrome', 'Edge'] }),
    });
    const result = await runCommand(openAppCommand, { query: 'default browser' }, harness);
    expect(result.speech).toBe('Which browser? I remember more than one.');
    expect(statusOf(result.cards).detail).toContain('Brave, Chrome and Edge');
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

/** The shortcuts that are installed, ranked for each name as the application ranks them. */
const installed = (...names: string[]): InstalledApp[] =>
  names.map((name) => ({
    name,
    key: name.toLowerCase(),
    kind: 'shortcut',
    target: `C:\\Start Menu\\${name}.lnk`,
  }));

// c-adv 235415 F4 (P1): the browser that the memory says is looked for as any app is, and an app whose name only comes close to it (`Chrome Remote Desktop` for `Chrome`: a
// score of 0.89 with the real ranking, above what opens an app with no question) was opened in its place. Only a browser is opened for the browser of the user.
describe('open-app, for the browser of the user: only that browser is opened for it (c-adv 235415 F4, F5)', () => {
  const run = (browser: string, apps: InstalledApp[]) => {
    const harness = createHarness({
      memory: remembers({ state: 'known', browser }),
      system: {
        findApps: (query, limit) => Promise.resolve(rankApps(query, apps, limit)),
        launchApp: () => Promise.resolve(),
      },
    });
    return { harness, result: runCommand(openAppCommand, { query: 'my browser' }, harness) };
  };

  it.each([
    ['Chrome', ['Chrome Remote Desktop']],
    ['Edge', ['Microsoft Edge WebView2 Runtime']],
    ['Firefox', ['Firefox Developer Tools Helper']],
    ['Opera', ['Opera Installer']],
  ])(
    'opens nothing, and says that the browser is not installed, when only an app that comes close to the name of %s is: %j',
    async (browser, names) => {
      const { harness, result } = run(browser, installed(...names));
      const done = await result;
      expect(harness.system.launchApp).not.toHaveBeenCalled();
      expect(done.failed).toBe(true);
      expect(statusOf(done.cards).title).toBe(`I couldn't find ${browser}`);
    },
  );

  it.each([
    ['Chrome', ['Chrome Remote Desktop', 'Google Chrome'], 'Google Chrome'],
    ['Chrome', ['Google Chrome', 'Chrome Remote Desktop'], 'Google Chrome'],
    ['Edge', ['Microsoft Edge', 'Microsoft Edge WebView2 Runtime'], 'Microsoft Edge'],
    ['Firefox', ['Mozilla Firefox'], 'Mozilla Firefox'],
    ['Brave', ['Brave'], 'Brave'],
    ['Vivaldi', ['Vivaldi'], 'Vivaldi'],
    ['Opera', ['Opera GX', 'Opera'], 'Opera'],
    ['Opera GX', ['Opera', 'Opera GX'], 'Opera GX'],
    // The shortcuts that some browsers are installed with say the word: they are the browser all the same.
    ['Opera', ['Opera Browser'], 'Opera Browser'],
    ['Opera', ['Opera GX Browser', 'Opera Browser'], 'Opera Browser'],
    ['Opera GX', ['Opera GX Browser'], 'Opera GX Browser'],
    ['Brave', ['Brave Browser'], 'Brave Browser'],
    ['Firefox', ['Firefox Private Browsing', 'Firefox'], 'Firefox'],
  ])('opens %s, which is installed, among %j: %s', async (browser, names, opened) => {
    const { harness, result } = run(browser, installed(...names));
    const done = await result;
    expect(done.failed).toBeUndefined();
    expect(harness.system.launchApp).toHaveBeenCalledOnce();
    expect(harness.system.launchApp.mock.calls[0]?.[0]).toMatchObject({ name: opened });
  });

  it('does not hold a name that the user said to the same rule: an app that is named is opened as any app is', async () => {
    const harness = createHarness({
      memory: remembers({ state: 'known', browser: 'Chrome' }),
      system: {
        findApps: (query, limit) =>
          Promise.resolve(rankApps(query, installed('Chrome Remote Desktop'), limit)),
        launchApp: () => Promise.resolve(),
      },
    });
    await runCommand(openAppCommand, { query: 'chrome remote desktop' }, harness);
    expect(harness.system.launchApp).toHaveBeenCalledOnce();
  });

  // The assistant keeps one browser: it does not keep another beside it until the first is forgotten (`held`, "I remember a different browser"), so the card that
  // says that the browser is not here says that step first.
  it('says, when the browser is not installed, how to change it: forget the one that is kept, and then tell another', async () => {
    const { result } = run('Opera', installed());
    const card = statusOf((await result).cards);
    expect(card.detail).toMatch(/forget/i);
    expect(card.detail).toContain('"remember that my browser is Edge"');
    expect(card.detail).toContain('what do you remember');
  });
});

// p5-code-review P1: a step of a task that was checked as "my browser" while the memory did not say one browser (it knew none, it was off, it could not be read, or two were
// kept) opens nothing, and says what the memory said when it was checked, as the command says it: the user is asked which, with a button for each, and the miss is told
// as a miss. The memory is not asked again: what is said is what was checked, and a browser that is taught in between is for the next request.
describe('open-app, for the browser of the user, in a step that was checked when the memory said no one browser', () => {
  const asChecked = async (said: BrowserPreference) => {
    const memory = remembers({ state: 'known', browser: 'Edge' });
    const harness = createHarness({ memory });
    const result = await runCommand(
      openAppCommand,
      { query: 'my browser', expect: null, said },
      harness,
    );
    return { harness, memory, result };
  };

  it.each([
    ['it knows none yet', { state: 'unknown' } as const, /do not know your browser yet/],
    ['the memory is off', { state: 'off' } as const, /Memory is off/],
    ['the memory cannot be read', { state: 'unavailable' } as const, /cannot read my memory/],
  ])(
    'tells the miss as the command tells it, and opens nothing, when %s',
    async (_why, preference, words) => {
      const { harness, memory, result } = await asChecked(preference);
      expect(result.failed).toBe(true);
      const card = statusOf(result.cards);
      expect(card.title).toBe('I do not know which browser to open');
      expect(card.detail).toMatch(words);
      expect(card.detail).toContain('Nothing was opened');
      expect(harness.system.launchApp).not.toHaveBeenCalled();
      expect(harness.ui.openExternal).not.toHaveBeenCalled();
      // The memory says a browser now, and it is not what was checked: it is not asked.
      expect(memory.asked).toBe(0);
    },
  );

  it('asks which, with a button for each, and opens nothing, when two browsers were kept', async () => {
    const { harness, memory, result } = await asChecked({
      state: 'conflict',
      browsers: ['Chrome', 'Edge'],
    });
    expect(result.failed).toBe(true);
    expect(result.speech).toBe('Which browser? I remember more than one.');
    const card = statusOf(result.cards);
    expect(card.title).toBe('Which browser?');
    expect(card.actions?.map((action) => action.label)).toEqual(['Open Chrome', 'Open Edge']);
    expect(harness.system.launchApp).not.toHaveBeenCalled();
    expect(harness.ui.openExternal).not.toHaveBeenCalled();
    expect(memory.asked).toBe(0);
  });
});

// A step that was checked for the browser that the memory said is run for that browser, which is looked for as the request is: among the apps that are that browser.
describe('open-app, in a step that was checked for the browser that the memory said', () => {
  it('opens nothing, and says that the browser is not installed, when only an app that comes close to its name is', async () => {
    const harness = createHarness({
      system: {
        findApps: (query, limit) =>
          Promise.resolve(rankApps(query, installed('Chrome Remote Desktop'), limit)),
        launchApp: () => Promise.resolve(),
      },
    });
    const result = await runCommand(
      openAppCommand,
      { query: 'Chrome', remembered: true, expect: null },
      harness,
    );
    expect(result.failed).toBe(true);
    expect(statusOf(result.cards).title).toBe("I couldn't find Chrome");
    expect(harness.system.launchApp).not.toHaveBeenCalled();
  });
});

describe('browserMatches', () => {
  const names = (browser: string, ...apps: string[]): string[] =>
    browserMatches(
      browser,
      apps.map((name) => hit(name)),
    ).map((found) => found.app.name);

  it('keeps the apps that are the browser, by the names that it is called by, and no other that comes close', () => {
    expect(names('Chrome', 'Chrome Remote Desktop', 'Google Chrome', 'Chrome')).toEqual([
      'Google Chrome',
      'Chrome',
    ]);
    expect(names('Edge', 'Microsoft Edge WebView2 Runtime', 'Microsoft Edge')).toEqual([
      'Microsoft Edge',
    ]);
  });

  it('knows the word Browser after the name, and keeps Opera and Opera GX apart', () => {
    expect(names('Opera', 'Opera GX Browser', 'Opera Browser', 'Opera Installer')).toEqual([
      'Opera Browser',
    ]);
    expect(names('Opera GX', 'Opera GX Browser', 'Opera Browser')).toEqual(['Opera GX Browser']);
  });

  it('keeps none for a name that is no browser that is known', () => {
    expect(names('Notepad', 'Notepad', 'Notepad++')).toEqual([]);
  });
});
