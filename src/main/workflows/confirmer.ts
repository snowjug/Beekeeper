/**
 * The one native window of the workflows, for the whole app. The user confirms what a workflow does (a run, the saving of a task as a workflow, a change that cannot be taken back) in a
 * window of the operating system that the main process opens and that a page cannot press, and only one such window is open at a time: a page that asks for a second one while the first
 * is open is told that it is busy, and nothing is shown. Two windows could be pressed one after the other for two runs, or the second could hide what the first asked.
 *
 * The answer is yes only when the user pressed the button that does the thing, in every window of a series (a long review comes in several). Cancel, Esc, the close box, an error of the
 * window, and a window that was closed by `abort()` (the stop, a private session, the switch turned off, the workflow deleted) are all no, and a yes that comes after an `abort()` is a no:
 * what was asked is not what is being done any more.
 */
import type { ConfirmPage } from './confirmation';

/** Which window of Beekeeper the native window belongs to: it is shown over it, and blocks it, while it is open. */
export type ConfirmOwner = 'settings' | 'assistant';

export interface ConfirmPort {
  /**
   * Shows one window and answers true only when the user pressed the button that does the thing (`page.ok`). A window that cannot be shown, or that `signal` closed, answers false: it
   * never throws and never answers true for what the user did not press.
   */
  ask(page: ConfirmPage, owner: ConfirmOwner, signal: AbortSignal): Promise<boolean>;
}

export type Confirmed = 'yes' | 'no' | 'busy';

export class Confirmer {
  private open: AbortController | null = null;

  /**
   * `changed` is told when a question opens and when it is over, for the page to know that a window is open (it is not asked to run another while one is). What it does or throws is of no concern.
   */
  constructor(
    private readonly port: ConfirmPort,
    private readonly changed: () => void = () => undefined,
  ) {}

  private tell(): void {
    try {
      this.changed();
    } catch {
      // A page that could not be told is told at its next look.
    }
  }

  /** Whether a window is open now. */
  get busy(): boolean {
    return this.open !== null;
  }

  /**
   * Asks the windows of a series one after the other, and answers yes only when the user went on in each of them. Busy, with nothing shown, when a window is open already.
   */
  async ask(pages: readonly ConfirmPage[], owner: ConfirmOwner): Promise<Confirmed> {
    if (this.open !== null) return 'busy';
    if (pages.length === 0) return 'no';
    const control = new AbortController();
    this.open = control;
    this.tell();
    try {
      for (const page of pages) {
        let pressed = false;
        try {
          pressed = await this.port.ask(page, owner, control.signal);
        } catch {
          pressed = false;
        }
        if (!pressed || control.signal.aborted) return 'no';
      }
      return 'yes';
    } finally {
      if (this.open === control) this.open = null;
      this.tell();
    }
  }

  /**
   * Runs the work of a native window that is not one of these (the one in which the user names a file) under the same one slot: a window is open while it goes on, a second one is `held: false` and
   * nothing is shown for it, and `abort()` ends the signal that the work is given. What the work answers is given back as it is.
   */
  async hold<T>(
    work: (signal: AbortSignal) => Promise<T>,
  ): Promise<{ held: true; value: T } | { held: false }> {
    if (this.open !== null) return { held: false };
    const control = new AbortController();
    this.open = control;
    this.tell();
    try {
      return { held: true, value: await work(control.signal) };
    } finally {
      if (this.open === control) this.open = null;
      this.tell();
    }
  }

  /**
   * Closes the window that is open, if one is, and makes its answer a no: the stop, a private session, the switch turned off, the workflow deleted. The window is free at once, so that
   * an adapter that does not close its window cannot keep the next question from being asked; what is pressed in the one that stayed is a no all the same. True when a window was open.
   */
  abort(): boolean {
    const open = this.open;
    if (open === null) return false;
    open.abort();
    this.open = null;
    this.tell();
    return true;
  }
}
