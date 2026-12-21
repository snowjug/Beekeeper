/**
 * What Beekeeper learns, put together as the application puts it together: the real Queen with a scripted model runs a task, the real router answers the channels of the page of the
 * settings (by the window that asks), and only what touches the PC is a fake: the folder and the cipher of the machine. It proves that the feature is reachable end to end, that it is off
 * until the switch is turned on, and that what is kept is the record of a task and no word of it.
 */
import { describe, expect, it, vi } from 'vitest';
import type { LearnedView } from '@shared/hive/extras/learned';
import { WINDOW_ROLES, type WindowRole } from '@shared/windows';
import { createLearned, type Learned } from '@main/hive/extras/learned/compose';
import type { SecretCipher } from '@main/services/secureKeys';
import { createFakeLogger } from '../../../commands/helpers';
import { buildQueen, call, done, text } from '../../tools/support/queenHarness';
import { FakeFiles } from '../support/fakes';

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
  over: { files?: FakeFiles; secret?: SecretCipher & { signedIn: boolean } } = {},
) {
  electron.handlers.clear();
  const files = over.files ?? new FakeFiles();
  const secret = over.secret ?? fakeSecret();
  const mode = { enabled: false, isPrivate: false };
  const told: LearnedView[] = [];
  const logger = createFakeLogger();
  const built = buildQueen({ turns });
  const learned: Learned = createLearned({
    dir: 'learned',
    secret,
    enabled: () => mode.enabled,
    isPrivate: () => mode.isPrivate,
    changed: (view) => told.push(view),
    toolNames: () => built.queen.toolbox.names(),
    logger,
    files,
    now: () => 1_800_000_000_000,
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
  return { files, secret, mode, told, learned, ask, view, runTask, built, logger };
}

describe('what Beekeeper learns, put together', () => {
  it('has the three channels of the page and no other', () => {
    world();
    expect([...electron.handlers.keys()].sort()).toEqual([
      'learned:forget',
      'learned:startFresh',
      'learned:view',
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
    expect(told.at(-1)?.outcomes.total).toBe(1);
    // The files hold the document sealed, and none of its words in clear.
    expect([...files.stored.keys()].sort()).toEqual(['memory.bin', 'memory.key']);
    const bin = Buffer.from(files.stored.get('memory.bin') ?? []);
    expect(bin.subarray(0, 6).toString('latin1')).toBe('BKLRN\u0001');
    for (const word of ['get_battery', 'local-info', 'succeeded', 'secret laptop']) {
      expect(bin.includes(Buffer.from(word))).toBe(false);
    }
    expect(JSON.stringify(seen)).not.toContain('secret laptop');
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
