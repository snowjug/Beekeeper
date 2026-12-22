/**
 * The memory as the application puts it together: the sealed file over the folder of the user data, the store over it, what the assistant says
 * of it, what a command may ask of it and what the page of the settings may do to it. It is made in one place so that what the application runs
 * is what the tests of the whole run (the file, the store, the words, the channels), with fakes only where Windows begins: the cipher of the
 * machine and the folder.
 *
 * It is off until the user turns it on (`enabled`), and nothing is read or written for a user who did not.
 */
import { randomBytes } from 'node:crypto';
import type { MemoryView } from '@shared/memory/types';
import type { MemoryPort } from '../assistant/assistantService';
import type { MemoryService } from '../commands/types';
import type { IpcRouter } from '../ipc/router';
import type { SecretCipher } from '../services/secureKeys';
import { MemoryAssistant } from './assistant';
import { memoryBlock } from './block';
import { createMemoryCipher } from './cipher';
import { createDiskMemoryFiles } from './diskFiles';
import { registerMemoryHandlers } from './handlers';
import { MemoryFile } from './memoryFile';
import type { MemoryFiles } from './ports';
import { recall } from './recall';
import { MemoryStore } from './store';
import { preferredBrowser } from './typed';

export interface MemoryDeps {
  /** The folder of the memory, inside the folder of the user data. */
  dir: string;
  /** The cipher of the machine (`safeStorage` of Electron): it seals the key of the memory for the user of Windows who is signed in. */
  secret: SecretCipher;
  /** The switch of the settings. */
  enabled: () => boolean;
  /** Read-only mode of Guardian: what changes the memory is not done, as what changes anything else on this PC is not. */
  readOnly: () => boolean;
  /** A private session is on. */
  isPrivate: () => boolean;
  /** Whether the user asked for passwords, card numbers, keys and ID numbers to be hidden from what a model is given (`guardian.hideSecrets`): the memories that a planner is given then have them hidden. Off when not given. */
  hideSecrets?: () => boolean;
  /** The page of the settings is told that the memory changed, with the memory as it stands. What this does or throws is of no concern to the change. */
  changed: (view: MemoryView) => void;
  /** An id for a memory and for a card: random. */
  newId: () => string;
  now: () => number;
  /** The files that the memory is kept in, where a test puts its own in place of the folder `dir` of the disk. */
  files?: MemoryFiles;
  /** Where the bytes of the nonces and of the key come from, where a test needs to know them. The default cannot be guessed. */
  random?: (bytes: number) => Uint8Array;
}

export interface Memory {
  store: MemoryStore;
  /** What the assistant asks first of what is said (before the commands, the history and the model). */
  assistant: MemoryPort;
  /** What a command may know: the browser of the user, and nothing else. */
  commands: MemoryService;
  /**
   * The memories that match the words of a task, as the one block that its planner is given (`memoryBlock`), or nothing when there is none
   * to give: the memory is off (the files are then not opened), cannot be opened by this user of Windows, is damaged, or holds nothing that
   * matches. It is asked before every turn of a task, so that what was forgotten, or switched off, meanwhile is not given again. It reads, it
   * never writes (a private session may read), and it never gives an id, a key or a value: only the words that the user used. What is asked
   * to be forgotten, and is not forgotten yet, is not given.
   */
  forPlanner: (request: string) => string | undefined;
  /**
   * Whether a block that `forPlanner` gave is still what the memory is made of: the memory has not changed in a way that matters since (a
   * forget that was asked for, the switch, a private session). The block of a request is made once, and a model that is tried later (one in
   * the cloud, after a slow one on this PC failed) must not be given what the user has forgotten or switched off meanwhile. Only the latest
   * few blocks are known; any other text, one that was not given or one that is too old to be known, is not good. A block is made under the
   * epoch of the memory (`memoryBlock`), so that the same words given again after a change are another block: the block that a conversation
   * was first given stays not good once the memory changed, whatever is given after it.
   */
  isLive: (block: string) => boolean;
  /**
   * The switch or the private session changed (told by whoever changes it): what was begun before is stale, also when the change was undone before the memory was looked
   * at again, as a private session that began and ended is. See `MemoryStore.modeChanged`.
   */
  modeChanged: () => void;
  /** Answers the four channels of the page of the settings. */
  handle: (router: Pick<IpcRouter, 'handle'>) => void;
}

/** How many of the latest blocks that were given for planners are known to `isLive`: far more than the one task at a time has under way. */
const BLOCKS_KNOWN = 8;

export function createMemory(deps: MemoryDeps): Memory {
  const file = new MemoryFile({
    files: deps.files ?? createDiskMemoryFiles(deps.dir),
    cipher: createMemoryCipher(deps.secret),
    random: deps.random ?? ((bytes) => randomBytes(bytes)),
  });
  const store: MemoryStore = new MemoryStore({
    file,
    newId: deps.newId,
    now: deps.now,
    enabled: deps.enabled,
    isPrivate: deps.isPrivate,
    changed: () => deps.changed(store.view()),
  });
  const assistant = new MemoryAssistant({ store, readOnly: deps.readOnly, newId: deps.newId });
  // The latest blocks that were given, and the epoch of the memory that they were made under: `isLive` knows a block of them from any other text
  // while the memory is still under that epoch. It never holds more than a few, so that a text that is not one of them is not good.
  let given: { epoch: number; blocks: readonly string[] } = { epoch: -1, blocks: [] };
  return {
    store,
    assistant,
    // A memory that is off is not opened to be asked: the files are not read, nothing is decrypted, and no stale file is removed.
    commands: {
      browser: () => (store.mode().enabled ? preferredBrowser(store.forUse()) : { state: 'off' }),
    },
    forPlanner: (request) => {
      if (!store.mode().enabled) return undefined;
      // The epoch is read before the memory is, in the same turn: nothing can change between the two.
      const epoch = store.epoch;
      const view = store.forUse();
      if (view.state !== 'ready') return undefined;
      const block = memoryBlock(recall(view.items, request).items, epoch, {
        hide: deps.hideSecrets?.() === true,
      });
      if (block === '') return undefined;
      const known = given.epoch === epoch ? given.blocks.filter((other) => other !== block) : [];
      given = { epoch, blocks: [...known, block].slice(-BLOCKS_KNOWN) };
      return block;
    },
    // The switch and the private session are in the epoch: a block that was made before either changed is not good.
    isLive: (block) => given.epoch === store.epoch && given.blocks.includes(block),
    modeChanged: () => store.modeChanged(),
    handle: (router) => registerMemoryHandlers({ router, store }),
  };
}
