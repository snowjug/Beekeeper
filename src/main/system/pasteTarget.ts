/**
 * What Windows says of a window that something is to be pasted into (TO-18): its class, which tells a console or a terminal whatever program runs in it, and whether it runs as administrator while Beekeeper does
 * not (Windows drops the keys that are sent to it then; a program that will not say is taken to be one). And Ctrl+V, sent with the same SendInput that dictation types with, over a clipboard that already holds
 * what is to be pasted. Off Windows, or without the native module, nothing is known and no key is sent.
 */
import type { PasteOutcome } from '../hive/tools/clipboard/transfer';
import { bindWin32Windows, processElevated, selfElevatedOf, type Win32Windows } from './foreground';
import {
  bindWin32Input,
  sendCopyKeys,
  sendPasteKeys,
  type InjectOutcome,
  type Win32Input,
} from './inputInjector';
import { loadKoffi, type KoffiLike, type KoffiLoader } from './win32';

const MAX_CLASS_CHARS = 256;

export interface Win32PasteTarget {
  windows: Win32Windows;
  input: Win32Input;
  /** Writes the class of the window as UTF-16 into `name` and returns its length; 0 when it cannot be told. */
  getClassNameW: (handle: number, name: Buffer, max: number) => number;
}

export function bindWin32PasteTarget(koffi: KoffiLike): Win32PasteTarget {
  return {
    windows: bindWin32Windows(koffi),
    input: bindWin32Input(koffi),
    getClassNameW: koffi
      .load('user32.dll')
      .func(
        'int GetClassNameW(intptr_t hWnd, void *lpClassName, int nMaxCount)',
      ) as Win32PasteTarget['getClassNameW'],
  };
}

export interface PasteTarget {
  /** Loads the native module; what is asked before it is done is not known. */
  ready(): Promise<void>;
  classOf(window: { id: string }): string | null;
  blocksInput(window: { pid: number }): boolean;
  pasteKeys(guard: () => boolean): Promise<PasteOutcome>;
  copyKeys(guard: () => boolean): Promise<PasteOutcome>;
}

/** What the injector says of a shortcut, without the count of characters that a typing has. */
const outcomeOf = (outcome: InjectOutcome): PasteOutcome =>
  outcome.status === 'ok' ? outcome : { status: 'failed', reason: outcome.reason };

export function createPasteTarget(native: Win32PasteTarget): PasteTarget {
  let selfElevated: boolean | undefined;
  return {
    ready: () => Promise.resolve(),
    classOf({ id }) {
      try {
        const handle = Number(id);
        if (!Number.isSafeInteger(handle) || handle === 0) return null;
        const name = Buffer.alloc((MAX_CLASS_CHARS + 1) * 2);
        const length = native.getClassNameW(handle, name, MAX_CLASS_CHARS + 1);
        return length > 0
          ? name.toString('utf16le', 0, Math.min(length, MAX_CLASS_CHARS) * 2)
          : null;
      } catch {
        return null;
      }
    },
    blocksInput({ pid }) {
      try {
        if (processElevated(native.windows, pid) === false) return false;
        selfElevated ??= selfElevatedOf(native.windows);
        return !selfElevated;
      } catch {
        return true;
      }
    },
    async pasteKeys(guard) {
      return outcomeOf(await sendPasteKeys(native.input, guard));
    },
    async copyKeys(guard) {
      return outcomeOf(await sendCopyKeys(native.input, guard));
    },
  };
}

export interface LazyPasteTargetOptions {
  /** Default: this machine's. */
  platform?: string;
  /** Default: the real koffi. */
  load?: KoffiLoader;
}

/** The paste target of this PC, loaded when it is first asked to be ready. */
export function createLazyPasteTarget(options: LazyPasteTargetOptions = {}): PasteTarget {
  const none: PasteTarget = {
    ready: () => Promise.resolve(),
    classOf: () => null,
    blocksInput: () => true,
    pasteKeys: () => Promise.resolve({ status: 'failed', reason: 'refused' }),
    copyKeys: () => Promise.resolve({ status: 'failed', reason: 'refused' }),
  };
  if ((options.platform ?? process.platform) !== 'win32') return none;
  let target: PasteTarget | null = null;
  let loading: Promise<void> | null = null;
  const load = (): Promise<void> =>
    (loading ??= (options.load ?? loadKoffi)()
      .then((koffi) => {
        target = createPasteTarget(bindWin32PasteTarget(koffi));
      })
      .catch(() => {
        target = none;
      }));
  const now = (): PasteTarget => target ?? none;
  return {
    ready: load,
    classOf: (window) => now().classOf(window),
    blocksInput: (window) => now().blocksInput(window),
    pasteKeys: (guard) => now().pasteKeys(guard),
    copyKeys: (guard) => now().copyKeys(guard),
  };
}
