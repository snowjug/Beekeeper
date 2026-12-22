/**
 * What the bar (its chip) and the page of Settings may ask of focus mode: where it stands, and to end it, and, of the settings window alone, which programs have a window (for the picker of the list of programs).
 * The router has checked by now that the window is one that may ask and that the call carries nothing. Ending is the person's own button, and is never held back by the switch or by read-only mode. What crosses
 * is where focus stands and when it ends: no name of a program and no word of a notice.
 */
import type { FocusProgramsListing, FocusView } from '@shared/hive/tools/focus/ipc';
import type { IpcRouter } from '../../../ipc/router';
import type { Focus, FocusStatus } from './service';

/** How long a look at the windows for the picker may take. */
const LOOK_MS = 5_000;

/** What a window is told of focus: where it stands, and when it ends. */
export function focusView(status: FocusStatus): FocusView {
  return status.active
    ? { active: true, endsAt: status.endsAt, keeping: status.keeping }
    : { active: false };
}

export interface FocusHandlerDeps {
  router: Pick<IpcRouter, 'handle'>;
  focus: Pick<Focus, 'status' | 'end' | 'programs'>;
}

export function registerFocusHandlers({ router, focus }: FocusHandlerDeps): void {
  router.handle('focus:status', (): FocusView => focusView(focus.status()));
  router.handle('focus:end', (): FocusView => {
    focus.end('user');
    return focusView(focus.status());
  });
  router.handle('focus:programs', (): Promise<FocusProgramsListing> =>
    focus.programs(AbortSignal.timeout(LOOK_MS)),
  );
}
