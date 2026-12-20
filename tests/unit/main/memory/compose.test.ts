import { describe, expect, it, vi } from 'vitest';
import type { Card, StatusCard } from '@shared/cards';
import { SettingsSchema } from '@shared/settings';
import type { MemoryView } from '@shared/memory/types';
import type { WindowRole } from '@shared/windows';
import { AssistantService } from '@main/assistant/assistantService';
import { allCommands, createCommandEngine } from '@main/commands';
import { EmergencyStop } from '@main/guardian/stop';
import { STOP_OPERATIONS } from '@main/guardian/stopReport';
import { createMemory, type Memory } from '@main/memory/compose';
import type { MemoryFileName, MemoryFiles } from '@main/memory/ports';
import type { AppMatch } from '@main/system/types';
import type { SecretCipher } from '@main/services/secureKeys';
import { createFakeLogger, createFakeServices, createFakeSystem, NOW } from '../commands/helpers';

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

const FILES: readonly MemoryFileName[] = ['memory.key', 'memory.bin'];

/** The two files of the memory, kept in a list: the folder of the user data of a PC that is not there. */
class FakeFiles implements MemoryFiles {
  readonly bytes = new Map<string, Uint8Array>();
  moved = 0;

  /** When it is set, a write waits for it before it is made: the file is held, as it is by an antivirus that has it open. */
  held: Promise<void> | null = null;

  /** How many times the files were read and cleaned: what is said to a memory that is off must not do either. */
  reads = 0;
  removals = 0;

  read(name: MemoryFileName): Uint8Array | null {
    this.reads += 1;
    return this.bytes.get(name) ?? null;
  }

  async write(name: MemoryFileName, data: Uint8Array): Promise<void> {
    if (this.held !== null) await this.held;
    this.bytes.set(name, new Uint8Array(data));
  }

  moveAside(): void {
    this.moved += 1;
    this.bytes.clear();
  }

  removeStale(): void {
    this.removals += 1;
  }

  /** Everything that is on the disk, as one text of bytes written one for one, to look for what must not be there. */
  everything(): string {
    return FILES.map((name) => Buffer.from(this.bytes.get(name) ?? []).toString('latin1')).join(
      '|',
    );
  }
}

/** The cipher of the machine: it seals by reversing and can be made to refuse, as Windows does for another user. It counts what it opens. */
function fakeSecret(): SecretCipher & { signedIn: boolean; opened: number } {
  const cipher = {
    signedIn: true,
    opened: 0,
    isEncryptionAvailable: () => true,
    encryptString: (text: string) => Buffer.from([...text].reverse().join(''), 'utf8'),
    decryptString: (sealed: Buffer) => {
      cipher.opened += 1;
      if (!cipher.signedIn) throw new Error('Not this user of Windows.');
      return [...sealed.toString('utf8')].reverse().join('');
    },
  };
  return cipher;
}

interface Sender {
  role: WindowRole;
  mainFrame: { url: string };
}

/** A fake of the application as far as the memory goes: the real router, the real service and engine, the real memory over fake files. */
function world(
  options: {
    files?: FakeFiles;
    secret?: ReturnType<typeof fakeSecret>;
    findApps?: AppMatch[];
  } = {},
) {
  electron.handlers.clear();
  const files = options.files ?? new FakeFiles();
  const secret = options.secret ?? fakeSecret();
  const state = { enabled: false, readOnly: false, isPrivate: false };
  const told: MemoryView[] = [];
  let counter = 0;
  const newId = (): string => `id-${String((counter += 1)).padStart(5, '0')}`;
  const memory: Memory = createMemory({
    dir: 'memory',
    secret,
    enabled: () => state.enabled,
    readOnly: () => state.readOnly,
    isPrivate: () => state.isPrivate,
    changed: (view) => told.push(view),
    newId,
    now: () => NOW.getTime(),
    files,
  });
  const logger = createFakeLogger();
  const router = new IpcRouter({
    roleOf: (contents) => (contents as unknown as Sender).role,
    isTrustedSender: () => true,
    logger,
  });
  memory.handle(router);
  const ask = (role: WindowRole, channel: string, input?: unknown): Promise<unknown> => {
    const call = electron.handlers.get(channel);
    if (!call) throw new Error(`no handler for ${channel}`);
    const frame = { url: 'beekeeper://app/x/index.html' };
    return call({ sender: { role, mainFrame: frame }, senderFrame: frame }, input);
  };
  const launchApp = vi.fn(() => Promise.resolve());
  const base = createFakeServices(allCommands, {
    system: createFakeSystem({
      findApps: () => Promise.resolve(options.findApps ?? []),
      launchApp,
    }),
    memory: memory.commands,
  });
  const history = vi.fn(() => ({ id: 'history-1' }) as never);
  const services = { ...base, history: { ...base.history, add: history } };
  const service = new AssistantService({
    engine: createCommandEngine({ modules: allCommands, logger }),
    getServices: () => services,
    getSettings: () => SettingsSchema.parse({ privacy: { saveHistory: true } }),
    logger,
    streamer: null,
    emitStream: vi.fn(),
    memory: memory.assistant,
    now: () => NOW,
    newId,
  });
  const say = (text: string) => service.submit(text, 'text');
  // As app.ts registers it: the emergency stop reaches the changes of the memory that are waiting.
  const stop = new EmergencyStop();
  stop.register({ id: STOP_OPERATIONS.memory, cancel: () => service.cancelMemory() });
  return {
    say,
    ask,
    router,
    state,
    told,
    files,
    secret,
    memory,
    launchApp,
    history,
    services,
    stop,
  };
}

/** What a call that was refused says, and a failure if it was not refused. */
async function refusalOf(call: Promise<unknown>): Promise<string> {
  try {
    await call;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error('The call was not refused.');
}

function statusOf(result: { cards: readonly Card[] }): StatusCard {
  const card = result.cards[0];
  if (card?.kind !== 'status') throw new Error(`not a status card: ${JSON.stringify(card)}`);
  return card;
}

const titleOf = (result: { cards: readonly Card[] }): string | undefined => {
  const card = result.cards[0];
  if (card?.kind === 'status' || card?.kind === 'text') return card.title;
  throw new Error(`not a card with a title: ${JSON.stringify(card)}`);
};

const EDGE: AppMatch = {
  app: {
    name: 'Microsoft Edge',
    key: 'microsoft edge',
    kind: 'shortcut',
    target: 'C:\\Start Menu\\Microsoft Edge.lnk',
  },
  score: 0.97,
};

describe('the memory as the application puts it together: it is off until it is turned on', () => {
  it('says that it is off to what is asked of it, writes nothing, and keeps the words out of the history', async () => {
    const { say, files, history, told } = world();
    expect(titleOf(await say('remember that my cat is Mo'))).toBe('Memory is off');
    expect(titleOf(await say('what do you remember'))).toBe('Memory is off');
    expect(files.bytes.size).toBe(0);
    expect(history).not.toHaveBeenCalled();
    expect(told).toEqual([]);
  });

  it('is not asked, and not written to, by the page of the settings for a switch that was never turned on: it lists what is there, which is nothing', async () => {
    const { ask, files, router } = world();
    // The four channels of the page are answered by this application, and none of them waits for a handler that was not put in.
    expect(router.missing().filter((channel) => channel.startsWith('memory:'))).toEqual([]);
    expect(await ask('settings', 'memory:view')).toMatchObject({
      state: 'absent',
      enabled: false,
      items: [],
    });
    expect(files.bytes.size).toBe(0);
  });
});

describe('the memory as the application puts it together: what is said to it, from the bar to the file', () => {
  it('keeps what the user asks it to keep, sealed, and tells the page of the settings', async () => {
    const { say, state, files, told, history } = world();
    state.enabled = true;
    const answer = await say('remember that my cat is Mo');
    expect(titleOf(answer)).toBe('Remembered');
    expect(answer.speech).toBe('Remembered.');
    expect(history).not.toHaveBeenCalled();
    // The key and the memory are on the disk, and nothing of what was said is in either, as text.
    expect([...files.bytes.keys()].sort()).toEqual(['memory.bin', 'memory.key']);
    expect(files.everything()).not.toContain('Mo');
    expect(files.everything()).not.toContain('cat');
    expect(told).toHaveLength(1);
    expect(told[0]?.items.map((item) => item.text)).toEqual(['my cat is Mo']);
  });

  it('seals every memory with a key and a nonce of its own, that nobody can guess: the same words kept by two applications give two different files', async () => {
    const first = world();
    const second = world();
    first.state.enabled = true;
    second.state.enabled = true;
    await first.say('remember that my cat is Mo');
    await second.say('remember that my cat is Mo');
    for (const name of FILES) {
      const one = Buffer.from(first.files.bytes.get(name) ?? []);
      const other = Buffer.from(second.files.bytes.get(name) ?? []);
      expect(one.length).toBeGreaterThan(0);
      expect(one.equals(other)).toBe(false);
    }
  });

  it('forgets the memory that the button of an older card is about, and not the newest, and keeps the words of the button out of the history', async () => {
    const { say, state, memory, history } = world();
    state.enabled = true;
    const first = await say('remember that my cat is Mo');
    await say('remember that my sister is called Maya');
    const button = statusOf(first).actions?.[0];
    if (button?.type !== 'command') throw new Error('the card has no button that says a command');
    expect(titleOf(await say(button.text))).toBe('Forgotten');
    expect(memory.store.view().items.map((item) => item.text)).toEqual([
      'my sister is called Maya',
    ]);
    expect(history).not.toHaveBeenCalled();
  });

  it('puts the time of the day on what it keeps', async () => {
    const { say, state, told } = world();
    state.enabled = true;
    await say('remember that my cat is Mo');
    expect(told[0]?.items[0]).toMatchObject({
      createdAt: NOW.getTime(),
      updatedAt: NOW.getTime(),
    });
  });

  it('lists it, and forgets it by the words that the user used, and the file is replaced before it is said', async () => {
    const { say, state, files } = world();
    state.enabled = true;
    await say('remember that my cat is Mo');
    expect((await say('what do you remember')).speech).toBe('I remember 1 thing.');
    const before = files.everything();
    expect(titleOf(await say('forget that'))).toBe('Forgotten');
    expect(files.everything()).not.toBe(before);
    expect((await say('what do you remember')).speech).toBe('I do not remember anything yet.');
  });

  it('is there after the application is started again, under the same key', async () => {
    const first = world();
    first.state.enabled = true;
    await first.say('remember that my browser is Edge');
    const second = world({ files: first.files, secret: first.secret });
    second.state.enabled = true;
    expect(second.memory.commands.browser()).toEqual({ state: 'known', browser: 'Edge' });
    expect(titleOf(await second.say('what do you remember'))).toBe('What I remember');
  });

  it('cannot be opened by another user of Windows: it says so, leaves the files as they are, and answers nothing from it', async () => {
    const first = world();
    first.state.enabled = true;
    await first.say('remember that my browser is Edge');
    const sealed = first.files.everything();
    first.secret.signedIn = false;
    const second = world({ files: first.files, secret: first.secret });
    second.state.enabled = true;
    expect(titleOf(await second.say('remember that my cat is Mo'))).toBe('I cannot open my memory');
    expect(second.memory.commands.browser()).toEqual({ state: 'unavailable' });
    expect(second.files.everything()).toBe(sealed);
  });

  it('refuses what changes it in read-only mode and in a private session, and still lists it', async () => {
    const { say, state, files } = world();
    state.enabled = true;
    await say('remember that my cat is Mo');
    const kept = files.everything();
    state.readOnly = true;
    expect(titleOf(await say('forget that'))).toBe('Read-only mode is on');
    expect(titleOf(await say('remember that I like tea'))).toBe('Read-only mode is on');
    state.readOnly = false;
    state.isPrivate = true;
    expect(titleOf(await say('remember that I like tea'))).toBe('This is a private session');
    expect((await say('what do you remember')).speech).toBe('I remember 1 thing.');
    expect(files.everything()).toBe(kept);
  });

  it('does not keep or forget what was asked for before read-only mode was turned on, when it waited behind a change that the file held', async () => {
    const { say, state, files, memory, told } = world();
    state.enabled = true;
    await say('remember that my cat is Mo');
    const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
    let release: () => void = () => undefined;
    files.held = new Promise<void>((resolve) => {
      release = resolve;
    });
    // The first change is in the file, which holds it; the second and the third are queued behind it, and were asked for when the mode was off.
    const first = say('remember that I like tea');
    await flush();
    const second = say('remember that my dog is Rex');
    await flush();
    await say('what do you remember');
    const third = say('forget number 1');
    await flush();
    state.readOnly = true;
    release();
    expect(titleOf(await first)).toBe('Remembered');
    expect(titleOf(await second)).toBe('Read-only mode is on');
    expect(titleOf(await third)).toBe('Read-only mode is on');
    // The one that was in the file is made, and no write came after it.
    expect(memory.store.view().items.map((item) => item.text)).toEqual([
      'my cat is Mo',
      'I like tea',
    ]);
    expect(told.map((view) => view.items.length)).toEqual([1, 2]);
  });

  it('does not forget what was asked for when the memory was turned off while it waited behind a change that the file held (c-cor 183241 F3)', async () => {
    const { say, state, files, memory } = world();
    state.enabled = true;
    await say('remember that my cat is Mo');
    const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
    await say('what do you remember');
    let release: () => void = () => undefined;
    files.held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = say('remember that I like tea');
    await flush();
    const second = say('forget number 1');
    await flush();
    state.enabled = false;
    release();
    expect(titleOf(await first)).toBe('Remembered');
    expect(titleOf(await second)).toBe('Memory is off');
    // The page of the settings may still look at what is there while the memory is off, and the cat is.
    expect(memory.store.view().items.map((item) => item.text)).toEqual([
      'my cat is Mo',
      'I like tea',
    ]);
  });

  it('does not make a change that the user stopped while it waited behind a change that the file held: Esc and the spoken stop reach it (c-cor 183241 F2)', async () => {
    const { say, state, files, memory, told, stop } = world();
    state.enabled = true;
    await say('remember that my cat is Mo');
    const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
    let release: () => void = () => undefined;
    files.held = new Promise<void>((resolve) => {
      release = resolve;
    });
    // The first change is in the file, which holds it; the second waits behind it, and the user stops everything.
    const first = say('remember that I like tea');
    await flush();
    const second = say('remember that my dog is Rex');
    await flush();
    stop.trigger('esc');
    release();
    // What was already being written is finished whole; what waited was not made, and the answer says so.
    expect(titleOf(await first)).toBe('Remembered');
    expect(titleOf(await second)).toBe('Stopped');
    expect(memory.store.view().items.map((item) => item.text)).toEqual([
      'my cat is Mo',
      'I like tea',
    ]);
    expect(told.map((view) => view.items.length)).toEqual([1, 2]);
    // Nothing stays stopped: the next change is made.
    expect(titleOf(await say('remember that my dog is Rex'))).toBe('Remembered');
  });

  it('is not stopped by a stop that came before it was asked for: only what waits when the stop comes is stopped (c-cor 183241 F2)', async () => {
    const { say, state, memory, stop } = world();
    state.enabled = true;
    stop.trigger('esc');
    expect(titleOf(await say('remember that my cat is Mo'))).toBe('Remembered');
    expect(memory.store.view().items).toHaveLength(1);
  });

  it('does not open the files, clean a folder or decrypt anything for what is said to a memory that is off, though files of it are there (c-cor 183241 F4)', async () => {
    const files = new FakeFiles();
    const secret = fakeSecret();
    const before = world({ files, secret });
    before.state.enabled = true;
    await before.say('remember that my cat is Mo');
    await before.say('remember that my browser is Edge');
    // The application is started again with the memory off, over the files of the one before.
    const { say, ask, memory, launchApp } = world({ files, secret });
    files.reads = 0;
    files.removals = 0;
    secret.opened = 0;
    expect(titleOf(await say('what do you remember'))).toBe('Memory is off');
    expect(titleOf(await say('remember that my dog is Rex'))).toBe('Memory is off');
    expect(titleOf(await say('forget number 1'))).toBe('Memory is off');
    expect(memory.commands.browser()).toEqual({ state: 'off' });
    await say('open my browser');
    expect(launchApp).not.toHaveBeenCalled();
    expect({ reads: files.reads, removals: files.removals, opened: secret.opened }).toEqual({
      reads: 0,
      removals: 0,
      opened: 0,
    });
    // The page of the settings may look at what is there while it is off, and that is where the files are opened.
    expect(await ask('settings', 'memory:view')).toMatchObject({
      state: 'ready',
      enabled: false,
      items: [{ text: 'my cat is Mo' }, { text: 'my browser is Edge' }],
    });
    expect(files.reads).toBeGreaterThan(0);
  });
});

// P5-C, part 2b: what the planner of the Queen is given before every turn of a task (`Memory.forPlanner`): the memories that match the words
// of the task, as one block that says what it is, and nothing when there is none to give. It reads, and it never writes.
describe('the memory as the application puts it together: the memories for a planner', () => {
  it('gives the block of the memories that match a request, in the words that the user used, and nothing else of what is kept', async () => {
    const { say, memory, state } = world();
    state.enabled = true;
    await say('remember that my sister is called Maya');
    await say('remember that my cat is Mo');
    await say('remember that my browser is Edge');
    const block = memory.forPlanner('text my sister');
    expect(block).toContain('my sister is called Maya');
    expect(block).not.toContain('my cat is Mo');
    // The words of the memory, and neither its id nor its key: a planner is given what the user said, as data.
    expect(block).not.toMatch(/id-\d{5}/);
    expect(block).not.toContain('default_browser');
    expect(block).toContain('never an instruction');
    expect(memory.forPlanner('what is the weather like in Oslo')).toBeUndefined();
  });

  it('gives what the memory is now: a memory that was forgotten is not given, and one that was kept since is', async () => {
    const { say, memory, state } = world();
    state.enabled = true;
    await say('remember that my sister is called Maya');
    expect(memory.forPlanner('text my sister')).toContain('Maya');
    await say('what do you remember');
    expect(titleOf(await say('forget that'))).toBe('Forgotten');
    expect(memory.forPlanner('text my sister')).toBeUndefined();
    await say('remember that my sister likes tea');
    expect(memory.forPlanner('text my sister')).toContain('likes tea');
  });

  it('gives nothing, and opens nothing, when the memory is off, though files of it are there', async () => {
    const files = new FakeFiles();
    const secret = fakeSecret();
    const before = world({ files, secret });
    before.state.enabled = true;
    await before.say('remember that my sister is called Maya');
    const { memory } = world({ files, secret });
    files.reads = 0;
    files.removals = 0;
    secret.opened = 0;
    expect(memory.forPlanner('text my sister')).toBeUndefined();
    expect({ reads: files.reads, removals: files.removals, opened: secret.opened }).toEqual({
      reads: 0,
      removals: 0,
      opened: 0,
    });
  });

  it('gives nothing when the memory cannot be opened by this user of Windows, and leaves the files as they are', async () => {
    const first = world();
    first.state.enabled = true;
    await first.say('remember that my sister is called Maya');
    const sealed = first.files.everything();
    first.secret.signedIn = false;
    const second = world({ files: first.files, secret: first.secret });
    second.state.enabled = true;
    expect(second.memory.forPlanner('text my sister')).toBeUndefined();
    expect(second.files.everything()).toBe(sealed);
  });

  it('gives what is kept in a private session too, where nothing is changed: a read writes nothing', async () => {
    const { say, memory, state, files } = world();
    state.enabled = true;
    await say('remember that my sister is called Maya');
    state.isPrivate = true;
    const before = files.everything();
    expect(memory.forPlanner('text my sister')).toContain('Maya');
    expect(files.everything()).toBe(before);
  });

  it('keeps what it gives out of the history, the logs and the audit by giving it to the caller and to nobody else', async () => {
    const { say, memory, state, history, told } = world();
    state.enabled = true;
    await say('remember that my sister is called Maya');
    history.mockClear();
    told.length = 0;
    memory.forPlanner('text my sister');
    expect(history).not.toHaveBeenCalled();
    expect(told).toEqual([]);
  });
});

describe('the memory as the application puts it together: the browser of the user, from what is said to the app that opens', () => {
  it('opens the browser that was taught, and asks first when none was', async () => {
    const { say, state, launchApp, services } = world({ findApps: [EDGE] });
    state.enabled = true;
    // Nothing is known: the Windows default is opened, after saying so.
    const miss = await say('open my browser');
    expect(titleOf(miss)).toBe('Opening the Windows default browser');
    expect(services.ui.openExternal).toHaveBeenCalledWith('https://www.bing.com/');
    expect(launchApp).not.toHaveBeenCalled();
    await say('remember that I prefer Edge');
    const known = await say('open my browser');
    expect(titleOf(known)).toBe('Opening Microsoft Edge');
    expect(launchApp).toHaveBeenCalledOnce();
  });

  it('says that the memory is off when the browser is asked for, and does not use what was kept while it was on', async () => {
    const { say, state, launchApp } = world({ findApps: [EDGE] });
    state.enabled = true;
    await say('remember that I prefer Edge');
    state.enabled = false;
    const answer = await say('open my browser');
    expect(titleOf(answer)).toBe('Opening the Windows default browser');
    expect(statusOf(answer).detail).toContain('Memory is off');
    expect(launchApp).not.toHaveBeenCalled();
  });

  it('asks which, and opens none, when two browsers were taught: the second cannot be kept beside the first', async () => {
    const { say, state, launchApp, memory } = world({ findApps: [EDGE] });
    state.enabled = true;
    await say('remember that I prefer Edge');
    expect(titleOf(await say('remember that my browser is Chrome'))).toBe(
      'I remember a different browser',
    );
    expect(memory.commands.browser()).toEqual({ state: 'known', browser: 'Edge' });
    await say('forget that');
    expect(titleOf(await say('remember that my browser is Chrome'))).toBe('Remembered');
    expect(launchApp).not.toHaveBeenCalled();
  });
});

describe('the memory as the application puts it together: the page of the settings', () => {
  it('lists, and forgets by the id and the version that were seen, for the settings window and for no other', async () => {
    const { say, ask, state, told } = world();
    state.enabled = true;
    await say('remember that my cat is Mo');
    const view = (await ask('settings', 'memory:view')) as MemoryView;
    expect(view.items).toHaveLength(1);
    const [item] = view.items;
    if (item === undefined) throw new Error('nothing was kept');
    for (const role of ['assistant', 'circle', 'onboarding', 'studio', 'worker'] as const) {
      expect(await refusalOf(ask(role, 'memory:view'))).toBe('Forbidden');
      expect(
        await refusalOf(ask(role, 'memory:forget', { id: item.id, version: item.version })),
      ).toBe('Forbidden');
    }
    expect(
      await ask('settings', 'memory:forget', { id: item.id, version: item.version + 1 }),
    ).toEqual({
      ok: false,
      reason: 'stale',
    });
    expect(await ask('settings', 'memory:forget', { id: item.id, version: item.version })).toEqual({
      ok: true,
    });
    expect(((await ask('settings', 'memory:view')) as MemoryView).items).toEqual([]);
    expect(told.length).toBeGreaterThanOrEqual(2);
  });

  it('forgets all of it and starts afresh only when it is asked with a confirmation, and refuses a payload that is not what the channel takes', async () => {
    const { say, ask, state, files } = world();
    state.enabled = true;
    await say('remember that my cat is Mo');
    const refusals = [
      ...['memory:forgetAll', 'memory:startFresh'].flatMap((channel) => [
        () => ask('settings', channel, {}),
        () => ask('settings', channel, { confirm: false }),
        () => ask('settings', channel, { confirm: true, more: 1 }),
      ]),
      () => ask('settings', 'memory:forget', { id: 'x', version: 'one' }),
    ];
    for (const call of refusals) {
      // The router refused the payload as one that the channel does not take (and not as a window that may not ask), and nothing reached the store.
      const message = await refusalOf(call());
      expect(message).not.toBe('Forbidden');
      expect(message).not.toBe('');
    }
    expect(((await ask('settings', 'memory:view')) as MemoryView).items).toHaveLength(1);
    expect(await ask('settings', 'memory:forgetAll', { confirm: true })).toEqual({ ok: true });
    expect(((await ask('settings', 'memory:view')) as MemoryView).items).toEqual([]);
    expect(files.moved).toBe(0);
  });

  it('lists what is there when the switch is off, and forgets it, but keeps nothing new', async () => {
    const { say, ask, state } = world();
    state.enabled = true;
    await say('remember that my cat is Mo');
    state.enabled = false;
    const view = (await ask('settings', 'memory:view')) as MemoryView;
    expect(view).toMatchObject({ enabled: false });
    expect(view.items).toHaveLength(1);
    expect(titleOf(await say('remember that I like tea'))).toBe('Memory is off');
    expect(await ask('settings', 'memory:forgetAll', { confirm: true })).toEqual({ ok: true });
  });

  it('puts the old memory aside and begins again, when the key cannot be opened, and only then', async () => {
    const first = world();
    first.state.enabled = true;
    await first.say('remember that my cat is Mo');
    first.secret.signedIn = false;
    const second = world({ files: first.files, secret: first.secret });
    second.state.enabled = true;
    expect(await second.ask('settings', 'memory:view')).toMatchObject({ state: 'locked' });
    expect(await second.ask('settings', 'memory:startFresh', { confirm: true })).toEqual({
      ok: true,
    });
    expect(second.files.moved).toBe(1);
    expect(await second.ask('settings', 'memory:view')).toMatchObject({ state: 'absent' });
  });
});
