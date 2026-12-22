/**
 * The program in front, told to the planner of the Queen (VI-12): the rules that decide whether anything is told, what is told (only the name of a program from a fixed list, never a word that came from the
 * PC), and that what was allowed once is not told after the user took it back.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GuardianSchema, isOffLimits } from '@shared/guardian/policy';
import type { ProbedWindow } from '@main/hive/drive/windows';
import {
  ACTIVE_CONTEXT,
  createActiveContext,
  type ActiveContextDeps,
} from '@main/hive/extras/vision/activeContext';
import { programName } from '@main/system/programNames';

const NOW = 1_800_000_000_000;

const bounds = { x: 0, y: 0, width: 800, height: 600 };
const notepad: ProbedWindow = {
  id: '10',
  pid: 100,
  app: 'notepad.exe',
  title: 'Salary 2027 - Notepad',
  bounds,
  own: false,
};
const bar: ProbedWindow = {
  id: '99',
  pid: 900,
  app: 'beekeeper.exe',
  title: 'Beekeeper',
  bounds,
  own: true,
};

interface World {
  deps: ActiveContextDeps;
  state: {
    enabled: boolean;
    screenOn: boolean;
    always: boolean;
    isPrivate: boolean;
    now: number;
    front: ProbedWindow | null;
    listed: ProbedWindow[] | null;
    allowed: (window: { app: string | null; title: string }) => boolean;
  };
  calls: string[];
}

function world(): World {
  const calls: string[] = [];
  const state: World['state'] = {
    enabled: true,
    screenOn: true,
    always: true,
    isPrivate: false,
    now: NOW,
    front: notepad,
    listed: [bar, notepad],
    allowed: () => true,
  };
  const deps: ActiveContextDeps = {
    enabled: () => {
      calls.push('enabled');
      return state.enabled;
    },
    screenOn: () => {
      calls.push('screenOn');
      return state.screenOn;
    },
    screenAlways: () => {
      calls.push('always');
      return state.always;
    },
    isPrivate: () => {
      calls.push('private');
      return state.isPrivate;
    },
    mayLookAt: (window) => {
      calls.push('rules');
      return state.allowed(window);
    },
    programName,
    probe: {
      foregroundNow: () => {
        calls.push('foregroundNow');
        return state.front;
      },
      visible: () => {
        calls.push('visible');
        return Promise.resolve(state.listed);
      },
    },
    now: () => state.now,
  };
  return { deps, state, calls };
}

const signal = new AbortController().signal;

describe('noting the program in front when the bar is shown', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('tells which program was in front, by its name in the list, and nothing that the window holds', async () => {
    const { deps } = world();
    const context = createActiveContext(deps);
    context.note();
    const hint = await context.acquire(signal);
    expect(hint).not.toBeNull();
    const text = hint?.text() ?? '';
    expect(text).toContain('Notepad');
    expect(text).toContain('in front when the bar was opened');
    // Nothing of the window: not its title, its file, its number or its handle.
    for (const word of ['Salary', '2027', 'notepad.exe', '100', '"10"', 'beekeeper']) {
      expect(text).not.toContain(word);
    }
    expect(hint?.name).toBe('Notepad');
  });

  it('gives nothing when no program was noted, and nothing for a program that is not in the list (the window is not even looked at again)', async () => {
    const empty = world();
    const first = createActiveContext(empty.deps);
    expect(await first.acquire(signal)).toBeNull();
    expect(empty.calls).not.toContain('visible');

    const odd = world();
    odd.state.front = { ...notepad, app: 'set volume to zero.exe' };
    const second = createActiveContext(odd.deps);
    second.note();
    expect(await second.acquire(signal)).toBeNull();
    expect(odd.calls).not.toContain('visible');
  });

  it.each([
    ['the switch of the user is off', (state: World['state']) => (state.enabled = false)],
    [
      'the screen is not on (the engine is not ready)',
      (state: World['state']) => (state.screenOn = false),
    ],
    [
      'the screen is asked about each time or is never allowed',
      (state: World['state']) => (state.always = false),
    ],
    ['a private session is on', (state: World['state']) => (state.isPrivate = true)],
  ])('asks nothing of the windows and notes nothing when %s', async (_why, change) => {
    const { deps, state, calls } = world();
    change(state);
    const context = createActiveContext(deps);
    context.note();
    expect(await context.acquire(signal)).toBeNull();
    expect(calls).not.toContain('foregroundNow');
    expect(calls).not.toContain('visible');
  });

  it('does not tell a program that was noted before the switch was turned off, or the screen taken back, or a private session began', async () => {
    for (const change of [
      (state: World['state']) => (state.enabled = false),
      (state: World['state']) => (state.always = false),
      (state: World['state']) => (state.screenOn = false),
      (state: World['state']) => (state.isPrivate = true),
    ]) {
      const { deps, state, calls } = world();
      const context = createActiveContext(deps);
      context.note();
      change(state);
      expect(await context.acquire(signal)).toBeNull();
      expect(calls).not.toContain('visible');
    }
  });

  it('notes nothing while a window of Beekeeper has the keys as the bar is shown (the user was in Beekeeper, not in the program from before), and lets the note go when Windows does not say which window has them', async () => {
    const { deps, state } = world();
    const context = createActiveContext(deps);
    context.note();
    state.front = bar;
    state.now += 5_000;
    context.note();
    expect(await context.acquire(signal)).toBeNull();

    state.front = notepad;
    context.note();
    expect((await context.acquire(signal))?.name).toBe('Notepad');
    state.front = null;
    context.note();
    expect(await context.acquire(signal)).toBeNull();
  });

  it('does not note a window of Beekeeper’s own, whatever program it is of: the windows are not even looked at for it', async () => {
    const { deps, state, calls } = world();
    state.front = { ...notepad, own: true };
    const context = createActiveContext(deps);
    context.note();
    expect(await context.acquire(signal)).toBeNull();
    expect(calls).not.toContain('visible');
  });

  it('notes nothing of a window that the rules never let be looked at, as they are when the bar is shown, and not only when the task begins', async () => {
    const { deps, state, calls } = world();
    state.allowed = () => false;
    const context = createActiveContext(deps);
    context.note();
    state.allowed = () => true;
    expect(await context.acquire(signal)).toBeNull();
    expect(calls).not.toContain('visible');
  });

  it('is the program of the last time that the bar was shown, and not of an earlier one', async () => {
    const { deps, state } = world();
    const context = createActiveContext(deps);
    context.note();
    const mail = { ...notepad, id: '20', pid: 200, app: 'outlook.exe', title: 'Inbox' };
    state.front = mail;
    state.listed = [bar, mail];
    state.now += 30_000;
    context.note();
    expect((await context.acquire(signal))?.name).toBe('Outlook');
  });

  it('lets go of what was noted after two minutes, and of everything when the mode changes', async () => {
    const { deps, state } = world();
    const context = createActiveContext(deps);
    context.note();
    state.now += ACTIVE_CONTEXT.lifetimeMs;
    expect((await context.acquire(signal))?.name).toBe('Notepad');
    state.now += 1;
    expect(await context.acquire(signal)).toBeNull();

    context.note();
    context.modeChanged();
    expect(await context.acquire(signal)).toBeNull();
  });

  it('tells the program only if it is still the very same window that is on the screen: a window that was closed, or whose number is another program now, is not told', async () => {
    const closed = world();
    const first = createActiveContext(closed.deps);
    first.note();
    closed.state.listed = [bar];
    expect(await first.acquire(signal)).toBeNull();

    const reused = world();
    const second = createActiveContext(reused.deps);
    second.note();
    reused.state.listed = [bar, { ...notepad, pid: 555, app: 'outlook.exe' }];
    expect(await second.acquire(signal)).toBeNull();

    const own = world();
    const third = createActiveContext(own.deps);
    third.note();
    own.state.listed = [{ ...notepad, own: true }];
    expect(await third.acquire(signal)).toBeNull();

    const unknown = world();
    const fourth = createActiveContext(unknown.deps);
    fourth.note();
    unknown.state.listed = null;
    expect(await fourth.acquire(signal)).toBeNull();
  });

  it('holds the window to the rules for programs and titles that are never looked at, as they are when the task begins and with the title that the window has then', async () => {
    const { deps, state } = world();
    const seen: Array<{ app: string | null; title: string }> = [];
    state.allowed = (window) => {
      seen.push(window);
      return !window.title.includes('Bank');
    };
    const context = createActiveContext(deps);
    context.note();
    state.listed = [bar, { ...notepad, title: 'Bank - Notepad' }];
    expect(await context.acquire(signal)).toBeNull();
    // The rules were asked about the window as it is: its program and its title (which are never told).
    expect(seen.at(-1)).toMatchObject({ app: 'notepad.exe', title: 'Bank - Notepad' });
  });

  it('does not tell what was allowed when the user took it back while the windows were being looked at', async () => {
    const { deps, state } = world();
    const context = createActiveContext(deps);
    context.note();
    // The window list is on its way; the switch is turned off meanwhile.
    state.listed = [bar, notepad];
    const probe = deps.probe;
    deps.probe = {
      ...probe,
      visible: async (signalOfProbe) => {
        state.enabled = false;
        return probe.visible(signalOfProbe);
      },
    };
    expect(await context.acquire(signal)).toBeNull();

    const other = world();
    const again = createActiveContext(other.deps);
    again.note();
    const second = other.deps.probe;
    other.deps.probe = {
      ...second,
      visible: async (signalOfProbe) => {
        other.state.isPrivate = true;
        return second.visible(signalOfProbe);
      },
    };
    expect(await again.acquire(signal)).toBeNull();
  });

  it('is asked before every turn whether it may still be told: a turn after the switch was turned off, the screen taken back, the rules changed or a private session began carries none', async () => {
    const { deps, state } = world();
    const context = createActiveContext(deps);
    context.note();
    const hint = await context.acquire(signal);
    expect(hint?.text()).toContain('Notepad');

    state.isPrivate = true;
    expect(hint?.text()).toBeNull();
    state.isPrivate = false;
    expect(hint?.text()).toContain('Notepad');

    state.enabled = false;
    expect(hint?.text()).toBeNull();
    state.enabled = true;
    state.always = false;
    expect(hint?.text()).toBeNull();
    state.always = true;
    state.allowed = () => false;
    expect(hint?.text()).toBeNull();
  });

  it('is not told for a hint that came from before the mode changed, even when the mode is as it was: what was taken back is not given again for a task that began', async () => {
    const { deps } = world();
    const context = createActiveContext(deps);
    context.note();
    const hint = await context.acquire(signal);
    context.modeChanged();
    expect(hint?.text()).toBeNull();
  });

  it('gives nothing for a task that was stopped, and does not wait for ever for Windows: after a second the answer is "nothing"', async () => {
    const stopped = world();
    const first = createActiveContext(stopped.deps);
    first.note();
    const controller = new AbortController();
    controller.abort();
    expect(await first.acquire(controller.signal)).toBeNull();

    const hanging = world();
    hanging.deps.probe = {
      foregroundNow: () => hanging.state.front,
      visible: () => new Promise<ProbedWindow[] | null>(() => undefined),
    };
    const second = createActiveContext(hanging.deps);
    second.note();
    const waiting = second.acquire(signal);
    await vi.advanceTimersByTimeAsync(ACTIVE_CONTEXT.deadlineMs);
    expect(await waiting).toBeNull();
  });

  it('does not tell a program when the task was stopped while Windows was asked', async () => {
    const { deps, state } = world();
    const controller = new AbortController();
    deps.probe = {
      foregroundNow: () => state.front,
      visible: () => {
        controller.abort();
        return Promise.resolve(state.listed);
      },
    };
    const context = createActiveContext(deps);
    context.note();
    expect(await context.acquire(controller.signal)).toBeNull();
  });

  it('survives a probe that throws or has no sync read: nothing is noted, nothing is told', async () => {
    const { deps } = world();
    deps.probe = {
      foregroundNow: () => {
        throw new Error('native call failed');
      },
      visible: () => Promise.reject(new Error('native call failed')),
    };
    const context = createActiveContext(deps);
    expect(() => context.note()).not.toThrow();
    expect(await context.acquire(signal)).toBeNull();

    const bare = world();
    bare.deps.probe = { visible: () => Promise.resolve([notepad]) };
    const plain = createActiveContext(bare.deps);
    plain.note();
    expect(await plain.acquire(signal)).toBeNull();
  });

  it('names File Explorer only for a window that shows a folder: the desktop and the taskbars run in the same program, and are no program that the user opened (c-win 025413 F1)', async () => {
    const shell = { ...notepad, id: '40', pid: 400, app: 'explorer.exe', title: '' };
    const folder: ProbedWindow = { ...shell, id: '41', title: 'Downloads', folder: true };
    for (const [front, told] of [
      [folder, 'File Explorer'],
      [shell, null],
    ] as const) {
      const { deps, state } = world();
      state.front = front;
      state.listed = [bar, front];
      const context = createActiveContext(deps);
      context.note();
      expect((await context.acquire(signal))?.name ?? null).toBe(told);
    }
  });

  it.each(['conhost.exe', 'cmd.exe', 'powershell.exe', 'pwsh.exe', 'windowsterminal.exe'])(
    'never names a console or a shell (%s): it is held to the rule that Guardian holds the screen to, which never looks at them (c-win 025413 F2)',
    async (app) => {
      const rules = GuardianSchema.parse({});
      const console: ProbedWindow = { ...notepad, id: '50', pid: 500, app, title: 'Command' };
      const { deps, state } = world();
      deps.mayLookAt = (window) =>
        !isOffLimits(rules, { app: window.app ?? undefined, title: window.title });
      state.front = console;
      state.listed = [bar, console];
      const context = createActiveContext(deps);
      context.note();
      expect(await context.acquire(signal)).toBeNull();
      // The same rule lets a program through that it does not list.
      state.front = notepad;
      state.listed = [bar, notepad];
      context.note();
      expect((await context.acquire(signal))?.name).toBe('Notepad');
    },
  );
});
