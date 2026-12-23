/**
 * The services of the commands, for a step that can be stopped. A stop reaches the step only as a signal: it cannot
 * undo what the step has done, and it cannot end the step while it waits (for a list of apps, for a file to be looked
 * for) and then goes on. So a call that changes something on this PC, or starts something, looks at the signal first
 * and does nothing once it has been given: whatever a stopped step finds when its wait is over, it changes nothing.
 */
import type { BeforeHandoff, CommandServices } from '../../commands/types';

/** What is an object with keys: the options of a call, which a model never wrote but a command may have left out. */
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The calls of each service that change something or start something. The reads (a list, a time, a forecast) go on.
 * Those that return a promise refuse with one, and the others throw, as the call that they stand for would fail.
 */
export const GUARDED_CALLS = {
  system: {
    async: [
      'launchApp',
      'closeApp',
      'openSettingsPage',
      'lockWorkstation',
      'emptyRecycleBin',
      'power',
      'setDarkMode',
      'takeScreenshot',
      'setVolume',
      'adjustVolume',
      'setMuted',
      'restoreVolume',
      'setBrightness',
      'pressMediaKey',
    ],
    sync: [],
  },
  ui: {
    async: ['openExternal'],
    sync: [
      'openSettings',
      'openDashboard',
      'closeSettings',
      'openCircleToSearch',
      'startCapture',
      'openCaptureStudio',
      'startDictation',
      'copyToClipboard',
    ],
  },
  notes: { async: [], sync: ['add', 'deleteLast', 'clear'] },
  timers: { async: [], sync: ['startTimer', 'schedule', 'cancel', 'cancelAll'] },
} as const;

type GiveTheSignal = (args: readonly unknown[], signal: AbortSignal) => unknown[];

/**
 * The calls that are told the signal as well, so that they look at it again at their own last moment before they
 * start something or end something, or end the helper that they started when it aborts, and how it is given to each: the
 * last argument for a program that is launched and for a helper or a program that changes something, and a field of the
 * options for a program that is closed.
 */
const LAST_ARGUMENT: GiveTheSignal = (args, signal) => [...args, signal];
const GIVEN_THE_SIGNAL: ReadonlyMap<string, GiveTheSignal> = new Map<string, GiveTheSignal>([
  ['launchApp', LAST_ARGUMENT],
  ['openSettingsPage', LAST_ARGUMENT],
  ['lockWorkstation', LAST_ARGUMENT],
  ['emptyRecycleBin', LAST_ARGUMENT],
  ['power', LAST_ARGUMENT],
  ['setDarkMode', LAST_ARGUMENT],
  ['takeScreenshot', LAST_ARGUMENT],
  ['setVolume', LAST_ARGUMENT],
  ['adjustVolume', LAST_ARGUMENT],
  ['setMuted', LAST_ARGUMENT],
  ['restoreVolume', LAST_ARGUMENT],
  ['setBrightness', LAST_ARGUMENT],
  ['pressMediaKey', LAST_ARGUMENT],
  [
    'closeApp',
    ([query, options], signal) => [query, { ...(isRecord(options) ? options : {}), signal }],
  ],
]);

/** What a refused call fails with: the reason of the stop, which is an Error as the stop of a task makes it. */
const stopOf = (signal: AbortSignal): Error =>
  signal.reason instanceof Error
    ? signal.reason
    : new Error('The task was stopped.', { cause: signal.reason });

function guard<T extends object>(
  target: T,
  calls: { readonly async: readonly string[]; readonly sync: readonly string[] },
  signal: AbortSignal,
  lastWords: Readonly<Record<string, BeforeHandoff>> = {},
): T {
  const asynchronous: ReadonlySet<string> = new Set(calls.async);
  const synchronous: ReadonlySet<string> = new Set(calls.sync);
  return new Proxy(target, {
    get(object, key) {
      const value: unknown = Reflect.get(object, key, object);
      if (typeof key !== 'string' || typeof value !== 'function') return value;
      const later = asynchronous.has(key);
      if (!later && !synchronous.has(key)) return value;
      const call = value as (...args: unknown[]) => unknown;
      const lastWord = Object.hasOwn(lastWords, key) ? lastWords[key] : undefined;
      if (later && lastWord !== undefined) {
        // The step's own last word, asked as the last thing before the call: a no does not make the call, and says that
        // nothing was done as the call does (false). A stop that came while it was awaited is in time still.
        return async (...args: unknown[]): Promise<unknown> => {
          if (signal.aborted) throw stopOf(signal);
          if (!(await lastWord())) return false;
          if (signal.aborted) throw stopOf(signal);
          return call.apply(object, args);
        };
      }
      return (...args: unknown[]): unknown => {
        if (signal.aborted) {
          if (later) return Promise.reject(stopOf(signal));
          throw stopOf(signal);
        }
        const given = GIVEN_THE_SIGNAL.get(key);
        return call.apply(object, given === undefined ? args : given(args, signal));
      };
    },
  });
}

/**
 * `beforeHandoff` is the last word of a step that was allowed for the program that Windows opens something in: it is
 * asked as the last thing before an address is handed to Windows, and a no hands nothing over.
 */
export function guardServices(
  services: CommandServices,
  signal: AbortSignal,
  beforeHandoff?: BeforeHandoff,
): CommandServices {
  return {
    ...services,
    system: guard(services.system, GUARDED_CALLS.system, signal),
    ui: guard(
      services.ui,
      GUARDED_CALLS.ui,
      signal,
      beforeHandoff === undefined ? {} : { openExternal: beforeHandoff },
    ),
    notes: guard(services.notes, GUARDED_CALLS.notes, signal),
    timers: guard(services.timers, GUARDED_CALLS.timers, signal),
  };
}
