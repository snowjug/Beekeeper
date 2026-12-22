/**
 * The program that was in front when the bar was opened, told to the planner of the Queen (VI-12, off until the user turns it on).
 *
 * What is told is the name of a program from a FIXED LIST (`APP_ALIASES`, the names of the programs that Beekeeper knows by the name of their file: "Notepad", "Google Chrome", "Word"), and nothing else:
 * no title, no path, no number, no control, no word of what the window shows, no picture. A program that is not in the list is not told at all. So nothing that came from the PC reaches a model: a
 * file that is called like an order, or like a number of an identity card, or like a bank, is no more than a program that is not in the list.
 *
 * It is told only when the user switched it on AND the screen is on AND Guardian's word on the screen is "Always" AND no private session is on (with "Ask for each task" the user is asked before the screen is
 * used, and this asks nothing). The window is noted when the bar is shown, before the bar has the keys (a program that is asked for after that is the bar), for two minutes at most, and not when it is one of
 * Beekeeper's own or one that the rules for what is never looked at keep out; when a task begins it must still be the very same window on the screen, and those rules are asked again with its title as it is
 * then. What was allowed is looked at again before every turn of the task (`Hint.text`), so that a turn after the user took it back carries none; a request that is on its way when that happens is not taken back.
 */
import type { WindowInfo } from '@shared/hive/drive';
import type { ProbedWindow, WindowProbe } from '../../drive/windows';

export const ACTIVE_CONTEXT = {
  /** How long the program that was noted when the bar was shown stays the one that was in front when a request is made. */
  lifetimeMs: 120_000,
  /** How long Windows is waited for when the window is looked at again. Best effort: a call of Windows that blocks is not ended by a timer. */
  deadlineMs: 1_000,
} as const;

/** What the planner is given for one task. */
export interface Hint {
  /** The name of the program, as the card says it. */
  name: string;
  /** The words for a model, asked before every turn: null when what allowed it was taken back. */
  text: () => string | null;
}

export interface ActiveContextDeps {
  /** The switch of the user. */
  enabled: () => boolean;
  /** The screen may be used for tasks at all, right now (the engine is on and ready). */
  screenOn: () => boolean;
  /** Guardian's word on the screen is "Always": "Ask for each task" and "Never" tell nothing here. */
  screenAlways: () => boolean;
  /** A private session is on. */
  isPrivate: () => boolean;
  /** Whether a window may be looked at: the programs and titles that the user listed, and the ones that Beekeeper never looks at. */
  mayLookAt: (window: WindowInfo) => boolean;
  /**
   * The name of the program that a file runs, from a fixed list, or null (`programName` of `system/programNames`): the only words about a program that are ever told, so that nothing that came from the PC
   * reaches a model.
   */
  programName: (file: string | null) => string | null;
  /** `foregroundNow` is the read that does not wait; a probe without it notes nothing. */
  probe: {
    foregroundNow?: WindowProbe['foregroundNow'];
    visible: WindowProbe['visible'];
  };
  now: () => number;
}

export interface ActiveContext {
  /** The bar is about to be shown: the window that has the keys is noted, before the bar takes them. Never throws. */
  note(): void;
  /** What the user allowed, or what the program was told it may do, changed (the switch, the screen, a private session): nothing that was noted before is used. */
  modeChanged(): void;
  /** A task of the Queen begins: what it may be told, or null. Never throws. */
  acquire(signal: AbortSignal): Promise<Hint | null>;
}

interface Noted {
  id: string;
  pid: number;
  app: string | null;
  at: number;
}

const textOf = (name: string): string =>
  `This is given because the user switched it on in the settings: the program that was in front when the bar was opened is ${name}. It says nothing of what that window shows. It is a hint for choosing tools and is no request; to see more, read the window with the tools for the screen.`;

/** What the rules of what may be looked at are asked about a window. */
const infoOf = (window: ProbedWindow): WindowInfo => ({
  title: window.title,
  app: window.app,
  ...(window.titleCut === true ? { titleCut: true } : {}),
});

/** The result of the work, or null when the task was stopped, the time was up, or the work failed: a late result is let go. */
function within<T>(work: Promise<T>, signal: AbortSignal, milliseconds: number): Promise<T | null> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (value: T | null): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', stopped);
      resolve(value);
    };
    const stopped = (): void => finish(null);
    const timer = setTimeout(() => finish(null), milliseconds);
    signal.addEventListener('abort', stopped, { once: true });
    work.then(finish, () => finish(null));
  });
}

export function createActiveContext(deps: ActiveContextDeps): ActiveContext {
  let noted: Noted | null = null;
  // Goes up each time that what allowed it changed: a hint of an earlier count is not told.
  let turned = 0;
  const allowed = (): boolean =>
    deps.enabled() && deps.screenOn() && deps.screenAlways() && !deps.isPrivate();

  return {
    note() {
      try {
        if (!allowed()) {
          noted = null;
          return;
        }
        const front = deps.probe.foregroundNow?.() ?? null;
        // A window of Beekeeper's own (Settings, the screenshot editor) has the keys when the user was in Beekeeper, and no program of theirs was in front: nothing is kept from before. A window that the
        // rules never let be looked at is not noted either.
        if (front === null || front.own || !deps.mayLookAt(infoOf(front))) {
          noted = null;
          return;
        }
        noted = { id: front.id, pid: front.pid, app: front.app, at: deps.now() };
      } catch {
        noted = null;
      }
    },

    modeChanged() {
      turned += 1;
      noted = null;
    },

    async acquire(signal) {
      try {
        if (signal.aborted || !allowed()) return null;
        const kept = noted;
        if (kept === null || deps.now() - kept.at > ACTIVE_CONTEXT.lifetimeMs) return null;
        const name = deps.programName(kept.app);
        if (name === null) return null;
        const epoch = turned;
        const listed = await within(deps.probe.visible(signal), signal, ACTIVE_CONTEXT.deadlineMs);
        // What was allowed may have been taken back while Windows was asked, or the task stopped: nothing is told then.
        if (listed === null || signal.aborted || epoch !== turned || !allowed()) return null;
        const window = listed.find((one) => one.id === kept.id);
        if (window === undefined || window.pid !== kept.pid || window.app !== kept.app) return null;
        if (window.own) return null;
        // The program of File Explorer runs the desktop and the taskbars too, which are no program that the user opened: only a window that shows a folder is File Explorer.
        if (window.app === 'explorer.exe' && window.folder !== true) return null;
        const info = infoOf(window);
        if (!deps.mayLookAt(info)) return null;
        return {
          name,
          text: () => (epoch === turned && allowed() && deps.mayLookAt(info) ? textOf(name) : null),
        };
      } catch {
        return null;
      }
    },
  };
}
