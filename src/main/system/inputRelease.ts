/**
 * Lets go of the keys and mouse buttons that a program that was ended in the middle of a step may have left pressed. A key
 * or a button that is pressed by an injected event stays pressed until an event lets go of it: it is not tied to the program
 * that pressed it, so ending that program (on Windows it is killed, and cannot let go of anything) does not release it. Only
 * what Windows says is down is touched: nothing is sent for a key or a button that is up, so with nothing held this does
 * nothing at all.
 */
import {
  bindWin32Input,
  encodeEvents,
  INPUT_SIZE,
  type KeyEvent,
  type Win32Input,
} from './inputInjector';
import { loadKoffi, type KoffiLoader } from './win32';

const INPUT_MOUSE = 0;
const KEYEVENTF_EXTENDEDKEY = 0x0001;
const KEYEVENTF_KEYUP = 0x0002;
/** `dwFlags` of a MOUSEINPUT: the union of an INPUT starts at 8, and the flags are after dx, dy and mouseData. */
const MOUSE_FLAGS_OFFSET = 8 + 12;

/** The mouse buttons, with the virtual key that says whether each is down and the event that lets go of it. */
const BUTTONS: readonly { vk: number; up: number }[] = [
  { vk: 0x01, up: 0x0004 },
  { vk: 0x02, up: 0x0010 },
  { vk: 0x04, up: 0x0040 },
];

/** The modifiers, left and right apart: held down, they change what the next key or click does. */
const MODIFIERS: readonly { vk: number; extended: boolean }[] = [
  { vk: 0xa0, extended: false },
  { vk: 0xa1, extended: false },
  { vk: 0xa2, extended: false },
  { vk: 0xa3, extended: true },
  { vk: 0xa4, extended: false },
  { vk: 0xa5, extended: true },
  { vk: 0x5b, extended: true },
  { vk: 0x5c, extended: true },
];

export interface LetGoOfInput {
  /** The modifiers that were down and were let go of. */
  keys: number;
  /** The mouse buttons that were down and were let go of. */
  buttons: number;
}

/**
 * Windows took fewer of the events that let go than it was given (it stops at the first that it will not take, as it does
 * for a window of a program with more rights than Beekeeper has): what was not taken is still down. The log is told its
 * kind and whether any was taken (`failureForLog`), and not the counts.
 */
export class InputReleaseError extends Error {
  readonly kind = 'short-write';
  readonly reason: 'none-taken' | 'some-taken';

  constructor(
    readonly accepted: number,
    readonly requested: number,
  ) {
    super(`Windows took ${accepted} of the ${requested} events that let go of keys and buttons.`);
    this.name = 'InputReleaseError';
    this.reason = accepted === 0 ? 'none-taken' : 'some-taken';
  }
}

function mouseUp(flags: number): Buffer {
  const input = Buffer.alloc(INPUT_SIZE);
  input.writeUInt32LE(INPUT_MOUSE, 0);
  input.writeUInt32LE(flags, MOUSE_FLAGS_OFFSET);
  return input;
}

/**
 * Lets go of every mouse button and modifier that Windows says is down, in one call, and says how many it was. Throws an
 * `InputReleaseError` when Windows takes fewer events than it was given: nothing is said to have been let go of that was not.
 */
export function letGoOfHeldInput(win32: Win32Input): LetGoOfInput {
  const down = (vk: number): boolean => (win32.getAsyncKeyState(vk) & 0x8000) !== 0;
  const buttons = BUTTONS.filter((button) => down(button.vk));
  const keys = MODIFIERS.filter((key) => down(key.vk));
  const count = buttons.length + keys.length;
  if (count === 0) return { keys: 0, buttons: 0 };
  const lettingGo: KeyEvent[] = keys.map((key) => ({
    vk: key.vk,
    scan: 0,
    flags: KEYEVENTF_KEYUP | (key.extended ? KEYEVENTF_EXTENDEDKEY : 0),
  }));
  const accepted = win32.sendInput(
    count,
    Buffer.concat([...buttons.map((button) => mouseUp(button.up)), encodeEvents(lettingGo)]),
    INPUT_SIZE,
  );
  if (accepted !== count) throw new InputReleaseError(accepted, count);
  return { keys: keys.length, buttons: buttons.length };
}

export interface InputReleaseOptions {
  /** Default: this machine's. */
  platform?: string;
  /** Default: the real koffi. */
  load?: KoffiLoader;
}

/**
 * What the screen engine calls when its program was ended in the middle of a step. The native module is loaded at the first call
 * (a module that is missing fails that call, which the engine reports, and never keeps the app from starting), and where it is not
 * Windows nothing is held by an injected event, so nothing is done.
 */
export function createInputRelease(options: InputReleaseOptions = {}): () => Promise<void> {
  if ((options.platform ?? process.platform) !== 'win32') return () => Promise.resolve();
  const load = options.load ?? loadKoffi;
  return async () => {
    letGoOfHeldInput(bindWin32Input(await load()));
  };
}
