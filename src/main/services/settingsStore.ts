import {
  applySettingsPatch,
  beesLeftOut,
  parseStoredSettings,
  DEFAULT_SETTINGS,
  type Settings,
  type SettingsPatch,
} from '@shared/settings';
import { silentLogger, type Logger } from '@shared/logger';
import { JsonStore } from './jsonStore';

export type SettingsListener = (next: Settings, previous: Settings) => void;

export interface SettingsStoreOptions {
  filePath: string;
  logger?: Logger;
  debounceMs?: number;
  /** How long before a write that failed is tried again (see `JsonStore`). */
  retryMs?: number;
}

/**
 * The settings that stand for a file that cannot be read now (a program has it open): nothing that the user kept is known, so what restricts is on until the file can be read (read-only
 * mode, no history, the questions kept on this PC, secrets hidden and sensitive programs blacked out, no microphone), everything that is off by default is off, and so is what the program does by itself on the network: it neither looks for updates
 * nor downloads them, as for a user whose saved settings say that it should not (c-cor aa44e55 F5). What is on by default and does nothing on the network and nothing by itself (a sound,
 * the voice of this PC, the studio that shows a capture) stays as it is. They cannot be changed (`StoreLockedError`), and they are replaced by the settings that the file holds, and the
 * listeners are told, as soon as it can be read (c-adv 095539 F1).
 */
export function lockedSettings(): Settings {
  const settings = structuredClone(DEFAULT_SETTINGS);
  return {
    ...settings,
    guardian: { ...settings.guardian, readOnly: true, hideSecrets: true, coverInCaptures: true },
    privacy: { ...settings.privacy, saveHistory: false },
    ai: { ...settings.ai, localOnly: true },
    updates: { ...settings.updates, autoUpdate: false },
    voice: { ...settings.voice, microphoneAllowed: false },
  };
}

/** Validated, persisted settings with change notifications ("apply live without restart"). */
export class SettingsStore {
  private readonly store: JsonStore<Settings>;
  private readonly listeners = new Set<SettingsListener>();

  constructor(options: SettingsStoreOptions) {
    const logger = options.logger ?? silentLogger;
    this.store = new JsonStore<Settings>({
      filePath: options.filePath,
      defaults: () => structuredClone(DEFAULT_SETTINGS),
      locked: lockedSettings,
      parse: (raw) => {
        // A bee that the user made and that is not well formed is left out when the file is read (AG-14): how many, and nothing of what was written in them.
        const left = beesLeftOut(raw);
        if (left > 0) {
          logger.warn(
            `${left} ${left === 1 ? 'bee' : 'bees'} of your own could not be read and ${left === 1 ? 'was' : 'were'} left out of the settings`,
          );
        }
        return parseStoredSettings(raw);
      },
      logger,
      ...(options.debounceMs === undefined ? {} : { debounceMs: options.debounceMs }),
      ...(options.retryMs === undefined ? {} : { retryMs: options.retryMs }),
    });
    // What was applied from the settings that stood for the file is applied again from the file's own.
    this.store.onRecovered((next, previous) => this.notify(next, previous));
  }

  get(): Settings {
    return this.store.get();
  }

  /** Merges a validated patch, persists it and notifies listeners once. */
  update(patch: SettingsPatch): Settings {
    const previous = this.store.get();
    const next = applySettingsPatch(previous, patch);
    this.commit(next, previous);
    return next;
  }

  /** Replaces one hotkey after the HotkeyManager registered it successfully. */
  setHotkey(id: keyof Settings['hotkeys'], accelerator: string): Settings {
    const previous = this.store.get();
    const next: Settings = { ...previous, hotkeys: { ...previous.hotkeys, [id]: accelerator } };
    this.commit(next, previous);
    return next;
  }

  onChange(listener: SettingsListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Writes what is waiting, and says whether what was changed before this call is on disk (see `JsonStore.flush`). Never throws. */
  flush(): Promise<boolean> {
    return this.store.flush();
  }

  flushSync(): void {
    this.store.flushSync();
  }

  private commit(next: Settings, previous: Settings): void {
    if (JSON.stringify(next) === JSON.stringify(previous)) return;
    this.store.set(next);
    this.notify(next, previous);
  }

  private notify(next: Settings, previous: Settings): void {
    for (const listener of this.listeners) {
      try {
        listener(next, previous);
      } catch {
        // A failing listener must not block the others or the save.
      }
    }
  }
}
