/**
 * Types text into whatever app has the keyboard focus with SendInput (user32, called via koffi).
 *
 * Every character is sent as a KEYEVENTF_UNICODE key press, so the result does not depend on the
 * keyboard layout and works for Devanagari and emoji. Line breaks press Enter and tabs press Tab.
 * Events go out in small batches with a short pause so slow apps keep up; a key is never split
 * from its release and a surrogate pair never from its other half. Paste mode puts the text on
 * the clipboard, presses Ctrl+V and puts the old clipboard back afterwards.
 */
import type { KoffiLike } from './win32';

/** SendInput on 64-bit Windows: INPUT is 40 bytes (type, 4 bytes padding, the 32-byte union). */
export const INPUT_SIZE = 40;
export const MAX_BATCH_EVENTS = 64;

const INPUT_KEYBOARD = 1;
const KEYEVENTF_KEYUP = 0x0002;
const KEYEVENTF_UNICODE = 0x0004;
const VK_TAB = 0x09;
const VK_RETURN = 0x0d;
const VK_SHIFT = 0x10;
const VK_CONTROL = 0x11;
const VK_MENU = 0x12;
const VK_LWIN = 0x5b;
const VK_RWIN = 0x5c;
const VK_C = 0x43;
const VK_V = 0x56;
const SCAN_TAB = 0x0f;
const SCAN_RETURN = 0x1c;
const SCAN_CONTROL = 0x1d;
const SCAN_C = 0x2e;
const SCAN_V = 0x2f;
const MODIFIERS = [VK_SHIFT, VK_CONTROL, VK_MENU, VK_LWIN, VK_RWIN] as const;

const BATCH_PAUSE_MS = 2;
const MODIFIER_POLL_MS = 25;
const MODIFIER_TIMEOUT_MS = 1500;
const PASTE_RESTORE_MS = 600;

export interface Win32Input {
  /** `inputs` holds `count` INPUT structures; returns how many events Windows accepted. */
  sendInput: (count: number, inputs: Buffer, size: number) => number;
  /** High bit set (negative) while the key is physically down. */
  getAsyncKeyState: (virtualKey: number) => number;
}

/** Binds SendInput and GetAsyncKeyState through koffi. */
export function bindWin32Input(koffi: KoffiLike): Win32Input {
  const user32 = koffi.load('user32.dll');
  return {
    sendInput: user32.func(
      'uint32 SendInput(uint32 cInputs, void *pInputs, int cbSize)',
    ) as Win32Input['sendInput'],
    getAsyncKeyState: user32.func(
      'int16 GetAsyncKeyState(int vKey)',
    ) as Win32Input['getAsyncKeyState'],
  };
}

export interface ClipboardPort {
  readText: () => Promise<string>;
  writeText: (text: string) => Promise<void>;
  /** An opaque copy of everything on the clipboard, to be given back to `restore`. */
  snapshot: () => Promise<unknown>;
  restore: (snapshot: unknown) => Promise<void>;
}

export interface KeyEvent {
  vk: number;
  scan: number;
  flags: number;
}

/** The key events of one source character (none for characters that are not typed). */
export interface KeyGroup {
  events: KeyEvent[];
  /** UTF-16 code units of the text that this group stands for. */
  chars: number;
}

function keyPress(vk: number, scan: number): KeyEvent[] {
  return [
    { vk, scan, flags: 0 },
    { vk, scan, flags: KEYEVENTF_KEYUP },
  ];
}

function unicodePress(unit: number): KeyEvent[] {
  return [
    { vk: 0, scan: unit, flags: KEYEVENTF_UNICODE },
    { vk: 0, scan: unit, flags: KEYEVENTF_UNICODE | KEYEVENTF_KEYUP },
  ];
}

const isHighSurrogate = (unit: number): boolean => unit >= 0xd800 && unit <= 0xdbff;
const isLowSurrogate = (unit: number): boolean => unit >= 0xdc00 && unit <= 0xdfff;

/** Splits text into the key presses that type it. */
export function textToKeyGroups(text: string): KeyGroup[] {
  const groups: KeyGroup[] = [];
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index);
    if (unit === 0x0d || unit === 0x0a) {
      const pair = unit === 0x0d && text.charCodeAt(index + 1) === 0x0a;
      groups.push({ events: keyPress(VK_RETURN, SCAN_RETURN), chars: pair ? 2 : 1 });
      if (pair) index += 1;
    } else if (unit === 0x09) {
      groups.push({ events: keyPress(VK_TAB, SCAN_TAB), chars: 1 });
    } else if (unit < 0x20 || unit === 0x7f || isLowSurrogate(unit)) {
      groups.push({ events: [], chars: 1 });
    } else if (isHighSurrogate(unit)) {
      const low = text.charCodeAt(index + 1);
      if (isLowSurrogate(low)) {
        groups.push({ events: [...unicodePress(unit), ...unicodePress(low)], chars: 2 });
        index += 1;
      } else {
        groups.push({ events: [], chars: 1 });
      }
    } else {
      groups.push({ events: unicodePress(unit), chars: 1 });
    }
  }
  return groups;
}

/** The INPUT array SendInput expects: keyboard events of 40 bytes each. */
export function encodeEvents(events: readonly KeyEvent[]): Buffer {
  const buffer = Buffer.alloc(events.length * INPUT_SIZE);
  events.forEach((event, index) => {
    const offset = index * INPUT_SIZE;
    buffer.writeUInt32LE(INPUT_KEYBOARD, offset);
    buffer.writeUInt16LE(event.vk, offset + 8);
    buffer.writeUInt16LE(event.scan, offset + 10);
    buffer.writeUInt32LE(event.flags, offset + 12);
  });
  return buffer;
}

export type InjectFailure = 'keys-held' | 'refused' | 'interrupted';

export type InjectOutcome =
  | { status: 'ok' }
  | {
      status: 'failed';
      reason: InjectFailure;
      /** UTF-16 code units of the text that were delivered before the failure. */
      typed: number;
    };

export interface TypeOptions {
  /** Asked before every batch, and by a paste after each wait and before Ctrl+V; false stops (the user switched to another window, or the microphone was switched off). */
  shouldContinue?: () => boolean;
}

export interface InputInjector {
  typeText(text: string, options?: TypeOptions): Promise<InjectOutcome>;
  pasteText(text: string, options?: TypeOptions): Promise<InjectOutcome>;
  /** Puts back a clipboard that is still waiting to be restored. */
  dispose(): void;
}

export interface InjectorDeps {
  win32: Win32Input;
  clipboard: ClipboardPort;
  sleep?: (ms: number) => Promise<void>;
  /** Runs `run` after `ms`; returns the function that cancels it. */
  schedule?: (run: () => void, ms: number) => () => void;
  batchPauseMs?: number;
  modifierPollMs?: number;
  modifierTimeoutMs?: number;
  restoreDelayMs?: number;
}

const OK: InjectOutcome = { status: 'ok' };
const failed = (reason: InjectFailure, typed: number): InjectOutcome => ({
  status: 'failed',
  reason,
  typed,
});

const CTRL_DOWN: KeyEvent = { vk: VK_CONTROL, scan: SCAN_CONTROL, flags: 0 };
const CTRL_UP: KeyEvent = { ...CTRL_DOWN, flags: KEYEVENTF_KEYUP };

/** Presses Ctrl with a key. When Windows takes only part of it, what went down is let go of. True when all of it was taken. */
function sendCtrlShortcut(win32: Win32Input, vk: number, scan: number): boolean {
  const events = [CTRL_DOWN, ...keyPress(vk, scan), CTRL_UP];
  const accepted = win32.sendInput(events.length, encodeEvents(events), INPUT_SIZE);
  if (accepted >= events.length) return true;
  if (accepted > 0) {
    // The key is down when its press was taken and not its release, which is the third event.
    const held = accepted === 2 ? [{ vk, scan, flags: KEYEVENTF_KEYUP }, CTRL_UP] : [CTRL_UP];
    win32.sendInput(held.length, encodeEvents(held), INPUT_SIZE);
  }
  return false;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

const defaultSchedule = (run: () => void, ms: number): (() => void) => {
  const timer = setTimeout(run, ms);
  timer.unref();
  return () => clearTimeout(timer);
};

/** Waits until Shift, Ctrl, Alt and Win are up: one still held (the hotkey) would turn typing into shortcuts. False when they stay down. */
async function modifiersUp(
  win32: Win32Input,
  sleep: (ms: number) => Promise<void>,
  pollMs: number,
  timeoutMs: number,
): Promise<boolean> {
  const modifierDown = (): boolean =>
    MODIFIERS.some((key) => (win32.getAsyncKeyState(key) & 0x8000) !== 0);
  for (let waited = 0; modifierDown(); waited += pollMs) {
    if (waited >= timeoutMs) return false;
    await sleep(pollMs);
  }
  return true;
}

/** Ctrl with one key, once Shift, Ctrl, Alt and Win are up; `guard` is asked right before the keys go. */
async function sendShortcut(
  win32: Win32Input,
  key: { vk: number; scan: number },
  guard: () => boolean,
  options: Pick<InjectorDeps, 'sleep' | 'modifierPollMs' | 'modifierTimeoutMs'>,
): Promise<InjectOutcome> {
  const released = await modifiersUp(
    win32,
    options.sleep ?? defaultSleep,
    options.modifierPollMs ?? MODIFIER_POLL_MS,
    options.modifierTimeoutMs ?? MODIFIER_TIMEOUT_MS,
  );
  if (!released) return failed('keys-held', 0);
  if (!guard()) return failed('interrupted', 0);
  return sendCtrlShortcut(win32, key.vk, key.scan) ? OK : failed('refused', 0);
}

/** Ctrl+V alone, for a clipboard that already holds what is to be pasted: the clipboard is not touched. `guard` is asked right before the keys go. */
export const sendPasteKeys = (
  win32: Win32Input,
  guard: () => boolean,
  options: Pick<InjectorDeps, 'sleep' | 'modifierPollMs' | 'modifierTimeoutMs'> = {},
): Promise<InjectOutcome> => sendShortcut(win32, { vk: VK_V, scan: SCAN_V }, guard, options);

/** Ctrl+C alone, which copies what is selected in the window in front. `guard` is asked right before the keys go. */
export const sendCopyKeys = (
  win32: Win32Input,
  guard: () => boolean,
  options: Pick<InjectorDeps, 'sleep' | 'modifierPollMs' | 'modifierTimeoutMs'> = {},
): Promise<InjectOutcome> => sendShortcut(win32, { vk: VK_C, scan: SCAN_C }, guard, options);

/** Characters of the groups whose events were all accepted. */
function deliveredChars(batch: readonly KeyGroup[], accepted: number): number {
  let remaining = accepted;
  let chars = 0;
  for (const group of batch) {
    if (group.events.length > remaining) break;
    remaining -= group.events.length;
    chars += group.chars;
  }
  return chars;
}

export function createInputInjector(deps: InjectorDeps): InputInjector {
  const { win32, clipboard } = deps;
  const sleep = deps.sleep ?? defaultSleep;
  const schedule = deps.schedule ?? defaultSchedule;
  const batchPauseMs = deps.batchPauseMs ?? BATCH_PAUSE_MS;
  const modifierPollMs = deps.modifierPollMs ?? MODIFIER_POLL_MS;
  const modifierTimeoutMs = deps.modifierTimeoutMs ?? MODIFIER_TIMEOUT_MS;
  const restoreDelayMs = deps.restoreDelayMs ?? PASTE_RESTORE_MS;
  const pendingRestores = new Set<{ cancel: () => void; restore: () => Promise<void> }>();

  const modifiersReleased = (): Promise<boolean> =>
    modifiersUp(win32, sleep, modifierPollMs, modifierTimeoutMs);

  const send = (events: readonly KeyEvent[]): number =>
    win32.sendInput(events.length, encodeEvents(events), INPUT_SIZE);

  /** Takes `transcript` off the clipboard again, only while it is still there (the user may have copied since): what was there before comes back, or nothing when it could not be saved. */
  async function putBack(transcript: string, before: { snapshot: unknown } | null): Promise<void> {
    try {
      if ((await clipboard.readText()) !== transcript) return;
      if (before === null) await clipboard.writeText('');
      else await clipboard.restore(before.snapshot);
    } catch {
      // Best effort: the clipboard may be locked by another app.
    }
  }

  function scheduleRestore(transcript: string, snapshot: unknown): void {
    const restore = (): Promise<void> => putBack(transcript, { snapshot });
    const entry = {
      cancel: schedule(() => {
        pendingRestores.delete(entry);
        void restore();
      }, restoreDelayMs),
      restore,
    };
    pendingRestores.add(entry);
  }

  return {
    async typeText(text, options = {}) {
      const groups = textToKeyGroups(text);
      if (!groups.some((group) => group.events.length > 0)) return OK;
      if (!(await modifiersReleased())) return failed('keys-held', 0);

      let typed = 0;
      let batch: KeyGroup[] = [];
      let batchEvents = 0;

      const flush = (): InjectOutcome | null => {
        if (options.shouldContinue && !options.shouldContinue()) {
          return failed('interrupted', typed);
        }
        const events = batch.flatMap((group) => group.events);
        const accepted = events.length === 0 ? 0 : send(events);
        if (accepted < events.length) {
          return failed('refused', typed + deliveredChars(batch, accepted));
        }
        typed += batch.reduce((total, group) => total + group.chars, 0);
        batch = [];
        batchEvents = 0;
        return null;
      };

      for (const group of groups) {
        if (batchEvents + group.events.length > MAX_BATCH_EVENTS) {
          const failure = flush();
          if (failure) return failure;
          await sleep(batchPauseMs);
        }
        batch.push(group);
        batchEvents += group.events.length;
      }
      return flush() ?? OK;
    },

    async pasteText(text, options = {}) {
      if (text === '') return OK;
      // Asked again after each wait: what stops the paste may have happened during it.
      const stopped = (): boolean => options.shouldContinue?.() === false;
      if (!(await modifiersReleased())) return failed('keys-held', 0);
      if (stopped()) return failed('interrupted', 0);

      let snapshot: unknown;
      let restorable = true;
      try {
        snapshot = await clipboard.snapshot();
      } catch {
        restorable = false;
      }
      if (stopped()) return failed('interrupted', 0);
      await clipboard.writeText(text);
      if (stopped()) {
        // Nothing is pasted, and the text that was put there for it is not left there.
        await putBack(text, restorable ? { snapshot } : null);
        return failed('interrupted', 0);
      }

      // Refused: the transcript stays on the clipboard for the user.
      if (!sendCtrlShortcut(win32, VK_V, SCAN_V)) return failed('refused', 0);
      if (restorable) scheduleRestore(text, snapshot);
      return OK;
    },

    dispose() {
      for (const entry of [...pendingRestores]) {
        entry.cancel();
        pendingRestores.delete(entry);
        void entry.restore();
      }
    },
  };
}
