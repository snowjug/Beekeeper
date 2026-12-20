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
import { createMemoryCipher } from './cipher';
import { createDiskMemoryFiles } from './diskFiles';
import { registerMemoryHandlers } from './handlers';
import { MemoryFile } from './memoryFile';
import type { MemoryFiles } from './ports';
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
  /** Answers the four channels of the page of the settings. */
  handle: (router: Pick<IpcRouter, 'handle'>) => void;
}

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
  return {
    store,
    assistant,
    // A memory that is off is not opened to be asked: the files are not read, nothing is decrypted, and no stale file is removed.
    commands: {
      browser: () => (store.mode().enabled ? preferredBrowser(store.view()) : { state: 'off' }),
    },
    handle: (router) => registerMemoryHandlers({ router, store }),
  };
}
