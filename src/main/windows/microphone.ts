/**
 * The microphone switch (Settings > Guardian, GU-01) as the main process holds it. A page that was allowed to record keeps
 * its stream until it lets go of it, whatever it was told, and a page may be faulty or taken over: what may hold the
 * microphone is destroyed, which ends its capture. The windows that only record (the wake word, the dictation pill) are
 * destroyed when they exist. The ones that do more (the bar, Settings, the welcome window) are destroyed when they were
 * given the microphone, and made again without it.
 */
import type { ToastEvent } from '@shared/ipc/types';
import type { WindowRole } from '@shared/windows';

/** The windows whose pages record: the only ones that are given the microphone, and so the ones that a revocation looks at. */
const MICROPHONE_ROLES: ReadonlySet<WindowRole> = new Set<WindowRole>([
  'assistant',
  'worker',
  'dictation',
  'settings',
  'onboarding',
]);

export const recordsSound = (role: WindowRole | null): boolean =>
  role !== null && MICROPHONE_ROLES.has(role);

/** The pages that were given the microphone, by the id of their contents (an id is never used again). */
export class MicrophoneGrants {
  private readonly ids = new Set<number>();

  add(contentsId: number): void {
    this.ids.add(contentsId);
  }

  has(contentsId: number): boolean {
    return this.ids.has(contentsId);
  }
}

export interface RevokeMicrophoneDeps {
  windows: {
    get(role: WindowRole): { webContents: { id: number } } | undefined;
    destroy(role: WindowRole): void;
    send(role: 'settings', channel: 'toast:show', toast: ToastEvent): void;
  };
  grants: Pick<MicrophoneGrants, 'has'>;
  assistant: { hideImmediately(): boolean; preload(): void };
  openers: { openSettings(section: 'guardian'): void; openOnboarding(): void };
  /** What shows that something listens: a page that is destroyed cannot turn it off. */
  glow: { hideImmediately(): boolean };
  tray: { setMicActive(active: boolean): void };
  /** The settings that switched it off, written to the disk; `notSaved` is what Settings says when they could not be. */
  settings: { flush(): Promise<boolean> };
  notSaved: string;
}

export function revokeMicrophone({
  windows,
  grants,
  assistant,
  openers,
  glow,
  tray,
  settings,
  notSaved,
}: RevokeMicrophoneDeps): void {
  const given = (role: WindowRole): boolean => {
    const win = windows.get(role);
    return win !== undefined && grants.has(win.webContents.id);
  };
  const bar = given('assistant');
  const settingsPage = given('settings');
  const welcome = given('onboarding');

  // All are destroyed before any is made again: what records ends before anything else can go wrong.
  windows.destroy('worker');
  windows.destroy('dictation');
  if (bar) {
    assistant.hideImmediately();
    windows.destroy('assistant');
  }
  if (settingsPage) windows.destroy('settings');
  if (welcome) windows.destroy('onboarding');
  glow.hideImmediately();
  tray.setMicActive(false);

  // The bar is made again at once, hidden, so that the shortcut still shows it quickly.
  if (bar) assistant.preload();
  if (welcome) openers.openOnboarding();
  if (settingsPage) {
    openers.openSettings('guardian');
    // The page that asked is gone, and with it the answer that would say that the switch could not be saved (c-win 105537 F2): the one that was made again says it.
    void settings.flush().then((saved) => {
      if (saved) return;
      windows.send('settings', 'toast:show', {
        title: 'Could not save that setting',
        message: notSaved,
        tone: 'error',
      });
    });
  }
}
