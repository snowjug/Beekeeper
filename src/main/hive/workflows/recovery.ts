/**
 * What a step of a workflow that did not work may be recovered by (LE-10), by the rule that the screen holds to (DR-10): only what can happen twice without doing anything twice is done once more by
 * itself. A setting that is given as a number or as a name (the volume, the brightness, dark or light) and a page of Windows Settings are the same after two times as after one, and a look changes
 * nothing. Everything else (a step up or down, a switch from dark to light or back, an app or a site that is opened, a note, a timer, an alarm, a reminder) is not done again, for it could happen twice.
 */
export function repeatable(tool: string, args: Readonly<Record<string, unknown>>): boolean {
  switch (tool) {
    case 'set_volume':
      return ['set', 'mute', 'unmute', 'get'].includes(String(args['action']));
    case 'set_brightness':
      return args['action'] === 'set' || args['action'] === 'get';
    case 'set_dark_mode':
      return args['mode'] === 'dark' || args['mode'] === 'light';
    case 'open_windows_settings':
    case 'calculate':
    case 'convert_units':
    case 'get_time':
      return true;
    default:
      return false;
  }
}

/** How long is waited before a step that did not work is tried again: what fails for a moment (a tool that did not answer, a program that was busy) has time to be over. */
export const RETRY_AFTER_MS = 2_000;

/** Waits, and no longer than until the signal ends. */
export function pause(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done);
  });
}
