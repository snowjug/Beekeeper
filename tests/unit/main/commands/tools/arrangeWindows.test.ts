import { describe, expect, it } from 'vitest';
import type { Card, ConversationTurn, StatusCard } from '@shared/cards';
import type { Monitor } from '@shared/hive/tools/windows/types';
import { allCommands, createCommandEngine } from '@main/commands';
import type { ProbedWindow } from '@main/hive/drive/windows';
import { createFakeServices, NOW, parseContext, runContext, turn } from '../helpers';
import {
  FULL,
  listed,
  RIGHT,
  windowsWorld,
  type WindowsWorld,
} from '../../hive/tools/windows/support';

const engine = createCommandEngine({ modules: allCommands });
const idFor = (text: string, turns: readonly ConversationTurn[] = []): string | null =>
  engine.parse(text, parseContext(turns))?.command.id ?? null;

const status = (card: Card | undefined): StatusCard => {
  if (card?.kind !== 'status') throw new Error('not a status card');
  return card;
};

/** Chrome in front, notepad and code behind it, and the commands of the bar over the service that arranges them. */
function world(options: { off?: boolean; monitors?: Monitor[]; windows?: ProbedWindow[] } = {}) {
  const held: WindowsWorld = windowsWorld(
    options.windows ?? [
      listed('1', 'chrome', { x: 50, y: 50, width: 1000, height: 700 }),
      listed('2', 'notepad', { x: 200, y: 200, width: 600, height: 400 }),
      listed('3', 'code', { x: 300, y: 100, width: 900, height: 800 }),
    ],
    options.monitors === undefined ? {} : { monitors: options.monitors },
  );
  held.placer.foreground = { id: '1', pid: 1001 };
  held.arranger.noteForeground();
  const services = createFakeServices(allCommands, {
    tools: {
      files: {
        unavailable: () => null,
        roots: () => [],
        search: () => Promise.reject(new Error('not used')),
        open: () => Promise.reject(new Error('not used')),
        reveal: () => Promise.reject(new Error('not used')),
      },
      ...(options.off === true ? {} : { windows: held.arranger }),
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
  return { ...held, say };
}

describe('the words that arrange windows reach the command', () => {
  it.each([
    'snap this window left',
    'snap this window to the top right corner',
    'maximize this window',
    'minimise everything',
    'move this window to my other monitor',
    'tile my windows',
    'cascade my windows',
    'put chrome and notepad side by side',
    'put my windows back',
    'center this window',
  ])('"%s"', (words) => {
    expect(idFor(words)).toBe('arrange-windows');
  });

  it('takes a bare "undo" for the windows only right after they were arranged', () => {
    const arranged = [turn('arrange-windows', 'snap this window left')];
    expect(idFor('undo', arranged)).toBe('arrange-windows');
    expect(idFor('undo that', arranged)).toBe('arrange-windows');
    expect(idFor('undo')).not.toBe('arrange-windows');
    expect(idFor('undo', [turn('organize-files', 'organize my downloads')])).not.toBe(
      'arrange-windows',
    );
    // And it leaves the words of the other undo where they were.
    expect(idFor('undo the file sorting')).toBe('undo-file-changes');
  });

  it('does not take what other commands are for', () => {
    for (const words of [
      'open chrome',
      'close notepad',
      'what is the weather',
      'take a screenshot',
    ]) {
      expect(idFor(words)).not.toBe('arrange-windows');
    }
  });
});

describe('arranging windows from the bar', () => {
  it('moves the window that was in front, says what it did in words that name the program and not the window, and offers to put it back', async () => {
    const w = world();
    const result = await w.say('snap this window left');
    const card = status(result.cards[0]);
    expect(card.title).toBe('Snapped chrome to the left half');
    expect(card.tone).toBe('success');
    expect(card.actions).toEqual([
      { type: 'command', label: 'Put them back', text: 'put my windows back' },
    ]);
    expect(result.speech).toBe('Done.');
    expect(JSON.stringify(result)).not.toContain('document that is private');
    expect(w.placer.placed).toEqual([
      { id: '1', target: { rect: { x: 0, y: 0, width: 960, height: 1040 } } },
    ]);
  });

  it.each([
    ['maximize this window', 'Maximized chrome'],
    ['minimize this window', 'Minimized chrome'],
    ['center this window', 'Snapped chrome to the center'],
    ['tile my windows', 'Put chrome, notepad and code in a grid'],
    ['stack my windows', 'Put chrome, notepad and code one above the other'],
    ['put chrome and notepad side by side', 'Put chrome and notepad side by side'],
    ['minimize everything', 'Minimized chrome, notepad and code'],
  ])('"%s" says "%s"', async (words, title) => {
    const w = world();
    expect(status((await w.say(words)).cards[0]).title).toBe(title);
  });

  it('says which window it could not move, and what it did move', async () => {
    const w = world();
    w.placer.answers.set('2', { ok: false, reason: 'refused' });
    const card = status((await w.say('put chrome and notepad side by side')).cards[0]);
    expect(card.tone).toBe('warning');
    expect(card.title).toBe('Arranged chrome');
    expect(card.detail).toBe(
      'notepad: Windows refused (a program that runs as administrator cannot be moved).',
    );
  });

  it('says so when the programs that were named have no window', async () => {
    const w = world();
    const card = status((await w.say('put chrome and excel side by side')).cards[0]);
    expect(card.detail).toContain('no window of excel to arrange');
  });

  it('puts notepad and file explorer side by side, as the guide says: the window of File Explorer is told by its program, and its title is only the folder that it shows', async () => {
    const w = world({
      windows: [
        listed('1', 'notepad'),
        listed('2', 'explorer.exe', undefined, { title: 'Downloads' }),
      ],
    });
    const card = status((await w.say('put notepad and file explorer side by side')).cards[0]);
    expect(card.title).toBe('Put notepad and explorer side by side');
    expect(card.tone).toBe('success');
    expect(w.placer.placed).toEqual([
      { id: '1', target: { rect: { x: 0, y: 0, width: 960, height: 1040 } } },
      { id: '2', target: { rect: { x: 960, y: 0, width: 960, height: 1040 } } },
    ]);
  });

  it('moves the window to the monitor on a side, and says that there is none, and moves nothing, when it is on the last one that way', async () => {
    const w = world({ monitors: [FULL, RIGHT] });
    const refused = await w.say('move this window to the left monitor');
    const card = status(refused.cards[0]);
    expect(card.title).toBe('There is no monitor that way');
    expect(card.tone).toBe('warning');
    expect(card.detail).toBe(
      'Move to the monitor on the left. The window is already on the monitor that is furthest that way. "Move this window to my next monitor" goes round all of them.',
    );
    expect(refused.failed).toBe(true);
    expect(w.placer.placed).toEqual([]);
    const moved = await w.say('move this window to the right monitor');
    expect(status(moved.cards[0]).title).toBe('Moved chrome to your right monitor');
    const again = await w.say('move this window to the right monitor');
    expect(status(again.cards[0]).title).toBe('There is no monitor that way');
    expect(status(again.cards[0]).detail).toContain('Move to the monitor on the right.');
  });

  it.each([
    ['move this window to my other monitor', 'Move to another monitor.'],
    ['move this window to the previous monitor', 'Move to another monitor.'],
    ['move this window to the left monitor', 'Move to the monitor on the left.'],
    ['move this window to the right monitor', 'Move to the monitor on the right.'],
    ['move this window to my second monitor', 'Move to the second monitor.'],
    ['move this window to my last monitor', 'Move to the last monitor.'],
  ])('says what "%s" asked for when there is only one monitor', async (words, asked) => {
    const card = status((await world().say(words)).cards[0]);
    expect(card.title).toBe('You have only one monitor');
    expect(card.detail).toBe(`${asked} There is no other monitor to move the window to.`);
  });

  it('refuses and says why when no window was noted', async () => {
    const w = world();
    w.arranger.endPrivateSession();
    const result = await w.say('snap this window left');
    expect(status(result.cards[0]).title).toBe('I do not know which window you mean');
    expect(result.failed).toBe(true);
    expect(w.placer.placed).toEqual([]);
  });

  it('says that arranging windows is off, and where to turn it on, when it is', async () => {
    const w = world();
    w.policy.enabled = false;
    const result = await w.say('tile my windows');
    expect(status(result.cards[0]).title).toBe('Arranging windows is off');
    expect(status(result.cards[0]).detail).toContain('Settings > Tools');
    expect(result.failed).toBeUndefined();
    const without = world({ off: true });
    expect(status((await without.say('tile my windows')).cards[0]).title).toBe(
      'Arranging windows is off',
    );
  });

  it('says that read-only mode is on, and moves nothing, when it is', async () => {
    const w = world();
    w.policy.readOnly = true;
    const result = await w.say('maximize this window');
    expect(status(result.cards[0]).title).toBe('Read-only mode is on');
    expect(w.placer.placed).toEqual([]);
  });

  it('puts the windows back, says which it put back and which it left, and says when there is nothing to put back', async () => {
    const w = world();
    expect(status((await w.say('put my windows back')).cards[0]).title).toBe(
      'There is no arrangement to put back',
    );
    await w.say('put chrome and notepad side by side');
    const chrome = w.placer.standings.get('1');
    if (chrome === undefined) throw new Error('chrome is not there');
    w.placer.standings.set('1', { ...chrome, frame: { ...chrome.frame, y: chrome.frame.y + 90 } });
    const back = status((await w.say('put my windows back')).cards[0]);
    expect(back.title).toBe('Put notepad back');
    expect(back.tone).toBe('warning');
    expect(back.detail).toBe('chrome moved since, so I left it where it is.');
  });

  it('says that read-only mode, turned on while the windows were being moved, left the rest as it was, and still offers to put back what moved', async () => {
    const w = world();
    w.placer.during = () => {
      w.policy.readOnly = true;
    };
    const card = status((await w.say('tile my windows')).cards[0]);
    expect(card.tone).toBe('warning');
    expect(card.title).toBe('Arranged chrome');
    expect(card.detail).toBe(
      'Read-only mode was turned on while this was done, so the windows that were not reached were left as they are.',
    );
    expect(card.actions?.map((action) => action.label)).toEqual(['Put them back']);
  });

  it('says that the switch, turned off while the windows were being moved, left the rest as it was, and offers nothing to put back', async () => {
    const w = world();
    w.placer.during = () => {
      w.policy.enabled = false;
    };
    const card = status((await w.say('tile my windows')).cards[0]);
    expect(card.title).toBe('Arranged chrome');
    expect(card.detail).toBe(
      'Arranging windows was turned off while this was done, so the windows that were not reached were left as they are.',
    );
    expect(card.actions).toBeUndefined();
  });

  it('says the same of the windows that were being put back', async () => {
    const w = world();
    await w.say('put chrome and notepad side by side');
    const restore = w.placer.restore.bind(w.placer);
    w.placer.restore = (window, token, signal) => {
      w.policy.readOnly = true;
      return restore(window, token, signal);
    };
    const back = status((await w.say('put my windows back')).cards[0]);
    expect(back.title).toBe('Put notepad back');
    expect(back.detail).toBe(
      'Read-only mode was turned on while this was done, so the windows that were not reached were left as they are.',
    );
  });
});

describe('what is said, and whether the bar goes away by itself, when windows are arranged and put back', () => {
  const REFUSED = 'Windows refused (a program that runs as administrator cannot be moved)';

  it('says "Done." and closes the bar when a window moved', async () => {
    const w = world();
    const result = await w.say('snap this window left');
    expect(result.speech).toBe('Done.');
    expect(result.autoCloseMs).toBe(3000);
    expect(result.failed).toBeUndefined();
  });

  it('says that it could not arrange the windows, with the reason, and keeps the bar up, when every window was refused', async () => {
    const w = world();
    w.placer.answers.set('1', { ok: false, reason: 'refused' });
    const result = await w.say('snap this window left');
    const card = status(result.cards[0]);
    expect(card.title).toBe('I could not arrange the windows');
    expect(result.speech).toBe(`I could not arrange the windows. chrome: ${REFUSED}.`);
    expect(result.autoCloseMs).toBeUndefined();
    expect(result.failed).toBe(true);
  });

  it.each([
    ['gone', { ok: false, reason: 'gone' }, 'it was closed'],
    ['failed', { ok: false, reason: 'failed' }, 'it could not be moved'],
    [
      'not where it was put',
      {
        ok: false,
        reason: 'not-where-put',
        standing: {
          state: 'normal',
          frame: { x: 10, y: 10, width: 500, height: 400 },
          resizable: true,
          recoverable: true,
          token: 'x',
        },
      },
      'it did not stay where it was put (it has a size of its own)',
    ],
  ] as const)(
    'does not say "Done." either when every window is %s',
    async (_what, answer, problem) => {
      const w = world();
      w.placer.answers.set('1', answer);
      w.placer.answers.set('2', answer);
      const result = await w.say('put chrome and notepad side by side');
      expect(result.speech).toBe(
        `I could not arrange the windows. chrome: ${problem}. notepad: ${problem}.`,
      );
      expect(result.autoCloseMs).toBeUndefined();
      expect(result.failed).toBe(true);
    },
  );

  it('says that programs that were named have no window, and keeps the bar up, when nothing else was done', async () => {
    const w = world({ windows: [listed('1', 'chrome'), listed('2', 'notepad')] });
    w.placer.answers.set('1', { ok: false, reason: 'refused' });
    const result = await w.say('put chrome and excel side by side');
    expect(result.speech).toBe(
      `I could not arrange the windows. chrome: ${REFUSED}. no window of excel to arrange.`,
    );
    expect(result.autoCloseMs).toBeUndefined();
  });

  it('says "Done." and closes the bar when at least one window moved, though another was refused, and the card still says which', async () => {
    const w = world();
    w.placer.answers.set('2', { ok: false, reason: 'refused' });
    const result = await w.say('put chrome and notepad side by side');
    expect(status(result.cards[0]).detail).toBe(`notepad: ${REFUSED}.`);
    expect(result.speech).toBe('Done.');
    expect(result.autoCloseMs).toBe(3000);
    expect(result.failed).toBeUndefined();
  });

  it('says that the windows are there already, and closes the bar, when they are where they were asked to be', async () => {
    const w = world();
    await w.say('snap this window left');
    const result = await w.say('snap this window left');
    expect(status(result.cards[0]).title).toBe('Already there');
    expect(result.speech).toBe('Already there.');
    expect(result.autoCloseMs).toBe(3000);
    expect(result.failed).toBeUndefined();
  });

  it('keeps the bar up, and says what was not done, when a window is there already and another was refused', async () => {
    const w = world();
    w.placer.add('1', { x: 0, y: 0, width: 960, height: 1040 });
    w.placer.answers.set('2', { ok: false, reason: 'refused' });
    const result = await w.say('put chrome and notepad side by side');
    expect(status(result.cards[0]).title).toBe('Already there');
    expect(result.speech).toBe(`Already there. notepad: ${REFUSED}.`);
    expect(result.autoCloseMs).toBeUndefined();
    expect(result.failed).toBeUndefined();
  });

  it('says "Done." and closes the bar when the windows were put back', async () => {
    const w = world();
    await w.say('put chrome and notepad side by side');
    const result = await w.say('put my windows back');
    expect(status(result.cards[0]).title).toBe('Put notepad and chrome back');
    expect(result.speech).toBe('Done.');
    expect(result.autoCloseMs).toBe(3000);
    expect(result.failed).toBeUndefined();
  });

  it('says that it could not put the windows back, with the reason, and keeps the bar up, when no window was restored', async () => {
    const w = world();
    await w.say('snap this window left');
    const chrome = w.placer.standings.get('1');
    if (chrome === undefined) throw new Error('chrome is not there');
    w.placer.standings.set('1', { ...chrome, frame: { ...chrome.frame, y: chrome.frame.y + 90 } });
    const result = await w.say('put my windows back');
    expect(status(result.cards[0]).title).toBe('I could not put the windows back');
    expect(result.speech).toBe(
      'I could not put the windows back. chrome moved since, so I left it where it is.',
    );
    expect(result.autoCloseMs).toBeUndefined();
    expect(result.failed).toBe(true);
  });

  it('says that it could not put the windows back when Windows would not, and keeps the bar up', async () => {
    const w = world();
    await w.say('snap this window left');
    w.placer.restore = () => Promise.resolve({ ok: false, reason: 'failed' });
    const result = await w.say('put my windows back');
    expect(result.speech).toBe('I could not put the windows back. chrome could not be put back.');
    expect(result.autoCloseMs).toBeUndefined();
    expect(result.failed).toBe(true);
  });

  it('says "Done." and closes the bar when at least one window was put back, though another was moved since', async () => {
    const w = world();
    await w.say('put chrome and notepad side by side');
    const chrome = w.placer.standings.get('1');
    if (chrome === undefined) throw new Error('chrome is not there');
    w.placer.standings.set('1', { ...chrome, frame: { ...chrome.frame, y: chrome.frame.y + 90 } });
    const result = await w.say('put my windows back');
    expect(status(result.cards[0]).detail).toBe('chrome moved since, so I left it where it is.');
    expect(result.speech).toBe('Done.');
    expect(result.autoCloseMs).toBe(3000);
    expect(result.failed).toBeUndefined();
  });
});
