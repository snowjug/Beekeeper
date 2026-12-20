/**
 * What a read holds that belongs to a program other than the window's. The window was judged by the program of its own process,
 * but a frame, a web view and a window that was put inside another are shown in it by other processes, and UI Automation says
 * which process owns each node: the helper tells it for every node of a process other than the window's, and for everything that
 * lies under such a node, whatever its own process. The program of each of those processes is judged as a window of it would be,
 * and what belongs to, or lies under, one that may not be looked at, or that cannot be told, is left out of the read, which says
 * so: nothing of it reaches a model under the name of the window that holds it.
 */
import type { UiWindow } from '@shared/hive/ui';

/**
 * The most programs, other than the window's, that a read is judged by. A window that holds the work of more is not one that is
 * read in this way: what belongs to the others is left out as what belongs to a program that cannot be told.
 */
export const MAX_OTHER_PROGRAMS = 32;

/** The processes, other than the window's, that the controls and the words of a read belong to or lie under, once each, in the order that they come. */
export function othersOf(read: Pick<UiWindow, 'controls' | 'texts'>): number[] {
  const found = new Set<number>();
  for (const entry of [...read.controls, ...read.texts]) {
    for (const pid of entry.pids ?? []) found.add(pid);
  }
  return [...found];
}

/**
 * A read without what belongs to, or lies under, a process that is not in `allowed`: the controls are left out with their names
 * (the read is one that may lack controls anywhere, which is what `failed` says) and the words with them (`textCut`), and
 * `othersLeftOut` says why. The same read when nothing of it is left out.
 */
export function leaveOutOthers(read: UiWindow, allowed: ReadonlySet<number>): UiWindow {
  const may = (entry: { pids?: readonly number[] }): boolean =>
    (entry.pids ?? []).every((pid) => allowed.has(pid));
  const controls = read.controls.filter(may);
  const texts = read.texts.filter(may);
  const controlsLeft = controls.length < read.controls.length;
  const textsLeft = texts.length < read.texts.length;
  if (!controlsLeft && !textsLeft) return read;
  return {
    ...read,
    controls,
    texts,
    failed: read.failed || controlsLeft,
    textCut: read.textCut || textsLeft,
    othersLeftOut: true,
  };
}
