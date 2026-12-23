/**
 * Read-only mode, at the point where a command changes something. A request is held to the mode when it is made, but
 * a command may take a while (the apps are looked for, which on a cold start takes seconds), and the user can switch
 * the mode on in that time: so each call of a command that changes the PC, or starts something on it, looks at the
 * mode again as it is made, and is refused before the service is asked when it is on. A call that starts a helper and
 * waits for it is also given a signal that the mode ends (as a stop ends it) when it comes on while the helper is under
 * way, since the helper does its work a moment after the last look was taken.
 */
import type {
  CommandServices,
  HeldEffect,
  NotesService,
  TimersService,
  UiBridge,
} from '../commands/types';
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
    packagedAppsListed: 'looks',
    findAppsByProgram: 'looks',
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
    pressMediaKey: 'changes',
    adjustVolume: 'changes',
    setMuted: 'changes',
    restoreVolume: 'changes',
    getBrightness: 'looks',
    setBrightness: 'changes',
    getBattery: 'looks',
    getSystemInfo: 'looks',
  } satisfies Record<keyof SystemApi, Effect>,
  notes: {
    add: 'changes',
    list: 'looks',
    assertReadable: 'looks',
    deleteLast: 'changes',
    clear: 'changes',
  } satisfies Record<keyof NotesService, Effect>,
  timers: {
    startTimer: 'changes',
    schedule: 'changes',
    list: 'looks',
    assertReadable: 'looks',
    cancel: 'changes',
    cancelAll: 'changes',
    onFire: 'looks',
  } satisfies Record<keyof TimersService, Effect>,
  ui: {
    openSettings: 'looks',
    openDashboard: 'looks',
    closeSettings: 'changes',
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
 * the place where the call takes it. A look that says no throws `ReadOnlyError`, and nothing is done. A start that is
 * given a look of its own (an app that was kept for some words, which must still be kept when it is started) has it asked
 * after the look of the mode, and a no of it stops the start with what it threw.
 */
type PutsLookIn = (args: readonly unknown[], look: LastLook) => unknown[];
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
/** The look of the mode, and then the look that the caller gave: either says no by throwing. */
const alongside =
  (callers: unknown, look: LastLook): LastLook =>
  (changedAlready) => {
    look(changedAlready);
    if (typeof callers === 'function') (callers as LastLook)(changedAlready);
  };
const LAST_LOOKS = {
  system: {
    takeScreenshot: (args, look) => [args[0], look],
    launchApp: (args, look) => [args[0], args[1], alongside(args[2], look)],
    closeApp: (args, look) => [args[0], { ...(isRecord(args[1]) ? args[1] : {}), lastLook: look }],
  },
} as const satisfies Record<string, Record<string, PutsLookIn>>;

/** How often a call that has started a helper looks at the mode while the helper is under way. */
const WATCH_EVERY_MS = 20;

/** A signal that the mode ends while something is under way, besides the stop of whoever asked for it. */
interface Hold {
  signal: AbortSignal;
  /** Whether the mode ended it. */
  flipped(): boolean;
  /** It is over: nothing is watched any more. */
  release(): void;
}

/**
 * The signal that is given in place of `callers` (the stop of the caller, which it relays with its reason): it is also
 * ended, with a `ReadOnlyError`, when the mode is found on while it is held. `onFlip` is told the moment it is.
 */
function holdSignal(
  callers: AbortSignal | undefined,
  isReadOnly: () => boolean,
  onFlip?: () => void,
): Hold {
  const own = new AbortController();
  let flipped = false;
  let relay: (() => void) | undefined;
  if (callers?.aborted === true) {
    own.abort(callers.reason);
  } else if (callers !== undefined) {
    relay = (): void => own.abort(callers.reason);
    callers.addEventListener('abort', relay, { once: true });
  }
  const watching = setInterval(() => {
    if (own.signal.aborted || !isReadOnly()) return;
    flipped = true;
    onFlip?.();
    own.abort(new ReadOnlyError());
  }, WATCH_EVERY_MS);
  watching.unref();
  return {
    signal: own.signal,
    flipped: () => flipped,
    release: () => {
      clearInterval(watching);
      if (relay !== undefined) callers?.removeEventListener('abort', relay);
    },
  };
}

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
    pressMediaKey: signalAt(1),
    adjustVolume: signalAt(1),
    setMuted: signalAt(1),
    restoreVolume: signalAt(1),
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
        // The signals that the mode ends while a helper is under way, and are let go of when the call is over.
        const holds: Hold[] = [];
        const hold: HoldSignal = (callers) => {
          const held = holdSignal(callers, () => mode.isReadOnly());
          holds.push(held);
          return held.signal;
        };
        const over = (): void => {
          for (const held of holds) held.release();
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
            // Whether the mode ended a helper while it was under way: what it had done by then is not known.
            const flipped = holds.some((held) => held.flipped());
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
  /**
   * For an effect that goes on in another program after its last word (a step on the screen that the engine is doing): the
   * effect is counted as begun, whatever it has done when it ends standing, and the signal to do it with, in place of the
   * task's own, is ended with a `ReadOnlyError` (a refusal that came after a change) when the mode is switched on while
   * it is under way. `release` when it is over.
   */
  hold(signal: AbortSignal): HeldEffect;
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
    hold: (signal) => {
      passed += 1;
      const held = holdSignal(signal, isReadOnly, () => {
        refused = true;
      });
      return {
        signal: held.signal,
        endedByMode: () => held.flipped(),
        release: () => {
          held.release();
        },
      };
    },
  };
}
