/**
 * The tools of the Queen for windows, focus mode and workspaces (TO-10, TO-11, TO-16), through the Queen as the app puts her together: the real tool runner and Guardian gate, the family and the services that
 * `createHiveTools` makes, and a PC that is a list of windows, a memory document and a clock.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SettingsSchema, type Settings } from '@shared/settings';
import { emptyWorkspaces } from '@main/hive/tools/workspaces/store';
import { createHiveTools } from '@main/hive/tools/compose';
import type { FileSearchPort } from '@main/hive/tools/ports';
import { createNotifier } from '@main/notifier';
import { programsOf } from '@main/system/appPrograms';
import { allCommands } from '@main/commands';
import type { RunContext } from '@main/commands/types';
import type { WorkspacesFile } from '@shared/hive/tools/workspaces/model';
import { createFakeLogger, createFakeServices, NOW } from '../../commands/helpers';
import { createPcTools } from '@main/hive/tools/pcTools';
import { FakeClock } from './focus/support';
import { buildQueen, call, done, text } from './support/queenHarness';
import { FakePlacer, FULL, listed } from './windows/support';

const NAMES = ['focus_status', 'focus_start', 'list_workspaces', 'arrange_windows'] as const;

function pc(
  tools: Partial<Settings['tools']>,
  turns: NonNullable<Parameters<typeof buildQueen>[0]>['turns'],
  options: { autoAnswer?: 'approved' | 'declined' | null; readOnly?: boolean } = {},
) {
  let settings: Settings = SettingsSchema.parse({
    ai: { agentEnabled: true },
    tools,
    guardian: { readOnly: options.readOnly ?? false },
  });
  const clock = new FakeClock();
  // The clock of focus is the clock of the Queen, as both are the PC's.
  clock.now = NOW.getTime();
  const placer = new FakePlacer();
  const windows = [
    listed('1', 'chrome.exe', { x: 50, y: 50, width: 1000, height: 700 }),
    listed('2', 'slack.exe', { x: 200, y: 200, width: 600, height: 400 }),
    listed('3', 'cmd.exe', { x: 300, y: 300, width: 600, height: 400 }),
  ];
  for (const window of windows) placer.add(window.id, window.bounds);
  placer.titleSource = (id) => windows.find((window) => window.id === id) ?? null;
  let document: WorkspacesFile = emptyWorkspaces();
  let readable = true;
  const hive = createHiveTools({
    files: {} as FileSearchPort,
    settings: () => settings,
    windows: {
      probe: {
        visible: () =>
          Promise.resolve(
            windows.filter((window) => placer.standings.get(window.id)?.state !== 'minimized'),
          ),
      },
      placer,
      monitors: () => [FULL],
      selfPid: 4242,
      programsOf,
    },
    workspaces: {
      store: {
        read: () => document,
        ready: () => readable,
        write: (next) => {
          document = next;
        },
        flush: () => Promise.resolve(true),
      },
      isPrivate: () => false,
      newId: () => '11111111-1111-4111-8111-111111111111',
    },
    focus: {
      notifier: createNotifier({ supported: () => true, show: () => undefined }),
      now: () => clock.now,
      monotonic: clock.monotonic,
      schedule: clock.schedule,
    },
  });
  const built = buildQueen({
    settingsValue: settings,
    families: [hive.family],
    turns,
    autoAnswer: options.autoAnswer === undefined ? 'approved' : options.autoAnswer,
    services: createFakeServices(allCommands, { tools: hive.services }),
  });
  const set = (change: Partial<Settings['tools']>): void => {
    settings = { ...settings, tools: { ...settings.tools, ...change } };
    hive.refresh();
  };
  /** A rule that keeps a task from a program, added while something is under way. */
  const block = (app: string, title?: string): void => {
    const rule = { app, access: 'never' as const, ...(title === undefined ? {} : { title }) };
    const { guardian } = settings;
    settings = { ...settings, guardian: { ...guardian, appRules: [...guardian.appRules, rule] } };
    hive.refresh();
  };
  const open = (window: ReturnType<typeof listed>): void => {
    windows.push(window);
    placer.add(window.id, window.bounds);
  };
  const ask = async (words = 'sort out my desk'): Promise<void> => {
    built.queen.port.start(words);
    await built.queen.manager.idle();
  };
  /** What the model was told of each of its calls, in order. */
  const told = (): string[] =>
    (built.requests.at(-1)?.messages ?? [])
      .filter((message) => message.role === 'tool')
      .map((message) => String(message.content));
  return {
    ...built,
    hive,
    placer,
    clock,
    set,
    block,
    open,
    ask,
    told,
    keep: (name: string, items: unknown[]) => {
      expect(hive.services.workspaces?.save({ name, items })).toMatchObject({ ok: true });
    },
    unreadable: () => {
      readable = false;
    },
  };
}

const offered = (world: ReturnType<typeof pc>): string[] =>
  (world.requests[0]?.tools ?? []).map((tool) => tool.name);
const ALL = { windows: true, workspaces: true, focus: true, focusApps: ['slack'] };
const snapChrome = { action: 'snap', programs: ['chrome'], where: 'left' };

describe('PRIVACY.md and the tools of the Queen for windows, focus mode and workspaces', () => {
  // c-docs 103042 F1 (P0): the inventory said that arrangements, workspaces and focus never leave this PC, while a task that uses these tools gives what they read to the model that plans it.
  const rows = readFileSync(join(process.cwd(), 'PRIVACY.md'), 'utf8')
    .split('\n')
    .filter((line) => line.startsWith('|'));
  const rowOf = (first: string): string =>
    rows.find((line) => (line.split('|')[1] ?? '').trim() === first) ?? '';
  const ROWS: Readonly<Record<string, string>> = {
    focus_status: 'Focus mode (TO-16)',
    focus_start: 'Focus mode (TO-16)',
    list_workspaces: 'Workspaces (TO-11)',
    arrange_windows: 'Arranged windows (TO-10)',
  };

  it.each(
    createPcTools({ focusActive: () => false, focusPrograms: () => [], mayTouch: () => true })
      .tools,
  )(
    'says in the row of its feature that the planning model is given what $name reads, and promises nothing else',
    ({ name }) => {
      const row = rowOf(ROWS[name] ?? '');
      expect(row).toMatch(/A task [^|]*?model that plans it \(a cloud one, if you use one\)/);
      expect(row).not.toMatch(/never sent anywhere|[Nn]othing leaves this PC/);
    },
  );
});

describe('the tools of focus mode, the workspaces and the windows', () => {
  it.each([
    [{}, []],
    [{ windows: true }, ['arrange_windows']],
    [{ workspaces: true }, ['list_workspaces']],
    [{ focus: true }, ['focus_status', 'focus_start']],
  ])('are offered to a task only while their switch is on: %j offers %j', async (tools, names) => {
    const world = pc(tools, [[text('Nothing to do.'), done]]);
    await world.ask();
    expect(offered(world).filter((name) => (NAMES as readonly string[]).includes(name))).toEqual(
      names,
    );
  });

  it('are offered by no build that cannot do what they ask', () => {
    const hive = createHiveTools({
      files: {} as FileSearchPort,
      settings: () => SettingsSchema.parse({ tools: ALL }),
    });
    for (const tool of hive.family.tools) {
      if ((NAMES as readonly string[]).includes(tool.name)) {
        expect(hive.family.visible?.(tool, {}), tool.name).toBe(false);
      }
    }
  });

  it('arrange the windows of programs named by their files after the person was asked, and keep the names out of the log; "put my windows back" puts all of a task’s moves back', async () => {
    const world = pc({ windows: true }, [
      [call('arrange_windows', snapChrome, 'a'), done],
      [call('arrange_windows', { action: 'minimize', programs: ['slack'] }, 'b'), done],
      [text('Done.'), done],
    ]);
    await world.ask();
    expect(world.approvals.asked.map((asked) => asked.prompt.title)).toEqual([
      'Snap chrome to the left half',
      'Minimize slack',
    ]);
    expect(world.approvals.asked[0]?.prompt.detail).toContain('Programs: chrome.');
    expect(world.placer.placed.map(({ id }) => id)).toEqual(['1', '2']);
    expect(world.told()[0]).toContain('left half');
    const decisions = world.audit.recent().filter((entry) => entry.type === 'decision');
    expect(decisions.map((entry) => [entry.kind, entry.summary])).toEqual([
      ['window.arrange', 'Arrange windows'],
      ['window.arrange', 'Arrange windows'],
    ]);
    const undone = await world.hive.services.windows?.undo(new AbortController().signal);
    expect(undone).toMatchObject({ ok: true });
    expect(world.placer.restored.map(({ id }) => id).sort()).toEqual(['1', '2']);
  });

  it('move nothing when the person says no', async () => {
    const world = pc(
      { windows: true },
      [
        [call('arrange_windows', snapChrome, 'a'), done],
        [text('Fine.'), done],
      ],
      { autoAnswer: 'declined' },
    );
    await world.ask();
    expect(world.placer.placed).toEqual([]);
  });

  it('are held to Guardian’s list of programs that are never touched: a shell is not arranged', async () => {
    const world = pc({ windows: true }, [
      [call('arrange_windows', { action: 'minimize', programs: ['cmd'] }, 'a'), done],
      [text('I may not.'), done],
    ]);
    await world.ask();
    expect(world.approvals.asked).toEqual([]);
    expect(world.placer.placed).toEqual([]);
    expect(world.told()[0]).toMatch(/not allowed/i);
  });

  it.each([
    [{ action: 'snap', programs: ['chrome'] }, '"where" is needed to snap'],
    [{ action: 'move_to_monitor', programs: ['chrome'] }, '"monitor" is needed'],
    [{ action: 'tile', programs: ['chrome', 'slack'] }, '"layout" is needed'],
    [{ action: 'maximize', programs: [] }, 'programs'],
  ])('refuse arguments that do not say what is to be done: %j', async (args, reason) => {
    const world = pc({ windows: true }, [
      [call('arrange_windows', args, 'a'), done],
      [text('Sorry.'), done],
    ]);
    await world.ask();
    expect(world.approvals.asked).toEqual([]);
    expect(world.told()[0]).toContain(reason);
  });

  it('start focus with the programs named in the question, keep them minimized, and do not start it again', async () => {
    const world = pc(ALL, [
      [call('focus_start', { minutes: 40 }, 'a'), done],
      [call('focus_status', {}, 'b'), done],
      [call('focus_start', { minutes: 1 }, 'c'), done],
      [text('Focus is on.'), done],
    ]);
    await world.ask('focus for a while and tell me');
    expect(world.approvals.asked.map((asked) => asked.prompt.title)).toEqual([
      'Start focus mode for 40 minutes, keeping slack minimized',
    ]);
    expect(world.approvals.asked[0]?.prompt.detail).toContain('Kept minimized: slack.');
    expect(world.hive.services.focus?.status()).toMatchObject({ active: true, keeping: 'keeping' });
    expect(world.told()[0]).toContain('Focus is on for 40 minutes');
    expect(world.told()[1]).toContain('40 minutes of focus left');
    expect(world.told()[2]).toContain('Focus mode is on already');
    expect(world.hive.services.focus?.status()).toMatchObject({
      active: true,
      startedAt: world.clock.now,
      endsAt: world.clock.now + 40 * 60_000,
    });
    await world.clock.advance(2_000);
    expect(world.placer.placed.map(({ id }) => id)).toEqual(['2']);
  });

  it('do not start focus when the programs that it keeps minimized changed after the person was asked', async () => {
    const world = pc(ALL, [
      [call('focus_start', {}, 'a'), done],
      [text('It did not start.'), done],
    ]);
    world.approvals.onAsk = () => world.set({ focusApps: ['discord'] });
    await world.ask('start focus');
    expect(world.hive.services.focus?.status()).toEqual({ active: false });
    expect(world.told()[0]).toContain('not the ones that you were asked about');
  });

  it('do not start focus again when the person started it while the question waited', async () => {
    const world = pc(ALL, [
      [call('focus_start', {}, 'a'), done],
      [text('It was on.'), done],
    ]);
    world.approvals.onAsk = () => {
      world.hive.services.focus?.start({ durationMs: 90 * 60_000 });
    };
    await world.ask('start focus');
    expect(world.hive.services.focus?.status()).toMatchObject({
      active: true,
      endsAt: world.clock.now + 90 * 60_000,
    });
    expect(world.told()[0]).toContain('It was not started again');
  });

  it('are held to Guardian’s list of programs that are never touched: focus is not started for one', async () => {
    const world = pc({ ...ALL, focusApps: ['cmd'] }, [
      [call('focus_start', {}, 'a'), done],
      [text('I may not.'), done],
    ]);
    await world.ask('start focus');
    expect(world.approvals.asked).toEqual([]);
    expect(world.hive.services.focus?.status()).toEqual({ active: false });
    expect(world.told()[0]).toMatch(/not allowed/i);
  });

  it('find windows by the file of their program, never by a word of a title', async () => {
    const world = pc({ windows: true }, [
      // The titles of the test windows hold the word "private".
      [call('arrange_windows', { action: 'maximize', programs: ['private'] }, 'a'), done],
      [text('None.'), done],
    ]);
    await world.ask();
    expect(world.placer.placed).toEqual([]);
  });

  it.each(['CHROME', 'chrome.exe'])(
    'arrange one window of a program that is named twice, as "chrome" and as "%s"',
    async (again) => {
      const world = pc({ windows: true }, [
        [call('arrange_windows', { action: 'maximize', programs: ['chrome', again] }, 'a'), done],
        [text('Done.'), done],
      ]);
      world.open(listed('4', 'chrome.exe'));
      await world.ask();
      expect(world.placer.placed.map(({ id }) => id)).toEqual(['1']);
      expect(world.approvals.asked[0]?.prompt.title).toBe('Maximize chrome');
    },
  );

  it('say that a step did not work when Windows moves no window', async () => {
    const world = pc({ windows: true }, [
      [call('arrange_windows', snapChrome, 'a'), done],
      [text('It failed.'), done],
    ]);
    world.placer.answers.set('1', { ok: false, reason: 'refused' });
    await world.ask();
    expect(world.queen.manager.list()[0]?.steps.map((step) => step.state)).toContain('failed');
  });

  it('name no program when arranging windows is off, and keep none minimized when it is switched on later, not even one that Guardian keeps tasks from', async () => {
    const world = pc({ focus: true, focusApps: ['cmd', 'slack'] }, [
      [call('focus_start', {}, 'a'), done],
      [call('focus_status', {}, 'b'), done],
      [text('On.'), done],
    ]);
    await world.ask('start focus');
    expect(world.approvals.asked[0]?.prompt.title).toBe('Start focus mode for 25 minutes');
    expect(world.approvals.asked[0]?.prompt.detail).not.toContain('Kept minimized');
    expect(world.hive.services.focus?.status()).toMatchObject({
      active: true,
      apps: [],
      keeping: 'none',
    });
    world.set({ windows: true });
    await world.clock.advance(10_000);
    expect(world.hive.services.focus?.status()).toMatchObject({ active: true, keeping: 'none' });
    expect(world.placer.placed).toEqual([]);
  });

  it('say that focus is not on', async () => {
    const world = pc({ focus: true }, [
      [call('focus_status', {}, 'a'), done],
      [text('It is off.'), done],
    ]);
    await world.ask('am I in focus mode');
    expect(world.approvals.asked).toEqual([]);
    expect(world.told()[0]).toContain('Focus is not on');
  });

  it('list the workspaces by their names with what each holds, never by a full path or a whole address', async () => {
    const world = pc({ workspaces: true }, [
      [call('list_workspaces', {}, 'a'), done],
      [text('Here.'), done],
    ]);
    world.keep('writing', [
      { kind: 'app', app: 'winword', slot: 'left' },
      { kind: 'file', path: 'C:\\Users\\me\\Secret Plans\\notes.docx' },
      { kind: 'url', url: 'https://example.com/private/token-123?key=zq9secret' },
    ]);
    await world.ask('what workspaces do I have');
    const [result] = world.told();
    expect(result).toContain('writing');
    expect(result).toContain('winword');
    expect(result).toContain('left half');
    expect(result).toContain('notes.docx');
    expect(result).toContain('example.com');
    expect(result).not.toContain('Secret Plans');
    expect(result).not.toContain('token-123');
    expect(result).not.toContain('zq9secret');
    expect(world.approvals.asked).toEqual([]);
  });

  it('say that the workspaces cannot be read, not that there are none', async () => {
    const world = pc({ workspaces: true }, [
      [call('list_workspaces', {}, 'a'), done],
      [text('I cannot.'), done],
    ]);
    world.unreadable();
    await world.ask('what workspaces do I have');
    expect(world.told()[0]).not.toContain('no workspaces');
    expect(world.told()[0]).toMatch(/cannot|could not/i);
  });

  it('are refused in read-only mode, which moves nothing and starts nothing', async () => {
    const world = pc(
      ALL,
      [
        [call('arrange_windows', snapChrome, 'a'), done],
        [call('focus_start', {}, 'b'), done],
        [text('Read-only.'), done],
      ],
      { readOnly: true },
    );
    await world.ask();
    expect(world.approvals.asked).toEqual([]);
    expect(world.placer.placed).toEqual([]);
    expect(world.hive.services.focus?.status()).toEqual({ active: false });
  });
});

describe('a rule for apps that is added after a task was allowed', () => {
  // c-adv 105900 F1 (P0): Guardian held the programs to the rules when it asked, and what came after went on whatever the rules said by then.
  it('holds the focus that the task started: a window of a program set to Never touch since is left alone', async () => {
    const world = pc(ALL, [
      [call('focus_start', {}, 'a'), done],
      [text('On.'), done],
    ]);
    await world.ask('start focus');
    await world.clock.advance(2_000);
    expect(world.placer.placed.map(({ id }) => id)).toEqual(['2']);
    world.block('slack', 'payroll');
    const marked: string[] = [];
    const mark = world.placer.mark.bind(world.placer);
    world.placer.mark = (window) => {
      marked.push(window.id);
      return mark(window);
    };
    world.open(listed('4', 'slack.exe', undefined, { title: 'Slack - payroll' }));
    world.open(listed('5', 'slack.exe', undefined, { title: 'Slack - lunch' }));
    await world.clock.advance(4_000);
    expect(world.placer.placed.map(({ id }) => id)).toEqual(['2', '5']);
    // Not even marked: a mark is a property written on the window.
    expect(marked).toEqual(['5']);
  });

  it('looks at a window again right before it is minimized: a rule added while the one before it was', async () => {
    const world = pc(ALL, [
      [call('focus_start', {}, 'a'), done],
      [text('On.'), done],
    ]);
    world.open(listed('4', 'slack.exe'));
    world.placer.during = () => world.block('slack');
    await world.ask('start focus');
    await world.clock.advance(2_000);
    expect(world.placer.placed.map(({ id }) => id)).toEqual(['2']);
  });

  it('holds the move of windows that the task asked for: a window that was not moved yet is left, and the task is told why', async () => {
    const world = pc({ windows: true }, [
      [call('arrange_windows', { action: 'minimize', programs: ['slack', 'chrome'] }, 'a'), done],
      [text('Done.'), done],
    ]);
    world.placer.during = () => world.block('Google Chrome');
    await world.ask();
    expect(world.placer.placed.map(({ id }) => id)).toEqual(['2']);
    expect(world.told()[0]).toContain('chrome: your rules for apps keep a task from touching it');
  });

  it('says why, and does not even look at the window, when the rule keeps the task from every window that it named', async () => {
    const world = pc({ windows: true }, [
      [call('arrange_windows', snapChrome, 'a'), done],
      [text('I may not.'), done],
    ]);
    world.approvals.onAsk = () => world.block('chrome');
    await world.ask();
    expect(world.placer.placed).toEqual([]);
    expect(world.placer.readCalls).toBe(0);
    expect(world.told()[0]).toContain('chrome: your rules for apps keep a task from touching it');
  });

  // c-sec 122618 F1 (P0): a rule may call an app as Windows shows it, and its windows are told by the file of their program.
  it('holds a rule that names the app as Windows shows it: "Google Chrome" is chrome.exe', async () => {
    const world = pc({ ...ALL, focusApps: ['chrome'] }, [
      [call('focus_start', {}, 'a'), done],
      [text('On.'), done],
    ]);
    await world.ask('start focus');
    await world.clock.advance(2_000);
    expect(world.placer.placed.map(({ id }) => id)).toEqual(['1']);
    world.block('Google Chrome');
    world.open(listed('4', 'chrome.exe'));
    await world.clock.advance(4_000);
    expect(world.placer.placed.map(({ id }) => id)).toEqual(['1']);
  });

  it('is not held against a focus that the person started: their own command is not a task', async () => {
    const world = pc(ALL, []);
    world.block('slack');
    expect(world.hive.services.focus?.start({})).toMatchObject({ ok: true });
    await world.clock.advance(2_000);
    expect(world.placer.placed.map(({ id }) => id)).toEqual(['2']);
  });
});

describe('a move of windows by a task', () => {
  it('is held, so that read-only mode ends it and a stop finds that something may have moved', async () => {
    const tools = createPcTools({
      focusActive: () => false,
      focusPrograms: () => [],
      mayTouch: () => true,
    });
    const arrange = tools.modules.find((module) => module.id === 'tools-arrange-windows');
    const events: string[] = [];
    const heldSignal = new AbortController().signal;
    let seen: AbortSignal | null = null;
    const ctx = {
      newId: () => 'id',
      now: NOW,
      signal: new AbortController().signal,
      logger: createFakeLogger(),
      holdEffect: () => {
        events.push('held');
        return {
          signal: heldSignal,
          endedByMode: () => false,
          release: () => {
            events.push('released');
          },
        };
      },
      services: {
        tools: {
          windows: {
            arrange: (_request: unknown, signal: AbortSignal) => {
              seen = signal;
              events.push('arranged');
              return Promise.reject(new Error('the PC did not answer'));
            },
          },
        },
      },
    } as unknown as RunContext;
    await expect(
      arrange?.run(
        { request: { operation: { kind: 'state', state: 'minimize' } }, group: Symbol('task') },
        ctx,
      ),
    ).rejects.toThrow('the PC did not answer');
    expect(seen).toBe(heldSignal);
    expect(events).toEqual(['held', 'arranged', 'released']);
  });
});
