/**
 * Whether another window lies over a box of words or a control. UI Automation tells that a control is on the screen (not
 * scrolled away or hidden) and nothing of the windows that lie over it, so that a document under a pinned window still gives
 * the words that a person does not see, and a label under it still gives its name, which is the words that it shows. What is
 * known is where the windows are (the window probe lists them from the top down, and a window is over those that come after
 * it) and where each box is: a box that is covered all over is left out of a read, and one that is covered in part is given
 * with a mark, since what a program says of its words does not say which of them lie where.
 */
import type { UiRect, UiWindow } from '@shared/hive/ui';

/** How much of a box is covered: not at all, in part, or all over. */
export type Cover = 'none' | 'part' | 'whole';

/** A rectangle by its sides: `left` and `top` are in it, `right` and `bottom` are not. */
interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * Windows are drawn to the pixel, but the places of two windows that lie side by side may overlap by a pixel or two (what
 * Windows rounds when the screen is scaled, or the border that a frame draws): what lies over the edge of a box by no more
 * than this is no cover, and the part of a box that is no more than this free at its edge is no part of it that is in view.
 */
const EDGE_PX = 4;

const boxOf = (rect: UiRect): Box => ({
  left: rect.x,
  top: rect.y,
  right: rect.x + rect.width,
  bottom: rect.y + rect.height,
});

/** The part of a box that has to be covered for it to be: its sides less the border, or its middle line when it is no thicker. */
function coreOf(rect: UiRect): Box {
  const across = (start: number, size: number): [number, number] => {
    const low = start + EDGE_PX;
    const high = start + size - EDGE_PX;
    if (high > low) return [low, high];
    const middle = start + Math.floor(size / 2);
    return [middle, middle + 1];
  };
  const [left, right] = across(rect.x, rect.width);
  const [top, bottom] = across(rect.y, rect.height);
  return { left, top, right, bottom };
}

const meet = (a: Box, b: Box): boolean =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** What is left of a box once the place of a window is taken out of it: up to four boxes that do not overlap. */
function without(box: Box, window: Box): Box[] {
  if (!meet(box, window)) return [box];
  const left: Box[] = [];
  if (window.top > box.top) left.push({ ...box, bottom: window.top });
  if (window.bottom < box.bottom) left.push({ ...box, top: window.bottom });
  const top = Math.max(box.top, window.top);
  const bottom = Math.min(box.bottom, window.bottom);
  if (window.left > box.left) left.push({ left: box.left, right: window.left, top, bottom });
  if (window.right < box.right) left.push({ left: window.right, right: box.right, top, bottom });
  return left;
}

/** How much of a box the windows that lie over it cover, together: none of it, part of it, or all of it. */
export function coverOf(place: UiRect, above: readonly UiRect[]): Cover {
  const core = coreOf(place);
  const over = above.map(boxOf).filter((window) => meet(core, window));
  if (over.length === 0) return 'none';
  let free: Box[] = [core];
  for (const window of over) {
    free = free.flatMap((box) => without(box, window));
    if (free.length === 0) return 'whole';
  }
  return 'part';
}

/** What is left of boxes once the windows that lie over them are counted: those that are covered all over go, those that are covered in part are marked. */
function sift<T extends { rect: UiRect; partlyCovered?: true }>(
  boxes: readonly T[],
  above: readonly UiRect[],
): { kept: T[]; left: boolean } {
  const kept: T[] = [];
  let left = false;
  for (const box of boxes) {
    const cover = coverOf(box.rect, above);
    if (cover === 'whole') left = true;
    else kept.push(cover === 'part' ? { ...box, partlyCovered: true as const } : box);
  }
  return { kept, left };
}

/**
 * A read without what other windows cover. The words of a box that is covered all over are left out, and the read says so
 * (`textCut`, which nothing that tells what changed takes for a read that held all the words, and `textCovered`, which
 * says why); the words of a box that is covered in part are kept and marked. The controls are judged on their own, whether
 * the read holds words or not: UI Automation gives the words that a label shows as the name of its control, so a control that
 * is covered all over is left out with its names (the read is one that may lack controls anywhere, which is what `failed` says,
 * and `controlsCovered` says why), and one that is covered in part is kept and marked. `above` is where the windows are that
 * lie over the window that was read, and those of Beekeeper's own are not among them.
 */
export function leaveOutCovered(read: UiWindow, above: readonly UiRect[]): UiWindow {
  if (above.length === 0) return read;
  const words = sift(read.texts, above);
  const controls = sift(read.controls, above);
  return {
    ...read,
    texts: words.kept,
    controls: controls.kept,
    textCut: read.textCut || words.left,
    failed: read.failed || controls.left,
    ...(words.left ? { textCovered: true as const } : {}),
    ...(controls.left ? { controlsCovered: true as const } : {}),
  };
}
