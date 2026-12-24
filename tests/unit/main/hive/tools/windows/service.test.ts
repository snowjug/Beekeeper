import { describe, expect, it } from 'vitest';
import { isOffLimits } from '@shared/guardian/policy';
import type { ArrangeRequest, MonitorTarget } from '@shared/hive/tools/windows/types';
import { FULL, listed, MINUTE, RIGHT, SELF_PID, windowsWorld, type WindowsWorld } from './support';

const snapLeft: ArrangeRequest = {
  operation: { kind: 'snap', where: 'left' },
  subject: { kind: 'this' },
};
const LEFT_HALF = { x: 0, y: 0, width: 960, height: 1040 };

/** Notepad, chrome and a code editor on one monitor, with chrome in front when the bar was opened. */
function threeWindows(): WindowsWorld {
  const world = windowsWorld([
    listed('1', 'chrome', { x: 50, y: 50, width: 1000, height: 700 }),
    listed('2', 'notepad', { x: 200, y: 200, width: 600, height: 400 }),
    listed(
      '3',
      'code',
      { x: 300, y: 100, width: 900, height: 800 },
      { title: 'Visual Studio Code' },
    ),
  ]);
  world.placer.foreground = { id: '1', pid: 1001 };
  return world;
}

describe('closing this window, and switching to another', () => {
  it('asks the window that was in front when the bar was opened to close', async () => {
    const world = threeWindows();
    world.placer.foreground = { id: '2', pid: 1002 };
    world.arranger.noteForeground();
    expect(await world.arranger.close(world.signal)).toEqual({ ok: true, app: 'notepad' });
    expect(world.placer.closed).toEqual(['2']);
  });

  it('with arranging off, closes the window that had the keys, an always-on-top one too, marked so that no other is taken for it', async () => {
    const world = windowsWorld([
      listed('0', 'taskmgr', { x: 0, y: 0, width: 800, height: 600 }, { topmost: true }),
      listed('1', 'chrome', { x: 50, y: 50, width: 1000, height: 700 }),
    ]);
    world.policy.enabled = false;
    world.placer.foreground = { id: '0', pid: 1000 };
    world.arranger.noteForeground();
    expect(world.placer.marks.size).toBe(1);
    expect(await world.arranger.close(world.signal)).toEqual({ ok: true, app: 'taskmgr' });
    expect(world.placer.closed).toEqual(['0']);
  });

  it('closes no window that was given the handle of the noted one since, nor one that takes no mark', async () => {
    const world = threeWindows();
    world.policy.enabled = false;
    world.arranger.noteForeground();
    world.placer.reuse('1', { x: 100, y: 100, width: 800, height: 600 });
    expect(await world.arranger.close(world.signal)).toEqual({ ok: false, reason: 'gone-window' });

    world.placer.mark = (key) => ({ id: key.id, pid: key.pid });
    world.arranger.noteForeground();
    expect(await world.arranger.close(world.signal)).toEqual({ ok: false, reason: 'refused' });
    expect(world.placer.closed).toEqual([]);
  });

  it('brings nothing up when read-only mode is switched on while a minimized window waits to be restored', async () => {
    const world = windowsWorld([listed('1', 'notepad')], { hideMinimized: true });
    world.placer.standings.set('1', { ...world.placer.standings.get('1')!, state: 'minimized' });
    let restore = (): void => undefined;
    world.placer.gate = new Promise<void>((resolve) => {
      restore = resolve;
    });
    const switching = world.arranger.switchTo('notepad', world.signal);
    await new Promise((resolve) => setTimeout(resolve, 0));
    world.policy.readOnly = true;
    restore();
    expect(await switching).toEqual({ ok: false, reason: 'read-only' });
    expect(world.placer.placed).toEqual([]);
    expect(world.probe.activated).toEqual([]);
  });

  it('brings up no minimized window that could not be restored', async () => {
    const world = windowsWorld([listed('1', 'notepad')], { hideMinimized: true });
    world.placer.standings.set('1', { ...world.placer.standings.get('1')!, state: 'minimized' });
    world.placer.answers.set('1', { ok: false, reason: 'refused' });
    expect(await world.arranger.switchTo('notepad', world.signal)).toEqual({
      ok: false,
      reason: 'refused',
    });
    expect(world.probe.activated).toEqual([]);
  });

  it('closes nothing in read-only mode, when it does not know or no longer has the window, or when it is one of Beekeeper', async () => {
    const world = threeWindows();
    expect(await world.arranger.close(world.signal)).toEqual({
      ok: false,
      reason: 'unknown-window',
    });
    world.arranger.noteForeground();
    world.policy.readOnly = true;
    expect(await world.arranger.close(world.signal)).toEqual({ ok: false, reason: 'read-only' });
    world.policy.readOnly = false;
    world.screen.windows = (world.screen.windows ?? []).filter((window) => window.id !== '1');
    expect(await world.arranger.close(world.signal)).toEqual({ ok: false, reason: 'gone-window' });

    const own = windowsWorld([
      listed('9', 'beekeeper', { x: 0, y: 0, width: 800, height: 600 }, { own: true }),
    ]);
    own.placer.foreground = { id: '9', pid: 1009 };
    own.arranger.noteForeground();
    expect(await own.arranger.close(own.signal)).toEqual({ ok: false, reason: 'own-window' });
    expect(world.placer.closed).toEqual([]);
    expect(own.placer.closed).toEqual([]);
  });

  it('brings the window of the program that was named to the front, a minimized one as it was', async () => {
    const world = windowsWorld(
      [
        listed('1', 'chrome', { x: 50, y: 50, width: 1000, height: 700 }),
        listed('2', 'notepad', { x: 200, y: 200, width: 600, height: 400 }),
      ],
      { hideMinimized: true },
    );
    expect(await world.arranger.switchTo('notepad', world.signal)).toEqual({
      ok: true,
      app: 'notepad',
    });
    world.placer.standings.set('1', { ...world.placer.standings.get('1')!, state: 'minimized' });
    expect(await world.arranger.switchTo('chrome', world.signal)).toEqual({
      ok: true,
      app: 'chrome',
    });
    expect(world.placer.placed).toEqual([{ id: '1', target: { state: 'unminimize' } }]);
    expect(world.probe.activated).toEqual(['2', '1']);
  });

  it('takes the program before the words of a title, its minimized window too', async () => {
    const world = windowsWorld(
      [
        listed(
          '1',
          'chrome',
          { x: 50, y: 50, width: 1000, height: 700 },
          { title: 'Notepad tutorial' },
        ),
        listed('2', 'notepad', { x: 200, y: 200, width: 600, height: 400 }),
      ],
      { hideMinimized: true },
    );
    world.placer.standings.set('2', { ...world.placer.standings.get('2')!, state: 'minimized' });
    expect(await world.arranger.switchTo('notepad', world.signal)).toEqual({
      ok: true,
      app: 'notepad',
    });
    expect(world.probe.activated).toEqual(['2']);
  });

  it('brings nothing up when read-only mode is switched on while it looks', async () => {
    const world = threeWindows();
    let look = (): void => undefined;
    world.probe.gate = new Promise<void>((resolve) => {
      look = resolve;
    });
    const switching = world.arranger.switchTo('chrome', world.signal);
    await new Promise((resolve) => setTimeout(resolve, 0));
    world.policy.readOnly = true;
    look();
    expect(await switching).toEqual({ ok: false, reason: 'read-only' });
    expect(world.probe.activated).toEqual([]);
  });

  it('brings up an always-on-top window too, and none that was given its handle while it was restored', async () => {
    const pinned = windowsWorld([
      listed('1', 'taskmgr', { x: 0, y: 0, width: 800, height: 600 }, { topmost: true }),
    ]);
    expect(await pinned.arranger.switchTo('taskmgr', pinned.signal)).toEqual({
      ok: true,
      app: 'taskmgr',
    });
    expect(pinned.probe.activated).toEqual(['1']);

    const world = windowsWorld([listed('1', 'notepad')], { hideMinimized: true });
    world.placer.standings.set('1', { ...world.placer.standings.get('1')!, state: 'minimized' });
    let restore = (): void => undefined;
    world.placer.gate = new Promise<void>((resolve) => {
      restore = resolve;
    });
    const switching = world.arranger.switchTo('notepad', world.signal);
    await new Promise((resolve) => setTimeout(resolve, 0));
    world.placer.reuse('1', { x: 100, y: 100, width: 800, height: 600 });
    restore();
    expect(await switching).toEqual({ ok: false, reason: 'refused' });
    expect(world.probe.activated).toEqual([]);
    expect(world.placer.marks.size).toBe(0);
  });

  it('brings up no window that is on another virtual desktop', async () => {
    const world = windowsWorld([listed('1', 'notepad')], { hideMinimized: true });
    world.screen.windows = [];
    world.screen.hidden = [listed('1', 'notepad', undefined, { otherDesktop: true })];
    world.placer.standings.set('1', { ...world.placer.standings.get('1')!, state: 'minimized' });
    expect(await world.arranger.switchTo('notepad', world.signal)).toEqual({
      ok: false,
      reason: 'no-window',
    });
    expect(world.placer.placed).toEqual([]);
  });

  it('asks a noted window to close that was minimized as the bar came', async () => {
    const world = windowsWorld([listed('1', 'game')], { hideMinimized: true });
    world.placer.foreground = { id: '1', pid: 1001 };
    world.arranger.noteForeground();
    world.placer.standings.set('1', { ...world.placer.standings.get('1')!, state: 'minimized' });
    expect(await world.arranger.close(world.signal)).toEqual({ ok: true, app: 'game' });
    expect(world.placer.closed).toEqual(['1']);
  });

  it('closes no minimized window once the request is stopped while its standing is read', async () => {
    const world = windowsWorld([listed('1', 'game')], { hideMinimized: true });
    world.placer.foreground = { id: '1', pid: 1001 };
    world.arranger.noteForeground();
    world.placer.standings.set('1', { ...world.placer.standings.get('1')!, state: 'minimized' });
    const stop = new AbortController();
    const read = world.placer.read.bind(world.placer);
    world.placer.read = (window) => {
      stop.abort();
      return read(window);
    };
    expect(await world.arranger.close(stop.signal)).toEqual({ ok: false, reason: 'stopped' });
    expect(world.placer.closed).toEqual([]);
  });

  it('brings up no window that was given the handle of the picked one before it was marked', async () => {
    const world = windowsWorld([listed('1', 'notepad', undefined, { title: 'Quarterly report' })]);
    const mark = world.placer.mark.bind(world.placer);
    world.placer.mark = (key) => {
      world.placer.reuse('1', { x: 100, y: 100, width: 800, height: 600 });
      world.screen.windows = [listed('1', 'notepad', undefined, { title: 'Another document' })];
      return mark(key);
    };
    expect(await world.arranger.switchTo('Quarterly report', world.signal)).toEqual({
      ok: false,
      reason: 'gone-window',
    });
    expect(world.probe.activated).toEqual([]);
    expect(world.placer.marks.size).toBe(0);
  });

  it('brings up no other window in place of one that takes no mark', async () => {
    const world = windowsWorld([listed('1', 'notepad', undefined, { title: 'Quarterly report' })], {
      hideMinimized: true,
    });
    world.placer.standings.set('1', { ...world.placer.standings.get('1')!, state: 'minimized' });
    world.placer.mark = (key) => ({ id: key.id, pid: key.pid });
    let restore = (): void => undefined;
    world.placer.gate = new Promise<void>((resolve) => {
      restore = resolve;
    });
    const switching = world.arranger.switchTo('Quarterly report', world.signal);
    await new Promise((resolve) => setTimeout(resolve, 0));
    world.placer.reuse('1', { x: 100, y: 100, width: 800, height: 600 });
    world.screen.windows = [listed('1', 'notepad', undefined, { title: 'Another document' })];
    restore();
    expect(await switching).toMatchObject({ ok: false });
    expect(world.probe.activated).toEqual([]);
  });

  it('says when no window of that name is open, or Windows keeps it in the back', async () => {
    const world = threeWindows();
    expect(await world.arranger.switchTo('spotify', world.signal)).toEqual({
      ok: false,
      reason: 'no-window',
    });
    expect(world.probe.activated).toEqual([]);
    world.probe.activates = false;
    expect(await world.arranger.switchTo('code', world.signal)).toEqual({
      ok: false,
      reason: 'refused',
    });
  });
});

describe('arranging windows: what is refused', () => {
  it('does nothing while the switch is off or read-only mode is on: only the window in front is noted', async () => {
    const world = threeWindows();
    world.policy.enabled = false;
    world.arranger.noteForeground();
    expect(await world.arranger.arrange(snapLeft, world.signal)).toEqual({
      ok: false,
      reason: 'off',
    });
    expect(await world.arranger.undo(world.signal)).toEqual({ ok: false, reason: 'off' });
    expect(world.arranger.unavailable()).toBe('off');

    world.policy.enabled = true;
    world.policy.readOnly = true;
    expect(await world.arranger.arrange(snapLeft, world.signal)).toEqual({
      ok: false,
      reason: 'read-only',
    });
    expect(await world.arranger.undo(world.signal)).toEqual({ ok: false, reason: 'read-only' });
    expect(world.placer.placed).toEqual([]);
  });

  it('does not move a window after a stop that came before it began', async () => {
    const world = threeWindows();
    world.arranger.noteForeground();
    const stopped = new AbortController();
    stopped.abort();
    expect(await world.arranger.arrange(snapLeft, stopped.signal)).toEqual({
      ok: false,
      reason: 'stopped',
    });
    expect(world.placer.placed).toEqual([]);
  });

  it('does not ask Windows to move a window once a stop has come, however late it came', async () => {
    const world = threeWindows();
    world.arranger.noteForeground();
    const stop = new AbortController();
    const read = world.placer.read.bind(world.placer);
    world.placer.read = (window) => {
      stop.abort();
      return read(window);
    };
    const outcome = await world.arranger.arrange(snapLeft, stop.signal);
    expect(outcome).toMatchObject({ ok: true, windows: [{ app: 'chrome', result: 'stopped' }] });
    expect(world.placer.placeCalls).toBe(0);
    expect(world.arranger.hasUndo()).toBe(false);
  });
});

describe('"this window"', () => {
  it('is the window that was in front when it was noted, and goes to the place that was asked', async () => {
    const world = threeWindows();
    world.arranger.noteForeground();
    const outcome = await world.arranger.arrange(snapLeft, world.signal);
    expect(outcome).toEqual({
      ok: true,
      operation: snapLeft.operation,
      windows: [{ app: 'chrome', result: 'moved' }],
      missing: [],
      undoable: true,
    });
    expect(world.placer.placed).toEqual([{ id: '1', target: { rect: LEFT_HALF } }]);
  });

  it('is not known when nothing was noted, when it was noted too long ago, or when it was Beekeeper itself', async () => {
    const world = threeWindows();
    expect(await world.arranger.arrange(snapLeft, world.signal)).toEqual({
      ok: false,
      reason: 'unknown-window',
    });
    world.arranger.noteForeground();
    world.clock.now += 11 * MINUTE;
    expect(await world.arranger.arrange(snapLeft, world.signal)).toEqual({
      ok: false,
      reason: 'unknown-window',
    });
    world.placer.foreground = { id: '9', pid: SELF_PID };
    world.arranger.noteForeground();
    expect(await world.arranger.arrange(snapLeft, world.signal)).toEqual({
      ok: false,
      reason: 'unknown-window',
    });
    world.placer.foreground = null;
    world.arranger.noteForeground();
    expect(await world.arranger.arrange(snapLeft, world.signal)).toEqual({
      ok: false,
      reason: 'unknown-window',
    });
    expect(world.placer.placed).toEqual([]);
  });

  it('is the window that was noted, for ten minutes and not a moment longer', async () => {
    const world = threeWindows();
    world.arranger.noteForeground();
    world.clock.now += 10 * MINUTE;
    expect(await world.arranger.arrange(snapLeft, world.signal)).toMatchObject({ ok: true });
    world.clock.now += 1;
    expect(await world.arranger.arrange(snapLeft, world.signal)).toEqual({
      ok: false,
      reason: 'unknown-window',
    });
  });

  it('is the window that was noted last', async () => {
    const world = threeWindows();
    world.arranger.noteForeground();
    world.placer.foreground = { id: '2', pid: 1002 };
    world.arranger.noteForeground();
    const outcome = await world.arranger.arrange(snapLeft, world.signal);
    expect(outcome).toMatchObject({ ok: true, windows: [{ app: 'notepad', result: 'moved' }] });
  });

  it('is not a new window that is given the handle of the noted one (c-adv 080035 F2)', async () => {
    const world = threeWindows();
    world.arranger.noteForeground();
    world.placer.reuse('1', { x: 200, y: 200, width: 900, height: 600 });
    expect(await world.arranger.arrange(snapLeft, world.signal)).toEqual({
      ok: false,
      reason: 'gone-window',
    });
    expect(world.placer.placed).toEqual([]);
  });

  it('is left when it could not be marked: a new window with its handle could not be told from it (c-sec 113435 F1)', async () => {
    const world = threeWindows();
    world.placer.mark = (window) => ({ id: window.id, pid: window.pid });
    world.arranger.noteForeground();
    world.placer.reuse('1', { x: 200, y: 200, width: 900, height: 600 });
    expect(await world.arranger.arrange(snapLeft, world.signal)).toMatchObject({
      ok: true,
      windows: [{ result: 'refused' }],
    });
    expect(world.placer.placed).toEqual([]);
  });

  it('carries a mark while it is noted, which goes when another is noted, when it is too old and when a private session ends', () => {
    const world = threeWindows();
    const marked = (): string[] => [...world.placer.marks.keys()];
    world.arranger.noteForeground();
    world.arranger.noteForeground();
    expect(marked()).toEqual(['1']);
    expect(world.placer.marks.get('1')?.holders).toBe(1);
    world.placer.foreground = { id: '2', pid: 1002 };
    world.arranger.noteForeground();
    expect(marked()).toEqual(['2']);
    world.clock.now += 10 * MINUTE + 1;
    world.arranger.hasUndo();
    expect(marked()).toEqual([]);
    world.arranger.noteForeground();
    world.arranger.endPrivateSession();
    expect(marked()).toEqual([]);
  });

  it('is refused, and nothing else is moved in its place, when it is not on the screen any more', async () => {
    const world = threeWindows();
    world.arranger.noteForeground();
    world.screen.windows = world.screen.windows?.filter((window) => window.id !== '1') ?? null;
    expect(await world.arranger.arrange(snapLeft, world.signal)).toEqual({
      ok: false,
      reason: 'gone-window',
    });
    expect(world.placer.placed).toEqual([]);
  });

  it.each([
    ["one of Beekeeper's own windows", { own: true }, 'own-window'],
    ['a window of a program that cannot be told', { app: null }, 'not-arrangeable'],
    ['a window with no title', { title: '  ' }, 'not-arrangeable'],
    ['the desktop', { title: 'Program Manager', app: 'explorer' }, 'not-arrangeable'],
    ['a window that lets every click through', { clickThrough: true }, 'not-arrangeable'],
    ['a window that is always on top', { topmost: true }, 'not-arrangeable'],
    [
      'a window that is too small',
      { bounds: { x: 0, y: 0, width: 80, height: 30 } },
      'not-arrangeable',
    ],
  ])('is refused when it is %s', async (_name, extra, reason) => {
    const world = windowsWorld([listed('1', 'chrome', undefined, extra)]);
    world.placer.foreground = { id: '1', pid: 1001 };
    world.arranger.noteForeground();
    const outcome = await world.arranger.arrange(snapLeft, world.signal);
    expect(outcome).toEqual({ ok: false, reason });
    expect(world.placer.placed).toEqual([]);
  });
});

describe('programs that are named', () => {
  it('finds the window on top of each, by the name of the program or a word of its title, and says which have none', async () => {
    const world = windowsWorld([
      listed('1', 'msedge', undefined, { title: 'Docs - Microsoft Edge' }),
      listed('2', 'winword'),
      listed('3', 'msedge'),
      listed('4', 'code', undefined, { title: 'main.ts - Visual Studio Code' }),
    ]);
    const outcome = await world.arranger.arrange(
      {
        operation: { kind: 'tile', how: 'grid' },
        subject: { kind: 'apps', names: ['edge', 'word', 'visual studio code', 'excel'] },
      },
      world.signal,
    );
    expect(outcome).toMatchObject({
      ok: true,
      windows: [
        { app: 'msedge', result: 'moved' },
        { app: 'winword', result: 'moved' },
        { app: 'code', result: 'moved' },
      ],
      missing: ['excel'],
    });
    expect(world.placer.placed.map((move) => move.id)).toEqual(['1', '2', '4']);
  });

  it('finds nothing to arrange when none of them has a window', async () => {
    const world = windowsWorld([listed('1', 'notepad')]);
    const outcome = await world.arranger.arrange(
      {
        operation: { kind: 'state', state: 'maximize' },
        subject: { kind: 'apps', names: ['excel'] },
      },
      world.signal,
    );
    expect(outcome).toEqual({ ok: false, reason: 'no-windows' });
  });

  it('never puts one window in two places when two names come to it', async () => {
    const world = windowsWorld([listed('1', 'chrome'), listed('2', 'notepad')]);
    const outcome = await world.arranger.arrange(
      {
        operation: { kind: 'tile', how: 'side-by-side' },
        subject: { kind: 'apps', names: ['chrome', 'chr'] },
      },
      world.signal,
    );
    expect(outcome).toMatchObject({ ok: true, windows: [{ app: 'chrome' }], missing: ['chr'] });
  });

  it('looks at the names of programs only, and not at the titles of windows, when it is told that the names are those of programs', async () => {
    const world = windowsWorld([
      listed('1', 'notepad', undefined, { title: 'My word list - Notepad' }),
      listed('2', 'winword'),
    ]);
    const request = (name: string, byProgram: boolean): ArrangeRequest => ({
      operation: { kind: 'snap', where: 'left' },
      subject: { kind: 'apps', names: [name], ...(byProgram ? { byProgram: true } : {}) },
    });
    // By the words of a person, a title is in it: the window of the program that holds the word in its title is the one on top.
    await world.arranger.arrange(request('list', false), world.signal);
    expect(world.placer.placed.map((move) => move.id)).toEqual(['1']);
    world.placer.placed.length = 0;
    // By the name of a program, the window of notepad is not the window of word, whatever its title says.
    const outcome = await world.arranger.arrange(request('winword', true), world.signal);
    expect(outcome).toMatchObject({ ok: true, windows: [{ app: 'winword', result: 'moved' }] });
    expect(world.placer.placed.map((move) => move.id)).toEqual(['2']);
    // And "word" is what a person says of "winword", and no name of a program: the name of a program is the whole of it.
    expect(await world.arranger.arrange(request('word', true), world.signal)).toEqual({
      ok: false,
      reason: 'no-windows',
    });
    expect(await world.arranger.arrange(request('list', true), world.signal)).toEqual({
      ok: false,
      reason: 'no-windows',
    });
  });

  it('names a program that is called in letters that are not Latin, and tells a name that differs by an accent from another', async () => {
    const world = windowsWorld([listed('1', 'яндекс'), listed('2', 'rsum')]);
    const snap = (name: string): ArrangeRequest => ({
      operation: { kind: 'snap', where: 'left' },
      subject: { kind: 'apps', names: [name], byProgram: true },
    });
    const outcome = await world.arranger.arrange(snap('Яндекс'), world.signal);
    expect(outcome).toMatchObject({ ok: true, windows: [{ app: 'яндекс', result: 'moved' }] });
    // "résumé" is not "rsum": the letters with an accent are letters, and not left out of a name.
    expect(await world.arranger.arrange(snap('résumé'), world.signal)).toEqual({
      ok: false,
      reason: 'no-windows',
    });
  });

  it.each([
    ['the whole name of a program', 'chrome', 'chrome.exe', 'New tab', true],
    [
      'the whole name of a program, written with ".exe"',
      'chrome.exe',
      'chrome.exe',
      'New tab',
      true,
    ],
    ['the whole name of a program of two letters', 'qq', 'qq.exe', 'Chat', true],
    ['the beginning of a name', 'cmd', 'cmdkey.exe', 'Credentials', true],
    ['the end of a name of three letters', 'vim', 'gvim.exe', 'Editor', true],
    ['the end of a name', 'word', 'winword.exe', 'Report - Word', true],
    [
      'the end of a name, without the ".exe" that comes after it',
      'edge',
      'msedge.exe',
      'New tab',
      true,
    ],
    [
      'a name that is in the name of the program (four letters or more)',
      'photo',
      'microsoft.photos.exe',
      'Gallery',
      true,
    ],
    [
      'a name that is in the title (three letters or more)',
      'maps',
      'explorer.exe',
      'Maps - Files',
      true,
    ],
    [
      'three letters that are not in the title, nor at an end of the name',
      'xyz',
      'chrome.exe',
      'New tab',
      false,
    ],
    ['two letters that are at the end of the name', 'me', 'chrome.exe', 'New tab', false],
    ['two letters that are in the title', 'ew', 'chrome.exe', 'New tab', false],
    [
      'three letters that are only in the middle of the name',
      'hro',
      'chrome.exe',
      'New tab',
      false,
    ],
    ['".exe", which is no part of a name', 'exe', 'chrome.exe', 'New tab', false],
    [
      'letters that are only in the middle of a name, short of four',
      'cro',
      'microsoft.photos.exe',
      'Gallery',
      false,
    ],
  ])('takes %s for a program', async (_what, name, app, title, found) => {
    const world = windowsWorld([listed('1', app, undefined, { title })]);
    const outcome = await world.arranger.arrange(
      {
        operation: { kind: 'state', state: 'maximize' },
        subject: { kind: 'apps', names: [name] },
      },
      world.signal,
    );
    expect(outcome.ok).toBe(found);
    expect(world.placer.placed.length).toBe(found ? 1 : 0);
  });

  it('never arranges a window of Beekeeper itself, however it is named', async () => {
    const world = windowsWorld([
      listed('1', 'beekeeper.exe', undefined, { own: true }),
      listed('2', 'beekeeper.exe', undefined, { pid: SELF_PID }),
    ]);
    const outcome = await world.arranger.arrange(
      {
        operation: { kind: 'state', state: 'maximize' },
        subject: { kind: 'apps', names: ['beekeeper'] },
      },
      world.signal,
    );
    expect(outcome).toEqual({ ok: false, reason: 'no-windows' });
    const everything = await world.arranger.arrange(
      { operation: { kind: 'state', state: 'minimize' }, subject: { kind: 'all' } },
      world.signal,
    );
    expect(everything).toEqual({ ok: false, reason: 'no-windows' });
    expect(world.placer.placeCalls).toBe(0);
  });

  it.each([
    ['100 by 50', { x: 0, y: 0, width: 100, height: 50 }, true],
    ['99 by 50', { x: 0, y: 0, width: 99, height: 50 }, false],
    ['100 by 49', { x: 0, y: 0, width: 100, height: 49 }, false],
  ])(
    'arranges a window of %s only when it is not smaller than 100 by 50',
    async (_size, bounds, found) => {
      const world = windowsWorld([listed('1', 'tiny', bounds)]);
      const outcome = await world.arranger.arrange(
        {
          operation: { kind: 'state', state: 'maximize' },
          subject: { kind: 'apps', names: ['tiny'] },
        },
        world.signal,
      );
      expect(outcome.ok).toBe(found);
    },
  );
});

describe('programs that are named by a program, as a workspace names those that it started', () => {
  const snapProgram = (name: string): ArrangeRequest => ({
    operation: { kind: 'snap', where: 'left' },
    subject: { kind: 'apps', names: [name], byProgram: true },
  });

  it('takes the program that has the name and not one whose name only begins with it, though that one is listed first: "code" is not "Code - Insiders"', async () => {
    const world = windowsWorld([
      listed('1', 'Code - Insiders.exe', undefined, { title: 'main.ts - Visual Studio Code' }),
      listed('2', 'Code.exe', undefined, { title: 'main.ts - Visual Studio Code' }),
    ]);
    const stable = await world.arranger.arrange(snapProgram('code'), world.signal);
    expect(stable).toMatchObject({ ok: true, windows: [{ app: 'Code', result: 'moved' }] });
    expect(world.placer.placed.map((move) => move.id)).toEqual(['2']);
    const insiders = await world.arranger.arrange(snapProgram('Code - Insiders'), world.signal);
    expect(insiders).toMatchObject({
      ok: true,
      windows: [{ app: 'Code - Insiders', result: 'moved' }],
    });
    expect(world.placer.placed.map((move) => move.id)).toEqual(['2', '1']);
  });

  it('takes the program with the whole name, with its punctuation and its digits, from among those whose names are alike: "notepad" is no "notepad++" and no "notepad2"', async () => {
    const world = windowsWorld([
      listed('1', 'notepad2.exe'),
      listed('2', 'notepad++.exe'),
      listed('3', 'notepad.exe'),
    ]);
    for (const [name, id] of [
      ['notepad', '3'],
      ['notepad++', '2'],
      ['notepad2', '1'],
    ] as const) {
      world.placer.placed.length = 0;
      const outcome = await world.arranger.arrange(snapProgram(name), world.signal);
      expect(outcome, name).toMatchObject({ ok: true, windows: [{ result: 'moved' }] });
      expect(
        world.placer.placed.map((move) => move.id),
        name,
      ).toEqual([id]);
    }
  });

  it('takes a name for no program that only ends with it or has it inside: "code" is no "vscode", and "word" is no "winword" and no "1password"', async () => {
    const world = windowsWorld([
      listed('1', 'vscode.exe'),
      listed('2', '1password.exe'),
      listed('3', 'winword.exe'),
      listed('4', 'wordpad.exe'),
    ]);
    for (const name of ['code', 'word', 'password', 'pad', 'win']) {
      expect(await world.arranger.arrange(snapProgram(name), world.signal), name).toEqual({
        ok: false,
        reason: 'no-windows',
      });
    }
    expect(world.placer.placeCalls).toBe(0);
    const outcome = await world.arranger.arrange(snapProgram('winword'), world.signal);
    expect(outcome).toMatchObject({ ok: true, windows: [{ app: 'winword', result: 'moved' }] });
    expect(world.placer.placed.map((move) => move.id)).toEqual(['3']);
  });

  it('takes the name of a program with punctuation for that program alone: "msteams" is no "ms-teams"', async () => {
    const world = windowsWorld([listed('1', 'ms-teams.exe'), listed('2', 'msteams.exe')]);
    const hyphen = await world.arranger.arrange(snapProgram('ms-teams'), world.signal);
    expect(hyphen).toMatchObject({ ok: true, windows: [{ app: 'ms-teams' }] });
    const joined = await world.arranger.arrange(snapProgram('msteams'), world.signal);
    expect(joined).toMatchObject({ ok: true, windows: [{ app: 'msteams' }] });
    expect(world.placer.placed.map((move) => move.id)).toEqual(['1', '2']);
    expect(await world.arranger.arrange(snapProgram('ms teams'), world.signal)).toEqual({
      ok: false,
      reason: 'no-windows',
    });
  });

  it.each(['code', 'CODE', 'Code.exe', 'code.EXE', '  Code  '])(
    'does not mind the case of "%s", a ".exe" after it or the spaces around it',
    async (name) => {
      const world = windowsWorld([listed('1', 'Code.EXE')]);
      const outcome = await world.arranger.arrange(snapProgram(name), world.signal);
      expect(outcome).toMatchObject({ ok: true, windows: [{ result: 'moved' }] });
    },
  );

  it('takes a name that has no letter and no digit for the name of no program, though a window has that very name', async () => {
    const world = windowsWorld([
      listed('1', '....exe'),
      listed('2', '+++.exe'),
      listed('3', '-.exe'),
    ]);
    for (const name of ['...', '+++', '-', '-.exe']) {
      expect(await world.arranger.arrange(snapProgram(name), world.signal), name).toEqual({
        ok: false,
        reason: 'no-windows',
      });
    }
    expect(world.placer.placeCalls).toBe(0);
  });

  it('takes a letter written whole and the same letter written with a mark after it for two files, as Windows does, when a machine names them', async () => {
    const world = windowsWorld([listed('1', 'caf\u00e9.exe'), listed('2', 'cafe\u0301.exe')]);
    const outcome = await world.arranger.arrange(snapProgram('cafe\u0301'), world.signal);
    expect(outcome).toMatchObject({ ok: true, windows: [{ result: 'moved' }] });
    expect(world.placer.placed.map((move) => move.id)).toEqual(['2']);
  });

  it('keeps what a person says looser: "foo", said in the bar, is the program on top whose name begins with it', async () => {
    const world = windowsWorld([listed('1', 'Foo Beta.exe'), listed('2', 'Foo.exe')]);
    // What a person says is looked for by its beginning (and in titles), as before: the window that is on top is the one that is meant.
    await world.arranger.arrange(
      {
        operation: { kind: 'snap', where: 'left' },
        subject: { kind: 'apps', names: ['foo'] },
      },
      world.signal,
    );
    expect(world.placer.placed.map((move) => move.id)).toEqual(['1']);
  });
});

describe('programs that are said by the name that people know them by', () => {
  const said = (name: string, byProgram = false): ArrangeRequest => ({
    operation: { kind: 'snap', where: 'left' },
    subject: { kind: 'apps', names: [name], ...(byProgram ? { byProgram: true } : {}) },
  });
  const downloads = (): WindowsWorld =>
    windowsWorld([
      listed('1', 'notepad'),
      listed('2', 'explorer.exe', undefined, { title: 'Downloads' }),
    ]);

  it.each([
    'file explorer',
    'File Explorer',
    'windows explorer',
    'explorer',
    'files',
    'file manager',
    'my files',
  ])('finds a window of File Explorer, which is titled by its folder, by "%s"', async (name) => {
    const world = downloads();
    const outcome = await world.arranger.arrange(said(name), world.signal);
    expect(outcome).toMatchObject({ ok: true, windows: [{ app: 'explorer', result: 'moved' }] });
    expect(world.placer.placed.map((move) => move.id)).toEqual(['2']);
  });

  it('arranges what the documented "put notepad and file explorer side by side" names: the two windows, one in each half', async () => {
    const world = downloads();
    const outcome = await world.arranger.arrange(
      {
        operation: { kind: 'tile', how: 'side-by-side' },
        subject: { kind: 'apps', names: ['notepad', 'file explorer'] },
      },
      world.signal,
    );
    expect(outcome).toMatchObject({
      ok: true,
      windows: [
        { app: 'notepad', result: 'moved' },
        { app: 'explorer', result: 'moved' },
      ],
      missing: [],
    });
    expect(world.placer.placed).toEqual([
      { id: '1', target: { rect: { x: 0, y: 0, width: 960, height: 1040 } } },
      { id: '2', target: { rect: { x: 960, y: 0, width: 960, height: 1040 } } },
    ]);
  });

  it('looks for the windows of the app that a name is known for before it looks in titles: "file explorer" is the folder window and not a page that says so in its title', async () => {
    const world = windowsWorld([
      listed('1', 'chrome', undefined, { title: 'File Explorer tips - Google Chrome' }),
      listed('2', 'explorer', undefined, { title: 'Downloads' }),
    ]);
    await world.arranger.arrange(said('file explorer'), world.signal);
    expect(world.placer.placed.map((move) => move.id)).toEqual(['2']);
  });

  it('goes to the program of a known name, and not to a window above it that has the name in its title or a name that only begins with it: "word" is winword, and "code" is code', async () => {
    const world = windowsWorld([
      listed('1', 'notepad', undefined, { title: 'My word list - Notepad' }),
      listed('2', 'winword'),
      listed('3', 'Code - Insiders.exe'),
      listed('4', 'Code.exe'),
    ]);
    await world.arranger.arrange(said('word'), world.signal);
    await world.arranger.arrange(said('code'), world.signal);
    expect(world.placer.placed.map((move) => move.id)).toEqual(['2', '4']);
  });

  it('goes on to the words that a person says when no window of the known app is open, as it did', async () => {
    const world = windowsWorld([
      listed('1', 'notepad', undefined, { title: 'My File Explorer notes - Notepad' }),
      listed('2', 'msteams'),
    ]);
    await world.arranger.arrange(said('file explorer'), world.signal);
    // The table knows "teams" as ms-teams and teams; the window of a program that is called otherwise is found by the end of its name.
    await world.arranger.arrange(said('teams'), world.signal);
    expect(world.placer.placed.map((move) => move.id)).toEqual(['1', '2']);
  });

  it('takes the names of the table as they are, and no name that is near one of them', async () => {
    const world = downloads();
    expect(await world.arranger.arrange(said('files explorer'), world.signal)).toEqual({
      ok: false,
      reason: 'no-windows',
    });
    expect(world.placer.placeCalls).toBe(0);
  });

  it('does not take what a program is called for a known name: "file explorer" is the name of no program', async () => {
    const world = downloads();
    expect(await world.arranger.arrange(said('file explorer', true), world.signal)).toEqual({
      ok: false,
      reason: 'no-windows',
    });
    expect(world.placer.placeCalls).toBe(0);
  });

  it('asks the table that it is given for what a person said, and never for the name that a program was given', async () => {
    const asked: string[] = [];
    const world = windowsWorld([listed('1', 'explorer.exe', undefined, { title: 'Downloads' })], {
      knownPrograms: (name) => {
        asked.push(name);
        return name === 'the folders' ? ['explorer'] : [];
      },
    });
    await world.arranger.arrange(said('the folders'), world.signal);
    expect(world.placer.placed.map((move) => move.id)).toEqual(['1']);
    expect(await world.arranger.arrange(said('explorer', true), world.signal)).toMatchObject({
      ok: true,
    });
    expect(asked).toEqual(['the folders']);
  });

  it('looks for a name by the words that a person says only, when it is given no table, or when the table fails', async () => {
    const without = windowsWorld([listed('1', 'explorer.exe', undefined, { title: 'Downloads' })], {
      knownPrograms: null,
    });
    // Without the table the program that the name is known for is not known: "file explorer" is found by no program and by no title.
    expect(await without.arranger.arrange(said('file explorer'), without.signal)).toEqual({
      ok: false,
      reason: 'no-windows',
    });
    // The words that a person says still find a window by the beginning of its program, as they did.
    expect(await without.arranger.arrange(said('explor'), without.signal)).toMatchObject({
      ok: true,
      windows: [{ app: 'explorer', result: 'moved' }],
    });

    const failing = windowsWorld([listed('1', 'explorer.exe', undefined, { title: 'Downloads' })], {
      knownPrograms: () => {
        throw new Error('the table is gone');
      },
    });
    expect(await failing.arranger.arrange(said('explor'), failing.signal)).toMatchObject({
      ok: true,
      windows: [{ app: 'explorer', result: 'moved' }],
    });
  });
});

describe('every window', () => {
  it('is minimized on every monitor, except what cannot be arranged', async () => {
    const world = windowsWorld(
      [
        listed('1', 'chrome'),
        listed('2', 'notepad', { x: 2000, y: 100, width: 800, height: 600 }),
        listed('3', null),
        listed('4', 'taskbar', { x: 0, y: 1040, width: 1920, height: 40 }, { title: '' }),
      ],
      { monitors: [FULL, RIGHT] },
    );
    const outcome = await world.arranger.arrange(
      { operation: { kind: 'state', state: 'minimize' }, subject: { kind: 'all' } },
      world.signal,
    );
    expect(outcome).toMatchObject({ ok: true, windows: [{ app: 'chrome' }, { app: 'notepad' }] });
    expect(world.placer.placed).toEqual([
      { id: '1', target: { state: 'minimize' } },
      { id: '2', target: { state: 'minimize' } },
    ]);
  });

  it('is tiled on the monitor of the window in front, and the other monitor is left alone', async () => {
    const world = windowsWorld(
      [
        listed('1', 'chrome', { x: 2000, y: 100, width: 800, height: 600 }),
        listed('2', 'notepad', { x: 100, y: 100, width: 800, height: 600 }),
        listed('3', 'code', { x: 2100, y: 200, width: 800, height: 600 }),
      ],
      { monitors: [FULL, RIGHT] },
    );
    world.placer.foreground = { id: '1', pid: 1001 };
    world.arranger.noteForeground();
    const outcome = await world.arranger.arrange(
      { operation: { kind: 'tile', how: 'side-by-side' }, subject: { kind: 'all' } },
      world.signal,
    );
    expect(outcome).toMatchObject({ ok: true, windows: [{ app: 'chrome' }, { app: 'code' }] });
    expect(world.placer.placed.map((move) => move.id)).toEqual(['1', '3']);
  });

  it('is tiled on the monitor of the window that was noted, and not of the one that is on top', async () => {
    const world = windowsWorld(
      [
        listed('1', 'chrome', { x: 2000, y: 100, width: 800, height: 600 }),
        listed('2', 'notepad', { x: 100, y: 100, width: 800, height: 600 }),
        listed('3', 'code', { x: 2100, y: 200, width: 800, height: 600 }),
        listed('4', 'excel', { x: 300, y: 300, width: 800, height: 600 }),
      ],
      { monitors: [FULL, RIGHT] },
    );
    world.placer.foreground = { id: '2', pid: 1002 };
    world.arranger.noteForeground();
    const outcome = await world.arranger.arrange(
      { operation: { kind: 'tile', how: 'side-by-side' }, subject: { kind: 'all' } },
      world.signal,
    );
    expect(outcome).toMatchObject({ ok: true, windows: [{ app: 'notepad' }, { app: 'excel' }] });
    expect(world.placer.placed.map((move) => move.id)).toEqual(['2', '4']);
  });

  it('works on the first window that can be arranged when none was noted', async () => {
    const world = windowsWorld(
      [
        listed('1', null, { x: 2000, y: 100, width: 800, height: 600 }),
        listed('2', 'notepad', { x: 100, y: 100, width: 800, height: 600 }),
        listed('3', 'code', { x: 2100, y: 200, width: 800, height: 600 }),
      ],
      { monitors: [FULL, RIGHT] },
    );
    const outcome = await world.arranger.arrange(
      { operation: { kind: 'tile', how: 'side-by-side' }, subject: { kind: 'all' } },
      world.signal,
    );
    expect(outcome).toMatchObject({ ok: true, windows: [{ app: 'notepad' }] });
  });

  it('is at most forty windows, the ones on top', async () => {
    const world = windowsWorld(
      Array.from({ length: 45 }, (_unused, index) =>
        listed(String(index + 1), `app${String(index)}`),
      ),
    );
    const outcome = await world.arranger.arrange(
      { operation: { kind: 'state', state: 'minimize' }, subject: { kind: 'all' } },
      world.signal,
    );
    expect(outcome).toMatchObject({ ok: true });
    expect(world.placer.placed.map((move) => move.id)).toEqual(
      Array.from({ length: 40 }, (_unused, index) => String(index + 1)),
    );
  });

  it('says that there is nothing to arrange when no window can be', async () => {
    const world = windowsWorld([listed('1', null)]);
    const outcome = await world.arranger.arrange(
      { operation: { kind: 'tile', how: 'grid' }, subject: { kind: 'all' } },
      world.signal,
    );
    expect(outcome).toEqual({ ok: false, reason: 'no-windows' });
  });
});

describe('what is made of the layout', () => {
  it.each([
    ['more windows than a layout can hold', 5, { kind: 'tile', how: 'side-by-side' }, 'too-many'],
    ['no other monitor', 1, { kind: 'monitor', to: 'next' }, 'one-monitor'],
  ] as const)('refuses %s and moves nothing', async (_name, count, operation, reason) => {
    const world = windowsWorld(
      Array.from({ length: count }, (_unused, index) =>
        listed(String(index + 1), `app${String(index)}`),
      ),
    );
    world.arranger.noteForeground();
    world.placer.foreground = { id: '1', pid: 1001 };
    world.arranger.noteForeground();
    const outcome = await world.arranger.arrange(
      { operation, subject: count === 1 ? { kind: 'this' } : { kind: 'all' } },
      world.signal,
    );
    expect(outcome).toEqual({ ok: false, reason });
    expect(world.placer.placed).toEqual([]);
  });

  it('moves a window to the monitor on its right, and refuses to go on past the last one, so that nothing is moved', async () => {
    const world = windowsWorld(
      [listed('1', 'chrome', { x: 100, y: 100, width: 800, height: 600 })],
      { monitors: [RIGHT, FULL] },
    );
    world.placer.foreground = { id: '1', pid: 1001 };
    world.arranger.noteForeground();
    const monitorMove = (to: MonitorTarget) =>
      world.arranger.arrange(
        { operation: { kind: 'monitor', to }, subject: { kind: 'this' } },
        world.signal,
      );
    expect(await monitorMove('left')).toEqual({ ok: false, reason: 'no-monitor-that-way' });
    expect(world.placer.placed).toEqual([]);
    expect(await monitorMove('right')).toMatchObject({
      ok: true,
      windows: [{ app: 'chrome', result: 'moved' }],
    });
    expect(world.placer.placed).toEqual([
      { id: '1', target: { rect: { x: 2020, y: 100, width: 800, height: 600 } } },
    ]);
    expect(await monitorMove('right')).toEqual({ ok: false, reason: 'no-monitor-that-way' });
    expect(world.placer.placed).toHaveLength(1);
  });

  // c-win F1 (044022): a place asked of a maximized window restores it first, so that "move this window to my second monitor" unmaximized one that was on it already.
  it.each(['second', 'last'] as const)(
    'asks nothing of Windows for a maximized window that is asked to go to the %s monitor and is on it',
    async (to) => {
      const world = windowsWorld([listed('1', 'chrome', RIGHT.work)], {
        monitors: [FULL, RIGHT],
      });
      world.placer.add('1', RIGHT.work, { state: 'maximized' });
      world.placer.foreground = { id: '1', pid: 1001 };
      world.arranger.noteForeground();
      expect(
        await world.arranger.arrange(
          { operation: { kind: 'monitor', to }, subject: { kind: 'this' } },
          world.signal,
        ),
      ).toMatchObject({ ok: true, windows: [{ app: 'chrome', result: 'unchanged' }] });
      expect(world.placer.placeCalls).toBe(0);
    },
  );

  it('cannot place a window when the monitors cannot be told', async () => {
    const world = threeWindows();
    world.monitors.list = [];
    world.arranger.noteForeground();
    expect(await world.arranger.arrange(snapLeft, world.signal)).toEqual({
      ok: false,
      reason: 'no-monitor',
    });
  });

  it('cannot look at the windows when the probe cannot tell', async () => {
    const world = threeWindows();
    world.screen.windows = null;
    world.arranger.noteForeground();
    expect(await world.arranger.arrange(snapLeft, world.signal)).toEqual({
      ok: false,
      reason: 'cannot-look',
    });
  });

  it('leaves a window that is where it was asked to be, and writes nothing down for it', async () => {
    const world = windowsWorld([listed('1', 'chrome', LEFT_HALF)]);
    world.placer.foreground = { id: '1', pid: 1001 };
    world.arranger.noteForeground();
    const outcome = await world.arranger.arrange(snapLeft, world.signal);
    expect(outcome).toMatchObject({
      ok: true,
      windows: [{ result: 'unchanged' }],
      undoable: false,
    });
    expect(world.placer.placed).toEqual([]);
    expect(world.arranger.hasUndo()).toBe(false);
  });

  it.each([
    [0, 'unchanged'],
    [1, 'unchanged'],
    [2, 'moved'],
  ])(
    'takes a window that is %s px off the place that it was asked to be in as %s',
    async (off, result) => {
      const world = windowsWorld([listed('1', 'chrome', { ...LEFT_HALF, x: LEFT_HALF.x + off })]);
      world.placer.foreground = { id: '1', pid: 1001 };
      world.arranger.noteForeground();
      const outcome = await world.arranger.arrange(snapLeft, world.signal);
      expect(outcome).toMatchObject({ ok: true, windows: [{ result }] });
    },
  );

  it.each([
    ['maximize', 'maximized', 'unchanged'],
    ['minimize', 'minimized', 'unchanged'],
    ['restore', 'normal', 'unchanged'],
    ['maximize', 'normal', 'moved'],
    ['minimize', 'maximized', 'moved'],
    ['restore', 'maximized', 'moved'],
    ['restore', 'minimized', 'moved'],
  ] as const)(
    'does not ask for %s of a window that is %s: it is %s',
    async (state, standing, result) => {
      const world = windowsWorld([listed('1', 'chrome')]);
      world.placer.add('1', { x: 100, y: 100, width: 800, height: 600 }, { state: standing });
      const outcome = await world.arranger.arrange(
        { operation: { kind: 'state', state }, subject: { kind: 'apps', names: ['chrome'] } },
        world.signal,
      );
      expect(outcome).toMatchObject({ ok: true, windows: [{ result }] });
      expect(world.placer.placeCalls).toBe(result === 'moved' ? 1 : 0);
    },
  );

  it('puts a window that is maximized in a place even when its frame is the place', async () => {
    const world = windowsWorld([listed('1', 'chrome', FULL.work)], { monitors: [FULL] });
    world.placer.add('1', FULL.work, { state: 'maximized' });
    const outcome = await world.arranger.arrange(
      {
        operation: { kind: 'tile', how: 'side-by-side' },
        subject: { kind: 'apps', names: ['chrome'] },
      },
      world.signal,
    );
    expect(outcome).toMatchObject({ ok: true, windows: [{ result: 'moved' }] });
    expect(world.placer.placed).toEqual([{ id: '1', target: { rect: FULL.work } }]);
  });

  it('skips a window that is gone by the time it is looked at', async () => {
    const world = threeWindows();
    world.placer.standings.delete('2');
    const outcome = await world.arranger.arrange(
      {
        operation: { kind: 'tile', how: 'side-by-side' },
        subject: { kind: 'apps', names: ['chrome', 'notepad'] },
      },
      world.signal,
    );
    expect(outcome).toMatchObject({ ok: true, windows: [{ app: 'chrome', result: 'moved' }] });
  });
});

describe('what Windows says to a window', () => {
  async function tile(world: WindowsWorld) {
    return world.arranger.arrange(
      {
        operation: { kind: 'tile', how: 'side-by-side' },
        subject: { kind: 'apps', names: ['chrome', 'notepad', 'code'] },
      },
      world.signal,
    );
  }

  it('is told for each window, and only what was moved or went somewhere else can be put back', async () => {
    const world = threeWindows();
    world.placer.answers.set('1', { ok: false, reason: 'refused' });
    world.placer.answers.set('2', {
      ok: false,
      reason: 'not-where-put',
      standing: {
        state: 'normal',
        frame: { x: 5, y: 5, width: 300, height: 300 },
        resizable: true,
        recoverable: true,
        token: 't',
      },
    });
    const outcome = await tile(world);
    expect(outcome).toMatchObject({
      ok: true,
      windows: [
        { app: 'chrome', result: 'refused' },
        { app: 'notepad', result: 'not-where-put' },
        { app: 'code', result: 'moved' },
      ],
      undoable: true,
    });
    const undone = await world.arranger.undo(world.signal);
    expect(undone).toMatchObject({ ok: true });
    expect(world.placer.restored.map((entry) => entry.id)).toEqual(['3', '2']);
  });

  it.each([
    ['gone', 'gone'],
    ['not-the-same', 'gone'],
    ['failed', 'failed'],
  ] as const)('says %s for a window that answered so', async (reason, result) => {
    const world = windowsWorld([listed('1', 'chrome')]);
    world.placer.foreground = { id: '1', pid: 1001 };
    world.arranger.noteForeground();
    world.placer.answers.set('1', { ok: false, reason });
    const outcome = await world.arranger.arrange(snapLeft, world.signal);
    expect(outcome).toMatchObject({
      ok: true,
      windows: [{ app: 'chrome', result }],
      undoable: false,
    });
  });

  it('goes no further when a stop comes while a window is being moved, and leaves what was done as it is', async () => {
    const world = threeWindows();
    const stop = new AbortController();
    let moves = 0;
    world.placer.during = () => {
      moves += 1;
      if (moves === 2) stop.abort();
    };
    const outcome = await world.arranger.arrange(
      {
        operation: { kind: 'tile', how: 'side-by-side' },
        subject: { kind: 'apps', names: ['chrome', 'notepad', 'code'] },
      },
      stop.signal,
    );
    expect(outcome).toMatchObject({
      ok: true,
      windows: [
        { app: 'chrome', result: 'moved' },
        { app: 'notepad', result: 'stopped' },
        { app: 'code', result: 'stopped' },
      ],
      undoable: true,
    });
    expect(world.placer.placed.map((move) => move.id)).toEqual(['1']);
  });

  it('says the program as the user knows it, without ".exe", in what it did and in what it puts back', async () => {
    const world = windowsWorld([listed('1', 'chrome.exe'), listed('2', 'winword.exe')]);
    const outcome = await world.arranger.arrange(
      {
        operation: { kind: 'tile', how: 'side-by-side' },
        subject: { kind: 'apps', names: ['chrome', 'word'] },
      },
      world.signal,
    );
    expect(outcome).toMatchObject({
      windows: [
        { app: 'chrome', result: 'moved' },
        { app: 'winword', result: 'moved' },
      ],
    });
    expect(await world.arranger.undo(world.signal)).toMatchObject({
      windows: [
        { app: 'winword', result: 'restored' },
        { app: 'chrome', result: 'restored' },
      ],
    });
  });

  it('never carries the title of a window in what it says', async () => {
    const world = threeWindows();
    const outcome = await tile(world);
    expect(JSON.stringify(outcome)).not.toContain('document that is private');
  });

  it('does one request at a time, in the order in which they were made', async () => {
    const world = threeWindows();
    let release: () => void = () => undefined;
    world.placer.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = world.arranger.arrange(
      {
        operation: { kind: 'state', state: 'maximize' },
        subject: { kind: 'apps', names: ['chrome'] },
      },
      world.signal,
    );
    const second = world.arranger.arrange(
      {
        operation: { kind: 'state', state: 'minimize' },
        subject: { kind: 'apps', names: ['notepad'] },
      },
      world.signal,
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect(world.placer.placed).toEqual([]);
    expect(world.placer.placeCalls).toBe(1);
    release();
    await Promise.all([first, second]);
    expect(world.placer.placed.map((move) => move.id)).toEqual(['1', '2']);
    expect(world.placer.maxActive).toBe(1);
  });
});

/** c-win F2 (031159): Windows gives the handle of a closed window to a new one, of the same program too: a window that was arranged is told from it by a mark, held while it can be put back. */
describe('the marks on the windows that are arranged', () => {
  const tileTwoRequest: ArrangeRequest = {
    operation: { kind: 'tile', how: 'side-by-side' },
    subject: { kind: 'apps', names: ['chrome', 'notepad'] },
  };
  const marked = (world: WindowsWorld): string[] => [...world.placer.marks.keys()].sort();

  it('are held for the windows that can be put back, and for no other, until they are put back', async () => {
    const world = threeWindows();
    world.placer.answers.set('3', { ok: false, reason: 'refused' });
    await world.arranger.arrange(
      {
        operation: { kind: 'tile', how: 'side-by-side' },
        subject: { kind: 'apps', names: ['chrome', 'notepad', 'code'] },
      },
      world.signal,
    );
    expect(marked(world)).toEqual(['1', '2']);
    await world.arranger.undo(world.signal);
    expect(marked(world)).toEqual([]);
  });

  it('are let go when a request is refused after the windows were looked at', async () => {
    const world = threeWindows();
    expect(
      await world.arranger.arrange(
        {
          operation: { kind: 'monitor', to: 'next' },
          subject: { kind: 'apps', names: ['chrome'] },
        },
        world.signal,
      ),
    ).toEqual({ ok: false, reason: 'one-monitor' });
    expect(marked(world)).toEqual([]);
  });

  it('keep a new window that is given the handle of one that was arranged from being put back', async () => {
    const world = threeWindows();
    await world.arranger.arrange(tileTwoRequest, world.signal);
    const left = world.placer.standings.get('1')?.frame ?? LEFT_HALF;
    world.placer.reuse('1', left);
    expect(await world.arranger.undo(world.signal)).toEqual({
      ok: true,
      windows: [
        { app: 'notepad', result: 'restored' },
        { app: 'chrome', result: 'gone' },
      ],
    });
    expect(world.placer.restored.map((entry) => entry.id)).toEqual(['2']);
  });

  it('keep a window that is given the handle of one that was looked at from being moved', async () => {
    const world = threeWindows();
    world.placer.during = () => world.placer.reuse('1', { x: 0, y: 0, width: 500, height: 500 });
    world.arranger.noteForeground();
    expect(await world.arranger.arrange(snapLeft, world.signal)).toMatchObject({
      ok: true,
      windows: [{ app: 'chrome', result: 'gone' }],
    });
    expect(world.placer.placed).toEqual([]);
  });

  it.each([
    [
      'it is half an hour old',
      (world: WindowsWorld) => {
        world.clock.now += 30 * MINUTE + 1;
        world.arranger.hasUndo();
      },
    ],
    [
      'the switch is turned off',
      (world: WindowsWorld) => {
        world.policy.enabled = false;
        world.arranger.refresh();
      },
    ],
    ['a private session ends', (world: WindowsWorld) => world.arranger.endPrivateSession()],
  ] as const)('are let go when what was written down is: when %s', async (_when, happens) => {
    const world = threeWindows();
    await world.arranger.arrange(tileTwoRequest, world.signal);
    expect(marked(world)).toEqual(['1', '2']);
    happens(world);
    expect(marked(world)).toEqual([]);
  });

  it('stay on the windows that a stop did not reach, which are kept to be put back, and are let go once they are', async () => {
    const world = threeWindows();
    await world.arranger.arrange(tileTwoRequest, world.signal);
    const stop = new AbortController();
    const restore = world.placer.restore.bind(world.placer);
    world.placer.restore = (window, token, signal) => {
      stop.abort();
      return restore(window, token, signal);
    };
    await world.arranger.undo(stop.signal);
    expect(marked(world)).toEqual(['1']);
    world.placer.restore = restore;
    await world.arranger.undo(world.signal);
    expect(marked(world)).toEqual([]);
  });
});

describe('putting the windows back', () => {
  async function arranged(world: WindowsWorld) {
    return world.arranger.arrange(
      {
        operation: { kind: 'tile', how: 'side-by-side' },
        subject: { kind: 'apps', names: ['chrome', 'notepad'] },
      },
      world.signal,
    );
  }

  it('puts each window back as it was, the last one moved first, and the arrangement can be put back once', async () => {
    const world = threeWindows();
    await arranged(world);
    expect(world.arranger.hasUndo()).toBe(true);
    const undone = await world.arranger.undo(world.signal);
    expect(undone).toEqual({
      ok: true,
      windows: [
        { app: 'notepad', result: 'restored' },
        { app: 'chrome', result: 'restored' },
      ],
    });
    expect(world.placer.standings.get('1')?.frame).toEqual({
      x: 50,
      y: 50,
      width: 1000,
      height: 700,
    });
    expect(world.placer.standings.get('2')?.frame).toEqual({
      x: 200,
      y: 200,
      width: 600,
      height: 400,
    });
    expect(world.arranger.hasUndo()).toBe(false);
    expect(await world.arranger.undo(world.signal)).toEqual({ ok: false, reason: 'nothing' });
  });

  it('puts back as one what was arranged by requests that said that they belong together, and keeps a request that does not belong to them as its own', async () => {
    const world = threeWindows();
    const group = Symbol('one start');
    const snap = (name: string): ArrangeRequest => ({
      operation: { kind: 'snap', where: 'left' },
      subject: { kind: 'apps', names: [name], byProgram: true },
    });
    await world.arranger.arrange(snap('chrome'), world.signal, { group });
    await world.arranger.arrange(snap('notepad'), world.signal, { group });
    await world.arranger.arrange(snap('code'), world.signal);
    expect(await world.arranger.undo(world.signal)).toEqual({
      ok: true,
      windows: [{ app: 'code', result: 'restored' }],
    });
    expect(await world.arranger.undo(world.signal)).toEqual({
      ok: true,
      windows: [
        { app: 'notepad', result: 'restored' },
        { app: 'chrome', result: 'restored' },
      ],
    });
    expect(world.arranger.hasUndo()).toBe(false);
  });

  it('starts a batch of its own for a request of the group when another request came between', async () => {
    const world = threeWindows();
    const group = Symbol('one start');
    const snap = (name: string): ArrangeRequest => ({
      operation: { kind: 'snap', where: 'left' },
      subject: { kind: 'apps', names: [name], byProgram: true },
    });
    await world.arranger.arrange(snap('chrome'), world.signal, { group });
    await world.arranger.arrange(snap('code'), world.signal);
    await world.arranger.arrange(snap('notepad'), world.signal, { group });
    const undone: string[][] = [];
    for (let again = 0; again < 3; again += 1) {
      const outcome = await world.arranger.undo(world.signal);
      if (outcome.ok) undone.push(outcome.windows.map((window) => window.app));
    }
    expect(undone).toEqual([['notepad'], ['code'], ['chrome']]);
  });

  it('leaves a window alone that was moved by somebody else since, closed since, or changed state since', async () => {
    const world = threeWindows();
    await world.arranger.arrange(
      {
        operation: { kind: 'tile', how: 'stacked' },
        subject: { kind: 'apps', names: ['chrome', 'notepad', 'code'] },
      },
      world.signal,
    );
    const chrome = world.placer.standings.get('1');
    if (chrome === undefined) throw new Error('chrome is not there');
    world.placer.standings.set('1', {
      ...chrome,
      frame: { ...chrome.frame, x: chrome.frame.x + 200 },
    });
    world.placer.standings.delete('2');
    const code = world.placer.standings.get('3');
    if (code === undefined) throw new Error('code is not there');
    world.placer.standings.set('3', { ...code, state: 'maximized' });
    const undone = await world.arranger.undo(world.signal);
    expect(undone).toEqual({
      ok: true,
      windows: [
        { app: 'code', result: 'moved-since' },
        { app: 'notepad', result: 'gone' },
        { app: 'chrome', result: 'moved-since' },
      ],
    });
    expect(world.placer.restored).toEqual([]);
  });

  it.each([
    [0, 'restored'],
    [4, 'restored'],
    [5, 'moved-since'],
    [-5, 'moved-since'],
  ])('takes a window that is %s px off where it was left as %s', async (off, result) => {
    const world = threeWindows();
    await arranged(world);
    const chrome = world.placer.standings.get('1');
    if (chrome === undefined) throw new Error('chrome is not there');
    world.placer.standings.set('1', {
      ...chrome,
      frame: { ...chrome.frame, x: chrome.frame.x + off },
    });
    const undone = await world.arranger.undo(world.signal);
    expect(undone).toMatchObject({
      ok: true,
      windows: [{ app: 'notepad' }, { app: 'chrome', result }],
    });
  });

  it('says that a window could not be put back when Windows would not, and does not try that arrangement again', async () => {
    const world = threeWindows();
    await arranged(world);
    world.placer.restore = () => Promise.resolve({ ok: false, reason: 'refused' });
    const undone = await world.arranger.undo(world.signal);
    expect(undone).toEqual({
      ok: true,
      windows: [
        { app: 'notepad', result: 'failed' },
        { app: 'chrome', result: 'failed' },
      ],
    });
    expect(world.arranger.hasUndo()).toBe(false);
  });

  it('is told "stopped" for the windows that a stop kept it from', async () => {
    const world = threeWindows();
    await arranged(world);
    const stop = new AbortController();
    const restore = world.placer.restore.bind(world.placer);
    world.placer.restore = (window, token, signal) => {
      stop.abort();
      return restore(window, token, signal);
    };
    const undone = await world.arranger.undo(stop.signal);
    expect(undone).toEqual({
      ok: true,
      windows: [
        { app: 'notepad', result: 'restored' },
        { app: 'chrome', result: 'stopped' },
      ],
    });
  });

  it('keeps the last ten arrangements, for half an hour', async () => {
    const world = threeWindows();
    for (let round = 0; round < 12; round += 1) {
      await world.arranger.arrange(
        {
          operation: { kind: 'state', state: round % 2 === 0 ? 'maximize' : 'restore' },
          subject: { kind: 'apps', names: ['chrome'] },
        },
        world.signal,
      );
    }
    let undone = 0;
    while ((await world.arranger.undo(world.signal)).ok) undone += 1;
    expect(undone).toBe(10);

    await arranged(world);
    world.clock.now += 30 * MINUTE;
    expect(world.arranger.hasUndo()).toBe(true);
    world.clock.now += 1;
    expect(world.arranger.hasUndo()).toBe(false);
    expect(await world.arranger.undo(world.signal)).toEqual({ ok: false, reason: 'nothing' });
  });

  it('forgets what was moved when the switch goes off, and when a private session ends', async () => {
    const world = threeWindows();
    world.arranger.refresh();
    await arranged(world);
    world.policy.enabled = false;
    world.arranger.refresh();
    world.policy.enabled = true;
    expect(await world.arranger.undo(world.signal)).toEqual({ ok: false, reason: 'nothing' });

    await arranged(world);
    world.arranger.endPrivateSession();
    expect(world.arranger.hasUndo()).toBe(false);
    world.arranger.noteForeground();
    world.arranger.endPrivateSession();
    expect(await world.arranger.arrange(snapLeft, world.signal)).toEqual({
      ok: false,
      reason: 'unknown-window',
    });
  });
});

describe('a switch or a mode that turns while windows are being moved', () => {
  const tileThree = (world: WindowsWorld) =>
    world.arranger.arrange(
      {
        operation: { kind: 'tile', how: 'side-by-side' },
        subject: { kind: 'apps', names: ['chrome', 'notepad', 'code'] },
      },
      world.signal,
    );
  const tileTwo = (world: WindowsWorld) =>
    world.arranger.arrange(
      {
        operation: { kind: 'tile', how: 'side-by-side' },
        subject: { kind: 'apps', names: ['chrome', 'notepad'] },
      },
      world.signal,
    );
  const held = () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    return { gate, release };
  };

  it('moves no window when read-only mode is turned on while the windows are still being looked at', async () => {
    const world = threeWindows();
    const hold = held();
    world.probe.gate = hold.gate;
    const pending = tileThree(world);
    await new Promise((resolve) => setImmediate(resolve));
    world.policy.readOnly = true;
    hold.release();
    expect(await pending).toEqual({ ok: false, reason: 'read-only' });
    expect(world.placer.placeCalls).toBe(0);
    expect(world.arranger.hasUndo()).toBe(false);
  });

  it('moves no window when the switch is turned off while the windows are still being looked at', async () => {
    const world = threeWindows();
    const hold = held();
    world.probe.gate = hold.gate;
    const pending = tileThree(world);
    await new Promise((resolve) => setImmediate(resolve));
    world.policy.enabled = false;
    hold.release();
    expect(await pending).toEqual({ ok: false, reason: 'off' });
    expect(world.placer.placeCalls).toBe(0);
  });

  it('moves no window when read-only mode is turned on while the windows are still being looked at, even when the look found nothing', async () => {
    const world = threeWindows();
    const hold = held();
    world.probe.gate = hold.gate;
    world.screen.windows = null;
    const pending = tileThree(world);
    await new Promise((resolve) => setImmediate(resolve));
    world.policy.readOnly = true;
    hold.release();
    // It is the mode that is said, and not that the windows could not be looked at.
    expect(await pending).toEqual({ ok: false, reason: 'read-only' });
  });

  it('moves no window when read-only mode is turned on while the windows are being read, before the first is moved', async () => {
    const world = threeWindows();
    const read = world.placer.read.bind(world.placer);
    world.placer.read = (window) => {
      world.policy.readOnly = true;
      return read(window);
    };
    expect(await tileThree(world)).toEqual({ ok: false, reason: 'read-only' });
    expect(world.placer.placeCalls).toBe(0);
  });

  it('does not say that it was ended when it had done everything before the switch or the mode turned', async () => {
    const world = threeWindows();
    const place = world.placer.place.bind(world.placer);
    let placed = 0;
    world.placer.place = async (window, target, signal) => {
      const outcome = await place(window, target, signal);
      placed += 1;
      if (placed === 3) {
        world.policy.readOnly = true;
        world.arranger.refresh();
      }
      return outcome;
    };
    const outcome = await tileThree(world);
    expect(outcome).toMatchObject({
      ok: true,
      windows: [{ result: 'moved' }, { result: 'moved' }, { result: 'moved' }],
      undoable: true,
    });
    expect(outcome).not.toHaveProperty('halted');
  });

  it('moves no more windows once read-only mode is turned on between two of them, says so, and keeps what moved to be put back', async () => {
    const world = threeWindows();
    world.placer.during = () => {
      world.policy.readOnly = true;
    };
    const outcome = await tileThree(world);
    expect(outcome).toEqual({
      ok: true,
      operation: { kind: 'tile', how: 'side-by-side' },
      windows: [
        { app: 'chrome', result: 'moved' },
        { app: 'notepad', result: 'stopped' },
        { app: 'code', result: 'stopped' },
      ],
      missing: [],
      undoable: true,
      halted: 'read-only',
    });
    expect(world.placer.placeCalls).toBe(1);
    // Read-only mode refuses the undo as it refuses the arrangement, and it can be done when the mode is off.
    expect(await world.arranger.undo(world.signal)).toEqual({ ok: false, reason: 'read-only' });
    world.policy.readOnly = false;
    expect(await world.arranger.undo(world.signal)).toMatchObject({
      ok: true,
      windows: [{ app: 'chrome', result: 'restored' }],
    });
  });

  it('moves no more windows once the switch is turned off between two of them, and forgets what moved', async () => {
    const world = threeWindows();
    world.placer.during = () => {
      world.policy.enabled = false;
    };
    const outcome = await tileThree(world);
    expect(outcome).toMatchObject({
      ok: true,
      windows: [{ result: 'moved' }, { result: 'stopped' }, { result: 'stopped' }],
      undoable: false,
      halted: 'off',
    });
    expect(world.placer.placeCalls).toBe(1);
    world.policy.enabled = true;
    expect(world.arranger.hasUndo()).toBe(false);
  });

  it('ends the request that is being worked on, and asks Windows for nothing more, when the switch or read-only mode is told to the service', async () => {
    for (const turn of [
      (world: WindowsWorld) => {
        world.policy.readOnly = true;
      },
      (world: WindowsWorld) => {
        world.policy.enabled = false;
      },
    ]) {
      const world = threeWindows();
      world.placer.during = () => {
        turn(world);
        world.arranger.refresh();
      };
      const outcome = await tileThree(world);
      // The signal that the placer was given is ended, so that it asks Windows for nothing after it.
      expect(world.placer.signals[0]?.aborted).toBe(true);
      expect(outcome).toMatchObject({
        ok: true,
        windows: [{ result: 'stopped' }, { result: 'stopped' }, { result: 'stopped' }],
        undoable: false,
      });
      expect(world.placer.placeCalls).toBe(1);
    }
  });

  it('does not end a request that a change of other settings was told about', async () => {
    const world = threeWindows();
    world.placer.during = () => {
      world.arranger.refresh();
    };
    const outcome = await tileThree(world);
    expect(world.placer.signals[0]?.aborted).toBe(false);
    expect(outcome).toMatchObject({ ok: true, undoable: true });
    expect(outcome).not.toHaveProperty('halted');
    expect(world.placer.placeCalls).toBe(3);
  });

  it('does not say that it was ended when everything was put back before the switch or the mode turned', async () => {
    const world = threeWindows();
    await tileTwo(world);
    const restore = world.placer.restore.bind(world.placer);
    world.placer.restore = async (window, token, signal) => {
      const outcome = await restore(window, token, signal);
      if (window.id === '1') {
        world.policy.readOnly = true;
        world.arranger.refresh();
      }
      return outcome;
    };
    const undone = await world.arranger.undo(world.signal);
    expect(undone).toEqual({
      ok: true,
      windows: [
        { app: 'notepad', result: 'restored' },
        { app: 'chrome', result: 'restored' },
      ],
    });
  });

  it('keeps the windows that were not reached in the order that they were moved in, and asks Windows about no window after the one that stopped it', async () => {
    const world = threeWindows();
    await tileThree(world);
    const restore = world.placer.restore.bind(world.placer);
    world.placer.restore = (window, token, signal) => {
      world.policy.readOnly = true;
      return restore(window, token, signal);
    };
    const readsBefore = world.placer.readCalls;
    const undone = await world.arranger.undo(world.signal);
    expect(undone).toMatchObject({ halted: 'read-only' });
    // The window that was put back and the one that the mode stopped were looked at; the third, which came after it, was not.
    expect(world.placer.readCalls - readsBefore).toBe(2);
    world.policy.readOnly = false;
    world.placer.restore = restore;
    await world.arranger.undo(world.signal);
    expect(world.placer.restored.map((entry) => entry.id)).toEqual(['3', '2', '1']);
  });

  it('puts no more windows back once read-only mode is turned on between two of them, and leaves the rest to be put back later', async () => {
    const world = threeWindows();
    await tileTwo(world);
    const restore = world.placer.restore.bind(world.placer);
    world.placer.restore = (window, token, signal) => {
      world.policy.readOnly = true;
      return restore(window, token, signal);
    };
    const undone = await world.arranger.undo(world.signal);
    expect(undone).toEqual({
      ok: true,
      windows: [
        { app: 'notepad', result: 'restored' },
        { app: 'chrome', result: 'stopped' },
      ],
      halted: 'read-only',
    });
    expect(world.placer.restored.map((entry) => entry.id)).toEqual(['2']);
    world.policy.readOnly = false;
    expect(world.arranger.hasUndo()).toBe(true);
    expect(await world.arranger.undo(world.signal)).toMatchObject({
      ok: true,
      windows: [{ app: 'chrome', result: 'restored' }],
    });
    expect(world.arranger.hasUndo()).toBe(false);
  });

  it('puts no more windows back once the switch is turned off, and the rest is forgotten with the switch', async () => {
    const world = threeWindows();
    await tileTwo(world);
    const restore = world.placer.restore.bind(world.placer);
    world.placer.restore = (window, token, signal) => {
      world.policy.enabled = false;
      return restore(window, token, signal);
    };
    const undone = await world.arranger.undo(world.signal);
    expect(undone).toMatchObject({ ok: true, halted: 'off' });
    expect(world.placer.restored.map((entry) => entry.id)).toEqual(['2']);
    world.policy.enabled = true;
    expect(world.arranger.hasUndo()).toBe(false);
  });

  it('keeps the windows that a stop did not reach to be put back, as it does for the ones that a mode did not', async () => {
    const world = threeWindows();
    await tileTwo(world);
    const stop = new AbortController();
    const restore = world.placer.restore.bind(world.placer);
    world.placer.restore = (window, token, signal) => {
      stop.abort();
      return restore(window, token, signal);
    };
    const undone = await world.arranger.undo(stop.signal);
    expect(undone).toEqual({
      ok: true,
      windows: [
        { app: 'notepad', result: 'restored' },
        { app: 'chrome', result: 'stopped' },
      ],
    });
    expect(world.arranger.hasUndo()).toBe(true);
    expect(await world.arranger.undo(world.signal)).toMatchObject({
      windows: [{ app: 'chrome', result: 'restored' }],
    });
  });

  it('does not keep what a private session moved when the session ends while the last window is still being placed', async () => {
    const world = threeWindows();
    world.arranger.noteForeground();
    const hold = held();
    world.placer.gate = hold.gate;
    const pending = world.arranger.arrange(snapLeft, world.signal);
    await new Promise((resolve) => setImmediate(resolve));
    world.arranger.endPrivateSession();
    hold.release();
    const outcome = await pending;
    expect(outcome).toMatchObject({
      ok: true,
      windows: [{ app: 'chrome', result: 'moved' }],
      undoable: false,
    });
    expect(world.arranger.hasUndo()).toBe(false);
    expect(await world.arranger.undo(world.signal)).toEqual({ ok: false, reason: 'nothing' });
  });

  it('does not keep what was moved when the switch is turned off and on again while the last window is still being placed', async () => {
    const world = threeWindows();
    world.arranger.noteForeground();
    const hold = held();
    world.placer.gate = hold.gate;
    const pending = world.arranger.arrange(snapLeft, world.signal);
    await new Promise((resolve) => setImmediate(resolve));
    world.policy.enabled = false;
    world.arranger.refresh();
    world.policy.enabled = true;
    world.arranger.refresh();
    hold.release();
    expect(await pending).toMatchObject({ ok: true, undoable: false });
    expect(world.arranger.hasUndo()).toBe(false);
  });
});

describe('the windows as they stand', () => {
  it('are the windows that can be arranged, the one on top first, with the program of each and where its frame is', async () => {
    const world = windowsWorld(
      [
        listed('1', 'chrome.exe', { x: 50, y: 50, width: 1000, height: 700 }),
        listed('2', 'notepad.exe', { x: 200, y: 200, width: 600, height: 400 }),
        listed('3', 'code.exe', { x: 300, y: 100, width: 900, height: 800 }),
      ],
      { monitors: [FULL, RIGHT] },
    );
    const outcome = await world.arranger.snapshot(world.signal);
    expect(outcome).toEqual({
      ok: true,
      windows: [
        { app: 'chrome.exe', frame: { x: 50, y: 50, width: 1000, height: 700 } },
        { app: 'notepad.exe', frame: { x: 200, y: 200, width: 600, height: 400 } },
        { app: 'code.exe', frame: { x: 300, y: 100, width: 900, height: 800 } },
      ],
      monitors: [FULL, RIGHT],
    });
    expect(world.placer.placeCalls).toBe(0);
  });

  it('leave out what cannot be arranged, and what cannot be looked at', async () => {
    const world = windowsWorld([
      listed('1', 'beekeeper.exe', undefined, { own: true }),
      listed('2', null),
      listed('3', 'tiny.exe', { x: 0, y: 0, width: 50, height: 20 }),
      listed('4', 'taskbar.exe', { x: 0, y: 1040, width: 1920, height: 40 }, { title: '' }),
      listed('5', 'gone.exe'),
      listed('6', 'notepad.exe'),
    ]);
    world.placer.standings.delete('5');
    const outcome = await world.arranger.snapshot(world.signal);
    expect(outcome).toMatchObject({ ok: true, windows: [{ app: 'notepad.exe' }] });
  });

  it('never carry the title of a window out of the service', async () => {
    const world = windowsWorld([
      listed('1', 'word.exe', undefined, { title: 'Secret plan.docx - Word' }),
    ]);
    const outcome = await world.arranger.snapshot(world.signal);
    expect(outcome.ok).toBe(true);
    expect(JSON.stringify(outcome)).not.toContain('Secret');
    expect(JSON.stringify(outcome)).not.toContain('docx');
  });

  it('are told while read-only mode is on, which changes nothing, and not while the switch is off', async () => {
    const world = windowsWorld([listed('1', 'word.exe')]);
    world.policy.readOnly = true;
    expect(await world.arranger.snapshot(world.signal)).toMatchObject({ ok: true });
    world.policy.enabled = false;
    expect(await world.arranger.snapshot(world.signal)).toEqual({ ok: false, reason: 'off' });
  });

  it('cannot be had when the windows cannot be looked at, when there are none, or after a stop', async () => {
    const world = windowsWorld([listed('1', 'word.exe')]);
    world.screen.windows = null;
    expect(await world.arranger.snapshot(world.signal)).toEqual({
      ok: false,
      reason: 'cannot-look',
    });
    world.screen.windows = [];
    expect(await world.arranger.snapshot(world.signal)).toEqual({
      ok: false,
      reason: 'no-windows',
    });
    const stopped = new AbortController();
    stopped.abort();
    expect(await world.arranger.snapshot(stopped.signal)).toEqual({
      ok: false,
      reason: 'stopped',
    });
  });

  it('are not told when the switch is turned off while they are being looked at', async () => {
    const world = windowsWorld([listed('1', 'word.exe')]);
    let release: () => void = () => undefined;
    world.probe.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const pending = world.arranger.snapshot(world.signal);
    await new Promise((resolve) => setImmediate(resolve));
    world.policy.enabled = false;
    release();
    expect(await pending).toEqual({ ok: false, reason: 'off' });
  });
});

describe('a rule for a title that a task carries (c-adv 125109 F1)', () => {
  const minimizeChrome: ArrangeRequest = {
    operation: { kind: 'state', state: 'minimize' },
    subject: { kind: 'apps', names: ['chrome'], byProgram: true },
  };
  const rules = [{ app: 'chrome', title: 'payroll', access: 'never' as const }];
  const mayTouch = (window: Parameters<typeof isOffLimits>[1]): boolean =>
    !isOffLimits({ appRules: rules }, window);

  it('is held to the title that the window has when it is changed, not the one that it was listed with', async () => {
    const world = windowsWorld([listed('1', 'chrome.exe', undefined, { title: 'Chrome - lunch' })]);
    const read = world.placer.read.bind(world.placer);
    world.placer.read = async (key) => {
      const standing = await read(key);
      // The tab changes after the windows were listed.
      world.placer.titleSource = () => ({ title: 'Chrome - payroll' });
      return standing;
    };
    expect(await world.arranger.arrange(minimizeChrome, world.signal, { mayTouch })).toMatchObject({
      ok: true,
      windows: [{ result: 'blocked' }],
    });
    expect(world.placer.placed).toEqual([]);
  });

  it('holds when the title cannot be read', async () => {
    const world = windowsWorld([listed('1', 'chrome.exe', undefined, { title: 'Chrome - lunch' })]);
    world.placer.titleSource = () => null;
    expect(await world.arranger.arrange(minimizeChrome, world.signal, { mayTouch })).toMatchObject({
      ok: true,
      windows: [{ result: 'blocked' }],
    });
    expect(world.placer.placed).toEqual([]);
  });
});
