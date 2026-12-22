import type { AppLogger } from './logging';
import type { AiService } from './ai/aiService';
import type { AppPaths } from './paths';
import type { AppearanceState } from './appearance';
import type { AssistantService } from './assistant/assistantService';
import type { SpeechActivity } from './assistant/speechActivity';
import type { CircleWindowController } from './circle/windowController';
import type { WakeWordController } from './wake/controller';
import type { AuditLog } from './guardian/audit';
import type { HiveActivity } from './hive/monitor/activity';
import type { EmergencyStop } from './guardian/stop';
import type { ConfirmationServiceImpl } from './services/confirmation';
import type { HistoryServiceImpl } from './services/history';
import type { ModelManager } from './services/modelManager';
import type { SecureKeys } from './services/secureKeys';
import type { SettingsStore } from './services/settingsStore';
import type { TimersServiceImpl } from './services/timers';
import type { NotesService } from './commands/types';
import type { HotkeyManager } from './hotkeys';
import type { TrayController } from './tray';
import type { UpdateController } from './updater';
import type { AssistantController } from './windows/assistantController';
import type { EdgeGlowController } from './windows/edgeGlow';
import type { WindowManager } from './windows/manager';
import type { WindowOpeners } from './windows/openers';
import type { SettingsView } from '@shared/settings';
import type { TrayStateMachine } from './trayState';

/** Everything the IPC handlers and feature modules share. Built once in bootstrap(). */
export interface AppContext {
  paths: AppPaths;
  logger: AppLogger;
  dev: boolean;
  packaged: boolean;
  /** True when running the portable build (no auto-update, no install location). */
  portable: boolean;
  settings: SettingsStore;
  keys: SecureKeys;
  windows: WindowManager;
  /** How the interface looks (the scheme and the accent), as the windows are told of it. */
  appearance: AppearanceState;
  openers: WindowOpeners;
  assistant: AssistantController;
  assistantService: AssistantService;
  edgeGlow: EdgeGlowController;
  circle: CircleWindowController;
  ai: AiService;
  wake: WakeWordController;
  tray: TrayController;
  trayState: TrayStateMachine;
  hotkeys: HotkeyManager;
  history: HistoryServiceImpl;
  /** How the tasks of the Queen went (AG-16), kept for the session; "Clear history" forgets it with the history. */
  hiveActivity: Pick<HiveActivity, 'clear' | 'kept'>;
  notes: NotesService;
  timers: TimersServiceImpl;
  confirmations: ConfirmationServiceImpl;
  /** The emergency stop: Esc, "stop" and the Stop buttons all end up here. */
  stop: EmergencyStop;
  /** Whether the bar is speaking, as it tells: what a stop that interrupts speech counts. */
  speech: SpeechActivity;
  /** Guardian's audit log, opened on first use. */
  audit: () => AuditLog;
  models: ModelManager;
  updates: UpdateController;
  /** The whole settings view. The router and the window manager give each window the part of it that its page reads. */
  settingsView: () => SettingsView;
  quit: () => void;
}
