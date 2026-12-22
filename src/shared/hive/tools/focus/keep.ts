/**
 * Which windows focus mode (TO-16) keeps out of the way, without fighting the person. It minimizes the windows of the programs that were named, once each: a window that it has minimized and that
 * is on the screen again was brought back (by hand, or by the program itself), and from then on it is left alone for as long as the focus lasts. A person is never kept from a window that they
 * went to the trouble of bringing back, nor from one that was already put away when the focus began: the keeper that calls this (`windows/service.ts`) puts those among the windows that are left alone. The
 * decision is made from the id of a window (its handle) and the name of its program, and from nothing else: no title takes part in it.
 */

/** A window of a program that was named, on the screen. */
export interface KeptWindow {
  id: string;
  app: string;
}

export interface Keeping {
  /** The windows that focus has minimized. */
  handled: ReadonlySet<string>;
  /** The windows that are left alone: brought back, or given up on. */
  released: ReadonlySet<string>;
}

export interface KeepDecision {
  /** The windows to minimize now, in the order of the screen. */
  minimize: KeptWindow[];
  /** The windows that were minimized and are on the screen again: they are let go of. */
  release: string[];
}

/** What is to be done with the windows of the named programs that are on the screen now. */
export function decideKeeping(visible: readonly KeptWindow[], keeping: Keeping): KeepDecision {
  const minimize: KeptWindow[] = [];
  const release: string[] = [];
  const seen = new Set<string>();
  for (const window of visible) {
    if (seen.has(window.id)) continue;
    seen.add(window.id);
    if (keeping.released.has(window.id)) continue;
    if (keeping.handled.has(window.id)) release.push(window.id);
    else minimize.push(window);
  }
  return { minimize, release };
}
