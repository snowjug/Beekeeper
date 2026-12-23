import { createDecipheriv } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { Card, StatusCard } from '@shared/cards';
import { SettingsSchema } from '@shared/settings';
import type { MemoryItem, MemoryView } from '@shared/memory/types';
import { WINDOW_ROLES, type WindowRole } from '@shared/windows';
import { AssistantService } from '@main/assistant/assistantService';
import { allCommands, createCommandEngine } from '@main/commands';
import { EmergencyStop } from '@main/guardian/stop';
import { STOP_OPERATIONS, describeStop, stopMattered } from '@main/guardian/stopReport';
import { createMemory, type Memory } from '@main/memory/compose';
import { MemoryWriteError, type MemoryFileName, type MemoryFiles } from '@main/memory/ports';
import { rankApps } from '@main/system/appRanking';
import type { AppMatch, InstalledApp } from '@main/system/types';
import type { SecretCipher } from '@main/services/secureKeys';
import {
  createFakeLogger,
  createFakeServices,
  createFakeSystem,
  loggedText,
  NOW,
} from '../commands/helpers';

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
  /** How many writes have begun to wait for `held`. */
  waiting = 0;

  /** How many times the files were read and cleaned: what is said to a memory that is off must not do either. */
  reads = 0;
  removals = 0;
  /** When it is set, removing what a write that was cut off left behind fails, as it does while a program has the temporary file open. */
  staleError: Error | null = null;
  /** Whether a temporary file that a write that was cut off left behind is on the disk: removing it works when the program that had it open let go of it. */
  stale = false;

  /**
   * When it is set, the next write of the memory fails: before the file was put in place (the old one is still there), or after it (the new
   * one is, and the write cannot say so).
   */
  failNext: 'io' | 'unknown-outcome' | null = null;

  read(name: MemoryFileName): Uint8Array | null {
    this.reads += 1;
    return this.bytes.get(name) ?? null;
  }

  async write(name: MemoryFileName, data: Uint8Array, mayReplace?: () => boolean): Promise<void> {
    if (this.held !== null) {
      this.waiting += 1;
      await this.held;
    }
    // As the disk adapter does: right before the file is put in place the one who writes is asked, and a no puts nothing in place.
    if (mayReplace?.() === false) {
      throw new MemoryWriteError('refused', 'The file was not put in place.');
    }
    const failing = name === 'memory.bin' ? this.failNext : null;
    if (failing === 'io') {
      this.failNext = null;
      throw new MemoryWriteError('io', 'The disk is full.');
    }
    this.bytes.set(name, new Uint8Array(data));
    if (failing === 'unknown-outcome') {
      this.failNext = null;
      throw new MemoryWriteError('unknown-outcome', 'The file may have been replaced.');
    }
  }

  moveAside(): void {
    this.moved += 1;
    this.bytes.clear();
  }

  removeStale(): void {
    this.removals += 1;
    if (this.staleError !== null) throw this.staleError;
    this.stale = false;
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

/**
 * What the sealed file holds, read as an oracle of the format would read it: the key is opened with the cipher of the machine, and the memory with
 * the key (AES-256-GCM, the header of six bytes is what is authenticated). Nothing of the code that made them is used.
 */
function sealedContent(
  files: FakeFiles,
  secret: ReturnType<typeof fakeSecret>,
): { version: number; items: Array<{ text: string }> } {
  const sealedKey = Buffer.from(files.bytes.get('memory.key') ?? []).toString('utf8');
  const key = Buffer.from(secret.decryptString(Buffer.from(sealedKey, 'base64')), 'base64');
  const bin = Buffer.from(files.bytes.get('memory.bin') ?? []);
  const decipher = createDecipheriv('aes-256-gcm', key, bin.subarray(6, 18), { authTagLength: 16 });
  decipher.setAAD(bin.subarray(0, 6));
  decipher.setAuthTag(bin.subarray(bin.length - 16));
  const plain = Buffer.concat([
    decipher.update(bin.subarray(18, bin.length - 16)),
    decipher.final(),
  ]);
  return JSON.parse(plain.toString('utf8')) as { version: number; items: Array<{ text: string }> };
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
    /** The apps that are installed, ranked for each name as the application ranks them (instead of the matches that `findApps` fixes). */
    apps?: InstalledApp[];
  } = {},
) {
  electron.handlers.clear();
  const files = options.files ?? new FakeFiles();
  const secret = options.secret ?? fakeSecret();
  const state = { enabled: false, readOnly: false, isPrivate: false, hideSecrets: false };
  const told: MemoryView[] = [];
  let counter = 0;
  const newId = (): string => `id-${String((counter += 1)).padStart(5, '0')}`;
  const memory: Memory = createMemory({
    dir: 'memory',
    secret,
    enabled: () => state.enabled,
    readOnly: () => state.readOnly,
    isPrivate: () => state.isPrivate,
    hideSecrets: () => state.hideSecrets,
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
  // What `launchApp` does: it starts the app, and fails with this error when a test sets one.
  const launch: { error: Error | null } = { error: null };
  const launchApp = vi.fn(() =>
    launch.error === null ? Promise.resolve() : Promise.reject(launch.error),
  );
  const base = createFakeServices(allCommands, {
    system: createFakeSystem({
      findApps: (query, limit) =>
        Promise.resolve(
          options.apps === undefined
            ? (options.findApps ?? [])
            : rankApps(query, options.apps, limit),
        ),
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
    launch,
    history,
    services,
    stop,
    logger,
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
    const answer = await say('remember that my cat is Mopsiface');
    expect(titleOf(answer)).toBe('Remembered');
    expect(answer.speech).toBe('Remembered.');
    expect(history).not.toHaveBeenCalled();
    // The key and the memory are on the disk, and nothing of what was said is in either, as text. The words looked for are long, for two letters come up in sealed bytes by chance.
    expect([...files.bytes.keys()].sort()).toEqual(['memory.bin', 'memory.key']);
    expect(files.everything()).not.toContain('Mopsiface');
    expect(files.everything()).not.toContain('my cat');
    expect(told).toHaveLength(1);
    expect(told[0]?.items.map((item) => item.text)).toEqual(['my cat is Mopsiface']);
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
    const stopped = stop.trigger('esc');
    // c-wire 222913 F3: the stop says that it reached the requests that waited, so that it is not "Nothing was running" and the audit log has a line for it. The one that was
    // already in the file could not be stopped (p5 delta code review, P1): it is not counted as cancelled, and the stop says that something that it reached could not be wound down.
    expect(stopped.cancelled[STOP_OPERATIONS.memory]).toBe(1);
    expect(stopped.failed).toContain(STOP_OPERATIONS.memory);
    expect(stopMattered(stopped)).toBe(true);
    expect(stop.trigger('esc').cancelled[STOP_OPERATIONS.memory]).toBe(0);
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

  // p5 delta code review (P1): a change that is being written cannot be stopped (a file is never left half written): Stop now did not say so, and told the user that one thing was
  // cancelled while the memory was kept all the same.
  it('does not count as stopped a change that is already being written, says that it could not be stopped, and finishes it whole', async () => {
    const { say, state, files, memory, stop } = world();
    state.enabled = true;
    const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
    let release: () => void = () => undefined;
    files.held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const writing = say('remember that I like tea');
    await flush();
    const stopped = stop.trigger('esc');
    expect(stopped.cancelled[STOP_OPERATIONS.memory]).toBe(0);
    expect(stopped.failed).toEqual([STOP_OPERATIONS.memory]);
    expect(describeStop(stopped)).toBe('could not cancel memory');
    expect(stopMattered(stopped)).toBe(true);
    release();
    expect(titleOf(await writing)).toBe('Remembered');
    expect(memory.store.view().items.map((item) => item.text)).toEqual(['I like tea']);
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

  it('has the values of a card or an account hidden, as what a task reads is, when the user asked for that, and as they were before', async () => {
    const { say, memory, state } = world();
    state.enabled = true;
    await say('remember that my reimbursement IBAN is ES91 2100 0418 4502 0005 1332');
    expect(memory.forPlanner('my reimbursement')).toContain('ES91 2100 0418 4502 0005 1332');

    state.hideSecrets = true;
    const hidden = memory.forPlanner('my reimbursement') ?? '';
    expect(hidden).toContain('my reimbursement IBAN is [account number hidden]');
    expect(hidden).not.toContain('ES91');

    state.hideSecrets = false;
    expect(memory.forPlanner('my reimbursement')).toContain('ES91 2100 0418 4502 0005 1332');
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

// p5-security-review #2 and p5-code-review P0 #2: the block of a request is made once, before the providers are tried, and a provider that
// is tried later (a model in the cloud after a slow one on this PC that failed) must not be given what the user has forgotten or
// switched off meanwhile. `isLive` tells a block that is still what the memory was made from.
describe('the memory as the application puts it together: whether a block that was given is still good', () => {
  async function gave() {
    const made = world();
    made.state.enabled = true;
    await made.say('remember that my sister is called Maya');
    const block = made.memory.forPlanner('text my sister') ?? '';
    expect(block).toContain('Maya');
    return { ...made, block };
  }

  it('says yes to a block that it gave while the memory is as it was, and no to any other text: a part of the block, the words of a memory, nothing', async () => {
    const { memory, block } = await gave();
    expect(memory.isLive(block)).toBe(true);
    expect(memory.isLive(block.slice(0, block.length - 1))).toBe(false);
    expect(memory.isLive('my sister is called Maya')).toBe(false);
    expect(memory.isLive('')).toBe(false);
  });

  it('says yes to a block that it gave when something was kept after it: what a block holds is still what the memory holds', async () => {
    const { memory, block, say } = await gave();
    await say('remember that my cat is Mo');
    expect(memory.isLive(block)).toBe(true);
  });

  it.each([
    [
      'a memory is forgotten',
      async (made: Awaited<ReturnType<typeof gave>>) => {
        await made.say('what do you remember');
        expect(titleOf(await made.say('forget that'))).toBe('Forgotten');
      },
    ],
    [
      'everything is forgotten from the page of the settings',
      async (made: Awaited<ReturnType<typeof gave>>) => {
        const { snapshot } = (await made.ask('settings', 'memory:view')) as MemoryView;
        await made.ask('settings', 'memory:forgetAll', { confirm: true, snapshot });
      },
    ],
    [
      'the switch is turned off',
      (made: Awaited<ReturnType<typeof gave>>) => {
        made.state.enabled = false;
        return Promise.resolve();
      },
    ],
    [
      'a private session begins',
      (made: Awaited<ReturnType<typeof gave>>) => {
        made.state.isPrivate = true;
        return Promise.resolve();
      },
    ],
    // c-adv 021346 F6: the memory is not looked at between the two changes, and the one that undoes the first leaves it as it was seen; what is told of is not missed.
    [
      'a private session began and ended, and the memory was not looked at between the two',
      (made: Awaited<ReturnType<typeof gave>>) => {
        made.state.isPrivate = true;
        made.memory.modeChanged();
        made.state.isPrivate = false;
        made.memory.modeChanged();
        return Promise.resolve();
      },
    ],
    [
      'the switch was turned off and on again, and the memory was not looked at between the two',
      (made: Awaited<ReturnType<typeof gave>>) => {
        made.state.enabled = false;
        made.memory.modeChanged();
        made.state.enabled = true;
        made.memory.modeChanged();
        return Promise.resolve();
      },
    ],
  ])('says no to a block that it gave once %s', async (_what, change) => {
    const made = await gave();
    await change(made);
    expect(made.memory.isLive(made.block)).toBe(false);
  });

  it('does not say yes again to the same words when they are given again after the change: they are another block, as the memory is now, and the one before stays not good', async () => {
    const made = await gave();
    await made.say('remember that my cat is Mo');
    await made.say('forget that');
    expect(made.memory.isLive(made.block)).toBe(false);
    const again = made.memory.forPlanner('text my sister') ?? '';
    expect(again).toContain('Maya');
    expect(again).not.toBe(made.block);
    expect(made.memory.isLive(again)).toBe(true);
    expect(made.memory.isLive(made.block)).toBe(false);
  });

  // c-cor 014445 F2, the code review and the security review of the phase 5 delta: the first block of a conversation (Maya), the one after something was added (Maya and
  // Leo), and the words of the first given again after what was added was forgotten.
  it('keeps saying no to the first block of a conversation, and to the one after it, once what was added was forgotten and the first words are given again', async () => {
    const made = await gave();
    await made.say('remember that my brother is called Leo');
    const both = made.memory.forPlanner('text my sister and my brother') ?? '';
    expect(both).toContain('Leo');
    expect(made.memory.isLive(made.block)).toBe(true);
    expect(made.memory.isLive(both)).toBe(true);
    await made.say('forget that');
    const again = made.memory.forPlanner('text my sister and my brother') ?? '';
    expect(again).toContain('Maya');
    expect(again).not.toContain('Leo');
    expect(made.memory.isLive(made.block)).toBe(false);
    expect(made.memory.isLive(both)).toBe(false);
    expect(made.memory.isLive(again)).toBe(true);
  });

  it('keeps saying no to a block that was given before the change when another is given after it', async () => {
    const made = await gave();
    await made.say('remember that my cat is Mo');
    await made.say('forget that');
    await made.say('remember that my dog is Bo');
    const later = made.memory.forPlanner('text my dog') ?? '';
    expect(later).toContain('my dog is Bo');
    expect(made.memory.isLive(later)).toBe(true);
    expect(made.memory.isLive(made.block)).toBe(false);
  });

  it('does not let the same block, given turn after turn, push the others out of the ones that it knows', async () => {
    const { say, memory, state } = world();
    state.enabled = true;
    await say('remember that my sister is called Maya');
    await say('remember that my cat is Mo');
    const sister = memory.forPlanner('text my sister') ?? '';
    const cat = memory.forPlanner('text my cat') ?? '';
    for (let turn = 0; turn < 12; turn += 1) memory.forPlanner('text my sister');
    expect(memory.isLive(sister)).toBe(true);
    expect(memory.isLive(cat)).toBe(true);
  });

  it('keeps the latest eight blocks in mind and no more: a block that it cannot vouch for any longer is not good', async () => {
    const { say, memory, state } = world();
    state.enabled = true;
    const names = ['zebra', 'yak', 'wolf', 'viper', 'urchin', 'tapir', 'seal', 'raven', 'quokka'];
    for (const name of names) await say(`remember that my ${name} is called Bo`);
    const blocks = names.map((name) => memory.forPlanner(`text ${name}`) ?? '');
    expect(new Set(blocks).size).toBe(9);
    expect(blocks.map((block) => memory.isLive(block))).toEqual([
      false,
      ...names.slice(1).map(() => true),
    ]);
  });

  it('gives no block, and registers none, when the memory is off', () => {
    const { memory, state } = world();
    expect(memory.forPlanner('text my sister')).toBeUndefined();
    state.enabled = true;
    expect(memory.isLive('')).toBe(false);
  });
});

// p5-code-review P0 #2: a forget that waits behind another change (a file that is held, an antivirus that has it open) has not been done, and
// what the user asked to forget is not used meanwhile: not given to a planner, and not the browser that is opened.
describe('the memory as the application puts it together: what is asked to be forgotten is not used while it waits', () => {
  /** A memory with a sister and a browser in it, and a way to hold the file, as an antivirus that has it open does. */
  async function holdable() {
    const made = world();
    made.state.enabled = true;
    await made.say('remember that my sister is called Maya');
    await made.say('remember that my browser is Edge');
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const itemAbout = (word: string): { id: string; version: number } => {
      const found = made.memory.store.view().items.find((item) => item.text.includes(word));
      if (found === undefined) throw new Error(`nothing is kept about ${word}`);
      return { id: found.id, version: found.version };
    };
    return {
      ...made,
      itemAbout,
      hold: () => {
        made.files.held = gate;
      },
      release: () => {
        made.files.held = null;
        open();
      },
    };
  }

  it('does not give a planner the memory that the user asked to forget, from the moment that they asked until the forget is over', async () => {
    const made = await holdable();
    const maya = made.itemAbout('Maya');
    expect(made.memory.forPlanner('text my sister')).toContain('Maya');
    made.hold();
    const forgetting = made.memory.store.forget(maya.id, maya.version);
    // The file has not been written, and the memory still holds it: it is only not used.
    expect(made.memory.store.view().items.map((item) => item.text)).toContain(
      'my sister is called Maya',
    );
    expect(made.memory.forPlanner('text my sister')).toBeUndefined();
    made.release();
    expect(await forgetting).toEqual({ ok: true });
    expect(made.memory.forPlanner('text my sister')).toBeUndefined();
  });

  it('does not vouch for a block that was given before the forget was asked for, from the moment that it was asked for', async () => {
    const made = await holdable();
    const block = made.memory.forPlanner('text my sister') ?? '';
    expect(made.memory.isLive(block)).toBe(true);
    const maya = made.itemAbout('Maya');
    made.hold();
    const forgetting = made.memory.store.forget(maya.id, maya.version);
    expect(made.memory.isLive(block)).toBe(false);
    made.release();
    await forgetting;
    expect(made.memory.isLive(block)).toBe(false);
  });

  it('gives it again when the forget could not be made: the user was told that it was not forgotten', async () => {
    const made = await holdable();
    const maya = made.itemAbout('Maya');
    made.state.isPrivate = true;
    const forgetting = made.memory.store.forget(maya.id, maya.version);
    expect(made.memory.forPlanner('text my sister')).toBeUndefined();
    expect(await forgetting).toEqual({ ok: false, reason: 'private' });
    expect(made.memory.forPlanner('text my sister')).toContain('Maya');
  });

  it('does not give the browser that the user asked to forget, from the moment that they asked', async () => {
    const made = await holdable();
    const edge = made.itemAbout('Edge');
    expect(made.memory.commands.browser()).toEqual({ state: 'known', browser: 'Edge' });
    made.hold();
    const forgetting = made.memory.store.forget(edge.id, edge.version);
    expect(made.memory.commands.browser()).toEqual({ state: 'unknown' });
    made.release();
    await forgetting;
    expect(made.memory.commands.browser()).toEqual({ state: 'unknown' });
  });

  it('gives nothing while the forget of all of it waits', async () => {
    const made = await holdable();
    made.hold();
    const forgetting = made.memory.store.forgetAll();
    expect(made.memory.forPlanner('text my sister')).toBeUndefined();
    expect(made.memory.commands.browser()).toEqual({ state: 'unknown' });
    made.release();
    await forgetting;
    expect(made.memory.forPlanner('text my sister')).toBeUndefined();
  });
});

// The same for an edit that waits: the memory that it is about is not used while it waits, and is used with its new words when it is made.
describe('the memory as the application puts it together: what is being edited is not used while the edit waits', () => {
  /** A memory with a sister and a browser in it, and a way to hold the file, as an antivirus that has it open does. */
  async function holdable() {
    const made = world();
    made.state.enabled = true;
    await made.say('remember that my sister is called Maya');
    await made.say('remember that my browser is Edge');
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const itemAbout = (word: string): { id: string; version: number } => {
      const found = made.memory.store.view().items.find((item) => item.text.includes(word));
      if (found === undefined) throw new Error(`nothing is kept about ${word}`);
      return { id: found.id, version: found.version };
    };
    return {
      ...made,
      itemAbout,
      hold: () => {
        made.files.held = gate;
      },
      release: () => {
        made.files.held = null;
        open();
      },
    };
  }

  it('does not give a planner the memory that is being edited, from the moment that the edit is asked for until it is made, and gives it with its new words after', async () => {
    const made = await holdable();
    const maya = made.itemAbout('Maya');
    expect(made.memory.forPlanner('text my sister')).toContain('Maya');
    made.hold();
    const editing = made.memory.store.edit(maya.id, maya.version, 'my sister is called Mia');
    // The file has not been written, and the memory still holds its old words for the page: they are only not used.
    expect(made.memory.store.view().items.map((item) => item.text)).toContain(
      'my sister is called Maya',
    );
    expect(made.memory.forPlanner('text my sister')).toBeUndefined();
    made.release();
    expect(await editing).toMatchObject({ ok: true, item: { version: 2 } });
    const block = made.memory.forPlanner('text my sister') ?? '';
    expect(block).toContain('Mia');
    expect(block).not.toContain('Maya');
  });

  it('does not vouch for a block that was given before the edit was asked for, from the moment that it was asked for, and does for the one that is given after it', async () => {
    const made = await holdable();
    const block = made.memory.forPlanner('text my sister') ?? '';
    expect(made.memory.isLive(block)).toBe(true);
    const maya = made.itemAbout('Maya');
    made.hold();
    const editing = made.memory.store.edit(maya.id, maya.version, 'my sister is called Mia');
    expect(made.memory.isLive(block)).toBe(false);
    made.release();
    await editing;
    expect(made.memory.isLive(block)).toBe(false);
    const later = made.memory.forPlanner('text my sister') ?? '';
    expect(later).toContain('Mia');
    expect(made.memory.isLive(later)).toBe(true);
  });

  it('gives it again, with its old words, when the edit could not be made', async () => {
    const made = await holdable();
    const maya = made.itemAbout('Maya');
    made.state.isPrivate = true;
    const editing = made.memory.store.edit(maya.id, maya.version, 'my sister is called Mia');
    expect(made.memory.forPlanner('text my sister')).toBeUndefined();
    expect(await editing).toEqual({ ok: false, reason: 'private' });
    expect(made.memory.forPlanner('text my sister')).toContain('Maya');
  });

  it('does not give the browser that is being edited, from the moment that the edit is asked for, and gives the one that the new words say', async () => {
    const made = await holdable();
    const edge = made.itemAbout('Edge');
    expect(made.memory.commands.browser()).toEqual({ state: 'known', browser: 'Edge' });
    made.hold();
    const editing = made.memory.store.edit(edge.id, edge.version, 'my browser is Chrome');
    expect(made.memory.commands.browser()).toEqual({ state: 'unknown' });
    made.release();
    expect(await editing).toMatchObject({ ok: true });
    expect(made.memory.commands.browser()).toEqual({ state: 'known', browser: 'Chrome' });
  });
});

describe('the memory as the application puts it together: the browser of the user, from what is said to the app that opens', () => {
  // p5-code-review P1: two teachings that are made together both look at what is kept before either is kept: the store looks again at the turn of
  // the change, and the one that comes second is told that a different browser is kept.
  it('keeps one browser when two are taught together: the first is remembered, and the second is told that another is kept', async () => {
    const { say, state, memory } = world();
    state.enabled = true;
    const [first, second] = await Promise.all([
      say('remember that my browser is Edge'),
      say('remember that my browser is Chrome'),
    ]);
    expect([titleOf(first), titleOf(second)]).toEqual([
      'Remembered',
      'I remember a different browser',
    ]);
    expect(memory.store.view().items).toHaveLength(1);
    expect(memory.commands.browser()).toEqual({ state: 'known', browser: 'Edge' });
  });

  it('opens the browser that was taught, and asks first when none was', async () => {
    const { say, state, launchApp, services } = world({ findApps: [EDGE] });
    state.enabled = true;
    // Nothing is known: nothing is opened, and the Windows default is offered as a button (c-docs 112251 F1).
    const miss = await say('open my browser');
    expect(titleOf(miss)).toBe('I do not know your browser yet');
    expect(miss.cards[0]).toMatchObject({
      actions: [{ type: 'url', url: 'https://www.bing.com/' }],
    });
    expect(services.ui.openExternal).not.toHaveBeenCalled();
    expect(launchApp).not.toHaveBeenCalled();
    await say('remember that I prefer Edge');
    const known = await say('open my browser');
    expect(titleOf(known)).toBe('Opening Microsoft Edge');
    expect(launchApp).toHaveBeenCalledOnce();
  });

  // c-wire 024704 F1 (P0): from the memory, through the command, to the words that are spoken, which may go to a voice in the cloud: the card says which browser it is, and
  // is for the user; what is spoken does not, whether the browser was opened or is not installed.
  it.each([
    ['is opened', [EDGE], 'Opening Microsoft Edge', 'Opening your browser.'],
    ['is not installed', [], "I couldn't find Edge", "I couldn't find your browser."],
  ])(
    'says the browser that was taught on the card and not in the words that are spoken, when it %s',
    async (_what, apps, title, spoken) => {
      const { say, state } = world({ findApps: apps });
      state.enabled = true;
      await say('remember that I prefer Edge');
      const answer = await say('open my browser');
      expect(titleOf(answer)).toBe(title);
      expect(answer.speech).toBe(spoken);
      expect(answer.speech).not.toMatch(/edge/i);
    },
  );

  // c-sec 032628 F3 (P0): the same for a browser that is there and cannot be started: the card says which, and the words that are spoken do not.
  it('says the browser that was taught on the card and not in the words that are spoken, when it cannot be started', async () => {
    const { say, state, launch } = world({ findApps: [EDGE] });
    state.enabled = true;
    await say('remember that I prefer Edge');
    launch.error = new Error('Microsoft Edge could not be started.');
    const answer = await say('open my browser');
    expect(titleOf(answer)).toBe("I couldn't open Microsoft Edge");
    expect(answer.speech).toBe("Sorry, I couldn't open your browser.");
    expect(answer.speech).not.toMatch(/edge/i);
  });

  // c-win 232603 F1: Opera and Opera GX are two apps, each with its own shortcut: the one that was taught is the one that is opened, through the ranking
  // of the apps as the application does it, and the other one is not what makes it ask which was meant.
  it.each([
    ['Opera GX', 'Opera GX'],
    ['Opera', 'Opera'],
  ])(
    'opens %s, and asks nothing, when %s was taught and both Operas are installed',
    async (taught, opened) => {
      const operas: InstalledApp[] = [
        { name: 'Opera', key: 'opera', kind: 'shortcut', target: 'C:\\Start Menu\\Opera.lnk' },
        {
          name: 'Opera GX',
          key: 'opera gx',
          kind: 'shortcut',
          target: 'C:\\Start Menu\\Opera GX.lnk',
        },
      ];
      const { say, state, launchApp, memory } = world({ apps: operas });
      state.enabled = true;
      expect(titleOf(await say(`remember that my browser is ${taught}`))).toBe('Remembered');
      expect(memory.commands.browser()).toEqual({ state: 'known', browser: taught });
      expect(titleOf(await say('open my browser'))).toBe(`Opening ${opened}`);
      expect(launchApp).toHaveBeenCalledOnce();
      expect(launchApp).toHaveBeenCalledWith(
        expect.objectContaining({ name: opened }),
        expect.anything(),
        expect.anything(),
      );
    },
  );

  it('says that it knows the browser that was taught, and not that it knows another Opera, when it is told again', async () => {
    const { say, state } = world();
    state.enabled = true;
    await say('remember that my browser is Opera GX');
    expect(titleOf(await say('remember that I prefer Opera GX'))).toBe('I already remember that');
    expect(titleOf(await say('remember that my browser is Opera'))).toBe(
      'I remember a different browser',
    );
  });

  it('says that the memory is off when the browser is asked for, and does not use what was kept while it was on', async () => {
    const { say, state, launchApp } = world({ findApps: [EDGE] });
    state.enabled = true;
    await say('remember that I prefer Edge');
    state.enabled = false;
    const answer = await say('open my browser');
    expect(titleOf(answer)).toBe('I do not know your browser yet');
    expect(statusOf(answer).detail).toContain('Memory is off');
    expect(launchApp).not.toHaveBeenCalled();
  });

  // c-docs 112251 F1 (P0): with the settings that a new install has (the memory is off), "open my browser" opened https://www.bing.com/ on its own, a page of Microsoft that
  // nobody asked for. It opens no page of the web now, whatever the words ("my browser", "the browser", "my default browser"): it says so, and offers the button.
  it.each(['open my browser', 'open the browser', 'launch my default browser'])(
    'opens no page of the web with the default settings, for "%s"',
    async (words) => {
      const { say, launchApp, services } = world({ findApps: [EDGE] });
      const answer = await say(words);
      expect(titleOf(answer)).toBe('I do not know your browser yet');
      expect(statusOf(answer).detail).toContain('Memory is off');
      expect(statusOf(answer).actions).toEqual([
        { type: 'url', label: 'Open the Windows default browser', url: 'https://www.bing.com/' },
      ]);
      expect(services.ui.openExternal).not.toHaveBeenCalled();
      expect(launchApp).not.toHaveBeenCalled();
    },
  );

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
    const { snapshot } = (await ask('settings', 'memory:view')) as MemoryView;
    const refusals = [
      ...['memory:forgetAll', 'memory:startFresh'].flatMap((channel) => [
        () => ask('settings', channel, {}),
        () => ask('settings', channel, { confirm: false }),
        () => ask('settings', channel, { confirm: true, more: 1 }),
      ]),
      // To forget all of it, a request names the list that was confirmed: without it, or with what is not a snapshot, it is not a request.
      () => ask('settings', 'memory:forgetAll', { confirm: true }),
      () => ask('settings', 'memory:forgetAll', { confirm: true, snapshot: 'everything' }),
      () => ask('settings', 'memory:forget', { id: 'x', version: 'one' }),
    ];
    for (const call of refusals) {
      // The router refused the payload as one that the channel does not take (and not as a window that may not ask), and nothing reached the store.
      const message = await refusalOf(call());
      expect(message).not.toBe('Forbidden');
      expect(message).not.toBe('');
    }
    expect(((await ask('settings', 'memory:view')) as MemoryView).items).toHaveLength(1);
    expect(await ask('settings', 'memory:forgetAll', { confirm: true, snapshot })).toEqual({
      ok: true,
    });
    expect(((await ask('settings', 'memory:view')) as MemoryView).items).toEqual([]);
    expect(files.moved).toBe(0);
  });

  // p5-code-review P0 #5: the page confirms the list that it shows, and what was kept after that is not forgotten unseen.
  it('forgets nothing, and says that the memory changed, when something was kept after the list that the page confirmed was shown', async () => {
    const { say, ask, state } = world();
    state.enabled = true;
    await say('remember that my cat is Mo');
    const shown = (await ask('settings', 'memory:view')) as MemoryView;
    // The assistant keeps something while the page asks, as it does when the user says so in the bar.
    await say('remember that my dog is Bo');
    expect(
      await ask('settings', 'memory:forgetAll', { confirm: true, snapshot: shown.snapshot }),
    ).toEqual({
      ok: false,
      reason: 'stale',
    });
    const now = (await ask('settings', 'memory:view')) as MemoryView;
    expect(now.items.map((item) => item.text)).toEqual(['my cat is Mo', 'my dog is Bo']);
    // With the list that it shows now, the page forgets all of it.
    expect(
      await ask('settings', 'memory:forgetAll', { confirm: true, snapshot: now.snapshot }),
    ).toEqual({
      ok: true,
    });
    expect(((await ask('settings', 'memory:view')) as MemoryView).items).toEqual([]);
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
    expect(
      await ask('settings', 'memory:forgetAll', { confirm: true, snapshot: view.snapshot }),
    ).toEqual({
      ok: true,
    });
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

describe('the memory as the application puts it together: editing from the page of the settings', () => {
  async function withCat() {
    const made = world();
    made.state.enabled = true;
    await made.say('remember that my cat is Mo');
    const [item] = ((await made.ask('settings', 'memory:view')) as MemoryView).items;
    if (item === undefined) throw new Error('nothing was kept');
    return { ...made, item };
  }
  const textsOf = (view: MemoryView | undefined): string[] =>
    view?.items.map((one) => one.text) ?? [];

  it('edits by the id and the version that were seen, for the settings window and for no other, and tells the page', async () => {
    const { ask, item, told } = await withCat();
    const asked = { id: item.id, version: item.version, text: 'my cat is Maya' };
    for (const role of WINDOW_ROLES.filter((one) => one !== 'settings')) {
      expect(await refusalOf(ask(role, 'memory:edit', asked)), role).toBe('Forbidden');
    }
    expect(told).toHaveLength(1);
    expect(await ask('settings', 'memory:edit', asked)).toEqual({
      ok: true,
      item: {
        id: item.id,
        version: 2,
        kind: 'fact',
        text: 'my cat is Maya',
        createdAt: NOW.getTime(),
        updatedAt: NOW.getTime(),
      },
    });
    expect(told).toHaveLength(2);
    expect(textsOf(told[1])).toEqual(['my cat is Maya']);
    expect(await ask('settings', 'memory:edit', asked)).toEqual({ ok: false, reason: 'stale' });
  });

  it('takes as many emoji as the limit through the router, as the memory counts them, and not one more: an emoji takes two units of a string', async () => {
    const { ask, item } = await withCat();
    const bees = '\u{1F41D}'.repeat(300);
    expect(
      await ask('settings', 'memory:edit', { id: item.id, version: 1, text: bees }),
    ).toMatchObject({
      ok: true,
      item: { version: 2, text: bees },
    });
    const tooMany = { id: item.id, version: 2, text: `${bees}\u{1F41D}` };
    expect(await refusalOf(ask('settings', 'memory:edit', tooMany))).toMatch(
      /^Invalid request for memory:edit/,
    );
  });

  it('refuses a payload that is not what the channel takes, as one that the channel does not take, and nothing reaches the memory', async () => {
    const { ask, item, files, told } = await withCat();
    const kept = files.everything();
    const good = { id: item.id, version: 1, text: 'my cat is Maya' };
    const bad: Array<[string, unknown]> = [
      ['no words', { id: item.id, version: 1 }],
      ['words that are not text', { ...good, text: 5 }],
      ['blank words', { ...good, text: '   ' }],
      ['words of 301 characters', { ...good, text: 'a'.repeat(301) }],
      ['an id that is not one', { ...good, id: 'x' }],
      ['a version of 0', { ...good, version: 0 }],
      ['a version that is text', { ...good, version: '1' }],
      ['a field that is not one of the three', { ...good, kind: 'note' }],
      ['nothing', undefined],
      ['null', null],
    ];
    for (const [what, payload] of bad) {
      const message = await refusalOf(ask('settings', 'memory:edit', payload));
      expect(message, what).not.toBe('Forbidden');
      expect(message, what).toMatch(/^Invalid request for memory:edit/);
    }
    expect(files.everything()).toBe(kept);
    expect(told).toHaveLength(1);
  });

  it('puts the words of an edit in no log and no history, and in no file as text: the old words are not in the file after it, and the new ones are, sealed', async () => {
    const { ask, item, files, secret, logger, history } = await withCat();
    const marker = 'zq7 blue heron';
    // Every way that a call can end with the words in it: refused for the window, for the payload, as stale, as a secret, and made.
    await refusalOf(ask('assistant', 'memory:edit', { id: item.id, version: 1, text: marker }));
    await refusalOf(
      ask('settings', 'memory:edit', {
        id: item.id,
        version: 1,
        text: `${marker} ${'a'.repeat(300)}`,
      }),
    );
    expect(await ask('settings', 'memory:edit', { id: item.id, version: 9, text: marker })).toEqual(
      {
        ok: false,
        reason: 'stale',
      },
    );
    expect(
      await ask('settings', 'memory:edit', {
        id: item.id,
        version: 1,
        text: `my password is ${marker}`,
      }),
    ).toEqual({ ok: false, reason: 'secret' });
    const before = files.everything();
    expect(
      await ask('settings', 'memory:edit', { id: item.id, version: 1, text: marker }),
    ).toMatchObject({ ok: true });
    expect(files.everything()).not.toBe(before);
    expect(loggedText(logger)).not.toContain('zq7');
    expect(history).not.toHaveBeenCalled();
    // Two files and no copy of an older one, nothing as text, and the words that were put in are what the file holds, and not the ones that they replaced.
    expect([...files.bytes.keys()].sort()).toEqual(['memory.bin', 'memory.key']);
    expect(files.everything()).not.toContain('zq7');
    expect(files.everything()).not.toContain('my cat is Mo');
    const opened = sealedContent(files, secret);
    expect(opened.items.map((one) => one.text)).toEqual([marker]);
    expect(JSON.stringify(opened)).not.toContain('my cat is Mo');
  });

  // c-cor 014445 F3, the code review and the security review of the phase 5 delta: the key of a network, a licence or a machine is a credential for the page of the settings as it is for
  // what is said to remember, and a key of a house is no credential for either.
  it.each([
    'my office Wi-Fi key is DummyAccessWord987',
    'my licence key is DummyAccessWord987',
    'my SSH key is DummyAccessWord987',
  ])('does not keep a credential that the page of the settings writes: %j', async (text) => {
    const { ask, item, files } = await withCat();
    const before = files.everything();
    expect(await ask('settings', 'memory:edit', { id: item.id, version: 1, text })).toEqual({
      ok: false,
      reason: 'secret',
    });
    expect(files.everything()).toBe(before);
    const view = (await ask('settings', 'memory:view')) as MemoryView;
    expect(view.items.map((one) => one.text)).toEqual(['my cat is Mo']);
  });

  it('keeps the words of an edit that name a key that is no credential: the key of a house', async () => {
    const { ask, item } = await withCat();
    expect(
      await ask('settings', 'memory:edit', {
        id: item.id,
        version: 1,
        text: 'my house key is under the mat',
      }),
    ).toMatchObject({ ok: true, item: { text: 'my house key is under the mat' } });
  });

  it('stops reading what was taught as the browser when its words are edited into something else, and reads the new browser when they say one', async () => {
    const made = world();
    made.state.enabled = true;
    await made.say('remember that I prefer Edge');
    const [item] = ((await made.ask('settings', 'memory:view')) as MemoryView).items;
    if (item === undefined) throw new Error('nothing was kept');
    expect(item).toMatchObject({ key: 'default_browser', value: 'Edge' });
    expect(made.memory.commands.browser()).toEqual({ state: 'known', browser: 'Edge' });
    expect(
      await made.ask('settings', 'memory:edit', {
        id: item.id,
        version: 1,
        text: 'my browser is Chrome',
      }),
    ).toMatchObject({ ok: true, item: { key: 'default_browser', value: 'Chrome' } });
    expect(made.memory.commands.browser()).toEqual({ state: 'known', browser: 'Chrome' });
    expect(
      await made.ask('settings', 'memory:edit', { id: item.id, version: 2, text: 'my cat is Mo' }),
    ).toMatchObject({ ok: true });
    expect(made.memory.commands.browser()).toEqual({ state: 'unknown' });
  });

  it('edits when the switch is off, as it forgets, and refuses in a private session without touching the file', async () => {
    const made = await withCat();
    const { ask, item, state, files } = made;
    state.enabled = false;
    expect(
      await ask('settings', 'memory:edit', { id: item.id, version: 1, text: 'my cat is Maya' }),
    ).toMatchObject({ ok: true });
    const kept = files.everything();
    state.isPrivate = true;
    expect(
      await ask('settings', 'memory:edit', { id: item.id, version: 2, text: 'my cat is Zed' }),
    ).toEqual({ ok: false, reason: 'private' });
    expect(files.everything()).toBe(kept);
  });

  it('cannot edit a memory that cannot be opened: it says so, and leaves the files as they are', async () => {
    const first = await withCat();
    const sealed = first.files.everything();
    first.secret.signedIn = false;
    const second = world({ files: first.files, secret: first.secret });
    second.state.enabled = true;
    expect(
      await second.ask('settings', 'memory:edit', { id: first.item.id, version: 1, text: 'x' }),
    ).toEqual({ ok: false, reason: 'locked' });
    expect(second.files.everything()).toBe(sealed);
  });

  it('leaves the old words on the disk when the file cannot be written, and says so: a restart finds them', async () => {
    const made = await withCat();
    const { ask, item, files, secret, told } = made;
    const before = files.everything();
    files.failNext = 'io';
    expect(
      await ask('settings', 'memory:edit', { id: item.id, version: 1, text: 'my cat is Maya' }),
    ).toEqual({ ok: false, reason: 'write-failed' });
    expect(files.everything()).toBe(before);
    expect(told).toHaveLength(1);
    expect(sealedContent(files, secret).items.map((one) => one.text)).toEqual(['my cat is Mo']);
    const restarted = world({ files, secret });
    restarted.state.enabled = true;
    expect(textsOf(restarted.memory.store.view())).toEqual(['my cat is Mo']);
  });

  it('says that it is not sure when the file may have been replaced, and then shows the new words: a restart finds them', async () => {
    const made = await withCat();
    const { ask, item, files, secret, told } = made;
    files.failNext = 'unknown-outcome';
    expect(
      await ask('settings', 'memory:edit', { id: item.id, version: 1, text: 'my cat is Maya' }),
    ).toEqual({ ok: false, reason: 'unknown-outcome' });
    expect(told).toHaveLength(2);
    expect(textsOf(told[1])).toEqual(['my cat is Maya']);
    expect(sealedContent(files, secret).items.map((one) => one.text)).toEqual(['my cat is Maya']);
    const restarted = world({ files, secret });
    restarted.state.enabled = true;
    expect(textsOf(restarted.memory.store.view())).toEqual(['my cat is Maya']);
  });

  it('has no words at the bar that edit what it remembers: what is said to it leaves the words of a memory as they were', async () => {
    const { say, state, memory, files } = world();
    state.enabled = true;
    await say('remember that my cat is Mo');
    const kept = files.everything();
    for (const words of [
      'change that to my cat is Maya',
      'edit memory 1 to my dog is Rex',
      'update my memory: my cat is Maya',
      'replace what you remember about my cat with my dog is Rex',
      'rename memory 1 to my dog is Rex',
    ]) {
      await say(words);
      expect(textsOf(memory.store.view()), words).toEqual(['my cat is Mo']);
      expect(files.everything(), words).toBe(kept);
    }
  });
});

// p5-code-review P1 (CR5-7): a temporary file that a write that was cut off left behind, and that could not be removed (a program has it open), holds an older memory sealed with the key that
// is still in place. The answer to a forget, to forgetting all and to an edit says that it is still there, by the channel of the page and by the words of the bar, and is not refused for it.
describe('the memory as the application puts it together: an older copy of the file that could not be removed', () => {
  async function withTwo() {
    const made = world();
    made.files.staleError = new Error('The file is in use by another program.');
    made.state.enabled = true;
    await made.say('remember that my cat is Mo');
    await made.say('remember that my dog is Bo');
    const view = (await made.ask('settings', 'memory:view')) as MemoryView;
    return { ...made, view };
  }

  it('is said in the answer of the page to a forget, to an edit and to forgetting all, and the changes are made all the same', async () => {
    const { ask, files, secret, view } = await withTwo();
    const [dog, cat] = view.items;
    if (dog === undefined || cat === undefined) throw new Error('two memories were kept');
    expect(
      await ask('settings', 'memory:edit', { id: cat.id, version: 1, text: 'my cat is Maya' }),
    ).toMatchObject({ ok: true, leftover: true, item: { text: 'my cat is Maya' } });
    expect(await ask('settings', 'memory:forget', { id: dog.id, version: 1 })).toEqual({
      ok: true,
      leftover: true,
    });
    expect(sealedContent(files, secret).items.map((one) => one.text)).toEqual(['my cat is Maya']);
    const rest = (await ask('settings', 'memory:view')) as MemoryView;
    expect(
      await ask('settings', 'memory:forgetAll', { confirm: true, snapshot: rest.snapshot }),
    ).toEqual({ ok: true, leftover: true });
    expect(sealedContent(files, secret).items).toEqual([]);
  });

  it('is said by the words of the bar, which is a warning and says nothing of what was forgotten', async () => {
    const { say } = await withTwo();
    await say('what do you remember');
    const forgot = await say('forget number 1');
    expect(statusOf(forgot)).toMatchObject({
      title: 'Forgotten, but an older copy is still on this PC',
      tone: 'warning',
    });
    expect(JSON.stringify(forgot.cards)).not.toContain('dog');
  });

  it('is no longer said once it is removed: the next write looks through the folder again and the answer is the plain one', async () => {
    const { say, ask, files, view } = await withTwo();
    const [dog] = view.items;
    files.staleError = null;
    expect(await ask('settings', 'memory:forget', { id: dog?.id, version: 1 })).toEqual({
      ok: true,
    });
    expect(titleOf(await say('remember that my fish is Finn'))).toBe('Remembered');
  });

  // c-cor 014445 F4 and c-wire 024704 F3 (P1): once the memory is read it is kept, and a look at it does not read the file again; the older copy is tried again at every look all the same.
  it.each([
    [
      'the page of the settings',
      (made: Awaited<ReturnType<typeof withTwo>>) => made.ask('settings', 'memory:view'),
    ],
    ['the bar', (made: Awaited<ReturnType<typeof withTwo>>) => made.say('what do you remember')],
  ])(
    'is removed at the next look of %s at the memory, when the program that had it open has let go of it: nothing is read again and nothing is written for it',
    async (_who, look) => {
      const made = await withTwo();
      const { files } = made;
      files.stale = true;
      await look(made);
      expect(files.stale).toBe(true);
      files.staleError = null;
      const bytes = files.everything();
      const reads = files.reads;
      await look(made);
      expect(files.stale).toBe(false);
      expect(files.everything()).toBe(bytes);
      expect(files.reads).toBe(reads);
    },
  );
});

// c-adv 021346 F6 (P1): the mode (the switch, a private session) is looked at only when the memory is used, so a private session that began and ended between two looks left everything
// as it was seen. Whoever changes it tells the memory (app.ts does, for the private session and for the switch), and what was begun before is not what "forget that" means after it.
describe('the memory as the application puts it together: "forget that" after the mode went away and came back', () => {
  it.each([
    ['a private session began and ended', 'isPrivate', true],
    ['the switch was turned off and on again', 'enabled', false],
  ] as const)(
    'forgets nothing when %s after the memory was kept, with the memory not looked at between the two',
    async (_what, key, during) => {
      const made = world();
      made.state.enabled = true;
      await made.say('remember that my cat is Mo');
      const before = made.state[key];
      made.state[key] = during;
      made.memory.modeChanged();
      made.state[key] = before;
      made.memory.modeChanged();
      const answer = await made.say('forget that');
      expect(JSON.stringify(answer.cards)).not.toContain('Forgotten');
      expect(made.memory.store.view().items.map((one) => one.text)).toEqual(['my cat is Mo']);
    },
  );

  it('still forgets what was kept when nothing changed in between, so that the test above is about the change and not about "forget that"', async () => {
    const made = world();
    made.state.enabled = true;
    await made.say('remember that my cat is Mo');
    expect(titleOf(await made.say('forget that'))).toBe('Forgotten');
    expect(made.memory.store.view().items).toEqual([]);
  });
});

// p5 delta code review, #6 (P1): a private session keeps nothing and forgets nothing. The check was made when the turn of a change came, and a write that waits for
// a program that has the file open (the rename is tried again for more than a second) was put in place after a private session had begun. The file is not put in place then.
describe('the memory as the application puts it together: a private session that begins while a change waits for the file', () => {
  const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
  type Store = Memory['store'];
  const changes: Array<[string, (store: Store, one: MemoryItem) => Promise<unknown>]> = [
    ['a forget', (store, one) => store.forget(one.id, one.version)],
    ['an edit', (store, one) => store.edit(one.id, one.version, 'my cat is Maya')],
    ['forgetting all of it', (store) => store.forgetAll()],
    ['a new memory', (store) => store.remember('my dog is Bo')],
  ];

  it.each(changes)(
    'does not put the file in place for %s, says that it is a private session, and leaves the memory as it was',
    async (_what, change) => {
      const made = world();
      made.state.enabled = true;
      await made.say('remember that my cat is Mo');
      const bytes = made.files.everything();
      const told = made.told.length;
      const [kept] = made.memory.store.view().items;
      if (kept === undefined) throw new Error('a memory was kept');
      let release: () => void = () => undefined;
      made.files.held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const pending = change(made.memory.store, kept);
      await flush();
      // The turn of the change has come and its write waits for the file: the session begins now.
      expect(made.files.waiting).toBe(1);
      made.state.isPrivate = true;
      made.files.held = null;
      release();
      expect(await pending).toEqual({ ok: false, reason: 'private' });
      expect(made.files.everything()).toBe(bytes);
      expect(made.memory.store.view().items.map((one) => one.text)).toEqual(['my cat is Mo']);
      // Nobody is told that the memory changed: it did not.
      expect(made.told).toHaveLength(told);
    },
  );

  it('puts the file in place as it did when no session begins while the change waits', async () => {
    const made = world();
    made.state.enabled = true;
    await made.say('remember that my cat is Mo');
    let release: () => void = () => undefined;
    made.files.held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const pending = made.memory.store.remember('my dog is Bo');
    await flush();
    expect(made.files.waiting).toBe(1);
    made.files.held = null;
    release();
    expect(await pending).toMatchObject({ ok: true });
    expect(made.memory.store.view().items.map((one) => one.text)).toEqual([
      'my cat is Mo',
      'my dog is Bo',
    ]);
  });
});
