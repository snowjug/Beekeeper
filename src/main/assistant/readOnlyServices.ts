/**
 * Read-only mode, at the point where a command changes something. A request is held to the mode when it is made, but
 * a command may take a while (the apps are looked for, which on a cold start takes seconds), and the user can switch
 * the mode on in that time: so each call of a command that changes the PC, or starts something on it, looks at the
 * mode again as it is made, and is refused before the service is asked when it is on.
 */
import type { CommandServices, NotesService, TimersService, UiBridge } from '../commands/types';
import type { SystemApi } from '../system/types';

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

function guarded<T extends object>(
  service: T,
  effects: Readonly<Record<string, Effect>>,
  isReadOnly: () => boolean,
): T {
  return new Proxy(service, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property, target);
      if (typeof value !== 'function' || typeof property !== 'string') return value;
      const call = value as (...args: unknown[]) => unknown;
      const effect = Object.hasOwn(effects, property) ? effects[property] : 'changes';
      if (effect === 'looks')
        return (...args: unknown[]): unknown => Reflect.apply(call, target, args);
      return (...args: unknown[]): unknown => {
        if (isReadOnly()) throw new ReadOnlyError();
        return Reflect.apply(call, target, args);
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
  return {
    ...services,
    system: guarded(services.system, READ_ONLY_EFFECTS.system, isReadOnly),
    notes: guarded(services.notes, READ_ONLY_EFFECTS.notes, isReadOnly),
    timers: guarded(services.timers, READ_ONLY_EFFECTS.timers, isReadOnly),
    ui: guarded(services.ui, READ_ONLY_EFFECTS.ui, isReadOnly),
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
}

/** `guardForReadOnly`, with a note of the calls that changed something and of those that were refused. */
export function watchReadOnly(services: CommandServices, isReadOnly: () => boolean): ReadOnlyWatch {
  let refused = false;
  let changed = false;
  // Asked only for the calls that change something.
  const asked = (): boolean => {
    const on = isReadOnly();
    if (on) refused = true;
    else changed = true;
    return on;
  };
  return {
    services: guardForReadOnly(services, asked),
    refused: () => refused,
    changed: () => changed,
  };
}
