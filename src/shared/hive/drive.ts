/**
 * What the Queen may do on the screen, as plain data shared by the tools, the engine that does it and the checks
 * between them. Everything is a fraction of the picture the model was shown (0 is the left or top edge, 1 the
 * right or bottom), so that it does not depend on the size or the scaling of any display. Nothing here touches the
 * computer.
 */
import { z } from 'zod';

const fraction = z.number().min(0).max(1);

/** A place on the picture, as fractions of its width and height. */
export const PointSchema = z.object({ x: fraction, y: fraction }).strict();
export type Point = z.infer<typeof PointSchema>;

/** A rectangle of the screen, in pixels. */
export interface PixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const MOUSE_BUTTONS = ['left', 'right', 'middle'] as const;
export type MouseButton = (typeof MOUSE_BUTTONS)[number];

/** The most one scroll step may be: a notch of a wheel is 1, a page is about 10. */
export const MAX_SCROLL = 30;
/** The longest wait a model may ask for, and the longest text it may type in one go. */
export const MAX_WAIT_MS = 5000;
export const MAX_TYPED_CHARS = 500;

export type DesktopAction =
  | { type: 'move'; at: Point }
  | { type: 'click'; at: Point; button: MouseButton; count: 1 | 2 | 3 }
  | { type: 'drag'; from: Point; to: Point }
  | { type: 'scroll'; at: Point; amount: number }
  | { type: 'type'; text: string }
  | { type: 'key'; keys: string[] }
  | { type: 'wait'; milliseconds: number };

/** Something to point at, drawn for a moment over the screen and never part of any window. */
export type Shape =
  | { type: 'circle'; at: Point; radiusPx: number }
  | { type: 'box'; from: Point; to: Point }
  | { type: 'arrow'; from: Point; to: Point }
  | { type: 'label'; at: Point; text: string };

export const MAX_SHAPES = 8;
export const MAX_LABEL_CHARS = 60;

const LETTERS = 'abcdefghijklmnopqrstuvwxyz'.split('');
const DIGITS = '0123456789'.split('');
const FUNCTION_KEYS = Array.from({ length: 12 }, (_unused, index) => `f${index + 1}`);

const MODIFIERS = ['ctrl', 'shift', 'alt'] as const;
const NAMED = [
  'enter',
  'tab',
  'escape',
  'space',
  'backspace',
  'delete',
  'home',
  'end',
  'pageup',
  'pagedown',
  'up',
  'down',
  'left',
  'right',
] as const;

/**
 * The keys a task may press. The Windows key is not among them: with it, a few key presses open the Run box or the
 * Start menu, which is a way to start anything, so it is never pressed from a task.
 */
export const KEY_NAMES: ReadonlySet<string> = new Set([
  ...LETTERS,
  ...DIGITS,
  ...FUNCTION_KEYS,
  ...MODIFIERS,
  ...NAMED,
]);

export const MAX_CHORD_KEYS = 4;

export function normaliseKey(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/^esc$/, 'escape')
    .replace(/^return$/, 'enter');
}

/** A chord a task may press: one to four known keys, with at most one that is not a modifier. */
export function parseChord(
  keys: readonly string[],
): { ok: true; keys: string[] } | { ok: false; message: string } {
  if (keys.length === 0 || keys.length > MAX_CHORD_KEYS) {
    return { ok: false, message: `Press one to ${MAX_CHORD_KEYS} keys at a time.` };
  }
  const names = keys.map(normaliseKey);
  const unknown = names.find((name) => !KEY_NAMES.has(name));
  if (unknown !== undefined) {
    return {
      ok: false,
      message: `"${unknown.slice(0, 20)}" is not a key a task may press. The Windows key is never allowed.`,
    };
  }
  const plain = names.filter((name) => !(MODIFIERS as readonly string[]).includes(name));
  if (plain.length > 1)
    return { ok: false, message: 'A chord has at most one key that is not ctrl, shift or alt.' };
  if (new Set(names).size !== names.length)
    return { ok: false, message: 'A key is pressed once in a chord.' };
  return { ok: true, keys: names };
}

/**
 * What a chord does that Guardian must know about: closing a window, deleting what is selected, or pasting what is on
 * the clipboard (which needs the clipboard permission, the same as reading it).
 */
export function chordKind(
  keys: readonly string[],
): 'app.close' | 'input.delete' | 'clipboard.paste' | 'input.key' {
  const set = new Set(keys);
  if (set.has('alt') && set.has('f4')) return 'app.close';
  if (set.has('delete')) return 'input.delete';
  if (set.has('ctrl') && set.has('v')) return 'clipboard.paste';
  return 'input.key';
}

/**
 * The text that a chord puts into a field, when it puts any: a letter (a capital with shift), a digit, a space, a line
 * break or a tab. A chord with ctrl or alt is a shortcut, and the other keys move or delete. What a task has typed, by
 * text and by keys, is what a secret that is typed in pieces is whole in.
 */
export function typedByChord(keys: readonly string[]): string | undefined {
  const names = new Set(keys);
  if (names.has('ctrl') || names.has('alt')) return undefined;
  const plain = keys.find((key) => !(MODIFIERS as readonly string[]).includes(key));
  if (plain === undefined) return undefined;
  if (LETTERS.includes(plain)) return names.has('shift') ? plain.toUpperCase() : plain;
  if (DIGITS.includes(plain)) return plain;
  if (plain === 'space') return ' ';
  if (plain === 'enter') return '\n';
  if (plain === 'tab') return '\t';
  return undefined;
}

/** What the engine says about the window in front: its title and the program it belongs to, when it can tell. */
export interface WindowInfo {
  title: string;
  app: string | null;
}

/** One monitor, as the engine counts them. */
export interface MonitorInfo {
  /** The name to give to look at that monitor and no other (`look_at_screen`'s monitor). */
  id: string;
  /** Whether it is the main one. */
  primary: boolean;
  /** Its size in pixels, when the engine says. */
  size?: { width: number; height: number };
  /** Where it lies in a picture of the whole screen: fractions from 0 (left, top) to 1 (right, bottom). */
  area?: { left: number; top: number; right: number; bottom: number };
}

/** A look at the screen. */
export interface ScreenView {
  /** The picture, as base64 text of a PNG. */
  png: string;
  width: number;
  height: number;
  /** The main monitor's name. */
  monitor: string;
  /** Every monitor there is. */
  monitors: MonitorInfo[];
  /** The one monitor the picture shows, or null when it shows the whole screen: every monitor together. */
  shown: string | null;
  activeWindow: WindowInfo | null;
  /**
   * Where the picture is on the screen, in pixels: what turns a place of the picture into a pixel of the screen, and
   * with it into the window that is there. Absent when the engine did not say: nothing can then be done in it.
   */
  bounds?: PixelRect;
}

export function sameWindow(a: WindowInfo | null, b: WindowInfo | null): boolean {
  if (a === null || b === null) return a === b;
  return a.app === b.app && a.title === b.title;
}

/** The state of the engine's session, as far as Beekeeper needs to tell. */
export const ENGINE_STATES = ['ready', 'running', 'paused', 'reviewing', 'stopped'] as const;
export type EngineState = (typeof ENGINE_STATES)[number];
