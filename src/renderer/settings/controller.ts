import { failureForLog } from '@shared/failure';
import type { Bridge } from '@shared/ipc/bridge';
import type { InvokeInput } from '@shared/ipc/schemas';
import type {
  AiTestResult,
  HotkeyId,
  HotkeySetResult,
  SpeechState,
  ToastEvent,
} from '@shared/ipc/types';
import type { SettingsPatch, SettingsView } from '@shared/settings';
import type { SpeechPackId } from '@shared/speech/packs';
import { showToast } from '@renderer/components/Toast';
import { createLookKeeper, lookOf } from '@renderer/lib/appearance';
import { friendlyError } from './lib/errors';
import { sectionMeta, type SettingsPage } from './lib/nav';
import { deepEqual, isNoopPatch, settingsOf } from './lib/patch';
import { createSettingsStore, reconcile, type SettingsState, type SettingsStore } from './store';

export type SettingsBridge = Bridge<'settings'>;
/** The services Beekeeper connects to by itself, which have a connection test. */
export type SecretName = InvokeInput<'ai:test'>['service'];
/** The name of any key in the key store: those, and the key of each language-model provider. */
export type KeyName = InvokeInput<'ai:setKey'>['name'];

/** What became of a change made with `save`: it was saved, or this is what the page tells the user. */
export type SaveResult = { saved: true } | { saved: false; message: string };

const SPEECH_UNAVAILABLE = 'On-device speech is not available right now.';
const DRIVE_UNAVAILABLE = 'The state of the screen engine could not be read right now.';
const NOT_SAVED =
  'Beekeeper could not save that setting. Look at the switch for what it is now, and try again in a moment.';

/** The theme of the first paint, before the window has asked how the interface looks. */
export function applyTheme(theme: 'light' | 'dark'): void {
  document.documentElement.dataset['theme'] = theme;
}

/** A pack that is moving or ready no longer needs the message of an earlier refused request. */
function pruneRefusals(
  errors: SettingsState['packErrors'],
  speech: SpeechState,
): SettingsState['packErrors'] {
  const kept: SettingsState['packErrors'] = {};
  for (const [pack, message] of Object.entries(errors) as Array<[SpeechPackId, string]>) {
    const state = speech.packs[pack]?.state;
    if (state === 'missing' || state === 'error') kept[pack] = message;
  }
  return kept;
}

/** `failures` without the words about `settings`; the very same object when there are none, so that nothing that reads it is drawn again. */
function without(
  failures: SettingsState['saveFailures'],
  settings: readonly string[],
): SettingsState['saveFailures'] {
  if (!settings.some((setting) => Object.hasOwn(failures, setting))) return failures;
  const kept = { ...failures };
  for (const setting of settings) delete kept[setting];
  return kept;
}

/**
 * Everything the settings window does with the main process. Sections only talk to this class (and
 * read its store), which keeps them thin and lets tests drive the whole window with a fake bridge.
 */
export class SettingsController {
  readonly store: SettingsStore;
  private nextPatchId = 1;
  private readonly pending = new Set<Promise<void>>();
  /** The id (of `begin`) of the newest change of each setting (`memory.enabled`): a change that a newer one overtook does not keep its words. */
  private readonly newest = new Map<string, number>();
  /** How many times the state of the screen engine was asked: an answer that comes after a later ask is not taken. */
  private driveReads = 0;
  /** Paints the newest of the looks (the theme and the accent) that the window is told. */
  private readonly keepLook = createLookKeeper();
  /** How many things that a stop ends are under way for the pages now: Esc stops while there is one. */
  private stoppable = 0;
  private readonly stopKey = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || event.isComposing) return;
    // Esc is taken here: it does not leave full screen as well (`useFullScreen`).
    event.preventDefault();
    this.stopEverything();
  };

  constructor(
    readonly bridge: SettingsBridge,
    store: SettingsStore = createSettingsStore(),
  ) {
    this.store = store;
  }

  /** Subscribes to main-process events and loads the first data. Returns the cleanup function. */
  start(): () => void {
    const { bridge, store } = this;
    const offs = [
      bridge.on('settings:changed', (view) => this.confirm(view)),
      bridge.on('theme:changed', (look) => void this.keepLook(look)),
      bridge.on('settings:navigate', ({ section }) => this.navigate(section)),
      bridge.on('updates:state', (updates) => store.setState({ updates })),
      bridge.on('voice:modelProgress', (model) => store.setState({ model })),
      bridge.on('speech:state', (speech) => this.applySpeech(speech)),
      bridge.on('drive:status', (drive) => store.setState({ drive, driveError: null })),
      bridge.on('voice:wakeStatus', (wake) => store.setState({ wake })),
      bridge.on('toast:show', (toast) => this.showMainToast(toast)),
    ];
    const onFocus = (): void => void this.refreshHotkeys();
    window.addEventListener('focus', onFocus);
    void this.load();
    return () => {
      for (const off of offs) off();
      window.removeEventListener('focus', onFocus);
    };
  }

  /** Loads the settings (blocking the page) and everything else (filling in as it arrives). */
  async load(): Promise<void> {
    const { bridge, store } = this;
    store.setState({ phase: 'loading', loadError: null });
    void this.syncInfo();
    void this.refreshHotkeys();
    void this.refreshSpeech();
    void this.refreshDrive();
    void bridge
      .invoke('voice:modelStatus')
      .then((model) => store.setState({ model }))
      .catch((error: unknown) => this.report('voice:modelStatus', error));
    void bridge
      .invoke('updates:state')
      .then((updates) => store.setState({ updates }))
      .catch((error: unknown) => this.report('updates:state', error));
    try {
      const view = await bridge.invoke('settings:get');
      store.setState((state) => ({
        phase: 'ready',
        loadError: null,
        committed: view,
        view: reconcile(view, state.inflight),
      }));
    } catch (error) {
      this.report('settings:get', error, 'error');
      store.setState({
        phase: 'error',
        loadError: friendlyError(error, 'Beekeeper could not read your settings.'),
      });
    }
  }

  navigate(section: SettingsPage): void {
    this.store.setState({ section });
  }

  /**
   * Applies a minimal patch at once (optimistic) and reconciles with the confirmed view. When the
   * main process rejects it the change is rolled back and an error toast explains why.
   */
  async update(patch: SettingsPatch): Promise<boolean> {
    const current = this.store.getState().view;
    if (current === null) return false;
    if (isNoopPatch(current, patch)) return true;

    const id = this.begin(patch);
    const request = this.track(this.bridge.invoke('settings:update', patch));
    try {
      this.settle(id, await request);
      if (patch.general?.theme !== undefined) void this.syncInfo();
      return true;
    } catch (error) {
      this.settle(id);
      this.report('settings:update', error);
      showToast({
        title: 'Could not save that setting',
        message: friendlyError(error, 'Your previous value was kept. Try again in a moment.'),
        tone: 'error',
      });
      return false;
    }
  }

  /**
   * Like `update`, for a switch that the main process applies at once and then writes to the disk, and refuses when the write fails
   * (the memory, Guardian, privacy): that change holds until Beekeeper is started again, so a refusal is not a rollback. The window
   * shows what the main process has (it is asked). The words of the refusal are kept by the setting (`saveFailures`) for the page to say
   * next to the switch whenever it is open, said once in a toast when the page that made the change is no longer the open one, and
   * given back. A change that the window already shows is not sent (there is nothing to change), unless `again` says to send it: after a refusal the main process has the change in memory and
   * the window shows it, and only another request makes it write what it holds (the page asks again for the change whose words it still says).
   */
  save(patch: SettingsPatch, options: { again?: boolean } = {}): Promise<SaveResult> {
    return this.track(this.saving(patch, options.again === true));
  }

  private async saving(patch: SettingsPatch, again: boolean): Promise<SaveResult> {
    const current = this.store.getState().view;
    if (current === null || (!again && isNoopPatch(current, patch))) return { saved: true };

    const page = this.store.getState().section;
    const id = this.begin(patch);
    try {
      this.settle(id, await this.bridge.invoke('settings:update', patch));
      return { saved: true };
    } catch (error) {
      this.report('settings:update', error);
      const message = friendlyError(error, NOT_SAVED);
      try {
        this.settle(id, await this.bridge.invoke('settings:get'));
      } catch (readError) {
        this.report('settings:get', readError);
        this.settle(id);
      }
      this.keepFailure(patch, id, message, page);
      return { saved: false, message };
    }
  }

  /**
   * Keeps the words of a change that was not saved. When the page that made the change is no longer the open one nobody is looking at
   * the switch, so they are also said once in a toast that stays until it is dismissed. A change that a later one of the same setting
   * overtook says nothing: the later one has the last word.
   */
  private keepFailure(patch: SettingsPatch, id: number, message: string, page: SettingsPage): void {
    const settings = settingsOf(patch).filter((setting) => this.newest.get(setting) === id);
    if (settings.length === 0) return;
    this.store.setState((state) => {
      const saveFailures = { ...state.saveFailures };
      for (const setting of settings) saveFailures[setting] = message;
      return { saveFailures };
    });
    if (this.store.getState().section === page) return;
    showToast({
      title: `Could not save a change on the ${sectionMeta(page).label} page`,
      message,
      tone: 'error',
      durationMs: 0,
    });
  }

  /** Resolves once every change made so far has been confirmed or rolled back. */
  async flush(): Promise<void> {
    await Promise.all([...this.pending]);
  }

  /** Runs `task`; a failure becomes an error toast (never an unhandled rejection). */
  async run<T>(
    failure: string,
    task: (bridge: SettingsBridge) => Promise<T>,
  ): Promise<T | undefined> {
    try {
      return await task(this.bridge);
    } catch (error) {
      this.report(failure, error);
      showToast({
        title: failure,
        message: friendlyError(error, 'Try again in a moment.'),
        tone: 'error',
      });
      return undefined;
    }
  }

  async setHotkey(id: HotkeyId, accelerator: string): Promise<HotkeySetResult> {
    const result = await this.bridge.invoke('hotkeys:set', { id, accelerator });
    void this.refreshHotkeys();
    return result;
  }

  async refreshHotkeys(): Promise<void> {
    try {
      this.store.setState({ hotkeys: await this.bridge.invoke('hotkeys:status') });
    } catch (error) {
      this.report('hotkeys:status', error);
    }
  }

  /** Stores an API key in the main process. Rejects with the main process' explanation. */
  async setKey(name: KeyName, value: string): Promise<void> {
    this.confirm(await this.bridge.invoke('ai:setKey', { name, value }));
  }

  async clearKey(name: KeyName): Promise<void> {
    this.confirm(await this.bridge.invoke('ai:clearKey', { name }));
  }

  /** Tests the saved Azure settings. A failing handler becomes a friendly "could not run" result. */
  async testService(service: SecretName): Promise<AiTestResult> {
    await this.flush();
    try {
      return await this.bridge.invoke('ai:test', { service });
    } catch (error) {
      this.report(`ai:test:${service}`, error);
      return { ok: false, message: 'Could not run the test. Please try again in a moment.' };
    }
  }

  /** Tests one language-model provider with a tiny question; a failing handler reads as a friendly result. */
  async testProvider(id: string): Promise<AiTestResult> {
    await this.flush();
    try {
      return await this.bridge.invoke('ai:testProvider', { id });
    } catch (error) {
      this.report(`ai:testProvider:${id}`, error);
      return { ok: false, message: 'Could not run the test. Please try again in a moment.' };
    }
  }

  async checkForUpdates(): Promise<void> {
    this.store.setState({ updates: { status: 'checking' } });
    try {
      this.store.setState({ updates: await this.bridge.invoke('updates:check') });
    } catch (error) {
      this.report('updates:check', error);
      this.store.setState({
        updates: {
          status: 'error',
          message: friendlyError(error, 'Could not check for updates. Are you online?'),
        },
      });
    }
  }

  async ensureModel(): Promise<void> {
    const model = await this.run('Could not start the download', (bridge) =>
      bridge.invoke('voice:modelEnsure'),
    );
    if (model) this.store.setState({ model });
  }

  async cancelModel(): Promise<void> {
    const model = await this.run('Could not cancel the download', (bridge) =>
      bridge.invoke('voice:modelCancel'),
    );
    if (model) this.store.setState({ model });
  }

  async removeModel(): Promise<void> {
    const model = await this.run('Could not remove the voice model', (bridge) =>
      bridge.invoke('voice:modelRemove'),
    );
    if (model) this.store.setState({ model });
  }

  /** Reads which on-device speech packs are installed. Failing leaves a friendly reason in the store. */
  async refreshSpeech(): Promise<void> {
    try {
      this.applySpeech(await this.bridge.invoke('speech:status'));
    } catch (error) {
      this.report('speech:status', error);
      this.store.setState({ speechError: friendlyError(error, SPEECH_UNAVAILABLE) });
    }
  }

  /** Starts (or resumes) the download of a speech pack; a refusal is kept per pack for its card. */
  async ensurePack(pack: SpeechPackId): Promise<void> {
    this.setPackError(pack, null);
    try {
      this.applySpeech(await this.bridge.invoke('speech:ensurePack', { pack }));
    } catch (error) {
      this.report('speech:ensurePack', error);
      this.setPackError(
        pack,
        friendlyError(error, 'The download could not be started. Try again in a moment.'),
      );
    }
  }

  async cancelPack(pack: SpeechPackId): Promise<void> {
    this.setPackError(pack, null);
    try {
      this.applySpeech(await this.bridge.invoke('speech:cancelPack', { pack }));
    } catch (error) {
      this.report('speech:cancelPack', error);
      this.setPackError(pack, friendlyError(error, 'The download could not be cancelled.'));
    }
  }

  async removePack(pack: SpeechPackId): Promise<void> {
    this.setPackError(pack, null);
    try {
      this.applySpeech(await this.bridge.invoke('speech:removePack', { pack }));
    } catch (error) {
      this.report('speech:removePack', error);
      this.setPackError(pack, friendlyError(error, 'The files could not be removed.'));
    }
  }

  /** Reads whether the screen engine is downloaded. Failing leaves a friendly reason in the store. */
  async refreshDrive(): Promise<void> {
    this.driveReads += 1;
    const mine = this.driveReads;
    try {
      const drive = await this.bridge.invoke('drive:status');
      if (mine === this.driveReads) this.store.setState({ drive, driveError: null });
    } catch (error) {
      if (mine !== this.driveReads) return;
      this.report('drive:status', error);
      // What was read before is not known to be true any more: the card says that its state cannot be read, and offers to
      // try again, also when what was read before was that nothing is downloaded.
      this.store.setState({ drive: null, driveError: friendlyError(error, DRIVE_UNAVAILABLE) });
    }
  }

  /** Starts the download of the screen engine; the progress comes as events. */
  async installDrive(): Promise<void> {
    await this.driveRequest(
      'drive:install',
      'The download could not be started. Try again in a moment.',
    );
  }

  async cancelDrive(): Promise<void> {
    await this.driveRequest('drive:cancel', 'The download could not be cancelled.');
  }

  async removeDrive(): Promise<void> {
    await this.driveRequest('drive:remove', 'The screen engine could not be removed.');
  }

  /** Opens an https link in the default browser (the main process validates it). */
  async openExternal(url: string): Promise<void> {
    const opened = await this.run('Could not open the link', (bridge) =>
      bridge.invoke('app:openExternal', { url }),
    );
    if (opened === false) {
      showToast({ title: 'Could not open the link', message: url, tone: 'error' });
    }
  }

  async copyText(text: string, what: string): Promise<void> {
    const copied = await this.run('Could not copy to the clipboard', async (bridge) => {
      await bridge.invoke('app:copyText', { text });
      return true;
    });
    if (copied) showToast({ title: `${what} copied`, tone: 'success', durationMs: 2500 });
  }

  /**
   * Esc stops while something that a stop ends is under way for a page (a draft being asked for, changes being put back), whichever page is shown now: the Esc of the bar does not reach this window.
   * Says how to let go of it, once it is over.
   */
  stopWithEscape(): () => void {
    if (this.stoppable === 0) window.addEventListener('keydown', this.stopKey);
    this.stoppable += 1;
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      this.stoppable -= 1;
      if (this.stoppable === 0) window.removeEventListener('keydown', this.stopKey);
    };
  }

  /** A stop, as Esc in the bar is. A stop that could not end all that it reached is said, for something may still be running. */
  stopEverything(): void {
    void this.bridge.invoke('guardian:stop').then(
      (result) => {
        if (!result.incomplete) return;
        showToast({
          title: 'Not everything could be stopped',
          message:
            'Something may still be running. Press Stop again, and if it stays, restart Beekeeper.',
          tone: 'warning',
          durationMs: 10_000,
        });
      },
      (error: unknown) => this.report('guardian:stop', error),
    );
  }

  /**
   * Writes a line to the main-process log: what kind of failure it was, and no word of it. The message of an error can
   * hold what was typed, a name or a path, and the log stays on the disk.
   */
  report(scope: string, error: unknown, level: 'warn' | 'error' = 'warn'): void {
    void this.bridge
      .invoke('app:log', {
        level,
        scope: `settings:${scope}`.slice(0, 40),
        message: failureForLog(error),
      })
      .catch(() => undefined);
  }

  private async driveRequest(
    channel: 'drive:install' | 'drive:cancel' | 'drive:remove',
    refused: string,
  ): Promise<void> {
    this.store.setState({ driveError: null });
    try {
      this.store.setState({ drive: await this.bridge.invoke(channel) });
    } catch (error) {
      this.report(channel, error);
      this.store.setState({ driveError: friendlyError(error, refused) });
    }
  }

  private async syncInfo(): Promise<void> {
    try {
      const info = await this.bridge.invoke('app:info');
      this.store.setState({ info });
      this.keepLook(lookOf(info));
    } catch (error) {
      this.report('app:info', error);
    }
  }

  private applySpeech(speech: SpeechState): void {
    this.store.setState((state) => ({
      speech,
      speechError: null,
      packErrors: pruneRefusals(state.packErrors, speech),
    }));
  }

  private setPackError(pack: SpeechPackId, message: string | null): void {
    this.store.setState((state) => {
      const packErrors = { ...state.packErrors };
      if (message === null) delete packErrors[pack];
      else packErrors[pack] = message;
      return { packErrors };
    });
  }

  /** A confirmed view from the main process (event or response). */
  private confirm(view: SettingsView): void {
    const previous = this.store.getState().committed;
    this.store.setState((state) => ({
      committed: view,
      view: reconcile(view, state.inflight),
    }));
    if (previous && !deepEqual(previous.hotkeys, view.hotkeys)) void this.refreshHotkeys();
  }

  /**
   * Shows a change before the main process has answered; `settle` takes it back, or makes it the confirmed view. The change is the
   * newest of the settings that it holds, and the words of an earlier failure of them are taken away.
   */
  private begin(patch: SettingsPatch): number {
    const id = this.nextPatchId++;
    const settings = settingsOf(patch);
    for (const setting of settings) this.newest.set(setting, id);
    this.store.setState((state) => ({
      ...this.withInflight(state.committed, [...state.inflight, { id, patch }]),
      saveFailures: without(state.saveFailures, settings),
    }));
    return id;
  }

  private withInflight(
    committed: SettingsView | null,
    inflight: SettingsState['inflight'],
  ): Pick<SettingsState, 'inflight' | 'view'> {
    return { inflight, view: reconcile(committed, inflight) };
  }

  private settle(id: number, confirmed?: SettingsView): void {
    this.store.setState((state) => {
      const committed = confirmed ?? state.committed;
      const inflight = state.inflight.filter((entry) => entry.id !== id);
      return { committed, ...this.withInflight(committed, inflight) };
    });
  }

  private track<T>(request: Promise<T>): Promise<T> {
    const settled = request.then(
      () => undefined,
      () => undefined,
    );
    this.pending.add(settled);
    void settled.then(() => this.pending.delete(settled));
    return request;
  }

  private showMainToast(toast: ToastEvent): void {
    const installs = toast.action?.id === 'install-update';
    showToast({
      title: toast.title,
      tone: toast.tone,
      durationMs: installs ? 0 : 5000,
      ...(toast.message ? { message: toast.message } : {}),
      ...(installs && toast.action
        ? {
            action: {
              label: toast.action.label,
              onClick: () => {
                void this.run('Could not restart Beekeeper', (bridge) =>
                  bridge.invoke('updates:install'),
                );
              },
            },
          }
        : {}),
    });
  }
}
