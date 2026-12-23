/**
 * What Beekeeper learns, put together as the application puts it together: the real Queen with a scripted model runs a task, the real router answers the channels of the page of the
 * settings (by the window that asks), and only what touches the PC is a fake: the folder and the cipher of the machine. It proves that the feature is reachable end to end, that it is off
 * until the switch is turned on, and that what is kept is the record of a task and no word of it.
 */
import { describe, expect, it, vi } from 'vitest';
import type { HistoryEntry } from '@shared/cards';
import type { TaskView } from '@shared/hive/task';
import type { LearnedView } from '@shared/hive/extras/learned';
import { WINDOW_ROLES, type WindowRole } from '@shared/windows';
import { AssistantService } from '@main/assistant/assistantService';
import { allCommands, createCommandEngine } from '@main/commands';
import type { TaskViewInfo } from '@main/hive/queen/manager';
import { createLearned, type Learned } from '@main/hive/extras/learned/compose';
import { DAILY } from '@main/hive/extras/learned/daily';
import type { BrowserMemory } from '@main/hive/extras/learned/service';
import { withFolderCounting } from '@main/hive/extras/usage/files';
import type { FileSearchPort } from '@main/hive/tools/ports';
import type { AppMatch } from '@main/system/types';
import type { PageFetcher } from '@main/hive/web/ports';
import { createWebTools } from '@main/hive/web/tools';
import { SettingsSchema } from '@shared/settings';
import type { SecretCipher } from '@main/services/secureKeys';
import {
  createFakeLogger,
  createFakeServices,
  createFakeSystem,
  NOW,
} from '../../../commands/helpers';
import {
  buildQueen,
  call,
  done,
  text,
  type QueenHarnessOptions,
} from '../../tools/support/queenHarness';
import { FakeFiles } from '../support/fakes';
import { FakeTimers } from '../support/timers';

const electron = vi.hoisted(() => {
  type Call = (event: unknown, raw: unknown) => Promise<unknown>;
  const handlers = new Map<string, Call>();
  return {
    handlers,
    module: { ipcMain: { handle: (channel: string, call: Call) => handlers.set(channel, call) } },
  };
});
vi.mock('electron', () => electron.module);

const { IpcRouter } = await import('@main/ipc/router');

interface Sender {
  role: WindowRole;
}

function fakeSecret(): SecretCipher & { signedIn: boolean } {
  const cipher = {
    signedIn: true,
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from([...plain].reverse().join(''), 'utf8'),
    decryptString: (sealed: Buffer) => {
      if (!cipher.signedIn) throw new Error('Not this user of Windows.');
      return [...sealed.toString('utf8')].reverse().join('');
    },
  };
  return cipher;
}

const BATTERY = [
  [call('get_battery', {}, 'a'), done],
  [text('The battery is fine.'), done],
] as const;

function world(
  turns: readonly (typeof BATTERY)[number][] = BATTERY,
  over: {
    files?: FakeFiles;
    secret?: SecretCipher & { signedIn: boolean };
    /** What the user answers to a question of Guardian: none leaves it open, and the task waits. */
    autoAnswer?: 'approved' | 'declined' | null;
    /** The memory's browser, for the preference of a browser. */
    browser?: BrowserMemory;
    /** Parts of the settings, as the harness takes them (the bees help with `ai: { agentTeamEnabled: true }`). */
    settings?: Record<string, unknown>;
    /** The families of tools that the Queen is given besides her own. */
    families?: QueenHarnessOptions['families'];
  } = {},
) {
  electron.handlers.clear();
  const files = over.files ?? new FakeFiles();
  const secret = over.secret ?? fakeSecret();
  const mode = { enabled: false, isPrivate: false };
  const clock = { now: 1_800_000_000_000 };
  const timers = new FakeTimers();
  // What the bar's pointing out needs of the rest of the program: its switch, read-only mode and the page that "Look at it" opens.
  const bars = { switchOn: false, readOnly: false, opened: [] as string[] };
  let offers = 0;
  // What the page is told of: that something changed, and nothing else.
  const told: string[] = [];
  const logger = createFakeLogger();
  const built = buildQueen({
    turns,
    ...(over.autoAnswer === undefined ? {} : { autoAnswer: over.autoAnswer }),
    ...(over.settings === undefined ? {} : { settings: over.settings }),
    ...(over.families === undefined ? {} : { families: over.families }),
  });
  const learned: Learned = createLearned({
    dir: 'learned',
    secret,
    enabled: () => mode.enabled,
    isPrivate: () => mode.isPrivate,
    changed: (...args: unknown[]) => told.push(args.length === 0 ? 'changed' : 'with something'),
    // As app.ts gives it: every tool that the Queen's box has, offered to her or not.
    toolNames: () => built.queen.toolbox.registered(),
    places: () => [{ root: 'documents', path: 'C:\\Users\\Me\\Documents' }],
    ...(over.browser === undefined ? {} : { browser: over.browser }),
    suggestions: {
      enabled: () => bars.switchOn,
      readOnly: () => bars.readOnly,
      isPrivate: () => mode.isPrivate,
      busy: () => built.queen.port.active(),
      openSettings: () => bars.opened.push('memory'),
      newId: () => `offer-${(offers += 1)}`,
    },
    logger,
    files,
    now: () => clock.now,
    timers,
  });
  learned.watch(built.queen.manager);
  const router = new IpcRouter({
    roleOf: (contents) => (contents as unknown as Sender).role,
    isTrustedSender: () => true,
    logger,
  });
  learned.handle(router);
  const ask = (role: WindowRole, channel: string, input?: unknown): Promise<unknown> => {
    const handler = electron.handlers.get(channel);
    if (!handler) throw new Error(`no handler for ${channel}`);
    const frame = { url: 'beekeeper://app/x/index.html' };
    return handler({ sender: { role, mainFrame: frame }, senderFrame: frame }, input);
  };
  const view = (): Promise<LearnedView> => ask('settings', 'learned:view') as Promise<LearnedView>;
  /** Runs one task to its end and waits for what was asked of the sealed document to be over. */
  const runTask = async (request = 'how is the battery'): Promise<void> => {
    built.queen.port.start(request);
    await built.queen.manager.idle();
    await learned.idle();
  };
  return {
    files,
    secret,
    mode,
    clock,
    timers,
    told,
    learned,
    ask,
    view,
    runTask,
    built,
    logger,
    bars,
  };
}

describe('what Beekeeper learns, put together', () => {
  it('has the six channels of the page and the three of the bar, and no other', () => {
    world();
    expect([...electron.handlers.keys()].sort()).toEqual([
      'learned:forget',
      'learned:forgetItem',
      'learned:prefer',
      'learned:startFresh',
      'learned:tidy',
      'learned:view',
      'suggestions:answer',
      'suggestions:next',
      'suggestions:shown',
    ]);
  });

  it('is off until the switch is turned on: a task ends, and nothing is read, written or made', async () => {
    const { files, runTask, view, told, built } = world();
    await runTask();
    expect(built.queen.manager.list()[0]?.state).toBe('succeeded');
    expect(files.log.filter((line) => line.startsWith('write'))).toEqual([]);
    expect(files.stored.size).toBe(0);
    expect(told).toEqual([]);
    expect(await view()).toMatchObject({
      state: 'absent',
      enabled: false,
      private: false,
      outcomes: { total: 0 },
    });
  });

  it('keeps how a task ended once the switch is on, and tells the page, and keeps no word of the task', async () => {
    const { files, mode, runTask, view, told } = world();
    mode.enabled = true;
    await runTask('how is the battery of my secret laptop?');
    const seen = await view();
    expect(seen).toMatchObject({
      state: 'ready',
      enabled: true,
      outcomes: { total: 1, succeeded: 1 },
    });
    expect(seen.outcomes.recent[0]).toMatchObject({
      result: 'succeeded',
      kinds: ['local-info'],
      tools: ['get_battery'],
      steps: 1,
      problems: 0,
      asked: false,
      screen: false,
    });
    expect(told).toContain('changed');
    expect(told).not.toContain('with something');
    // The files hold the document sealed, and none of its words in clear.
    expect([...files.stored.keys()].sort()).toEqual(['memory.bin', 'memory.key']);
    const bin = Buffer.from(files.stored.get('memory.bin') ?? []);
    expect(bin.subarray(0, 6).toString('latin1')).toBe('BKLRN\u0001');
    for (const word of ['get_battery', 'local-info', 'succeeded', 'secret laptop']) {
      expect(bin.includes(Buffer.from(word))).toBe(false);
    }
    expect(JSON.stringify(seen)).not.toContain('secret laptop');
  });

  // c-wire F3: while the bees help, the Queen's box does not offer `fetch_page` (the Scout reads pages), and the recorder found the step of the Scout among what the box offers: it did not find it.
  it('keeps a page that the Scout Bee read, and that it was work on the web, though the Queen is not offered the tool while the bees help', async () => {
    const address = 'https://example.com/guide/bees';
    const fetcher: PageFetcher = {
      fetch: () =>
        Promise.resolve({
          ok: true,
          url: address,
          status: 200,
          contentType: 'text/html',
          body: '<p>Bees make honey.</p>',
          truncated: false,
        }),
    };
    const { mode, runTask, view, built } = world(
      [
        [
          call('delegate', { bee: 'scout', note: 'Read the page and say what it says.' }, 'a'),
          done,
        ],
        [call('fetch_page', { url: address }, 'b'), done],
        [text('Bees make honey.'), done],
        [text('Bees make honey.'), done],
      ],
      {
        settings: { ai: { agentTeamEnabled: true } },
        families: [createWebTools({ fetcher, enabled: () => true })],
      },
    );
    mode.enabled = true;
    // The Queen is not offered it, so no step of hers could be found by what she is offered.
    expect(built.queen.toolbox.names()).not.toContain('fetch_page');
    expect(built.queen.toolbox.registered()).toContain('fetch_page');

    await runTask('read the page about bees');

    expect(built.queen.manager.list()[0]?.state).toBe('succeeded');
    const { outcomes } = await view();
    const [latest] = outcomes.recent;
    expect(latest?.result).toBe('succeeded');
    expect(latest?.kinds).toContain('web');
    expect(latest?.tools).toContain('fetch_page');
    expect(latest?.bees).toBe(1);
    // Nothing of the page, nor of its address, is in what was kept.
    expect(JSON.stringify(await view())).not.toContain('example.com');
  });

  it('counts a step whose arguments were refused as a problem, and not as a tool that was done', async () => {
    const { mode, runTask, view, built } = world([
      [call('get_battery', { nonsense: true }, 'a'), done],
      [text('I could not.'), done],
    ]);
    mode.enabled = true;
    await runTask();
    expect(built.queen.manager.list()[0]?.state).toBe('succeeded');
    const { outcomes } = await view();
    // A step whose arguments were refused was not done: it is counted as a problem, and its tool is not one that was done.
    expect(outcomes.recent[0]).toMatchObject({ problems: 1, tools: [] });
  });

  it('keeps nothing of a task that ends in a private session, and nothing of one that a private session overlapped', async () => {
    const first = world();
    first.mode.enabled = true;
    first.mode.isPrivate = true;
    await first.runTask();
    expect(first.files.stored.size).toBe(0);

    const second = world();
    second.mode.enabled = true;
    // The session began and ended while the task ran: nothing in the mode shows it at the end, and whoever changes the mode says so.
    second.built.queen.port.start('how is the battery');
    second.mode.isPrivate = true;
    second.learned.modeChanged();
    second.mode.isPrivate = false;
    second.learned.modeChanged();
    await second.built.queen.manager.idle();
    await second.learned.idle();
    expect(second.files.stored.size).toBe(0);
    expect(await second.view()).toMatchObject({ outcomes: { total: 0 } });
  });

  it('keeps nothing of a task that was begun before the switch was turned on, and keeps the next', async () => {
    const { mode, learned, built, runTask, view, files } = world([
      [call('get_battery', {}, 'a'), done],
      [text('One.'), done],
      [call('get_battery', {}, 'b'), done],
      [text('Two.'), done],
    ]);
    built.queen.port.start('the first');
    mode.enabled = true;
    learned.modeChanged();
    await built.queen.manager.idle();
    await learned.idle();
    expect(files.stored.size).toBe(0);
    await runTask('the second');
    expect((await view()).outcomes.total).toBe(1);
  });

  it('is asked by no window but the settings window, whichever channel it is', async () => {
    const { ask, learned } = world();
    for (const role of WINDOW_ROLES.filter((one) => one !== 'settings')) {
      for (const [channel, input] of [
        ['learned:view', undefined],
        ['learned:forget', { what: 'all', confirm: true }],
        ['learned:forgetItem', { part: 'app', key: 'notes', kind: 'shortcut' }],
        ['learned:prefer', { op: 'forget', id: 'app:code' }],
        ['learned:prefer', { op: 'rememberBrowser', value: 'Edge' }],
        ['learned:tidy', undefined],
        ['learned:startFresh', { confirm: true }],
      ] as const) {
        await expect(ask(role, channel, input), `${role} ${channel}`).rejects.toThrow('Forbidden');
      }
    }
    expect(learned.busy()).toBe(false);
  });

  it('refuses what is not a request that the channel takes, without a word of what was sent', async () => {
    const { ask, logger } = world();
    await expect(ask('settings', 'learned:forget', { what: 'all' })).rejects.toThrow(
      'What Beekeeper learned could not do that.',
    );
    await expect(
      ask('settings', 'learned:forget', { what: 'everything-else', confirm: true }),
    ).rejects.toThrow('What Beekeeper learned could not do that.');
    await expect(
      ask('settings', 'learned:forget', { what: 'all', confirm: true, extra: 'my password' }),
    ).rejects.toThrow('What Beekeeper learned could not do that.');
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('my password');
    await expect(ask('settings', 'learned:tidy', { confirm: true })).rejects.toThrow(
      'What Beekeeper learned could not do that.',
    );
  });

  it('forgets the outcomes, or all of it, when the page asks, also while the switch is off', async () => {
    const { mode, runTask, ask, view } = world();
    mode.enabled = true;
    await runTask();
    mode.enabled = false;
    expect(await ask('settings', 'learned:forget', { what: 'outcomes', confirm: true })).toEqual({
      ok: true,
    });
    expect((await view()).outcomes.total).toBe(0);
    mode.enabled = true;
    await runTask('again');
    expect((await view()).outcomes.total).toBe(1);
    expect(await ask('settings', 'learned:forget', { what: 'all', confirm: true })).toEqual({
      ok: true,
    });
    expect((await view()).outcomes.total).toBe(0);
  });

  it('does not forget in a private session, and says so', async () => {
    const { mode, runTask, ask, view } = world();
    mode.enabled = true;
    await runTask();
    mode.isPrivate = true;
    expect(await ask('settings', 'learned:forget', { what: 'all', confirm: true })).toEqual({
      ok: false,
      reason: 'private',
    });
    mode.isPrivate = false;
    expect((await view()).outcomes.total).toBe(1);
  });

  it('says that a document made for another user of Windows is locked, leaves it as it is, and puts it aside only on the word of the page', async () => {
    const first = world();
    first.mode.enabled = true;
    await first.runTask();
    const before = Buffer.from(first.files.stored.get('memory.bin') ?? []);
    const secret = fakeSecret();
    secret.signedIn = false;
    const other = world(BATTERY, { files: first.files, secret });
    other.mode.enabled = true;
    expect(await other.view()).toMatchObject({ state: 'locked', outcomes: { total: 0 } });
    await other.runTask();
    expect(Buffer.from(first.files.stored.get('memory.bin') ?? []).equals(before)).toBe(true);
    expect(await other.ask('settings', 'learned:startFresh', { confirm: true })).toEqual({
      ok: true,
    });
    expect(first.files.aside).toHaveLength(1);
    expect(await other.view()).toMatchObject({ state: 'absent' });
  });

  it('does not put aside a document that can be opened', async () => {
    const { mode, runTask, ask } = world();
    mode.enabled = true;
    await runTask();
    expect(await ask('settings', 'learned:startFresh', { confirm: true })).toEqual({
      ok: false,
      reason: 'invalid',
    });
  });
});

function hit(name: string, score: number): AppMatch {
  return {
    app: { name, key: name.toLowerCase(), kind: 'shortcut', target: `C:\\Start\\${name}.lnk` },
    score,
  };
}

/** Three apps that come close to each other: the bar asks which one is meant. */
const CLOSE: AppMatch[] = [
  hit('Code Blocks', 0.8),
  hit('Visual Studio', 0.79),
  hit('Visual Studio Code', 0.78),
];

/** The bar as the application puts it together: the real engine and commands over a fake system, and the counters of what was learned. */
function bar(learned: Learned) {
  const launchApp = vi.fn(() => Promise.resolve());
  // What the history is given, by a spy of its own: what the bar keeps of each answer.
  const history = vi.fn((entry: Omit<HistoryEntry, 'id'>) => ({ id: 'history-1', ...entry }));
  const services = createFakeServices(allCommands, {
    system: createFakeSystem({
      findApps: (query) =>
        Promise.resolve(
          query === 'code'
            ? CLOSE
            : query === 'visual studio code'
              ? [hit('Visual Studio Code', 1)]
              : [],
        ),
      launchApp,
    }),
    usage: learned.usage,
    history: {
      add: history,
      noteTask: vi.fn(() => true),
      list: vi.fn(() => []),
      clear: vi.fn(() => 0),
    },
  });
  const logger = createFakeLogger();
  let counter = 0;
  const service = new AssistantService({
    engine: createCommandEngine({ modules: allCommands, logger }),
    getServices: () => services,
    getSettings: () => SettingsSchema.parse({}),
    logger,
    streamer: null,
    emitStream: vi.fn(),
    now: () => NOW,
    newId: () => `card-${(counter += 1)}`,
  });
  const say = (words: string) => service.submit(words, 'text');
  const buttons = (
    result: Awaited<ReturnType<typeof say>>,
  ): Array<{ label: string; text: string }> => {
    const card = result.cards[0];
    if (card?.kind !== 'status') return [];
    return (card.actions ?? []).flatMap((action) =>
      action.type === 'command' ? [{ label: action.label, text: action.text }] : [],
    );
  };
  return { say, buttons, launchApp, history };
}

describe('what Beekeeper learns of the apps and the folders, put together', () => {
  it('counts what the user asks the bar to open, and what they choose when it asks which one, and nothing while learning is off', async () => {
    const off = world();
    const offBar = bar(off.learned);
    await offBar.say('open visual studio code');
    await off.learned.idle();
    expect(off.files.stored.size).toBe(0);
    expect(await off.view()).toMatchObject({ usage: { appTotal: 0, folderTotal: 0 } });

    const { mode, learned, view } = world();
    mode.enabled = true;
    const { say, buttons, launchApp } = bar(learned);
    const asked = await say('open code');
    expect(asked.cards[0]).toMatchObject({ title: 'Which one did you mean?' });
    expect(launchApp).not.toHaveBeenCalled();
    const choice = buttons(asked).find((one) => one.label === 'Open Visual Studio Code');
    expect(choice?.text).toBe('open visual studio code');
    // The user presses the button three times (the question is asked again each time, as the user asked "open code" again).
    for (let n = 0; n < 3; n += 1) {
      await say('open code');
      await say(choice?.text ?? '');
    }
    await learned.idle();
    const { usage } = await view();
    expect(launchApp).toHaveBeenCalledTimes(3);
    expect(usage.apps).toMatchObject([
      { key: 'visual studio code', name: 'Visual Studio Code', kind: 'shortcut', count: 3 },
    ]);
    // The words that were said when it was chosen: the answer is counted with them.
    const kept = await view();
    expect(JSON.stringify(kept)).toContain('visual studio code');

    // Now the question has the app that is opened most first, though the system finds it third, and it still asks.
    const again = await say('open code');
    expect(buttons(again).map((one) => one.label)).toEqual([
      'Open Visual Studio Code',
      'Open Code Blocks',
      'Open Visual Studio',
    ]);
    expect(launchApp).toHaveBeenCalledTimes(3);
    // What was learned is not in the card, in what is said or in the history of the answer.
    expect(JSON.stringify([again.cards[0], again.speech])).not.toMatch(
      /times|count|usually|most often/i,
    );
  });

  it('does not count what a task opens, and does not put the choices of a task in another order', async () => {
    const { mode, learned, view, built } = world([
      [call('open_app', { name: 'code' }, 'a'), done],
      [text('Done.'), done],
    ]);
    mode.enabled = true;
    // The same fake system as the bar has, under the Queen: she opens the app that the system finds for the name.
    const launchApp = vi.fn(() => Promise.resolve());
    const queenWorld = buildQueen({
      turns: [
        [call('open_app', { name: 'visual studio code' }, 'a'), done],
        [text('Opened.'), done],
      ],
      services: createFakeServices(allCommands, {
        system: createFakeSystem({
          findApps: () => Promise.resolve([hit('Visual Studio Code', 1)]),
          launchApp,
        }),
        usage: learned.usage,
      }),
    });
    learned.watch(queenWorld.queen.manager);
    queenWorld.queen.port.start('open visual studio code');
    await queenWorld.queen.manager.idle();
    await learned.idle();
    expect(launchApp).toHaveBeenCalledTimes(1);
    expect((await view()).usage.apps).toEqual([]);
    expect(built).toBeDefined();
  });

  it('counts the folder of a file that was opened, below its place and never with the path of the profile, and forgets one or all of them when the page asks', async () => {
    const { mode, learned, ask, view, files } = world();
    mode.enabled = true;
    const port: FileSearchPort = {
      roots: () => ['C:\\Users\\Me\\Documents'],
      find: () => Promise.resolve([]),
      search: () => Promise.resolve({ found: [], truncated: false, searched: [] }),
      open: () => Promise.resolve(true),
      reveal: () => Promise.resolve(true),
    };
    const counting = withFolderCounting(port, learned.usage, () => Promise.resolve('file'));
    const signal = new AbortController().signal;
    await counting.open('C:\\Users\\Me\\Documents\\Clients\\Acme\\plan.docx', signal);
    await counting.open('C:\\Users\\Me\\Documents\\Clients\\Acme\\plan.docx', signal);
    await counting.open('C:\\Users\\Me\\Documents\\Home\\list.txt', signal);
    await counting.open('C:\\Elsewhere\\x.txt', signal);
    await learned.idle();
    const { usage } = await view();
    expect(usage.folders).toMatchObject([
      { root: 'documents', parts: ['Clients', 'Acme'], count: 2 },
      { root: 'documents', parts: ['Home'], count: 1 },
    ]);
    const bin = Buffer.from(files.stored.get('memory.bin') ?? []);
    expect(bin.includes(Buffer.from('Acme'))).toBe(false);
    expect(JSON.stringify(usage)).not.toContain('Users');

    expect(
      await ask('settings', 'learned:forgetItem', {
        part: 'folder',
        root: 'documents',
        parts: ['Home'],
      }),
    ).toEqual({ ok: true });
    expect((await view()).usage.folders).toHaveLength(1);
    expect(
      await ask('settings', 'learned:forgetItem', {
        part: 'folder',
        root: 'documents',
        parts: ['Home'],
      }),
    ).toEqual({ ok: false, reason: 'not-found' });
    expect(await ask('settings', 'learned:forget', { what: 'usage', confirm: true })).toEqual({
      ok: true,
    });
    expect((await view()).usage).toMatchObject({ folderTotal: 0, appTotal: 0 });
  });

  it('counts nothing that a private task does, though the private session is over when it does it, and counts again once the task has ended (c-sec F1)', async () => {
    const { mode, learned, view, files } = world();
    mode.enabled = true;
    const listeners: Array<(view: TaskView, info: TaskViewInfo) => void> = [];
    learned.watch({
      onChange: (listener) => {
        listeners.push(listener);
      },
    });
    const tell = (state: TaskView['state'], isPrivate: boolean): void => {
      for (const listener of listeners) {
        listener(
          { id: 'task-private', instruction: 'x', state, steps: [], startedAt: 1 },
          { isPrivate },
        );
      }
    };
    const port: FileSearchPort = {
      roots: () => ['C:\\Users\\Me\\Documents'],
      find: () => Promise.resolve([]),
      search: () => Promise.resolve({ found: [], truncated: false, searched: [] }),
      open: () => Promise.resolve(true),
      reveal: () => Promise.resolve(true),
    };
    const counting = withFolderCounting(port, learned.usage, () => Promise.resolve('file'));
    const signal = new AbortController().signal;

    // The task begins in a private session, waits for a question, and the session ends: the task is private still.
    mode.isPrivate = true;
    learned.modeChanged();
    tell('running', true);
    mode.isPrivate = false;
    learned.modeChanged();
    await counting.open('C:\\Users\\Me\\Documents\\Clients\\plan.docx', signal);
    learned.usage.appOpened(learned.usage.begin(), {
      key: 'notes',
      name: 'Notes',
      kind: 'shortcut',
    });
    await learned.idle();
    expect((await view()).usage).toMatchObject({ folders: [], apps: [] });
    expect(files.stored.size).toBe(0);

    tell('succeeded', true);
    await counting.open('C:\\Users\\Me\\Documents\\Clients\\plan.docx', signal);
    await learned.idle();
    expect((await view()).usage.folders).toMatchObject([{ root: 'documents', parts: ['Clients'] }]);
  });

  it('forgets one app, and the choices that named it, and refuses a request that is not one that the channel takes', async () => {
    const { mode, learned, ask, view } = world();
    mode.enabled = true;
    learned.usage.appOpened(
      learned.usage.begin(),
      { key: 'notes', name: 'Notes', kind: 'shortcut' },
      'note',
    );
    learned.usage.appOpened(learned.usage.begin(), { key: 'edge', name: 'Edge', kind: 'shortcut' });
    await learned.idle();
    expect((await view()).usage.appTotal).toBe(2);
    expect(
      await ask('settings', 'learned:forgetItem', { part: 'app', key: 'notes', kind: 'shortcut' }),
    ).toEqual({ ok: true });
    const { usage } = await view();
    expect(usage.apps.map((one) => one.key)).toEqual(['edge']);
    for (const bad of [
      { part: 'app', key: 'edge' },
      { part: 'app', key: 'edge', kind: 'exe' },
      { part: 'folder', root: 'c:', parts: ['x'] },
      { part: 'folder', root: 'documents', parts: [] },
      { part: 'folder', root: 'documents', parts: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] },
      { part: 'app', key: 'edge', kind: 'shortcut', extra: 1 },
      { part: 'file', path: 'C:\\x' },
    ]) {
      await expect(ask('settings', 'learned:forgetItem', bad)).rejects.toThrow(
        'What Beekeeper learned could not do that.',
      );
    }
    expect((await view()).usage.appTotal).toBe(1);
  });

  it('keeps no counter in a private session, and says so when the page asks to forget there', async () => {
    const { mode, learned, ask, view } = world();
    mode.enabled = true;
    learned.usage.appOpened(learned.usage.begin(), {
      key: 'notes',
      name: 'Notes',
      kind: 'shortcut',
    });
    await learned.idle();
    mode.isPrivate = true;
    learned.usage.appOpened(learned.usage.begin(), { key: 'edge', name: 'Edge', kind: 'shortcut' });
    await learned.idle();
    expect(
      await ask('settings', 'learned:forgetItem', { part: 'app', key: 'notes', kind: 'shortcut' }),
    ).toEqual({
      ok: false,
      reason: 'private',
    });
    mode.isPrivate = false;
    expect((await view()).usage.apps.map((one) => one.key)).toEqual(['notes']);
  });
});

async function until(condition: () => boolean): Promise<void> {
  for (let at = 0; at < 400; at += 1) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('what the test waited for did not happen');
}

describe('what the disk would not keep is said, and not lost without a word (c-wire F2, c-adv F4)', () => {
  const NOTES = { key: 'notes', name: 'Notes', kind: 'shortcut' };

  it('says to the page and to the log that an outcome could not be saved, with nothing of the task, and says no more when the disk is well again', async () => {
    const { mode, files, learned, runTask, view, told, logger } = world();
    mode.enabled = true;
    await runTask('how is the battery of my secret laptop?');
    expect((await view()).problem).toBeNull();
    told.length = 0;

    files.plan('memory.bin', { fail: new Error('disk full') });
    await runTask('and again');
    const failed = await view();
    expect(failed.problem).toBe('write-failed');
    expect(failed.outcomes.total).toBe(1);
    // The page was told that something changed (the problem is new), and asked again.
    expect(told).toContain('changed');
    expect(logger.warn).toHaveBeenCalledWith('What was learned could not be written to the disk');
    expect(JSON.stringify(logger.warn.mock.calls)).not.toMatch(/secret|laptop|disk full/);

    await runTask('a third time');
    const well = await view();
    expect(well.problem).toBeNull();
    expect(well.outcomes.total).toBe(2);
    expect(learned.busy()).toBe(false);
  });

  it('says it too when a count of an app could not be saved', async () => {
    const { mode, files, learned, view, logger } = world();
    mode.enabled = true;
    learned.usage.appOpened(learned.usage.begin(), NOTES);
    await learned.idle();
    files.plan('memory.bin', { fail: new Error('the file is held by another program') });
    learned.usage.appOpened(learned.usage.begin(), NOTES);
    await learned.idle();
    const seen = await view();
    expect(seen.problem).toBe('write-failed');
    expect(seen.usage.apps).toMatchObject([{ key: 'notes', count: 1 }]);
    expect(logger.warn).toHaveBeenCalledWith('What was learned could not be written to the disk');
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('held by another program');
  });

  it('is no problem when learning is off, a private session is on, or the user forgot: those are not what the disk refused', async () => {
    const { mode, learned, ask, view } = world();
    learned.usage.appOpened(learned.usage.begin(), NOTES);
    await learned.idle();
    mode.enabled = true;
    const ticket = learned.usage.begin();
    expect(await ask('settings', 'learned:forget', { what: 'usage', confirm: true })).toEqual({
      ok: true,
    });
    learned.usage.appOpened(ticket, NOTES);
    mode.isPrivate = true;
    learned.usage.appOpened(learned.usage.begin(), NOTES);
    await learned.idle();
    expect((await view()).problem).toBeNull();
  });
});

describe('every counter can be had and forgotten, whatever its name is', () => {
  it('gives all the apps that are counted to the page, and forgets the least used one of them by itself (c-wire F3)', async () => {
    const { mode, learned, ask, view } = world();
    mode.enabled = true;
    for (let n = 0; n < 35; n += 1) {
      for (let times = 0; times <= 35 - n; times += 1) {
        learned.usage.appOpened(learned.usage.begin(), {
          key: `app ${n}`,
          name: `App ${n}`,
          kind: 'shortcut',
        });
      }
    }
    await learned.idle();
    const { usage } = await view();
    expect(usage.apps).toHaveLength(35);
    expect(usage.apps.at(-1)).toMatchObject({ key: 'app 34', count: 2 });
    expect(
      await ask('settings', 'learned:forgetItem', { part: 'app', key: 'app 34', kind: 'shortcut' }),
    ).toEqual({ ok: true });
    const left = (await view()).usage.apps;
    expect(left).toHaveLength(34);
    expect(left.some((one) => one.key === 'app 34')).toBe(false);
    expect(left.some((one) => one.key === 'app 33')).toBe(true);
  });

  it('counts two folders that differ by their spaces as two, and forgets one of them by its own name through the real router (c-win F2)', async () => {
    const { mode, learned, ask, view } = world();
    mode.enabled = true;
    for (const name of ['Acme  Ltd', 'Acme Ltd']) {
      learned.usage.folderUsed(learned.usage.begin(), `C:\\Users\\Me\\Documents\\${name}`);
    }
    await learned.idle();
    const names = (await view()).usage.folders.map((one) => one.parts.join('/')).sort();
    expect(names).toEqual(['Acme  Ltd', 'Acme Ltd']);
    expect(
      await ask('settings', 'learned:forgetItem', {
        part: 'folder',
        root: 'documents',
        parts: ['Acme  Ltd'],
      }),
    ).toEqual({ ok: true });
    expect((await view()).usage.folders.map((one) => one.parts)).toEqual([['Acme Ltd']]);
  });
});

describe('forgetting a part of what was learned, while something that is counted is under way', () => {
  const MAIL = [
    [call('compose_email', { to: 'mum@example.com', subject: 'Hi', body: 'Hello mum' }, 'a'), done],
    [text('The draft is written.'), done],
    // The task that is asked for after the forget.
    [call('get_battery', {}, 'b'), done],
    [text('The battery is fine.'), done],
  ] as const;
  const NOTES = { key: 'notes', name: 'Notes', kind: 'shortcut' };

  it('does not record a task that began before the user forgot how tasks ended, and records the next one', async () => {
    const { mode, learned, ask, view, built } = world(MAIL, { autoAnswer: null });
    mode.enabled = true;
    built.queen.port.start('write to mum');
    // The task waits for the user to answer Guardian.
    await until(() => built.approvals.asked.length === 1);
    expect(await ask('settings', 'learned:forget', { what: 'outcomes', confirm: true })).toEqual({
      ok: true,
    });
    built.approvals.asked[0]?.answer('approved');
    await built.queen.manager.idle();
    await learned.idle();
    expect((await view()).outcomes.total).toBe(0);

    // A task that begins after the forget is recorded as it always was.
    built.queen.port.start('how is the battery');
    await built.queen.manager.idle();
    await learned.idle();
    expect((await view()).outcomes.total).toBe(1);
  });

  it('does not bring back an app that was being started when the user forgot it, nor a folder that was being opened when the user forgot what was counted', async () => {
    const { mode, learned, ask, view } = world();
    mode.enabled = true;
    learned.usage.appOpened(learned.usage.begin(), NOTES);
    learned.usage.folderUsed(learned.usage.begin(), 'C:\\Users\\Me\\Documents\\Home');
    await learned.idle();
    expect(await view()).toMatchObject({ usage: { appTotal: 1, folderTotal: 1 } });

    const starting = learned.usage.begin();
    expect(
      await ask('settings', 'learned:forgetItem', { part: 'app', key: 'notes', kind: 'shortcut' }),
    ).toEqual({ ok: true });
    // The app was started before the forget, and its start is over after it.
    learned.usage.appOpened(starting, NOTES);
    await learned.idle();
    expect((await view()).usage.appTotal).toBe(0);

    const opening = learned.usage.begin();
    expect(await ask('settings', 'learned:forget', { what: 'usage', confirm: true })).toEqual({
      ok: true,
    });
    learned.usage.folderUsed(opening, 'C:\\Users\\Me\\Documents\\Home');
    await learned.idle();
    expect((await view()).usage).toMatchObject({ appTotal: 0, folderTotal: 0 });

    // What begins after the forget is counted as it always was.
    learned.usage.appOpened(learned.usage.begin(), NOTES);
    await learned.idle();
    expect((await view()).usage.appTotal).toBe(1);
  });
});

describe('the app that the user kept for some words, put together', () => {
  const EDGE = hit('Microsoft Edge', 1);

  /** The bar, with the apps of this PC that "open code" comes close to, and the answer that the user gives to the question each time. */
  async function asked(world: ReturnType<typeof world_>, times: number): Promise<void> {
    for (let n = 0; n < times; n += 1) {
      const question = await world.bar.say('open code');
      const choice = world.bar
        .buttons(question)
        .find((one) => one.label === 'Open Visual Studio Code');
      await world.bar.say(choice?.text ?? '');
    }
    await world.learned.idle();
  }
  const world_ = () => {
    const w = world();
    w.mode.enabled = true;
    return { ...w, bar: bar(w.learned) };
  };
  const use = { op: 'use', subject: 'code', key: 'visual studio code', kind: 'shortcut' } as const;

  it('notices what the user picks for the words, and opens it without asking once they said so, and says why on the card', async () => {
    const w = world_();
    await asked(w, 3);
    expect((await w.view()).prefs).toMatchObject([
      {
        id: 'app:code',
        state: 'suggested',
        app: { key: 'visual studio code' },
        evidence: { picked: 3, of: 3 },
      },
    ]);
    // Nothing is decided by noticing: the question is still asked.
    expect((await w.bar.say('open code')).cards[0]).toMatchObject({
      title: 'Which one did you mean?',
    });

    expect(await w.ask('settings', 'learned:prefer', use)).toEqual({ ok: true });
    const launched = w.bar.launchApp.mock.calls.length;
    const result = await w.bar.say('open code');
    expect(result.cards[0]).toMatchObject({
      title: 'Opening Visual Studio Code',
      detail: expect.stringContaining('You chose it for \u201Ccode\u201D') as unknown,
    });
    expect(w.bar.launchApp).toHaveBeenCalledTimes(launched + 1);
    // What is spoken is what is spoken for any app that is opened: the words that were learned are on the card, which is for the user.
    expect(result.speech).toBe('Opening Visual Studio Code.');
    // The history list says what any opening says: the why is on the card for the user, and in no other place that is kept.
    const summaries = w.bar.history.mock.calls.map(([entry]) => entry.summary);
    expect(summaries.at(-1)).toBe('Opening Visual Studio Code');
    expect(summaries.join('\n')).not.toContain('You chose it');
    await w.learned.idle();
    // The app is counted, and the choice is not: the user did not make it.
    const { usage } = await w.view();
    expect(usage.apps[0]).toMatchObject({ key: 'visual studio code', count: 4 });
    expect(usage.choices[0]).toMatchObject({ query: 'code', count: 3 });
  });

  it('asks again when the user says no, when what was kept is forgotten, and while learning is off', async () => {
    const w = world_();
    await asked(w, 3);
    await w.ask('settings', 'learned:prefer', use);
    expect((await w.bar.say('open code')).cards[0]).toMatchObject({
      title: 'Opening Visual Studio Code',
    });

    w.mode.enabled = false;
    expect((await w.bar.say('open code')).cards[0]).toMatchObject({
      title: 'Which one did you mean?',
    });
    w.mode.enabled = true;
    expect((await w.bar.say('open code')).cards[0]).toMatchObject({
      title: 'Opening Visual Studio Code',
    });

    expect(await w.ask('settings', 'learned:prefer', { ...use, op: 'decline' })).toEqual({
      ok: true,
    });
    expect((await w.bar.say('open code')).cards[0]).toMatchObject({
      title: 'Which one did you mean?',
    });

    await w.ask('settings', 'learned:prefer', use);
    expect(await w.ask('settings', 'learned:prefer', { op: 'forget', id: 'app:code' })).toEqual({
      ok: true,
    });
    expect((await w.bar.say('open code')).cards[0]).toMatchObject({
      title: 'Which one did you mean?',
    });
  });

  it('is not given to a step of a task: the task is asked the question, and nothing is opened for it', async () => {
    const w = world_();
    await asked(w, 3);
    await w.ask('settings', 'learned:prefer', use);

    const launchApp = vi.fn(() => Promise.resolve());
    const queenWorld = buildQueen({
      turns: [
        [call('open_app', { name: 'code' }, 'a'), done],
        [text('It asked which one.'), done],
      ],
      services: createFakeServices(allCommands, {
        system: createFakeSystem({ findApps: () => Promise.resolve(CLOSE), launchApp }),
        usage: w.learned.usage,
      }),
    });
    queenWorld.queen.port.start('open code');
    await queenWorld.queen.manager.idle();
    expect(launchApp).not.toHaveBeenCalled();
  });

  it('refuses, as it is told, an app that the words were not picked for, and words that may not be kept, and takes nothing else', async () => {
    const w = world_();
    await asked(w, 3);
    expect(await w.ask('settings', 'learned:prefer', { ...use, key: 'code blocks' })).toEqual({
      ok: false,
      reason: 'not-found',
    });
    for (const bad of [
      { op: 'use', subject: 'code', key: 'visual studio code' },
      { op: 'use', subject: 'code', key: 'visual studio code', kind: 'exe' },
      { op: 'use', subject: '', key: 'visual studio code', kind: 'shortcut' },
      { op: 'forget', id: 'constructor' },
      { op: 'forget', id: 'app:' },
      { op: 'rememberBrowser', value: 'x'.repeat(31) },
      { op: 'rememberBrowser', value: 'Edge', extra: 'my password' },
      { op: 'open-everything' },
    ]) {
      await expect(ask_(w, bad), JSON.stringify(bad)).rejects.toThrow(
        'What Beekeeper learned could not do that.',
      );
    }
    expect((await w.view()).prefs.every((one) => one.state === 'suggested')).toBe(true);
  });

  it('suggests the browser that is opened most, and keeps it in the memory only when the user presses the button, and then suggests it no more', async () => {
    const remembered: string[] = [];
    const state = { value: 'unknown' as ReturnType<BrowserMemory['state']> };
    const browser: BrowserMemory = {
      browserOf: (name) => (name === 'Microsoft Edge' ? 'Edge' : null),
      state: () => state.value,
      remember: (value) => {
        remembered.push(value);
        state.value = 'known';
        return Promise.resolve({ ok: true });
      },
    };
    const w = { ...world(undefined, { browser }), bar: null };
    w.mode.enabled = true;
    for (let n = 0; n < 5; n += 1) w.learned.usage.appOpened(w.learned.usage.begin(), EDGE.app);
    await w.learned.idle();
    expect((await w.view()).prefs).toMatchObject([
      { id: 'browser', state: 'suggested', browser: 'Edge', evidence: { opened: 5, of: 5 } },
    ]);
    expect(remembered).toEqual([]);

    expect(
      await w.ask('settings', 'learned:prefer', { op: 'rememberBrowser', value: 'Edge' }),
    ).toEqual({ ok: true });
    expect(remembered).toEqual(['Edge']);
    expect((await w.view()).prefs).toEqual([]);
  });
});

/** What the page may send, as it is sent: through the real router of the world, for a payload that is not the one of a type. */
function ask_(
  w: { ask: (role: WindowRole, channel: string, input?: unknown) => Promise<unknown> },
  input: unknown,
) {
  return w.ask('settings', 'learned:prefer', input);
}

describe('the pointing out in the bar that something was noticed about apps, put together', () => {
  /** The bar, the page and the real router over what was learned, and the user's three answers to "Which one?" that make Beekeeper notice. */
  async function noticing(times = 3) {
    const w = world();
    w.mode.enabled = true;
    w.bars.switchOn = true;
    const b = bar(w.learned);
    for (let n = 0; n < times; n += 1) {
      const question = await b.say('open code');
      const choice = b.buttons(question).find((one) => one.label === 'Open Visual Studio Code');
      await b.say(choice?.text ?? '');
    }
    await w.learned.idle();
    return { ...w, bar: b };
  }

  it('is asked by the bar and by no other window, whichever channel it is', async () => {
    const { ask } = await noticing();
    const others = WINDOW_ROLES.filter((role) => role !== 'assistant');
    for (const role of others) {
      for (const [channel, input] of [
        ['suggestions:next', undefined],
        ['suggestions:shown', { id: 'offer-1' }],
        ['suggestions:answer', { id: 'offer-1', answer: 'never' }],
      ] as const) {
        await expect(ask(role, channel, input)).rejects.toBeDefined();
      }
    }
    expect(await ask('assistant', 'suggestions:next')).toEqual({
      id: 'offer-1',
      kind: 'preferences',
    });
  });

  it('refuses what is not a request that a channel takes', async () => {
    const { ask } = await noticing();
    for (const [channel, input] of [
      ['suggestions:next', { more: 1 }],
      ['suggestions:shown', { id: 'offer-1', extra: true }],
      ['suggestions:shown', { id: '' }],
      ['suggestions:shown', { id: 'x'.repeat(81) }],
      ['suggestions:shown', { id: 'a b' }],
      ['suggestions:answer', { id: 'offer-1', answer: 'yes' }],
      ['suggestions:answer', { id: 'offer-1' }],
      ['suggestions:answer', { answer: 'later' }],
    ] as const) {
      await expect(ask('assistant', channel, input)).rejects.toBeDefined();
    }
  });

  it('offers nothing until the user turned suggestions on, and nothing is read or kept for it', async () => {
    const w = await noticing();
    w.bars.switchOn = false;
    const before = w.files.log.length;
    expect(await w.ask('assistant', 'suggestions:next')).toBeNull();
    expect(w.files.log.length).toBe(before);
  });

  it('offers, once the user has answered the question for the same words three times, a card that says nothing of what was noticed, and Look at it opens Settings > Memory and decides nothing', async () => {
    const w = await noticing();
    const offer = await w.ask('assistant', 'suggestions:next');
    expect(offer).toEqual({ id: 'offer-1', kind: 'preferences' });
    expect(JSON.stringify(offer)).not.toMatch(/visual|studio|code/i);
    expect(await w.ask('assistant', 'suggestions:shown', { id: 'offer-1' })).toEqual({ ok: true });
    expect(
      await w.ask('assistant', 'suggestions:answer', { id: 'offer-1', answer: 'accept' }),
    ).toEqual({
      ok: true,
    });
    expect(w.bars.opened).toEqual(['memory']);
    const seen = await w.view();
    // What was noticed is still only suggested: the page is where the user decides.
    expect(seen.prefs).toMatchObject([{ id: 'app:code', state: 'suggested' }]);
    expect(seen.suggestions).toMatchObject({ kept: true, never: false });
    expect(seen.suggestions.until).toBe(w.clock.now + 7 * 24 * 3_600_000);
    expect(await w.ask('assistant', 'suggestions:next')).toBeNull();
  });

  it('is not offered while the user decides it in Settings, in a private session, in read-only mode, or while a task runs', async () => {
    const decided = await noticing();
    await decided.ask('settings', 'learned:prefer', {
      op: 'use',
      subject: 'code',
      key: 'visual studio code',
      kind: 'shortcut',
    });
    expect(await decided.ask('assistant', 'suggestions:next')).toBeNull();

    const privateOne = await noticing();
    privateOne.mode.isPrivate = true;
    expect(await privateOne.ask('assistant', 'suggestions:next')).toBeNull();

    const readOnly = await noticing();
    readOnly.bars.readOnly = true;
    expect(await readOnly.ask('assistant', 'suggestions:next')).toBeNull();

    const running = await noticing();
    running.built.queen.port.start('how is the battery');
    expect(await running.ask('assistant', 'suggestions:next')).toBeNull();
    await running.built.queen.manager.idle();
    await running.learned.idle();
  });

  it('is shown no more than once a day, and Show suggestions again (forgetting what is kept of it) lets it come at once', async () => {
    const w = await noticing();
    await w.ask('assistant', 'suggestions:next');
    await w.ask('assistant', 'suggestions:shown', { id: 'offer-1' });
    await w.ask('assistant', 'suggestions:answer', { id: 'offer-1', answer: 'later' });
    expect(await w.ask('assistant', 'suggestions:next')).toBeNull();
    expect(
      await w.ask('settings', 'learned:forget', { what: 'suggestions', confirm: true }),
    ).toEqual({ ok: true });
    expect(await w.ask('assistant', 'suggestions:next')).toMatchObject({ kind: 'preferences' });
  });

  it('keeps no word of anything in the file for it: the document holds times, a count and a flag', async () => {
    const w = await noticing();
    await w.ask('assistant', 'suggestions:next');
    await w.ask('assistant', 'suggestions:shown', { id: 'offer-1' });
    await w.ask('assistant', 'suggestions:answer', { id: 'offer-1', answer: 'never' });
    await w.learned.idle();
    const seen = await w.view();
    expect(seen.suggestions).toEqual({ kept: true, never: true, until: null });
    const bin = Buffer.from(w.files.stored.get('memory.bin') ?? []);
    expect(bin.includes(Buffer.from('suggestions'))).toBe(false);
  });
});

describe('the tidying of what was learned, put together (ME-13)', () => {
  const HOUR = 3_600_000;
  const DAY = 86_400_000;
  const TASK_TIME = NOW.getTime();
  const EARLY = {
    id: 'task-from-long-ago',
    at: TASK_TIME - 40 * DAY,
    result: 'failed' as const,
    kinds: ['launch'],
    tools: [],
    steps: 1,
    problems: 1,
    asked: false,
    screen: false,
    bees: 0,
    seconds: 3,
  };

  /** A world where learning is on, with an old task and an app that nobody opened for a hundred days kept, and a task that has just ended. */
  async function aged(over: Parameters<typeof world>[1] = {}) {
    const w = world(BATTERY, over);
    w.mode.enabled = true;
    w.clock.now = TASK_TIME - 100 * DAY;
    w.learned.usage.appOpened(w.learned.usage.begin(), {
      key: 'old editor',
      name: 'Old Editor',
      kind: 'shortcut',
    });
    await w.learned.service.recordOutcome(EARLY, w.learned.service.ticket());
    await w.learned.idle();
    w.clock.now = TASK_TIME + 1_000;
    await w.runTask();
    return w;
  }

  it('tidies when the page asks, tells the page that something changed and nothing else, and the page then sees the tidied document', async () => {
    const w = await aged();
    const before = w.told.length;
    expect(await w.ask('settings', 'learned:tidy')).toEqual({
      ok: true,
      did: { folded: 1, apps: 1, picks: 0, folders: 0, months: 0 },
    });
    expect(w.told.length).toBeGreaterThan(before);
    expect(w.told).not.toContain('with something');
    const seen = await w.view();
    // The task that was folded is still counted, in the totals of its month, and the app is gone.
    expect(seen.outcomes).toMatchObject({ total: 2, succeeded: 1, failed: 1 });
    expect(seen.outcomes.recent).toHaveLength(1);
    expect(seen.outcomes.earlier).toHaveLength(1);
    expect(seen.usage.appTotal).toBe(0);
    expect(seen.tidy.at).toBe(TASK_TIME + 1_000);
    expect(seen.tidy.log.map((line) => [line.action, line.count])).toEqual([
      ['folded', 1],
      ['expired-apps', 1],
    ]);
    // The file holds no word of it in clear.
    const bin = Buffer.from(w.files.stored.get('memory.bin') ?? []);
    for (const word of ['old editor', 'Old Editor', 'folded', 'expired-apps']) {
      expect(bin.includes(Buffer.from(word))).toBe(false);
    }
  });

  it('forgets the log of the tidying when the page asks, and says nothing of what was tidied once it is gone', async () => {
    const w = await aged();
    await w.ask('settings', 'learned:tidy');
    expect((await w.view()).tidy.log).toHaveLength(2);
    expect(await w.ask('settings', 'learned:forget', { what: 'log', confirm: true })).toEqual({
      ok: true,
    });
    const seen = await w.view();
    expect(seen.tidy.log).toEqual([]);
    expect(seen.tidy.at).toBe(TASK_TIME + 1_000);
    expect(seen.outcomes.earlier).toHaveLength(1);
  });

  it('is refused while learning is off and in a private session, and the page is told which', async () => {
    const w = await aged();
    w.mode.enabled = false;
    expect(await w.ask('settings', 'learned:tidy')).toEqual({ ok: false, reason: 'off' });
    w.mode.enabled = true;
    w.mode.isPrivate = true;
    expect(await w.ask('settings', 'learned:tidy')).toEqual({ ok: false, reason: 'private' });
  });

  it('tidies by itself, with its timer, only while learning is on, and never reads the memory that the user asked it to keep', async () => {
    const memory = {
      browserOf: vi.fn(() => null),
      state: vi.fn(() => 'unknown' as const),
      remember: vi.fn(() => Promise.resolve({ ok: true as const })),
    };
    const w = world(BATTERY, { browser: memory });
    w.learned.start();
    expect(w.timers.count).toBe(0);
    w.mode.enabled = true;
    w.learned.modeChanged();
    expect(w.timers.waits).toEqual([DAILY.first]);
    w.clock.now = TASK_TIME - 100 * DAY;
    w.learned.usage.appOpened(w.learned.usage.begin(), {
      key: 'old editor',
      name: 'Old Editor',
      kind: 'shortcut',
    });
    await w.learned.service.recordOutcome(EARLY, w.learned.service.ticket());
    await w.learned.idle();
    w.clock.now = TASK_TIME + 1_000;
    await w.runTask();
    await w.timers.fire();
    await w.learned.idle();
    // Nothing of the memory was asked for the task that ended, for the timer or for the tidying, though each told the page that something changed.
    expect(memory.state).not.toHaveBeenCalled();
    expect(memory.browserOf).not.toHaveBeenCalled();
    expect(w.told).toContain('changed');
    const seen = await w.view();
    expect(seen.tidy.log.map((line) => line.action)).toEqual(['folded', 'expired-apps']);
    // The page asked, so the memory was asked for the browser.
    expect(memory.state).toHaveBeenCalled();
    expect(w.timers.waits).toEqual([60 * 60_000]);
    w.mode.enabled = false;
    w.learned.modeChanged();
    expect(w.timers.count).toBe(0);
    // The end of the program takes the timer away, and learning that is turned on afterwards sets none.
    w.mode.enabled = true;
    w.learned.modeChanged();
    expect(w.timers.count).toBe(1);
    w.learned.stop();
    expect(w.timers.count).toBe(0);
    w.learned.modeChanged();
    expect(w.timers.count).toBe(0);
  });

  it('asks again, when the tidying has its turn, whether it is due, and does nothing when it is not (the clock moved back in between)', async () => {
    const w = world();
    w.mode.enabled = true;
    w.learned.start();
    w.clock.now = TASK_TIME;
    await w.learned.service.recordOutcome(EARLY, w.learned.service.ticket());
    await w.learned.idle();
    expect(await w.ask('settings', 'learned:tidy')).toMatchObject({ ok: true });
    // The first reading of the clock after this, which says that a day has passed, is for the look; the next, for the turn of the tidying, says that it has not.
    const reads = [TASK_TIME + 2 * DAY, TASK_TIME + HOUR];
    Object.defineProperty(w.clock, 'now', { get: () => reads.shift() ?? TASK_TIME });
    const written = (): number => w.files.log.filter((line) => line.startsWith('replaced')).length;
    const before = written();
    await w.timers.fire();
    await w.learned.idle();
    expect(reads).toEqual([]);
    expect(written() - before).toBe(0);
    expect((await w.view()).tidy.at).toBe(TASK_TIME);
  });
});
