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
/** Left, right and middle button, Shift, Ctrl, Alt, both Windows keys and Esc. */
const HELD_KEYS = [0x01, 0x02, 0x04, 0x10, 0x11, 0x12, 0x5b, 0x5c, 0x1b] as const;

export interface Mouse {
  position(): Point | null;
  move(point: Point): void;
  /** A button, a modifier key or Esc is down. */
  pressed(): boolean;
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
    pressed: () => HELD_KEYS.some((key) => (getAsyncKeyState(key) & 0x8000) !== 0),
    wheel(notches) {
      const inputs = wheelInputs(notches);
      const count = inputs.length / INPUT_SIZE;
      return count === 0 || sendInput(count, inputs, INPUT_SIZE) === count;
    },
  };
}
