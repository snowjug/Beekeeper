/**
 * The workspace that the windows on the screen make (TO-11, "save my windows as writing"): one item for each program, the one on top first, and for each the place of its monitor that its window is in,
 * when it is in one. Only the name of a program is kept: a title is read for nothing and never kept.
 */
import { monitorOf, snapRect } from '../windows/layout';
import { programNameOfFile } from '../windows/program';
import { SNAPS, type Monitor, type Rect, type Snap } from '../windows/types';
import { MAX_ITEMS, MAX_APP, type WorkspaceItem, WorkspaceItemSchema } from './model';

/**
 * How far each edge of a window may be from the edge of a place and still be in it, as a part of the width (and of the height) of the work area. A window that keeps a size of its own, or that
 * a program rounded, is a few pixels off; the places are a third of the width apart at the least, so that this cannot take one for another.
 */
export const SLOT_TOLERANCE = 0.02;

/** The place of the work area of a monitor that a frame is in, or null when it is in none. The nearest of the places that it is within the tolerance of, on every edge. */
export function slotOf(frame: Rect, work: Rect): Snap | null {
  if (frame.width <= 0 || frame.height <= 0 || work.width <= 0 || work.height <= 0) return null;
  const across = work.width * SLOT_TOLERANCE;
  const down = work.height * SLOT_TOLERANCE;
  let found: Snap | null = null;
  let nearest = Number.POSITIVE_INFINITY;
  for (const snap of SNAPS) {
    const place = snapRect(work, snap);
    const edges = [
      Math.abs(frame.x - place.x) / across,
      Math.abs(frame.x + frame.width - (place.x + place.width)) / across,
      Math.abs(frame.y - place.y) / down,
      Math.abs(frame.y + frame.height - (place.y + place.height)) / down,
    ];
    const farthest = Math.max(...edges);
    if (farthest <= 1 && farthest < nearest) {
      found = snap;
      nearest = farthest;
    }
  }
  return found;
}

export interface CapturedWindow {
  /** The program of the window: the name of its file, with or without ".exe" and a path; null when it cannot be told. */
  app: string | null;
  frame: Rect;
}

/** The name of a program as a workspace keeps it: the name of its file in lower case without a path and without ".exe" (see `programNameOfFile`). */
function programOf(app: string | null): string | null {
  if (app === null) return null;
  const file = app.split(/[\\/]/).at(-1) ?? '';
  const name = programNameOfFile(file).toLowerCase();
  // A name with spaces around it would be kept without them, as the name of another program.
  return name === '' || name !== name.trim() || name.length > MAX_APP ? null : name;
}

/**
 * How many programs have a window and are not among the items: a workspace holds at most `MAX_ITEMS`, the ones on top, and the rest did not fit. A program whose name no workspace may hold is no
 * program that did not fit, and a program with two windows counts once.
 */
export function programsLeftOut(
  windows: readonly CapturedWindow[],
  items: readonly WorkspaceItem[],
): number {
  const kept = new Set(items.map((item) => (item.kind === 'app' ? item.app : '')));
  const left = new Set<string>();
  for (const window of windows) {
    const app = programOf(window.app);
    if (app === null || kept.has(app)) continue;
    if (WorkspaceItemSchema.safeParse({ kind: 'app', app }).success) left.add(app);
  }
  return left.size;
}

/** The items of the workspace that the windows make: `windows` is the one on top first, and `monitors` are where they are. At most as many as a workspace holds. */
export function captureItems(
  windows: readonly CapturedWindow[],
  monitors: readonly Monitor[],
): WorkspaceItem[] {
  const items: WorkspaceItem[] = [];
  const taken = new Set<string>();
  for (const window of windows) {
    if (items.length >= MAX_ITEMS) break;
    const app = programOf(window.app);
    if (app === null || taken.has(app)) continue;
    const monitor = monitorOf(window.frame, monitors);
    const slot = monitor === undefined ? null : slotOf(window.frame, monitor.work);
    const item = WorkspaceItemSchema.safeParse(
      slot === null ? { kind: 'app', app } : { kind: 'app', app, slot },
    );
    // A program whose name no workspace may hold (it would be a path or a switch) is left out, and is not tried again for its second window.
    taken.add(app);
    if (item.success) items.push(item.data);
  }
  return items;
}
