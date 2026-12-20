import type { SettingsViewFor } from '../settingsViews';
import type { SettingsPatchFor } from '../settingsWrites';
import type { WindowRole } from '../windows';
import type { EventChannelFor, InvokeChannel, InvokeChannelFor } from './channels';
import type {
  EventPayload,
  InvokeInput,
  InvokeOutput,
  SettingsViewEvent,
  SettingsViewInvoke,
} from './schemas';
import type { AppInfoFor } from './types';

/** What a window may send: a change of the settings is the fields that its page changes (see settingsWrites.ts), any other input as the channel takes it. */
type InputFor<R extends WindowRole, C extends InvokeChannel> = C extends 'settings:update'
  ? SettingsPatchFor<R>
  : InvokeInput<C>;

type InvokeArgs<R extends WindowRole, C extends InvokeChannel> = [InputFor<R, C>] extends [void]
  ? []
  : [input: InputFor<R, C>];

/** What a window is answered: the settings view comes as the part of it that the page of the window reads, and the app info without what only the settings window is told. */
type AnswerFor<R extends WindowRole, C extends InvokeChannel> = C extends SettingsViewInvoke
  ? SettingsViewFor<R>
  : C extends 'app:info'
    ? AppInfoFor<R>
    : InvokeOutput<C>;

type PayloadFor<R extends WindowRole, C extends EventChannelFor<R>> = C extends SettingsViewEvent
  ? SettingsViewFor<R>
  : EventPayload<C>;

/**
 * The typed API every renderer gets as `window.beekeeper`. Channel names are restricted at compile
 * time to the ones the window's role may use (and the preload enforces the same list at runtime).
 * The settings come as far as the role is given them (see settingsViews.ts), so that a page cannot read
 * a field that main does not hand to its window.
 */
export interface Bridge<R extends WindowRole> {
  readonly role: R;
  invoke<C extends InvokeChannelFor<R>>(
    channel: C,
    ...args: InvokeArgs<R, C>
  ): Promise<AnswerFor<R, C>>;
  on<C extends EventChannelFor<R>>(
    channel: C,
    listener: (payload: PayloadFor<R, C>) => void,
  ): () => void;
}
