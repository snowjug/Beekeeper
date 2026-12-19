/**
 * DeskDive's words and Beekeeper's, translated both ways: what a task may do on the screen into the action the
 * program takes, and what the program answers into what the tools use. Pure functions, written after the program's
 * own protocol (its MCP tool schemas). Everything that comes back is data from outside: it is parsed against a
 * schema, cut to a sensible size and cleaned of what hides or reorders text before anything else sees it.
 */
import { z } from 'zod';
import { singleLine, singleLineCut } from '@shared/guardian/text';
import {
  MAX_LABEL_CHARS,
  MAX_SCROLL,
  MAX_SHAPES,
  MAX_TYPED_CHARS,
  MAX_WAIT_MS,
  parseChord,
  type DesktopAction,
  type EngineState,
  type MonitorInfo,
  type Point,
  type ScreenView,
  type Shape,
} from '@shared/hive/drive';
import { DesktopError, type DesktopFailure } from './ports';
import { pixelAt } from './windows';
import { isPlain } from '../tools/text';

/** A rectangle of the screen, in the pixels of the display it is on. */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const MAX_TITLE_CHARS = 300;
const MAX_APP_CHARS = 260;
const MAX_MONITOR_CHARS = 80;
const MAX_RADIUS_PX = 4000;
/** A picture the size of the biggest screen, as text. Nothing the program sends is this big and fine. */
const MAX_PNG_BASE64_CHARS = 32_000_000;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

function refuse(message: string): never {
  throw new DesktopError('rejected', message);
}

function broken(message: string): DesktopError {
  return new DesktopError('crashed', message);
}

// ---------------------------------------------------------------------------------------------------------------------
// What a task does, as the program takes it
// ---------------------------------------------------------------------------------------------------------------------

function inPicture(value: number): number {
  if (!Number.isFinite(value) || value < 0 || value > 1) refuse('A place is outside the picture.');
  return value;
}

const normal = (at: Point): { x: number; y: number } => ({
  x: inPicture(at.x),
  y: inPicture(at.y),
});
const target = (at: Point): { point: { x: number; y: number } } => ({ point: normal(at) });

/**
 * One action of a task, as DeskDive's `desktop_act` takes it. The tools have checked all of this already; it is
 * checked again here because this is the last line before pixels move: a number outside the picture, a key the
 * allow-list does not have, a text of any length or a scroll of any size goes no further.
 */
export function toWireAction(action: DesktopAction): Record<string, unknown> {
  switch (action.type) {
    case 'move':
      return { move: { target: target(action.at) } };
    case 'click':
      if (![1, 2, 3].includes(action.count)) refuse('A click is one, two or three times.');
      return {
        click: { target: target(action.at), button: action.button, count: action.count },
      };
    case 'drag':
      return { drag: { from: target(action.from), to: target(action.to) } };
    case 'scroll':
      if (
        !Number.isInteger(action.amount) ||
        action.amount === 0 ||
        Math.abs(action.amount) > MAX_SCROLL
      ) {
        refuse('That is not an amount to scroll.');
      }
      // A positive amount of a task goes down; DeskDive's delta is a wheel turned away from the user, up.
      return { scroll: { target: target(action.at), delta: -action.amount } };
    case 'type':
      if (action.text.length === 0 || action.text.length > MAX_TYPED_CHARS) {
        refuse('That is not a text to type.');
      }
      // A new line and a tab are typed as they are; no other control character is part of a text a person types.
      if (!isPlain(action.text.replace(/[\n\t]/g, ' '))) {
        refuse('That text has control characters in it.');
      }
      return { text: action.text };
    case 'key': {
      const chord = parseChord(action.keys);
      if (!chord.ok) refuse(chord.message);
      return { key: { chord: chord.keys } };
    }
    case 'wait': {
      if (
        !Number.isFinite(action.milliseconds) ||
        action.milliseconds < 0 ||
        action.milliseconds > MAX_WAIT_MS
      ) {
        refuse('That is not a time to wait.');
      }
      const secs = Math.floor(action.milliseconds / 1000);
      return { wait: { secs, nanos: Math.round((action.milliseconds - secs * 1000) * 1_000_000) } };
    }
  }
}

function pixelOf(at: Point, bounds: Rect): { x: number; y: number } {
  // The same mapping that tells which window a place is in: a box is drawn where a click would land.
  return pixelAt(normal(at), bounds);
}

/**
 * Marks over the screen, as DeskDive's `overlay_annotate` takes them. A box is in the pixels of the display, so it
 * needs the bounds of what was last seen; every place is a fraction of that picture, as for an action.
 */
export function toWireShapes(
  shapes: readonly Shape[],
  bounds: Rect | null,
): Array<Record<string, unknown>> {
  return shapes.slice(0, MAX_SHAPES).map((shape) => {
    switch (shape.type) {
      case 'circle':
        if (!Number.isFinite(shape.radiusPx) || shape.radiusPx <= 0)
          refuse('That is not a radius.');
        return {
          circle: { center: normal(shape.at), radius_px: Math.min(shape.radiusPx, MAX_RADIUS_PX) },
        };
      case 'box': {
        if (bounds === null) refuse('A box needs the screen to have been seen.');
        const from = pixelOf(shape.from, bounds);
        const to = pixelOf(shape.to, bounds);
        return {
          box: {
            bounds: {
              x: Math.min(from.x, to.x),
              y: Math.min(from.y, to.y),
              width: Math.abs(from.x - to.x),
              height: Math.abs(from.y - to.y),
            },
          },
        };
      }
      case 'arrow':
        return { arrow: { from: normal(shape.from), to: normal(shape.to) } };
      case 'label': {
        const text = singleLine(shape.text, MAX_LABEL_CHARS);
        if (text === '') refuse('A label needs a text.');
        return { label: { at: normal(shape.at), text } };
      }
    }
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// What the program answers
// ---------------------------------------------------------------------------------------------------------------------

const ContentPartSchema = z.object({
  type: z.string(),
  text: z.string().optional(),
  data: z.string().optional(),
  mimeType: z.string().optional(),
});

const ToolResultSchema = z.object({
  content: z.array(ContentPartSchema).default([]),
  structuredContent: z.unknown().optional(),
  isError: z.boolean().optional(),
});

export type ToolResult = z.infer<typeof ToolResultSchema>;

/** The answer to a `tools/call`, or a `crashed` failure when it is not the shape of one. */
export function parseToolResult(raw: unknown): ToolResult {
  const parsed = ToolResultSchema.safeParse(raw);
  if (!parsed.success) throw broken('A reply of the screen engine was not a tool result.');
  return parsed.data;
}

const RectSchema = z.object({
  x: z.number().int(),
  y: z.number().int(),
  width: z.number().int().nonnegative(),
  height: z.number().int().nonnegative(),
});

const ObservationSchema = z.object({
  bounds: RectSchema,
  width: z.number().int().positive().max(20_000),
  height: z.number().int().positive().max(20_000),
  monitors: z
    .array(
      z.object({ id: z.string(), primary: z.boolean().optional(), bounds: RectSchema.optional() }),
    )
    .optional(),
  active_window: z
    .object({ title: z.string(), app: z.string().nullable().optional() })
    .nullable()
    .optional(),
});

function looksLikePng(base64: string): boolean {
  if (base64.length === 0 || base64.length > MAX_PNG_BASE64_CHARS || !BASE64.test(base64))
    return false;
  const start = Buffer.from(base64.slice(0, 16), 'base64');
  return PNG_SIGNATURE.every((byte, index) => start[index] === byte);
}

const sameRect = (a: Rect, b: Rect): boolean =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

const fractionOf = (value: number, whole: number): number =>
  Math.round((value / whole) * 1000) / 1000;

/**
 * Every monitor the program counts, with its size and where it lies in a picture of the whole screen (the smallest
 * rectangle that holds them all), and which one the picture shows: none of them when it shows the whole screen.
 */
function readMonitors(
  listed: ReadonlyArray<{ id: string; primary?: boolean | undefined; bounds?: Rect | undefined }>,
  seen: Rect,
): { monitors: MonitorInfo[]; shown: string | null } {
  const edges: Rect[] = [];
  for (const monitor of listed) if (monitor.bounds !== undefined) edges.push(monitor.bounds);
  let whole: Rect | null = null;
  // Where they lie can only be said when the program said where every one of them is.
  if (edges.length === listed.length && edges.length > 0) {
    const left = Math.min(...edges.map((edge) => edge.x));
    const top = Math.min(...edges.map((edge) => edge.y));
    const right = Math.max(...edges.map((edge) => edge.x + edge.width));
    const bottom = Math.max(...edges.map((edge) => edge.y + edge.height));
    if (right > left && bottom > top) {
      whole = { x: left, y: top, width: right - left, height: bottom - top };
    }
  }
  const monitors: MonitorInfo[] = [];
  let shown: string | null = null;
  for (const monitor of listed) {
    const id = singleLine(monitor.id, MAX_MONITOR_CHARS);
    if (id === '') continue;
    const edge = monitor.bounds;
    monitors.push({
      id,
      primary: monitor.primary === true,
      ...(edge === undefined ? {} : { size: { width: edge.width, height: edge.height } }),
      ...(edge === undefined || whole === null
        ? {}
        : {
            area: {
              left: fractionOf(edge.x - whole.x, whole.width),
              top: fractionOf(edge.y - whole.y, whole.height),
              right: fractionOf(edge.x + edge.width - whole.x, whole.width),
              bottom: fractionOf(edge.y + edge.height - whole.y, whole.height),
            },
          }),
    });
    const showsThis = edge !== undefined && sameRect(edge, seen);
    if (shown === null && showsThis && (whole === null || !sameRect(whole, seen))) shown = id;
  }
  return { monitors, shown: monitors.length > 1 ? shown : null };
}

/** What the program saw: the picture, how big it is, which monitors, the window in front, and the screen's bounds. */
export function parseObservation(result: ToolResult): { view: ScreenView; bounds: Rect } {
  const text = result.content.find((part) => part.type === 'text')?.text;
  const image = result.content.find((part) => part.type === 'image')?.data;
  if (text === undefined || image === undefined)
    throw broken('A look at the screen came without a picture.');
  let described: unknown;
  try {
    described = JSON.parse(text);
  } catch {
    throw broken('A look at the screen came without its description.');
  }
  const meta = ObservationSchema.safeParse(described);
  if (!meta.success) throw broken('The description of a look at the screen was not understood.');
  if (!looksLikePng(image)) throw broken('The picture of a look at the screen was not a picture.');

  const listed = meta.data.monitors ?? [];
  const monitor = (listed.find((candidate) => candidate.primary === true) ?? listed[0])?.id;
  const { monitors, shown } = readMonitors(listed, meta.data.bounds);
  const window = meta.data.active_window;
  const caption =
    window === null || window === undefined
      ? { text: '', cut: false }
      : singleLineCut(window.title, MAX_TITLE_CHARS);
  const app =
    window === null || window === undefined || window.app == null
      ? ''
      : singleLine(window.app, MAX_APP_CHARS);
  return {
    view: {
      png: image,
      width: meta.data.width,
      height: meta.data.height,
      monitor: singleLine(monitor ?? 'screen', MAX_MONITOR_CHARS) || 'screen',
      monitors,
      shown,
      activeWindow:
        window === null || window === undefined
          ? null
          : {
              title: caption.text,
              app: app === '' ? null : app,
              ...(caption.cut ? { titleCut: true } : {}),
            },
      bounds: meta.data.bounds,
    },
    bounds: meta.data.bounds,
  };
}

const StatusSchema = z.object({ state: z.string(), generation_id: z.unknown().optional() });
const ActSchema = z.object({ status: z.string() });
const EnvelopeSchema = z.object({
  envelope: z.object({ generation_id: z.unknown().optional() }).optional(),
});

/** A generation as the program counts them: a whole number from 0 up. Anything else is not one. */
function asGeneration(said: unknown): number | null {
  return typeof said === 'number' && Number.isSafeInteger(said) && said >= 0 ? said : null;
}

function dataOf(result: ToolResult): unknown {
  if (result.structuredContent !== undefined) return result.structuredContent;
  const text = result.content.find((part) => part.type === 'text')?.text;
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** DeskDive's name for the state of a session, in Beekeeper's. A state it has not heard of counts as paused. */
export function engineStateOf(name: string): EngineState {
  switch (name) {
    case 'ready':
    case 'listening':
      return 'ready';
    case 'running':
      return 'running';
    case 'reviewing':
      return 'reviewing';
    case 'terminated':
      return 'stopped';
    default:
      return 'paused';
  }
}

/** What the program says of its session: the state it is in, and which generation of the session that is. */
export interface SessionStatus {
  state: EngineState;
  /**
   * Grows by one at every stop, takeover and double Escape (and at nothing else: going on does not change it), so that
   * a stop of the engine's own is told from somebody else's by it. Null when the program does not say, or says what is
   * not a count: it cannot then be told, and nothing is concluded from it.
   */
  generation: number | null;
}

export function parseSessionStatus(result: ToolResult): SessionStatus {
  const status = StatusSchema.safeParse(dataOf(result));
  if (!status.success) throw broken('The state of the screen engine was not understood.');
  return {
    state: engineStateOf(status.data.state),
    generation: asGeneration(status.data.generation_id),
  };
}

/** The generation of the session that a look was taken in, when the program says it; null when it does not. */
export function generationOfObservation(result: ToolResult): number | null {
  const text = result.content.find((part) => part.type === 'text')?.text;
  if (text === undefined) return null;
  let described: unknown;
  try {
    described = JSON.parse(text);
  } catch {
    return null;
  }
  const meta = EnvelopeSchema.safeParse(described);
  return meta.success ? asGeneration(meta.data.envelope?.generation_id) : null;
}

export function parseSessionState(result: ToolResult): EngineState {
  return parseSessionStatus(result).state;
}

export type ActOutcome = 'executed' | 'held';

/** What an action came to; a failure of the action itself is a `rejected` failure, whatever the reason said. */
export function parseActOutcome(result: ToolResult): ActOutcome {
  const act = ActSchema.safeParse(dataOf(result));
  if (!act.success) throw broken('The answer to an action was not understood.');
  switch (act.data.status) {
    case 'executed':
    case 'verified':
      return 'executed';
    case 'reviewing':
      return 'held';
    default:
      return refuse('The screen engine did not do that.');
  }
}

const BlockedSchema = z.object({ state: z.string() });

/** Why DeskDive refused a call because of what state the session is in, or null when that is not the reason. */
export function blockedFailure(data: unknown): DesktopFailure | null {
  const blocked = BlockedSchema.safeParse(data);
  if (!blocked.success) return null;
  const state = engineStateOf(blocked.data.state);
  switch (state) {
    case 'paused':
      return 'paused';
    case 'stopped':
      return 'stopped';
    case 'reviewing':
      return 'reviewing';
    default:
      return null;
  }
}
