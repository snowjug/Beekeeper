import { globalShortcut } from 'electron';
import { failureForLog } from '@shared/failure';
import {
  formatAccelerator,
  isTypingCombo,
  parseAccelerator,
  suggestAlternative,
  toElectronAccelerator,
} from '@shared/hotkeys';
import type { HotkeyId, HotkeySetResult, HotkeyStatus } from '@shared/ipc/types';
import type { Logger } from '@shared/logger';
import type { Notice } from './notifier';
import type { SettingsStore } from './services/settingsStore';

const IDS: readonly HotkeyId[] = ['assistant', 'circle', 'capture', 'dictation'];

const LABELS: Record<HotkeyId, string> = {
  assistant: 'the assistant',
  circle: 'Circle to Search',
  capture: 'Capture Studio',
  dictation: 'dictation',
};

/** What is said when a shortcut could not be had: without it, its keys do nothing and say nothing. With `before`, only one that was had then is told. */
export function takenNotice(
  status: HotkeyStatus,
  onClick: () => void,
  before?: HotkeyStatus,
): Notice | null {
  const taken = IDS.filter(
    (id) => !status[id].registered && (before === undefined || before[id].registered),
  ).map((id) => status[id].accelerator);
  if (taken.length === 0) return null;
  return {
    title: 'Shortcut not working',
    body: `Another app uses ${taken.join(', ')}. Click to change.`,
    kind: 'essential',
    onClick,
  };
}

export interface HotkeyManagerDeps {
  settings: SettingsStore;
  logger: Logger;
  trigger: (id: HotkeyId) => void;
}

interface Entry {
  accelerator: string;
  registered: boolean;
  error?: string;
}

/**
 * Registers the global hotkeys (spec 4.1 / 4.5 / 4.7): detects conflicts with other apps, suggests
 * a free alternative, restores the previous binding when a change fails, and re-registers after
 * sleep/resume or screen unlock.
 */
export class HotkeyManager {
  private readonly entries = new Map<HotkeyId, Entry>();
  /** The shortcuts were registered from the settings once, and have not been let go of since: `reconcile` has something to reconcile. */
  private started = false;

  constructor(private readonly deps: HotkeyManagerDeps) {}

  /** Registers both hotkeys from settings and reports the outcome. */
  registerAll(): HotkeyStatus {
    const configured = this.deps.settings.get().hotkeys;
    this.started = true;
    for (const id of IDS) this.apply(id, configured[id]);
    return this.status();
  }

  status(): HotkeyStatus {
    const configured = this.deps.settings.get().hotkeys;
    const read = (id: HotkeyId): HotkeyStatus[HotkeyId] => {
      const entry = this.entries.get(id);
      const accelerator = entry?.accelerator ?? configured[id];
      return {
        accelerator,
        registered: entry?.registered ?? false,
        ...(entry?.error ? { error: entry.error } : {}),
      };
    };
    return Object.fromEntries(IDS.map((id) => [id, read(id)])) as HotkeyStatus;
  }

  /** Re-registers everything (resume from sleep, session unlock, display changes). */
  refresh(): HotkeyStatus {
    this.release();
    return this.registerAll();
  }

  /**
   * Makes what is registered what the settings say, for each shortcut that differs, and leaves alone the ones that are as they say (a change that `set` made is registered already): the settings could not be read when the shortcuts
   * were registered at the start (a program had their file open), so that the defaults were, and they are read now. Nothing is done before the shortcuts were registered once, or after they were let go of for good.
   */
  reconcile(): HotkeyStatus {
    if (!this.started) return this.status();
    const configured = this.deps.settings.get().hotkeys;
    const changed = IDS.filter((id) => this.entries.get(id)?.accelerator !== configured[id]);
    // Every one that differs is let go of before any is registered: of two that the settings swapped, the first would find its combination still held by the second.
    for (const id of changed) this.unregister(id);
    for (const id of changed) this.apply(id, configured[id]);
    return this.status();
  }

  set(id: HotkeyId, requested: string): HotkeySetResult {
    const parsed = parseAccelerator(requested);
    if (!parsed) {
      return {
        ok: false,
        reason: 'invalid',
        message: 'Use at least one modifier (Ctrl, Alt, Shift or Win) plus one key.',
      };
    }
    if (isTypingCombo(parsed)) {
      return {
        ok: false,
        reason: 'reserved',
        message: 'Shift plus a letter or digit would interfere with typing. Add Ctrl or Alt.',
      };
    }

    const accelerator = formatAccelerator(parsed);
    const current = this.status();
    const taken = IDS.map((other) => current[other].accelerator);
    const clash = IDS.find(
      (other) =>
        other !== id && current[other].accelerator.toLowerCase() === accelerator.toLowerCase(),
    );
    if (clash) {
      return this.conflict(`${accelerator} is already used for ${LABELS[clash]}.`, taken);
    }

    const previous = this.entries.get(id);
    this.unregister(id);
    if (this.apply(id, accelerator)) {
      try {
        this.deps.settings.setHotkey(id, accelerator);
      } catch (error) {
        // The settings refused the change (their file is locked): what is in place is not what is kept. The new combination is let go of and the one that worked is put back, so that what the user is told
        // (that it failed) is what is so, and the shortcut that they had still works.
        this.unregister(id);
        if (previous?.registered) this.apply(id, previous.accelerator);
        throw error;
      }
      return { ok: true, accelerator };
    }

    // Restore what worked before so the user is never left without a hotkey.
    if (previous?.registered) this.apply(id, previous.accelerator);
    return this.conflict(`${accelerator} is already in use by another application.`, [
      accelerator,
      ...taken,
    ]);
  }

  dispose(): void {
    this.started = false;
    this.release();
  }

  /**
   * Lets go of the shortcuts that this manager registered, and of no other: the registry of Electron is the whole app's, and the Esc that
   * cancels a dictation, for one, is registered in it by the dictation.
   */
  private release(): void {
    for (const id of IDS) this.unregister(id);
    this.entries.clear();
  }

  private conflict(message: string, taken: string[]): HotkeySetResult {
    const suggestion = this.firstFreeAlternative(taken);
    return {
      ok: false,
      reason: 'conflict',
      message: suggestion ? `${message} Try ${suggestion}.` : message,
      ...(suggestion ? { suggestion } : {}),
    };
  }

  private firstFreeAlternative(taken: string[]): string | undefined {
    const skip = [...taken];
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const candidate = suggestAlternative(skip);
      if (!candidate) return undefined;
      if (this.probe(candidate)) return candidate;
      skip.push(candidate);
    }
    return undefined;
  }

  /** True when the combination is currently free (registers and immediately releases it). */
  private probe(accelerator: string): boolean {
    const electronAccelerator = toElectronAccelerator(accelerator);
    if (!electronAccelerator) return false;
    try {
      const free = globalShortcut.register(electronAccelerator, () => undefined);
      if (free) globalShortcut.unregister(electronAccelerator);
      return free;
    } catch {
      return false;
    }
  }

  private apply(id: HotkeyId, accelerator: string): boolean {
    const electronAccelerator = toElectronAccelerator(accelerator);
    if (!electronAccelerator) {
      this.entries.set(id, { accelerator, registered: false, error: 'Invalid shortcut' });
      return false;
    }
    let ok = false;
    try {
      ok = globalShortcut.register(electronAccelerator, () => this.deps.trigger(id));
    } catch (error) {
      this.deps.logger.warn(`Hotkey ${accelerator} threw while registering`, failureForLog(error));
    }
    this.entries.set(id, {
      accelerator,
      registered: ok,
      ...(ok ? {} : { error: 'Already in use by another application' }),
    });
    if (!ok) this.deps.logger.warn(`Hotkey ${accelerator} (${id}) could not be registered`);
    return ok;
  }

  private unregister(id: HotkeyId): void {
    const entry = this.entries.get(id);
    if (!entry?.registered) return;
    const electronAccelerator = toElectronAccelerator(entry.accelerator);
    if (electronAccelerator) globalShortcut.unregister(electronAccelerator);
    this.entries.delete(id);
  }
}
