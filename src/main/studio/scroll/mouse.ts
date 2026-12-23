/**
 * The mouse for scroll capture: where the pointer is, moving it, turning the wheel and whether a key or a button is held
 * (user32 through koffi). Windows gives the wheel to the window under the pointer ("Scroll inactive windows when I hover
 * over them") or else to the window in front.
 */
import type { Point } from '@shared/hive/drive';
import { INPUT_SIZE } from '../../system/inputInjector';
import type { KoffiLike } from '../../system/win32';

const INPUT_MOUSE = 0;
const MOUSEEVENTF_WHEEL = 0x0800;
export const WHEEL_DELTA = 120;
/** The virtual keys: the mouse buttons and every key of the keyboard. */
const LAST_KEY = 0xff;
/** GetAsyncKeyState: down now; pressed since the last time it was asked; either. */
const KEY_DOWN = 0x8000;
const PRESSED_SINCE = 0x0001;
const KEY_PRESSED = KEY_DOWN | PRESSED_SINCE;

export interface Mouse {
  position(): Point | null;
  move(point: Point): void;
  /**
   * From now on, tells whether a key or a mouse button is down, or was pressed since it was asked last. One held now
   * (the key or button that asked for this) counts once it was let go and pressed again.
   */
  watchKeys(): () => boolean;
  /** Turns the wheel notch by notch (or by a part of one); negative scrolls down. False when Windows did not take all. */
  wheel(notches: number): boolean;
}

/** One INPUT per notch: some programs count a message, not how far it says the wheel went. */
export function wheelInputs(notches: number): Buffer {
  const whole = Math.trunc(Math.abs(notches));
  const part = Math.round((Math.abs(notches) - whole) * WHEEL_DELTA);
  const deltas = [...Array<number>(whole).fill(WHEEL_DELTA), ...(part > 0 ? [part] : [])];
  const inputs = Buffer.alloc(deltas.length * INPUT_SIZE);
  deltas.forEach((delta, index) => {
    const offset = index * INPUT_SIZE;
    inputs.writeUInt32LE(INPUT_MOUSE, offset);
    // MOUSEINPUT starts at 8: dx, dy, mouseData (signed), dwFlags.
    inputs.writeInt32LE(Math.sign(notches) * delta, offset + 16);
    inputs.writeUInt32LE(MOUSEEVENTF_WHEEL, offset + 20);
  });
  return inputs;
}

export function bindMouse(koffi: KoffiLike): Mouse {
  const user32 = koffi.load('user32.dll');
  const getCursorPos = user32.func('int GetCursorPos(void *lpPoint)') as (point: Buffer) => number;
  const setCursorPos = user32.func('int SetCursorPos(int X, int Y)') as (
    x: number,
    y: number,
  ) => number;
  const sendInput = user32.func('uint32 SendInput(uint32 cInputs, void *pInputs, int cbSize)') as (
    count: number,
    inputs: Buffer,
    size: number,
  ) => number;
  const getAsyncKeyState = user32.func('int16 GetAsyncKeyState(int vKey)') as (
    key: number,
  ) => number;
  return {
    position() {
      const point = Buffer.alloc(8);
      return getCursorPos(point) ? { x: point.readInt32LE(0), y: point.readInt32LE(4) } : null;
    },
    move: ({ x, y }) => void setCursorPos(Math.round(x), Math.round(y)),
    watchKeys() {
      const held = new Set<number>();
      // Every key is read each time, so that what was pressed before is forgotten for all of them.
      for (let key = 1; key < LAST_KEY; key += 1) {
        if ((getAsyncKeyState(key) & KEY_DOWN) !== 0) held.add(key);
      }
      return () => {
        let any = false;
        for (let key = 1; key < LAST_KEY; key += 1) {
          const state = getAsyncKeyState(key);
          if (held.has(key)) {
            // Let go, or pressed again since it was asked last: from then on it counts.
            if ((state & KEY_DOWN) === 0 || (state & PRESSED_SINCE) !== 0) held.delete(key);
            any ||= (state & PRESSED_SINCE) !== 0;
          } else if ((state & KEY_PRESSED) !== 0) {
            any = true;
          }
        }
        return any;
      };
    },
    wheel(notches) {
      const inputs = wheelInputs(notches);
      const count = inputs.length / INPUT_SIZE;
      return count === 0 || sendInput(count, inputs, INPUT_SIZE) === count;
    },
  };
}
