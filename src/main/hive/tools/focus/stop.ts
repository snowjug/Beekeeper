/**
 * What an emergency stop does to focus mode (TO-16). Keeping windows out of the way is the one thing that focus does to the PC, so it is what a stop ends; the notices that are held and the time are not
 * Beekeeper acting on the PC, and the focus goes on. Three things that are called a stop are not said to it: Esc (which is also how the bar is closed), the words that only close the bar or quiet it ("close",
 * "never mind", "be quiet": `dismissal`), and the program quitting (focus ends with it).
 */
import type { StoppableOperation } from '../../../guardian/stop';
import { STOP_OPERATIONS } from '../../../guardian/stopReport';
import type { Focus } from './service';

export function focusStop(focus: Pick<Focus, 'stopKeeping'>): StoppableOperation {
  return {
    id: STOP_OPERATIONS.focus,
    cancel: (source, context) =>
      source !== 'esc' &&
      source !== 'shutdown' &&
      context?.dismissal !== true &&
      focus.stopKeeping()
        ? 1
        : 0,
  };
}
