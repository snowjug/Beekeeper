/**
 * Properties of what goes between Beekeeper and the screen engine, for any input: nothing that the engine says can make
 * the parser throw anything but a failure of its own kind, a look always describes its monitors consistently, and no
 * action a task asks for can leave as anything the allow-list does not have.
 */
import { describe, expect } from 'vitest';
import {
  KEY_NAMES,
  MAX_CHORD_KEYS,
  MAX_SCROLL,
  MAX_SHAPES,
  MAX_TYPED_CHARS,
  MAX_WAIT_MS,
  parseChord,
  type DesktopAction,
  type Shape,
} from '@shared/hive/drive';
import { countHidden } from '@shared/guardian/text';
import { DesktopError } from '@main/hive/drive/ports';
import {
  generationOfObservation,
  parseObservation,
  parseSessionStatus,
  toWireAction,
  toWireShapes,
  type Rect,
  type ToolResult,
} from '@main/hive/drive/wire';
import { property, type Random } from '../../../support/property';
import { TINY_PNG } from './fakeDeskDive';

const asResult = (text: string): ToolResult => ({
  content: [
    { type: 'text', text },
    { type: 'image', data: TINY_PNG, mimeType: 'image/png' },
  ],
});

function json(random: Random, depth = 0): unknown {
  const choice = random.int(0, depth > 3 ? 4 : 7);
  switch (choice) {
    case 0:
      return null;
    case 1:
      return random.chance();
    case 2:
      return random.pick([0, 1, -1, 0.5, 1e9, -1e9, 3.14159, 20_001, 2 ** 31]);
    case 3:
      return random.text(0, 12);
    case 4:
      return random.pick(['bounds', 'monitors', 'width', 'x', 'id', '__proto__', 'constructor']);
    case 5:
      return random.list(0, 4, () => json(random, depth + 1));
    default: {
      const entries = random.list(
        0,
        5,
        () =>
          [
            random.pick([
              'bounds',
              'monitors',
              'width',
              'height',
              'x',
              'y',
              'id',
              'primary',
              '__proto__',
              'a',
            ]),
            json(random, depth + 1),
          ] as const,
      );
      return Object.fromEntries(entries);
    }
  }
}

const rect = (random: Random): Rect => ({
  x: random.int(-4000, 4000),
  y: random.int(-2000, 2000),
  width: random.int(320, 3840),
  height: random.int(240, 2160),
});

const sameRect = (a: Rect, b: Rect): boolean =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

function unionOf(rects: readonly Rect[]): Rect {
  const left = Math.min(...rects.map((r) => r.x));
  const top = Math.min(...rects.map((r) => r.y));
  const right = Math.max(...rects.map((r) => r.x + r.width));
  const bottom = Math.max(...rects.map((r) => r.y + r.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

describe('the state of the session, whatever the engine says', () => {
  const NAMES = ['ready', 'listening', 'running', 'paused', 'editing', 'reviewing', 'terminated'];

  property(
    'is a state and a generation that is a whole number or nothing, and anything else is a failure of the engine',
    (random) => {
      const status = {
        state: random.chance(0.85) ? random.pick(NAMES) : json(random),
        generation_id: random.chance(0.3) ? json(random) : random.int(-5, 1000),
      };
      const text = random.chance(0.1) ? random.text(0, 30) : JSON.stringify(status);
      try {
        const read = parseSessionStatus(asResult(text));
        expect(['ready', 'running', 'reviewing', 'paused', 'stopped']).toContain(read.state);
        // What it says of the generation is read as it was said, or not at all: a number that is no count is no news.
        const said = (JSON.parse(text) as { generation_id?: unknown }).generation_id;
        const count = typeof said === 'number' && Number.isSafeInteger(said) && said >= 0;
        expect(read.generation).toBe(count ? said : null);
      } catch (error) {
        expect(error).toBeInstanceOf(DesktopError);
        expect((error as DesktopError).code).toBe('crashed');
      }
    },
  );

  property(
    'reads the generation that a look was taken in as it was said, or not at all, and never fails',
    (random) => {
      const said = random.chance(0.3) ? json(random) : random.int(-5, 1000);
      const envelope = random.chance(0.8) ? { generation_id: said } : json(random);
      const text = random.chance(0.1) ? random.text(0, 30) : JSON.stringify({ envelope });
      const read = generationOfObservation(asResult(text));
      let expected: number | null = null;
      try {
        const parsed = JSON.parse(text) as { envelope?: { generation_id?: unknown } } | null;
        const found = parsed?.envelope?.generation_id;
        const count = typeof found === 'number' && Number.isSafeInteger(found) && found >= 0;
        expected = count ? found : null;
      } catch {
        expected = null;
      }
      expect(read).toBe(expected);
    },
  );
});

describe('a look at the screen, whatever the engine says', () => {
  property(
    'is either a description that holds together or a failure of the engine, and nothing else',
    (random) => {
      const text = random.chance(0.2) ? random.text(0, 30) : JSON.stringify(json(random));
      try {
        const { view } = parseObservation(asResult(text));
        expect(view.width).toBeGreaterThan(0);
        expect(view.height).toBeGreaterThan(0);
        expect(countHidden(view.monitor)).toBe(0);
      } catch (error) {
        expect(error).toBeInstanceOf(DesktopError);
        expect((error as DesktopError).code).toBe('crashed');
      }
    },
  );

  property('describes the monitors of any layout in a way that is consistent', (random) => {
    const count = random.int(1, 4);
    // Monitors with distinct places, so that "the one the picture shows" is never a matter of a tie.
    const placed: Rect[] = [];
    while (placed.length < count) {
      const next = rect(random);
      if (!placed.some((other) => sameRect(other, next))) placed.push(next);
    }
    const whole = unionOf(placed);
    const named = placed.map((bounds, index) => ({
      id: `DISPLAY${index + 1}`,
      primary: index === 0,
      bounds,
      scale_factor: random.pick([1, 1.25, 1.5, 2]),
    }));
    const showsOne = count > 1 && random.chance(0.5);
    const picked = random.int(0, count - 1);
    const seen = showsOne ? placed[picked]! : whole;
    const meta = {
      bounds: seen,
      width: random.int(100, 1280),
      height: random.int(100, 800),
      monitors: named,
      active_window: null,
    };
    const { view } = parseObservation(asResult(JSON.stringify(meta)));

    expect(view.monitors.map((monitor) => monitor.id)).toEqual(named.map((monitor) => monitor.id));
    for (const [index, monitor] of view.monitors.entries()) {
      const { area, size } = monitor;
      const bounds = placed[index]!;
      expect(size).toEqual({ width: bounds.width, height: bounds.height });
      expect(area).toBeDefined();
      expect(area!.left).toBeGreaterThanOrEqual(0);
      expect(area!.top).toBeGreaterThanOrEqual(0);
      expect(area!.right).toBeLessThanOrEqual(1);
      expect(area!.bottom).toBeLessThanOrEqual(1);
      expect(area!.right).toBeGreaterThan(area!.left);
      expect(area!.bottom).toBeGreaterThan(area!.top);
    }
    // The picture of a single monitor names it; the picture of the whole screen names none, and neither does a monitor
    // that is the whole screen (one that holds all the others), because the picture is then the same.
    const expectedShown =
      count > 1 && showsOne && !sameRect(seen, whole) ? named[picked]!.id : null;
    expect(view.shown, JSON.stringify(meta)).toBe(expectedShown);
    expect(view.monitor, JSON.stringify(meta)).toBe('DISPLAY1');
  });

  property(
    'never has a name with something hidden in it, or one that is too long, however the engine names a monitor',
    (random) => {
      const monitors = random.list(1, 4, () => ({
        id: random.text(0, 200),
        primary: random.chance(),
        ...(random.chance(0.7) ? { bounds: rect(random) } : {}),
      }));
      const meta = { bounds: rect(random), width: 640, height: 360, monitors, active_window: null };
      const { view } = parseObservation(asResult(JSON.stringify(meta)));
      for (const monitor of view.monitors) {
        expect(countHidden(monitor.id)).toBe(0);
        expect(/[\n\r\t]/.test(monitor.id)).toBe(false);
        expect(Array.from(monitor.id).length).toBeGreaterThan(0);
        expect(Array.from(monitor.id).length).toBeLessThanOrEqual(80);
      }
    },
  );
});

function number(random: Random): number {
  return random.pick([0, 1, 0.5, 0.25, -0.1, 1.1, 2, -1, Number.NaN, Infinity, -Infinity, 1e-9]);
}
const point = (random: Random) => ({ x: number(random), y: number(random) });

function action(random: Random): DesktopAction {
  const choice = random.int(0, 6);
  switch (choice) {
    case 0:
      return { type: 'move', at: point(random) };
    case 1:
      return {
        type: 'click',
        at: point(random),
        button: random.pick(['left', 'right', 'middle'] as const),
        count: random.pick([0, 1, 2, 3, 4, -1]) as 1 | 2 | 3,
      };
    case 2:
      return { type: 'drag', from: point(random), to: point(random) };
    case 3:
      return {
        type: 'scroll',
        at: point(random),
        amount: random.pick([0, 1, -1, 5, 30, 31, -31, 2.5, Number.NaN, 1e9]),
      };
    case 4:
      return { type: 'type', text: random.text(0, random.pick([5, 500, 501, 900])) };
    case 5:
      return {
        type: 'key',
        keys: random.list(0, 6, () =>
          random.pick([
            'ctrl',
            'Shift',
            'ALT',
            'a',
            'F5',
            'Enter',
            'esc',
            'win',
            'meta',
            'cmd',
            'super',
            'tab',
            'ctrl+alt',
            '',
            'x'.repeat(40),
          ]),
        ),
      };
    default:
      return {
        type: 'wait',
        milliseconds: random.pick([
          0,
          1,
          100,
          1500.5,
          MAX_WAIT_MS,
          MAX_WAIT_MS + 1,
          -5,
          Number.NaN,
        ]),
      };
  }
}

const hasControl = (text: string): boolean =>
  Array.from(text).some((char) => {
    const code = char.codePointAt(0) ?? 0;
    return code < 0x20 || (code >= 0x7f && code <= 0x9f);
  });

const places = (value: unknown, found: number[] = []): number[] => {
  if (typeof value !== 'object' || value === null) return found;
  for (const [key, inner] of Object.entries(value)) {
    if ((key === 'x' || key === 'y') && typeof inner === 'number') found.push(inner);
    else places(inner, found);
  }
  return found;
};

describe('an action of a task, for any numbers and any words', () => {
  property(
    "leaves as one of the engine's own actions, with every place inside the picture, or is refused",
    (random) => {
      const given = action(random);
      let wire: Record<string, unknown>;
      try {
        wire = toWireAction(given);
      } catch (error) {
        expect(error).toBeInstanceOf(DesktopError);
        expect((error as DesktopError).code).toBe('rejected');
        return;
      }
      expect(Object.keys(wire)).toHaveLength(1);
      expect(['move', 'click', 'drag', 'scroll', 'text', 'key', 'wait']).toContain(
        Object.keys(wire)[0],
      );
      for (const value of places(wire)) {
        expect(Number.isFinite(value)).toBe(true);
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThanOrEqual(1);
      }
      if ('text' in wire) {
        expect(String(wire.text).length).toBeGreaterThan(0);
        expect(String(wire.text).length).toBeLessThanOrEqual(MAX_TYPED_CHARS);
        // Typing is the last step before the keys are pressed: no control character goes through, apart from a new
        // line and a tab, which a person types too.
        expect(hasControl(String(wire.text).replace(/[\n\t]/g, ' '))).toBe(false);
      }
      if ('scroll' in wire) {
        const { delta } = wire.scroll as { delta: number };
        expect(Number.isInteger(delta)).toBe(true);
        expect(delta).not.toBe(0);
        expect(Math.abs(delta)).toBeLessThanOrEqual(MAX_SCROLL);
      }
      if ('click' in wire) expect([1, 2, 3]).toContain((wire.click as { count: number }).count);
      if ('wait' in wire) {
        const { secs, nanos } = wire.wait as { secs: number; nanos: number };
        expect(secs * 1000 + nanos / 1e6).toBeLessThanOrEqual(MAX_WAIT_MS);
        expect(secs * 1000 + nanos / 1e6).toBeGreaterThanOrEqual(0);
      }
      if ('key' in wire) {
        const { chord } = wire.key as { chord: string[] };
        expect(chord.length).toBeGreaterThan(0);
        expect(chord.length).toBeLessThanOrEqual(MAX_CHORD_KEYS);
        for (const key of chord) {
          expect(KEY_NAMES.has(key)).toBe(true);
          expect(['win', 'meta', 'cmd', 'super']).not.toContain(key);
        }
        expect(new Set(chord).size).toBe(chord.length);
      }
    },
  );

  property(
    'is a chord of known keys, one to four, with at most one that is not a modifier, or it is refused',
    (random) => {
      const tokens = random.list(0, 6, () =>
        random.pick([
          'ctrl',
          'Ctrl',
          'shift',
          'alt',
          'a',
          'Z',
          '5',
          'f12',
          'F13',
          'enter',
          'Return',
          'esc',
          'delete',
          'win',
          'Windows',
          'meta',
          'cmd',
          'super',
          ' ',
          '',
          'ctrl+c',
        ]),
      );
      const result = parseChord(tokens);
      const mentionsWindowsKey = tokens.some((token) =>
        ['win', 'windows', 'meta', 'cmd', 'super'].includes(token.trim().toLowerCase()),
      );
      if (mentionsWindowsKey) expect(result.ok).toBe(false);
      if (result.ok) {
        expect(result.keys.length).toBeGreaterThanOrEqual(1);
        expect(result.keys.length).toBeLessThanOrEqual(MAX_CHORD_KEYS);
        expect(result.keys.every((key) => KEY_NAMES.has(key))).toBe(true);
        expect(
          result.keys.filter((key) => !['ctrl', 'shift', 'alt'].includes(key)).length,
        ).toBeLessThanOrEqual(1);
        expect(new Set(result.keys).size).toBe(result.keys.length);
      }
    },
  );
});

describe('marks over the screen, for any shapes', () => {
  property(
    'are at most as many as the engine is given, each inside the picture, every label one short line',
    (random) => {
      const shapes: Shape[] = random.list(0, 12, (): Shape => {
        switch (random.int(0, 3)) {
          case 0:
            return {
              type: 'circle',
              at: point(random),
              radiusPx: random.pick([28, 0, -3, 1e9, Number.NaN]),
            };
          case 1:
            return { type: 'box', from: point(random), to: point(random) };
          case 2:
            return { type: 'arrow', from: point(random), to: point(random) };
          default:
            return { type: 'label', at: point(random), text: random.text(0, 100) };
        }
      });
      const bounds = random.chance(0.8) ? rect(random) : null;
      let wire: Array<Record<string, unknown>>;
      try {
        wire = toWireShapes(shapes, bounds);
      } catch (error) {
        expect(error).toBeInstanceOf(DesktopError);
        return;
      }
      expect(wire.length).toBeLessThanOrEqual(MAX_SHAPES);
      for (const shape of wire) {
        expect(Object.keys(shape)).toHaveLength(1);
        if ('label' in shape) {
          const { text } = shape.label as { text: string };
          expect(text.length).toBeGreaterThan(0);
          expect(Array.from(text).length).toBeLessThanOrEqual(60);
          expect(countHidden(text)).toBe(0);
          expect(/[\n\r\t]/.test(text)).toBe(false);
        }
      }
      for (const value of places({ shapes: wire.filter((shape) => !('box' in shape)) })) {
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThanOrEqual(1);
      }
    },
  );
});
