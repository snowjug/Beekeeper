/**
 * Read-only mode, at the point where a command changes something. A request is held to the mode when it is made, but
 * a command may take a while (the apps are looked for, which on a cold start takes seconds), and the user can switch
 * the mode on in that time: so each call of a command that changes the PC, or starts something on it, looks at the
 * mode again as it is made, and is refused before the service is asked when it is on. A call that starts a helper and
 * waits for it is also given a signal that the mode ends (as a stop ends it) when it comes on while the helper is under
 * way, since the helper does its work a moment after the last look was taken.
 */
import type { CommandServices, NotesService, TimersService, UiBridge } from '../commands/types';
import type { LastLook, SystemApi } from '../system/types';

export type Effect = 'looks' | 'changes';

/**
 * Every call of the services that a command may make, sorted by whether it changes the PC, or starts or opens something
 * on it, or only looks: a call that is added to a service is a compile error until it is sorted here, and one that is
 * not sorted at run time is a change. The stop and the help only look, so that they always work.
 */
export const READ_ONLY_EFFECTS = {
  system: {
    findApps: 'looks',
    launchApp: 'changes',
    findOpenApps: 'looks',
    closeApp: 'changes',
    openSettingsPage: 'changes',
    lockWorkstation: 'changes',
    emptyRecycleBin: 'changes',
    power: 'changes',
    setDarkMode: 'changes',
    takeScreenshot: 'changes',
    getVolume: 'looks',
    setVolume: 'changes',
    adjustVolume: 'changes',
    setMuted: 'changes',
    getBrightness: 'looks',
    setBrightness: 'changes',
    getBattery: 'looks',
    getSystemInfo: 'looks',
  } satisfies Record<keyof SystemApi, Effect>,
  notes: {
    add: 'changes',
    list: 'looks',
    deleteLast: 'changes',
    clear: 'changes',
  } satisfies Record<keyof NotesService, Effect>,
  timers: {
    startTimer: 'changes',
    schedule: 'changes',
    list: 'looks',
    cancel: 'changes',
    cancelAll: 'changes',
    onFire: 'looks',
  } satisfies Record<keyof TimersService, Effect>,
  ui: {
    openSettings: 'looks',
    openCircleToSearch: 'looks',
    startCapture: 'looks',
    openCaptureStudio: 'changes',
    startDictation: 'changes',
    stopSpeaking: 'looks',
    cancelPending: 'looks',
    copyToClipboard: 'changes',
    getLastAnswerText: 'looks',
    openExternal: 'changes',
  } satisfies Record<keyof UiBridge, Effect>,
} as const;

/** What a call that changes something throws once the mode is on: the command has not changed anything. */
export class ReadOnlyError extends Error {
  constructor() {
    super('Read-only mode is on.');
    this.name = 'ReadOnlyError';
  }
}

/** What the guard tells of the calls that it lets through and of those that it refuses. */
interface Mode {
  isReadOnly(): boolean;
  /** A call that changes something was let through. */
  passed(): void;
  /** A call was refused: the mode was on when it was made, or came on before its last look. */
  refused(): void;
  /** A call that was let through was stopped by its last look, before it changed anything. */
  vetoed(): void;
}

/**
 * The calls that are given a last look, which is asked as the last thing before they do something on this PC (write a
 * file, start a program, close windows, end a program), since the mode can be switched on in the time that they take (the
 * screen is captured, the apps are looked for, the windows are listed): `args` as the caller made them, and the look in
 * the place where the call takes it. A look that says no throws `ReadOnlyError`, and nothing is done.
 */
type PutsLookIn = (args: readonly unknown[], look: LastLook) => unknown[];
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const LAST_LOOKS = {
  system: {
    takeScreenshot: (args, look) => [args[0], look],
    launchApp: (args, look) => [args[0], args[1], look],
    closeApp: (args, look) => [args[0], { ...(isRecord(args[1]) ? args[1] : {}), lastLook: look }],
  },
} as const satisfies Record<string, Record<string, PutsLookIn>>;

/** How often a call that has started a helper looks at the mode while the helper is under way. */
const WATCH_EVERY_MS = 20;

/** The signal that a call is given in place of its own: the stop of its caller, and the mode, end it. */
type HoldSignal = (callers: AbortSignal | undefined) => AbortSignal;

/**
 * The calls that start a helper (cmd, PowerShell, taskkill) and wait for it, which does its work a moment after the last
 * look was taken: the mode can be switched on in that moment, and the helper is ended then as a stop ends it, before it
 * has done what it was started for. Each puts the signal that it is given in the place where its call takes one.
 */
type HoldsSignal = (args: readonly unknown[], hold: HoldSignal) => unknown[];
const signalAt =
  (index: number): HoldsSignal =>
  (args, hold) => {
    const given = [...args];
    const callers = args[index];
    given[index] = hold(callers instanceof AbortSignal ? callers : undefined);
    return given;
  };
const HELPERS = {
  system: {
    launchApp: signalAt(1),
    closeApp: (args, hold) => {
      const options = isRecord(args[1]) ? args[1] : {};
      const callers = options['signal'];
      return [
        args[0],
        { ...options, signal: hold(callers instanceof AbortSignal ? callers : undefined) },
      ];
    },
    openSettingsPage: signalAt(1),
    lockWorkstation: signalAt(0),
    emptyRecycleBin: signalAt(0),
    power: signalAt(1),
    setDarkMode: signalAt(1),
    setVolume: signalAt(1),
    adjustVolume: signalAt(1),
    setMuted: signalAt(1),
    setBrightness: signalAt(1),
  },
} as const satisfies Record<string, Record<string, HoldsSignal>>;

function guarded<T extends object>(
  service: T,
  effects: Readonly<Record<string, Effect>>,
  mode: Mode,
  lastLooks: Readonly<Record<string, PutsLookIn>> = {},
  helpers: Readonly<Record<string, HoldsSignal>> = {},
): T {
  return new Proxy(service, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property, target);
      if (typeof value !== 'function' || typeof property !== 'string') return value;
      const call = value as (...args: unknown[]) => unknown;
      const effect = Object.hasOwn(effects, property) ? effects[property] : 'changes';
      if (effect === 'looks')
        return (...args: unknown[]): unknown => Reflect.apply(call, target, args);
      const putsLookIn = Object.hasOwn(lastLooks, property) ? lastLooks[property] : undefined;
      const holdsSignal = Object.hasOwn(helpers, property) ? helpers[property] : undefined;
      return (...args: unknown[]): unknown => {
        if (mode.isReadOnly()) {
          mode.refused();
          throw new ReadOnlyError();
        }
        mode.passed();
        // Whether the call had changed something before its own look said no: then it is a refusal, and not a call that
        // changed nothing.
        let changedFirst = false;
        // Whether the mode ended the helper while it was under way: what it had done by then is not known.
        let flipped = false;
        const cleanups: Array<() => void> = [];
        const hold: HoldSignal = (callers) => {
          const own = new AbortController();
          if (callers?.aborted === true) {
            own.abort(callers.reason);
          } else if (callers !== undefined) {
            const relay = (): void => own.abort(callers.reason);
            callers.addEventListener('abort', relay, { once: true });
            cleanups.push(() => callers.removeEventListener('abort', relay));
          }
          const watching = setInterval(() => {
            if (own.signal.aborted || !mode.isReadOnly()) return;
            flipped = true;
            own.abort(new ReadOnlyError());
          }, WATCH_EVERY_MS);
          watching.unref();
          cleanups.push(() => clearInterval(watching));
          return own.signal;
        };
        const over = (): void => {
          for (const cleanup of cleanups) cleanup();
        };
        let answer: unknown;
        try {
          const held = holdsSignal === undefined ? args : holdsSignal(args, hold);
          const given =
            putsLookIn === undefined
              ? held
              : putsLookIn(held, (changedAlready) => {
                  if (!mode.isReadOnly()) return;
                  changedFirst = changedAlready;
                  throw new ReadOnlyError();
                });
          answer = Reflect.apply(call, target, given);
        } catch (error) {
          over();
          throw error;
        }
        if (!(answer instanceof Promise)) {
          over();
          return answer;
        }
        return answer.then(
          (result: unknown) => {
            over();
            return result;
          },
          (error: unknown) => {
            over();
            // A call that its own last look stopped before it changed anything has changed nothing, and is a refusal as
            // one at its start is; one whose helper was ended by the mode may have changed something.
            if (error instanceof ReadOnlyError || flipped) {
              if (changedFirst || flipped) mode.refused();
              else mode.vetoed();
            }
            throw error;
          },
        );
      };
    },
  });
}

/**
 * The services of a command, with each call that changes something refused while the mode is on. `isReadOnly` is asked
 * at every call, and not once.
 */
export function guardForReadOnly(
  services: CommandServices,
  isReadOnly: () => boolean,
): CommandServices {
  return guardedBy(services, {
    isReadOnly,
    passed: () => undefined,
    refused: () => undefined,
    vetoed: () => undefined,
  });
}

function guardedBy(services: CommandServices, mode: Mode): CommandServices {
  return {
    ...services,
    system: guarded(
      services.system,
      READ_ONLY_EFFECTS.system,
      mode,
      LAST_LOOKS.system,
      HELPERS.system,
    ),
    notes: guarded(services.notes, READ_ONLY_EFFECTS.notes, mode),
    timers: guarded(services.timers, READ_ONLY_EFFECTS.timers, mode),
    ui: guarded(services.ui, READ_ONLY_EFFECTS.ui, mode),
  };
}

/** What the guarded services of one command saw of the mode while it ran. */
export interface ReadOnlyWatch {
  /** The services of the command, each call that changes something refused while the mode is on. */
  services: CommandServices;
  /** A call that changes something was refused: the mode was switched on while the command ran. */
  refused(): boolean;
  /**
   * A call that changes something was let through. Whatever it did stands, and a refusal that came after it does not
   * make the command one that changed nothing.
   */
  changed(): boolean;
  /**
   * The last word of a step that changes something by a way of its own (a file or a draft handed to Windows, a press on
   * the screen), asked as the last thing before it does: false when the mode is on, which is counted as a refusal. The
   * services guard each of their calls themselves; this is for what they do not hold.
   */
  holds(): boolean;
}

/** `guardForReadOnly`, with a note of the calls that changed something and of those that were refused. */
export function watchReadOnly(services: CommandServices, isReadOnly: () => boolean): ReadOnlyWatch {
  let passed = 0;
  let refused = false;
  return {
    services: guardedBy(services, {
      isReadOnly,
      passed: () => {
        passed += 1;
      },
      refused: () => {
        refused = true;
      },
      // It was let through, and its own last look refused it before it changed anything: a refusal like any other.
      vetoed: () => {
        passed -= 1;
        refused = true;
      },
    }),
    refused: () => refused,
    changed: () => passed > 0,
    holds: () => {
      if (!isReadOnly()) return true;
      refused = true;
      return false;
    },
  };
}
