import { createStore, type StoreApi } from 'zustand';
import type { EngineStatus } from '@shared/hive/engine';
import type {
  AppInfo,
  HotkeyStatus,
  SpeechState,
  UpdateState,
  VoiceModelState,
  WorkerStatus,
} from '@shared/ipc/types';
import type { SettingsPatch, SettingsView } from '@shared/settings';
import type { SpeechPackId } from '@shared/speech/packs';
import { DEFAULT_SECTION, type SettingsPage } from './lib/nav';
import { applyPatch } from './lib/patch';

export type LoadPhase = 'loading' | 'ready' | 'error';

/** A change the user made that the main process has not confirmed yet. */
export interface InflightPatch {
  id: number;
  patch: SettingsPatch;
}

export interface SettingsState {
  phase: LoadPhase;
  loadError: string | null;
  /** What the main process last confirmed. */
  committed: SettingsView | null;
  inflight: readonly InflightPatch[];
  /** `committed` with every in-flight patch applied on top: what the UI renders (optimistic). */
  view: SettingsView | null;
  info: AppInfo | null;
  hotkeys: HotkeyStatus | null;
  updates: UpdateState;
  model: VoiceModelState | null;
  /** On-device speech packs (natural voice, Whisper); null until the status was read. */
  speech: SpeechState | null;
  /** Why the speech status could not be read; null while it is known or still loading. */
  speechError: string | null;
  /** Friendly reason the main process refused a pack action (start, cancel or remove). */
  packErrors: Partial<Record<SpeechPackId, string>>;
  /**
   * Why the last change of a setting that restricts (the memory, Guardian, the privacy settings) was not saved to the disk, by the
   * setting (`memory.enabled`). The change holds for this session; the words stay until that setting is changed again.
   */
  saveFailures: Readonly<Record<string, string>>;
  /** The screen engine (DeskDive) that tasks use to work the screen; null until its state was read. */
  drive: EngineStatus | null;
  /** Why the screen engine's state could not be read, or why the last request about it was refused. */
  driveError: string | null;
  /** Latest report of the wake-word worker; null until it has reported once. */
  wake: WorkerStatus | null;
  /** The main process runs a health check of the PC doctor page: it goes on while the page is left, so the button stays busy (c-wire 211304 F2). */
  healthCheckUnderWay: boolean;
  section: SettingsPage;
}

export type SettingsStore = StoreApi<SettingsState>;

export function reconcile(
  committed: SettingsView | null,
  inflight: readonly InflightPatch[],
): SettingsView | null {
  if (committed === null) return null;
  return inflight.reduce((view, entry) => applyPatch(view, entry.patch), committed);
}

export function createSettingsStore(section: SettingsPage = DEFAULT_SECTION): SettingsStore {
  return createStore<SettingsState>()(() => ({
    phase: 'loading',
    loadError: null,
    committed: null,
    inflight: [],
    view: null,
    info: null,
    hotkeys: null,
    updates: { status: 'idle' },
    model: null,
    speech: null,
    speechError: null,
    packErrors: {},
    saveFailures: {},
    drive: null,
    driveError: null,
    wake: null,
    healthCheckUnderWay: false,
    section,
  }));
}
