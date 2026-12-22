/**
 * What focus mode asks of the windows (TO-16): keeping the windows of some programs minimized, one look at a time, and leaving alone any window that was brought back. The service is the one that
 * decides which windows may be touched (the same rules as for arranging them), looks at the switch and at read-only mode again before each window, and never writes anything down to put back.
 */
import { describe, expect, it } from 'vitest';
import { isOffLimits } from '@shared/guardian/policy';
import { pickablePrograms } from '@shared/hive/tools/focus/model';
import { listed, SELF_PID, windowsWorld, type WindowsWorld } from './support';

const SMALL = { x: 0, y: 0, width: 40, height: 20 };

function kept(windows: Parameters<typeof windowsWorld>[0]) {
  const world = windowsWorld(windows, { hideMinimized: true });
  return { world, keeper: world.arranger.keeper(['slack', 'Discord']) };
}

/** What the person does: bring a window back from the taskbar. */
function bringBack(world: WindowsWorld, id: string): void {
  const standing = world.placer.standings.get(id);
  if (standing === undefined) throw new Error('no such window');
  world.placer.standings.set(id, { ...standing, state: 'normal' });
}

const minimizedIds = (world: WindowsWorld): string[] =>
  world.placer.placed
    .filter((move) => 'state' in move.target && move.target.state === 'minimize')
    .map((move) => move.id);

describe('which windows focus minimizes', () => {
  it('takes a program by its own name and no other: "word" is no "winword" and no "1password", for a program that is kept out of the way is the one that was named', async () => {
    const world = windowsWorld(
      [
        listed('1', 'word.exe'),
        listed('2', 'winword.exe'),
        listed('3', '1password.exe'),
        listed('4', 'wordpad.exe'),
        listed('5', 'Word.EXE'),
      ],
      { hideMinimized: true },
    );
    const keeper = world.arranger.keeper(['Word']);
    await keeper.tick(world.signal);
    expect(minimizedIds(world)).toEqual(['1', '5']);
    for (const id of ['2', '3', '4']) {
      expect(world.placer.standings.get(id)?.state, id).toBe('normal');
    }
  });

  it('takes no window for one of a program whose name has no letter or digit, though the file of a window has that very name', async () => {
    const world = windowsWorld(
      [listed('1', '....exe'), listed('2', '+++.exe'), listed('3', 'slack.exe')],
      { hideMinimized: true },
    );
    const keeper = world.arranger.keeper(['...', '+++', 'slack']);
    expect(await keeper.tick(world.signal)).toEqual({ ok: true, minimized: 1, letGo: 0 });
    expect(minimizedIds(world)).toEqual(['3']);
  });

  it('takes a program by its whole name, with its punctuation and its digits: focus for "notepad" does not minimize "notepad++" or "notepad2"', async () => {
    const world = windowsWorld(
      [
        listed('1', 'notepad++.exe'),
        listed('2', 'notepad.exe'),
        listed('3', 'notepad2.exe'),
        listed('4', 'Notepad.EXE'),
      ],
      { hideMinimized: true },
    );
    const keeper = world.arranger.keeper(['notepad']);
    expect(await keeper.tick(world.signal)).toEqual({ ok: true, minimized: 2, letGo: 0 });
    expect(minimizedIds(world)).toEqual(['2', '4']);
    for (const id of ['1', '3']) {
      expect(world.placer.standings.get(id)?.state, id).toBe('normal');
    }
  });

  it('takes "msteams" for no program that is called "ms-teams", and "ms-teams" for that program', async () => {
    const world = windowsWorld([listed('1', 'ms-teams.exe')], { hideMinimized: true });
    expect(await world.arranger.keeper(['msteams']).tick(world.signal)).toEqual({
      ok: true,
      minimized: 0,
      letGo: 0,
    });
    expect(world.placer.placed).toEqual([]);
    expect(await world.arranger.keeper(['ms-teams']).tick(world.signal)).toEqual({
      ok: true,
      minimized: 1,
      letGo: 0,
    });
    expect(minimizedIds(world)).toEqual(['1']);
  });

  it('keeps out of the way a program that is called in letters that are not Latin, and takes a name that differs by an accent for another program', async () => {
    const world = windowsWorld(
      [listed('1', 'яндекс.exe'), listed('2', 'café.exe'), listed('3', '日本語.exe')],
      { hideMinimized: true },
    );
    const keeper = world.arranger.keeper(['Яндекс', 'caf', '日本語']);
    expect(await keeper.tick(world.signal)).toEqual({ ok: true, minimized: 2, letGo: 0 });
    // "caf" is no "café": an accent is a letter, and is not taken from a name to make it another.
    expect(minimizedIds(world)).toEqual(['1', '3']);
    expect(world.placer.standings.get('2')?.state).toBe('normal');
  });

  it('takes a letter written whole and the same letter written with a mark after it for two programs, as Windows does for their files', async () => {
    const world = windowsWorld([listed('1', 'caf\u00e9.exe'), listed('2', 'cafe\u0301.exe')], {
      hideMinimized: true,
    });
    const keeper = world.arranger.keeper(['cafe\u0301']);
    expect(await keeper.tick(world.signal)).toEqual({ ok: true, minimized: 1, letGo: 0 });
    expect(minimizedIds(world)).toEqual(['2']);
  });

  it('minimizes the program that was picked in Settings, though the name of its file ends in ".exe.exe", and not the one without one ".exe"', async () => {
    const world = windowsWorld([listed('1', 'tool.exe'), listed('2', 'tool.exe.exe')], {
      hideMinimized: true,
    });
    const keeper = world.arranger.keeper(pickablePrograms(['tool.exe.exe']));
    expect(await keeper.tick(world.signal)).toEqual({ ok: true, minimized: 1, letGo: 0 });
    expect(minimizedIds(world)).toEqual(['2']);
  });

  it('does not minimize a window that has no button in the taskbar, such as a dialog that its program owns: nobody could bring it back, and its owner is blocked while it is there', async () => {
    const { world, keeper } = kept([listed('1', 'slack.exe'), listed('2', 'slack.exe')]);
    world.placer.add('1', { x: 100, y: 100, width: 800, height: 600 }, { recoverable: false });
    expect(await keeper.tick(world.signal)).toEqual({ ok: true, minimized: 1, letGo: 0 });
    expect(minimizedIds(world)).toEqual(['2']);
    await keeper.tick(world.signal);
    await keeper.tick(world.signal);
    expect(world.placer.standings.get('1')?.state).toBe('normal');
    expect(minimizedIds(world)).toEqual(['2']);
  });

  // c-win F1 (031159): a focus that minimizes a window must not take the keys from what the person is doing.
  it('asks for each window to be minimized quietly', async () => {
    const { world, keeper } = kept([listed('1', 'slack.exe')]);
    await keeper.tick(world.signal);
    expect(world.placer.placed).toEqual([
      { id: '1', target: { state: 'minimize', quietly: true } },
    ]);
  });

  it('minimizes a few windows at each look and the rest at the next ones, so that a look is short and a request of the person is not kept waiting', async () => {
    const { world, keeper } = kept(
      Array.from({ length: 8 }, (_unused, index) => listed(String(index + 1), 'slack.exe')),
    );
    expect(await keeper.tick(world.signal)).toEqual({ ok: true, minimized: 5, letGo: 0 });
    expect(await keeper.tick(world.signal)).toEqual({ ok: true, minimized: 3, letGo: 0 });
    expect(await keeper.tick(world.signal)).toEqual({ ok: true, minimized: 0, letGo: 0 });
    expect(world.placer.placeCalls).toBe(8);
  });

  it('minimizes the windows of the programs that were named, by the name of the program and never by a title', async () => {
    const { world, keeper } = kept([
      listed('1', 'slack.exe'),
      listed('2', 'discord.exe'),
      listed('3', 'notepad.exe'),
      listed('4', 'notepad.exe', undefined, { title: 'slack notes - Notepad' }),
      listed('5', 'chrome.exe', undefined, { title: 'Discord - Google Chrome' }),
    ]);
    expect(await keeper.tick(world.signal)).toEqual({ ok: true, minimized: 2, letGo: 0 });
    expect(minimizedIds(world)).toEqual(['1', '2']);
    expect(world.placer.standings.get('3')?.state).toBe('normal');
    expect(world.placer.standings.get('4')?.state).toBe('normal');
    expect(world.placer.standings.get('5')?.state).toBe('normal');
  });

  it('minimizes every window of a program, not only the one on top, and a window that is new in a later look', async () => {
    const { world, keeper } = kept([listed('1', 'slack.exe'), listed('2', 'slack.exe')]);
    expect(await keeper.tick(world.signal)).toMatchObject({ ok: true, minimized: 2 });
    world.screen.windows = [...(world.screen.windows ?? []), listed('7', 'slack.exe')];
    world.placer.add('7', { x: 100, y: 100, width: 800, height: 600 });
    expect(await keeper.tick(world.signal)).toMatchObject({ ok: true, minimized: 1, letGo: 0 });
    expect(minimizedIds(world)).toEqual(['1', '2', '7']);
  });

  it('does not minimize a window again that it minimized: nothing is asked of Windows for it a second time', async () => {
    const { world, keeper } = kept([listed('1', 'slack.exe')]);
    await keeper.tick(world.signal);
    expect(await keeper.tick(world.signal)).toEqual({ ok: true, minimized: 0, letGo: 0 });
    expect(world.placer.placeCalls).toBe(1);
  });

  it('leaves alone a window that was brought back, for as long as the focus lasts, and does not minimize it again', async () => {
    const { world, keeper } = kept([listed('1', 'slack.exe'), listed('2', 'discord.exe')]);
    await keeper.tick(world.signal);
    bringBack(world, '1');
    expect(await keeper.tick(world.signal)).toEqual({ ok: true, minimized: 0, letGo: 1 });
    for (let look = 0; look < 3; look += 1) {
      expect(await keeper.tick(world.signal)).toEqual({ ok: true, minimized: 0, letGo: 0 });
    }
    expect(minimizedIds(world)).toEqual(['1', '2']);
    expect(world.placer.standings.get('1')?.state).toBe('normal');
  });

  it('never touches a window that Beekeeper or the shell owns, or one that cannot be told, is tiny, lets clicks through, is on top or has no title', async () => {
    const { world, keeper } = kept([
      listed('1', 'slack.exe', undefined, { own: true }),
      listed('2', 'slack.exe', undefined, { pid: SELF_PID }),
      listed('3', null),
      listed('4', 'slack.exe', SMALL),
      listed('5', 'slack.exe', undefined, { clickThrough: true }),
      listed('6', 'slack.exe', undefined, { topmost: true }),
      listed('7', 'slack.exe', undefined, { title: '   ' }),
      listed('8', 'slack.exe'),
    ]);
    expect(await keeper.tick(world.signal)).toMatchObject({ ok: true, minimized: 1 });
    expect(minimizedIds(world)).toEqual(['8']);
  });

  it('has nothing to look for when no program was named', async () => {
    const world = windowsWorld([listed('1', 'slack.exe')], { hideMinimized: true });
    const keeper = world.arranger.keeper([]);
    let looked = 0;
    const windows = world.screen.windows;
    Object.defineProperty(world.screen, 'windows', {
      get() {
        looked += 1;
        return windows;
      },
    });
    expect(await keeper.tick(world.signal)).toEqual({ ok: true, minimized: 0, letGo: 0 });
    expect(world.placer.placeCalls).toBe(0);
    expect(looked).toBe(0);
  });

  it('keeps no arrangement to put back: what focus minimizes is brought back by the person, and does not push their own arrangements out', async () => {
    const { world, keeper } = kept([listed('1', 'slack.exe'), listed('2', 'notepad.exe')]);
    await world.arranger.arrange(
      {
        operation: { kind: 'state', state: 'maximize' },
        subject: { kind: 'apps', names: ['notepad'] },
      },
      world.signal,
    );
    expect(world.arranger.hasUndo()).toBe(true);
    await keeper.tick(world.signal);
    const undone = await world.arranger.undo(world.signal);
    expect(undone).toMatchObject({ ok: true, windows: [{ app: 'notepad', result: 'restored' }] });
    expect(world.placer.restored.map((one) => one.id)).toEqual(['2']);
  });
});

describe('the windows that cannot be minimized, and the ones that are gone', () => {
  it('lets go at once of a window that the placer says Windows refused: it is not asked again', async () => {
    const { world, keeper } = kept([listed('1', 'slack.exe'), listed('2', 'discord.exe')]);
    world.placer.answers.set('1', { ok: false, reason: 'refused' });
    expect(await keeper.tick(world.signal)).toEqual({ ok: true, minimized: 1, letGo: 0 });
    expect(await keeper.tick(world.signal)).toMatchObject({ ok: true, minimized: 0 });
    expect(world.placer.placeCalls).toBe(2);
  });

  // What a program with more rights than Beekeeper does to the real placer: the window is asked to minimize and is not where it was put.
  it.each(['failed', 'not-where-put'] as const)(
    'tries a window that Windows will not minimize ("%s") three times and then leaves it alone',
    async (reason) => {
      const { world, keeper } = kept([listed('1', 'slack.exe'), listed('2', 'discord.exe')]);
      world.placer.answers.set('1', { ok: false, reason });
      for (let look = 0; look < 6; look += 1) await keeper.tick(world.signal);
      // Three tries of the window that cannot be minimized, and the one that can be, once.
      expect(world.placer.placeCalls).toBe(4);
      expect(world.placer.standings.get('2')?.state).toBe('minimized');
    },
  );

  it('does not minimize a window that is minimized already, though it is listed: nothing is asked of Windows for it, and it is left alone when it is brought back', async () => {
    const world = windowsWorld([listed('1', 'slack.exe')]);
    const keeper = world.arranger.keeper(['slack']);
    const standing = world.placer.standings.get('1');
    if (standing === undefined) throw new Error('no such window');
    world.placer.standings.set('1', { ...standing, state: 'minimized' });
    expect(await keeper.tick(world.signal)).toEqual({ ok: true, minimized: 0, letGo: 0 });
    expect(world.placer.placeCalls).toBe(0);
    bringBack(world, '1');
    expect(await keeper.tick(world.signal)).toEqual({ ok: true, minimized: 0, letGo: 1 });
    expect(world.placer.placeCalls).toBe(0);
  });

  it('does not count against a window the times that it turned out to be another one: it is looked at again, and minimized when it is one that was named', async () => {
    const { world, keeper } = kept([listed('1', 'slack.exe')]);
    world.placer.answers.set('1', { ok: false, reason: 'not-the-same' });
    for (let look = 0; look < 5; look += 1) await keeper.tick(world.signal);
    expect(world.placer.placeCalls).toBe(5);
    world.placer.answers.delete('1');
    expect(await keeper.tick(world.signal)).toMatchObject({ ok: true, minimized: 1 });
    expect(world.placer.standings.get('1')?.state).toBe('minimized');
  });

  it('forgets a window that is gone, so that another window that is given its handle is not taken for it', async () => {
    const { world, keeper } = kept([listed('1', 'slack.exe')]);
    await keeper.tick(world.signal);
    // The window was closed while it was minimized, and Windows gave its handle to a new window of the same program.
    world.placer.standings.delete('1');
    world.screen.windows = [];
    await keeper.tick(world.signal);
    world.screen.windows = [listed('1', 'slack.exe')];
    world.placer.add('1', { x: 100, y: 100, width: 800, height: 600 });
    expect(await keeper.tick(world.signal)).toMatchObject({ ok: true, minimized: 1, letGo: 0 });
    expect(world.placer.standings.get('1')?.state).toBe('minimized');
  });

  it('does not touch a window of another program that is given the handle of one that was closed, whether it is a program that was named or not', async () => {
    const { world, keeper } = kept([listed('1', 'slack.exe')]);
    await keeper.tick(world.signal);
    expect(world.placer.placeCalls).toBe(1);
    // Slack was closed while it was minimized; the handle goes to a program that was not named.
    world.placer.standings.delete('1');
    world.screen.windows = [];
    await keeper.tick(world.signal);
    world.screen.windows = [listed('1', 'notepad.exe')];
    world.placer.add('1', { x: 100, y: 100, width: 800, height: 600 });
    expect(await keeper.tick(world.signal)).toMatchObject({ ok: true, minimized: 0 });
    expect(world.placer.standings.get('1')?.state).toBe('normal');
    expect(world.placer.placeCalls).toBe(1);
  });

  it('takes a new window of a program that was named which is given the handle of a minimized one between two looks for a new window, of the same process too, and minimizes it', async () => {
    const { world, keeper } = kept([listed('1', 'slack.exe')]);
    await keeper.tick(world.signal);
    // c-win F2 (031159): the window that was minimized is closed and, before the next look, Windows gives its handle to a new window of the program.
    world.placer.reuse('1', { x: 100, y: 100, width: 800, height: 600 });
    expect(await keeper.tick(world.signal)).toEqual({ ok: true, minimized: 1, letGo: 0 });
    expect(world.placer.placeCalls).toBe(2);
    expect(world.placer.standings.get('1')?.state).toBe('minimized');
  });

  it('takes a new window that is given the handle of one that it had let go of for a new window, and minimizes it', async () => {
    const { world, keeper } = kept([listed('1', 'slack.exe')]);
    await keeper.tick(world.signal);
    bringBack(world, '1');
    await keeper.tick(world.signal);
    world.placer.reuse('1', { x: 100, y: 100, width: 800, height: 600 });
    expect(await keeper.tick(world.signal)).toEqual({ ok: true, minimized: 1, letGo: 0 });
    expect(world.placer.standings.get('1')?.state).toBe('minimized');
  });

  it('forgets a window that is gone that it had let go of', async () => {
    const { world, keeper } = kept([listed('1', 'slack.exe')]);
    await keeper.tick(world.signal);
    bringBack(world, '1');
    await keeper.tick(world.signal);
    world.placer.standings.delete('1');
    world.screen.windows = [];
    await keeper.tick(world.signal);
    world.screen.windows = [listed('1', 'slack.exe')];
    world.placer.add('1', { x: 100, y: 100, width: 800, height: 600 });
    expect(await keeper.tick(world.signal)).toMatchObject({ ok: true, minimized: 1 });
  });

  it('says that the windows cannot be looked at, and minimizes nothing', async () => {
    const { world, keeper } = kept([listed('1', 'slack.exe')]);
    world.screen.windows = null;
    expect(await keeper.tick(world.signal)).toEqual({ ok: false, reason: 'cannot-look' });
    expect(world.placer.placeCalls).toBe(0);
  });
});

describe('focus and the switch, read-only mode and a stop', () => {
  it('looks at nothing while the switch is off or read-only mode is on, and says which', async () => {
    const { world, keeper } = kept([listed('1', 'slack.exe')]);
    world.policy.enabled = false;
    expect(await keeper.tick(world.signal)).toEqual({ ok: false, reason: 'off' });
    world.policy.enabled = true;
    world.policy.readOnly = true;
    expect(await keeper.tick(world.signal)).toEqual({ ok: false, reason: 'read-only' });
    expect(world.placer.placeCalls).toBe(0);
    world.policy.readOnly = false;
    expect(await keeper.tick(world.signal)).toMatchObject({ ok: true, minimized: 1 });
  });

  it('minimizes nothing when the mode is turned on while the windows are being looked at', async () => {
    const { world, keeper } = kept([listed('1', 'slack.exe')]);
    let release: () => void = () => undefined;
    world.probe.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const pending = keeper.tick(world.signal);
    await new Promise((resolve) => setImmediate(resolve));
    world.policy.readOnly = true;
    release();
    expect(await pending).toEqual({ ok: false, reason: 'read-only' });
    expect(world.placer.placeCalls).toBe(0);
  });

  it('minimizes no more windows once the mode is turned on between two of them, and leaves the rest for a look when it is off', async () => {
    const { world, keeper } = kept([
      listed('1', 'slack.exe'),
      listed('2', 'discord.exe'),
      listed('3', 'slack.exe'),
    ]);
    world.placer.during = () => {
      world.policy.readOnly = true;
    };
    const outcome = await keeper.tick(world.signal);
    expect(outcome).toEqual({ ok: false, reason: 'read-only' });
    expect(world.placer.placeCalls).toBe(1);
    world.placer.during = null;
    world.policy.readOnly = false;
    expect(await keeper.tick(world.signal)).toMatchObject({ ok: true, minimized: 2 });
  });

  it('is not made to move a window by a stop that came first, and says that it was stopped', async () => {
    const { world, keeper } = kept([listed('1', 'slack.exe')]);
    const stop = new AbortController();
    stop.abort();
    expect(await keeper.tick(stop.signal)).toEqual({ ok: false, reason: 'stopped' });
    expect(world.placer.placeCalls).toBe(0);
  });

  it('is stopped while a window is being minimized, and what was done stands', async () => {
    const { world, keeper } = kept([listed('1', 'slack.exe'), listed('2', 'discord.exe')]);
    const stop = new AbortController();
    let moves = 0;
    world.placer.during = () => {
      moves += 1;
      if (moves === 2) stop.abort();
    };
    expect(await keeper.tick(stop.signal)).toEqual({ ok: false, reason: 'stopped' });
    expect(world.placer.standings.get('1')?.state).toBe('minimized');
    expect(world.placer.standings.get('2')?.state).toBe('normal');
  });
});

/** The real probe lists a window only while it is on the screen: a window that was minimized, or hidden by its program, before a focus began is not in any list, and must not be taken for a new one when it comes back. */
describe('the windows that were put away before, or by the person', () => {
  function putAway(world: WindowsWorld, id: string): void {
    const standing = world.placer.standings.get(id);
    if (standing === undefined) throw new Error('no such window');
    world.placer.standings.set(id, { ...standing, state: 'minimized' });
  }

  it('leaves alone a window that was minimized when focus began, and every time that it is brought back', async () => {
    const world = windowsWorld([listed('1', 'slack.exe')], { hideMinimized: true });
    putAway(world, '1');
    const keeper = world.arranger.keeper(['slack']);
    expect(await keeper.tick(world.signal)).toEqual({ ok: true, minimized: 0, letGo: 0 });
    bringBack(world, '1');
    expect(await keeper.tick(world.signal)).toEqual({ ok: true, minimized: 0, letGo: 0 });
    expect(await keeper.tick(world.signal)).toEqual({ ok: true, minimized: 0, letGo: 0 });
    expect(world.placer.placeCalls).toBe(0);
    expect(world.placer.standings.get('1')?.state).toBe('normal');
  });

  it('leaves alone a window that its program had hidden (a program in the tray) when it is shown', async () => {
    const world = windowsWorld([], { hideMinimized: true });
    const tray = listed('1', 'slack.exe');
    world.screen.hidden = [tray];
    const keeper = world.arranger.keeper(['slack']);
    expect(await keeper.tick(world.signal)).toEqual({ ok: true, minimized: 0, letGo: 0 });
    // The person opens it from the tray.
    world.screen.hidden = [];
    world.screen.windows = [tray];
    world.placer.add('1', tray.bounds);
    expect(await keeper.tick(world.signal)).toEqual({ ok: true, minimized: 0, letGo: 0 });
    expect(world.placer.placeCalls).toBe(0);
  });

  it('still minimizes a window that is new: one that was never put away, though the program has others that were', async () => {
    const world = windowsWorld([listed('1', 'slack.exe')], { hideMinimized: true });
    putAway(world, '1');
    const keeper = world.arranger.keeper(['slack']);
    await keeper.tick(world.signal);
    const another = listed('2', 'slack.exe');
    world.screen.windows = [...(world.screen.windows ?? []), another];
    world.placer.add('2', another.bounds);
    expect(await keeper.tick(world.signal)).toEqual({ ok: true, minimized: 1, letGo: 0 });
    expect(minimizedIds(world)).toEqual(['2']);
  });

  it('does not take a window of another program for one that was put away, and does not leave a window alone for the name of another', async () => {
    const world = windowsWorld([listed('1', 'notepad.exe'), listed('2', 'slackbot.exe')], {
      hideMinimized: true,
    });
    putAway(world, '1');
    putAway(world, '2');
    const keeper = world.arranger.keeper(['slack']);
    await keeper.tick(world.signal);
    bringBack(world, '1');
    bringBack(world, '2');
    // Neither is a window of a program that was named: the keeper has nothing to say of them.
    expect(await keeper.tick(world.signal)).toEqual({ ok: true, minimized: 0, letGo: 0 });
    // A window of the program that is named, which was never away, is minimized as always.
    const slack = listed('3', 'slack.exe');
    world.screen.windows = [...(world.screen.windows ?? []), slack];
    world.placer.add('3', slack.bounds);
    expect(await keeper.tick(world.signal)).toMatchObject({ ok: true, minimized: 1 });
  });

  it('knows a window that its own keeper minimized, when a focus begins again with the same programs: it is brought back and left alone', async () => {
    const world = windowsWorld([listed('1', 'slack.exe')], { hideMinimized: true });
    const first = world.arranger.keeper(['slack']);
    await first.tick(world.signal);
    expect(world.placer.placeCalls).toBe(1);
    // The focus begins again: a new keeper has seen nothing, and the window is minimized.
    const second = world.arranger.keeper(['slack']);
    await second.tick(world.signal);
    bringBack(world, '1');
    await second.tick(world.signal);
    await second.tick(world.signal);
    expect(world.placer.placeCalls).toBe(1);
    expect(world.placer.standings.get('1')?.state).toBe('normal');
  });

  it('is not made to read again a window that the probe says is still there: it is asked of the placer only when it is nowhere', async () => {
    const world = windowsWorld([listed('1', 'slack.exe')], { hideMinimized: true });
    const keeper = world.arranger.keeper(['slack']);
    await keeper.tick(world.signal);
    const reads = world.placer.readCalls;
    await keeper.tick(world.signal);
    await keeper.tick(world.signal);
    expect(world.placer.readCalls).toBe(reads);
    // Gone for good: the probe does not tell it, and the placer does not know it.
    world.placer.standings.delete('1');
    world.screen.windows = [];
    await keeper.tick(world.signal);
    expect(world.placer.readCalls).toBeGreaterThan(reads);
  });

  it('minimizes a window that its program creates hidden and shows a moment later: it was not put away, it is new when it is shown', async () => {
    const world = windowsWorld([], { hideMinimized: true });
    const keeper = world.arranger.keeper(['slack']);
    expect(await keeper.tick(world.signal)).toEqual({ ok: true, minimized: 0, letGo: 0 });
    // A look comes while the window is made and not shown yet.
    const made = listed('1', 'slack.exe');
    world.screen.hidden = [made];
    expect(await keeper.tick(world.signal)).toEqual({ ok: true, minimized: 0, letGo: 0 });
    world.screen.hidden = [];
    world.screen.windows = [made];
    world.placer.add('1', made.bounds);
    expect(await keeper.tick(world.signal)).toEqual({ ok: true, minimized: 1, letGo: 0 });
    expect(minimizedIds(world)).toEqual(['1']);
  });

  it('takes what was put away at the first look that could tell, and not at the first look: a probe that could not tell is not asked to have seen the windows', async () => {
    const world = windowsWorld([listed('1', 'slack.exe')], { hideMinimized: true });
    putAway(world, '1');
    world.probe.notShownFails = true;
    const keeper = world.arranger.keeper(['slack']);
    expect(await keeper.tick(world.signal)).toEqual({ ok: true, minimized: 0, letGo: 0 });
    // The probe can tell at the next look: that one is the first, and the window is the person's.
    world.probe.notShownFails = false;
    await keeper.tick(world.signal);
    bringBack(world, '1');
    expect(await keeper.tick(world.signal)).toEqual({ ok: true, minimized: 0, letGo: 0 });
    expect(world.placer.placeCalls).toBe(0);
  });

  it('does not remember a window of another program, even when the probe tells of windows that were not asked for', async () => {
    const world = windowsWorld([listed('1', 'notepad.exe')], { hideMinimized: true });
    putAway(world, '1');
    world.probe.ignoresWanted = true;
    const keeper = world.arranger.keeper(['slack']);
    await keeper.tick(world.signal);
    const reads = world.placer.readCalls;
    // It is closed: nothing was remembered of it, so nobody asks the placer where it went.
    world.placer.standings.delete('1');
    world.screen.windows = [];
    await keeper.tick(world.signal);
    expect(world.placer.readCalls).toBe(reads);
  });

  it('does not ask which windows are not shown when the windows that can be seen could not be listed: there is nothing to go by', async () => {
    const world = windowsWorld([listed('1', 'slack.exe')], { hideMinimized: true });
    world.screen.windows = null;
    const keeper = world.arranger.keeper(['slack']);
    expect(await keeper.tick(world.signal)).toEqual({ ok: false, reason: 'cannot-look' });
    expect(world.probe.notShownAsked).toBe(0);
  });

  it('works as before with a probe that cannot tell which windows are not shown', async () => {
    const world = windowsWorld([listed('1', 'slack.exe')], {
      hideMinimized: true,
      notShown: false,
    });
    const keeper = world.arranger.keeper(['slack']);
    expect(await keeper.tick(world.signal)).toMatchObject({ ok: true, minimized: 1 });
    expect(world.probe.notShownAsked).toBe(0);
  });

  it('asks about the programs that were named and no other, so that the probe looks at nothing else', async () => {
    const world = windowsWorld([listed('1', 'slack.exe')], { hideMinimized: true });
    const keeper = world.arranger.keeper(['slack', 'Microsoft Teams']);
    await keeper.tick(world.signal);
    expect(world.probe.notShownAsked).toBe(1);
    const wanted = world.probe.lastWanted;
    expect(wanted?.('slack.exe')).toBe(true);
    expect(wanted?.('SLACK.EXE')).toBe(true);
    expect(wanted?.('Microsoft Teams.exe')).toBe(true);
    // A program is told by its whole name, punctuation included: "microsoft-teams" is another program than "Microsoft Teams".
    expect(wanted?.('microsoft-teams.exe')).toBe(false);
    expect(wanted?.('slackbot.exe')).toBe(false);
    expect(wanted?.('slack++.exe')).toBe(false);
    expect(wanted?.('notepad.exe')).toBe(false);
  });
});

/** c-win F2 (031159): a window that is remembered is remembered with a mark on it, which is let go when it is forgotten or the focus ends. */
describe('the marks on the windows that focus remembers', () => {
  const settle = (): Promise<unknown> => new Promise((resolve) => setImmediate(resolve));

  it('are held for the windows that it minimized and those that it leaves alone, and for no other, and let go when it ends', async () => {
    const { world, keeper } = kept([
      listed('1', 'slack.exe'),
      listed('2', 'slack.exe'),
      listed('3', 'discord.exe'),
      listed('4', 'slack.exe'),
      listed('5', 'slack.exe'),
    ]);
    world.placer.add('2', { x: 0, y: 0, width: 800, height: 600 }, { recoverable: false });
    world.placer.answers.set('3', { ok: false, reason: 'refused' });
    world.placer.answers.set('4', { ok: false, reason: 'failed' });
    world.placer.add('5', { x: 0, y: 0, width: 800, height: 600 }, { state: 'minimized' });
    await keeper.tick(world.signal);
    // Minimized (1, 5, put away before) and given up on (3); a dialog and a window that failed once are not remembered.
    expect([...world.placer.marks.keys()].sort()).toEqual(['1', '3', '5']);
    keeper.end();
    await settle();
    expect(world.placer.marks.size).toBe(0);
  });

  it('are held once for a window that moves from minimized to left alone, and let go of a window that is gone', async () => {
    const { world, keeper } = kept([listed('1', 'slack.exe')]);
    await keeper.tick(world.signal);
    bringBack(world, '1');
    await keeper.tick(world.signal);
    expect(world.placer.marks.get('1')?.holders).toBe(1);
    world.placer.standings.delete('1');
    world.screen.windows = [];
    await keeper.tick(world.signal);
    expect(world.placer.marks.size).toBe(0);
  });

  it('are let go after the look that is under way when the focus ends, which may still remember a window', async () => {
    const { world, keeper } = kept([listed('1', 'slack.exe')]);
    let release: () => void = () => undefined;
    world.probe.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const pending = keeper.tick(world.signal);
    keeper.end();
    release();
    await pending;
    await settle();
    expect(world.placer.marks.size).toBe(0);
  });
});

describe('the keeper of a task, held to a rule for a title (c-adv 125109 F1)', () => {
  it('leaves a window whose title came to be forbidden after it was listed', async () => {
    const world = windowsWorld([listed('1', 'slack.exe', undefined, { title: 'Slack - lunch' })], {
      hideMinimized: true,
    });
    const rules = [{ app: 'slack', title: 'payroll', access: 'never' as const }];
    const keeper = world.arranger.keeper(
      ['slack'],
      (window) => !isOffLimits({ appRules: rules }, window),
    );
    const read = world.placer.read.bind(world.placer);
    world.placer.read = async (key) => {
      const standing = await read(key);
      world.placer.titleSource = () => ({ title: 'Slack - payroll' });
      return standing;
    };
    expect(await keeper.tick(world.signal)).toMatchObject({ ok: true, minimized: 0 });
    expect(world.placer.placed).toEqual([]);
  });
});
