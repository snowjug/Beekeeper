/**
 * IPC channel allow-lists (WHO may call/receive WHAT). Contains no runtime dependencies on purpose:
 * sandboxed preload scripts import this file to refuse unknown channels, and tree-shaking keeps zod
 * out of their bundles. Payload schemas live in ./schemas.ts and must cover every channel here.
 */
import type { WindowRole } from '../windows';
import { CLIPBOARD_INVOKE } from './areas/clipboard.channels';
import { CONTEXT_INVOKE } from './areas/context.channels';
import { DEVELOPER_INVOKE } from './areas/developer.channels';
import { DICTATION_EVENTS, DICTATION_INVOKE } from './areas/dictation.channels';
import { DOCTOR_EVENTS, DOCTOR_INVOKE } from './areas/doctor.channels';
import { DRIVE_EVENTS, DRIVE_INVOKE } from './areas/drive.channels';
import { FOCUS_EVENTS, FOCUS_INVOKE } from './areas/focus.channels';
import { GUARDIAN_EVENTS, GUARDIAN_INVOKE } from './areas/guardian.channels';
import { HIVE_EVENTS, HIVE_INVOKE, HIVE_PICTURE_EVENTS } from './areas/hive.channels';
import { HISTORY_EVENTS, HISTORY_INVOKE } from './areas/history.channels';
import { LEARNED_EVENTS, LEARNED_INVOKE } from './areas/learned.channels';
import { LIVE_EVENTS, LIVE_INVOKE } from './areas/live.channels';
import { MEMORY_EVENTS, MEMORY_INVOKE } from './areas/memory.channels';
import { PALETTE_EVENTS, PALETTE_INVOKE } from './areas/palette.channels';
import { PLUGINS_INVOKE } from './areas/plugins.channels';
import { SPEECH_EVENTS, SPEECH_INVOKE } from './areas/speech.channels';
import { STUDIO_EVENTS, STUDIO_INVOKE } from './areas/studio.channels';
import { SUGGESTIONS_EVENTS, SUGGESTIONS_INVOKE } from './areas/suggestions.channels';
import { WORKFLOWS_EVENTS, WORKFLOWS_INVOKE } from './areas/workflows.channels';
import { WORKSPACES_EVENTS, WORKSPACES_INVOKE } from './areas/workspaces.channels';

type Roles = readonly WindowRole[];

const ALL = [
  'assistant',
  'circle',
  'edgeGlow',
  'settings',
  'onboarding',
  'worker',
  'studio',
  'pin',
  'dictation',
] as const;
const UI = ['assistant', 'circle', 'settings', 'onboarding'] as const;
const SETTINGS_UI = ['settings', 'onboarding'] as const;
/** The windows whose page reads the settings (see settingsViews.ts): no other is given them, nor told that they changed. */
const SETTINGS_READERS = ['assistant', 'circle', 'studio', 'onboarding', 'settings'] as const;

/** renderer -> main (ipcRenderer.invoke / ipcMain.handle) */
export const INVOKE_CHANNELS = {
  ...SPEECH_INVOKE,
  ...STUDIO_INVOKE,
  ...DICTATION_INVOKE,
  ...GUARDIAN_INVOKE,
  ...HIVE_INVOKE,
  ...DRIVE_INVOKE,
  ...MEMORY_INVOKE,
  ...LEARNED_INVOKE,
  ...SUGGESTIONS_INVOKE,
  ...HISTORY_INVOKE,
  ...WORKFLOWS_INVOKE,
  ...CLIPBOARD_INVOKE,
  ...WORKSPACES_INVOKE,
  ...FOCUS_INVOKE,
  ...PALETTE_INVOKE,
  ...DOCTOR_INVOKE,
  ...DEVELOPER_INVOKE,
  ...PLUGINS_INVOKE,
  ...LIVE_INVOKE,
  ...CONTEXT_INVOKE,

  // app
  'app:info': ALL,
  'app:log': ALL,
  'app:openExternal': UI,
  'app:copyText': ['assistant', 'circle', 'settings'],
  'os:openMicSettings': ['assistant', 'settings', 'onboarding'],

  // settings & hotkeys
  'settings:get': SETTINGS_READERS,
  'settings:update': SETTINGS_UI,
  'hotkeys:status': ['assistant', 'settings', 'onboarding'],
  'hotkeys:set': ['settings'],

  // windows
  'window:openSettings': ['assistant', 'circle', 'studio'],
  'window:openOnboarding': ['settings'],
  'window:closeSelf': ['settings', 'onboarding', 'circle'],
  /** Puts the window of Settings into full screen or takes it out, and says which it is in (UX-10). Settings only. */
  'window:fullScreen': ['settings'],

  // assistant bar
  'assistant:submit': ['assistant'],
  'assistant:readsAsStop': ['assistant'],
  'assistant:awaitsAnswer': ['assistant'],
  'assistant:confirm': ['assistant'],
  'assistant:cancelPending': ['assistant'],
  'assistant:cardAction': ['assistant'],
  'assistant:setPinned': ['assistant'],
  'assistant:setSpeaking': ['assistant'],
  'assistant:close': ['assistant'],
  'assistant:hidden': ['assistant'],
  'assistant:history': ['assistant', 'settings'],
  'assistant:clearHistory': ['assistant', 'settings'],
  'assistant:recall': ['assistant'],
  'assistant:timers': ['assistant'],
  'assistant:cancelTimer': ['assistant'],
  'assistant:stopStream': ['assistant'],

  // edge glow
  'glow:set': ['assistant'],

  // voice
  'voice:modelStatus': ['assistant', 'onboarding', 'settings', 'worker'],
  'voice:modelEnsure': ['assistant', 'onboarding', 'settings'],
  'voice:modelCancel': ['assistant', 'onboarding', 'settings'],
  'voice:modelRemove': ['settings'],
  'voice:micActive': ['assistant', 'worker'],
  'voice:wakeDetected': ['worker'],
  'voice:workerStatus': ['worker'],

  // Azure (optional)
  'ai:setKey': ['settings'],
  'ai:clearKey': ['settings'],
  'ai:test': ['settings'],
  'ai:testProvider': ['settings'],
  'ai:usage': ['settings'],
  'ai:clearUsage': ['settings'],
  'ai:speechToken': ['assistant'],

  // circle to search
  'circle:getSession': ['circle'],
  'circle:ready': ['circle'],
  'circle:ocr': ['circle'],
  'circle:tap': ['circle'],
  'circle:copyImage': ['circle'],
  'circle:saveImage': ['circle'],
  'circle:searchImage': ['circle'],
  'circle:openText': ['circle'],
  'circle:smartAction': ['circle'],
  'circle:askAi': ['circle'],
  'circle:stopAi': ['circle'],
  'circle:translate': ['circle'],
  'circle:stopTranslate': ['circle'],
  'circle:close': ['circle'],

  // privacy / maintenance / updates / onboarding
  'privacy:clearNotes': ['settings'],
  'privacy:openLogs': ['settings'],
  'updates:check': ['settings', 'assistant'],
  'updates:install': ['settings', 'assistant'],
  'updates:state': ['settings', 'assistant'],
  'onboarding:finish': ['onboarding'],
} as const satisfies Record<string, Roles>;

/** main -> renderer (webContents.send / ipcRenderer.on) */
export const EVENT_CHANNELS = {
  ...SPEECH_EVENTS,
  ...STUDIO_EVENTS,
  ...DICTATION_EVENTS,
  ...GUARDIAN_EVENTS,
  ...HIVE_EVENTS,
  ...DRIVE_EVENTS,
  ...MEMORY_EVENTS,
  ...LEARNED_EVENTS,
  ...SUGGESTIONS_EVENTS,
  ...HISTORY_EVENTS,
  ...WORKFLOWS_EVENTS,
  ...FOCUS_EVENTS,
  ...PALETTE_EVENTS,
  ...WORKSPACES_EVENTS,
  ...LIVE_EVENTS,
  ...DOCTOR_EVENTS,

  'theme:changed': ALL,
  'settings:changed': SETTINGS_READERS,
  'settings:navigate': ['settings'],
  /** The window of Settings went into full screen or came out of it, by F11 or anything else. */
  'window:fullScreenChanged': ['settings'],
  'assistant:show': ['assistant'],
  'assistant:hide': ['assistant'],
  'assistant:startListening': ['assistant'],
  'assistant:stopListening': ['assistant'],
  'assistant:stopSpeaking': ['assistant'],
  'assistant:stream': ['assistant'],
  'assistant:timerFired': ['assistant'],
  'assistant:cardUpdate': ['assistant'],

  'toast:show': ['assistant', 'settings'],
  'updates:state': ['settings', 'assistant'],

  'voice:modelProgress': ['assistant', 'onboarding', 'settings'],
  'voice:wakeStatus': ['settings', 'onboarding'],
  'worker:config': ['worker'],
  'worker:setPaused': ['worker'],

  'glow:state': ['edgeGlow'],

  'circle:session': ['circle'],
  'circle:cancel': ['circle'],
  'circle:aiChunk': ['circle'],
} as const satisfies Record<string, Roles>;

export type InvokeChannel = keyof typeof INVOKE_CHANNELS;
export type EventChannel = keyof typeof EVENT_CHANNELS;

type ChannelsFor<R extends WindowRole, Map extends Record<string, Roles>> = {
  [K in keyof Map]: R extends Map[K][number] ? K : never;
}[keyof Map];

export type InvokeChannelFor<R extends WindowRole> = ChannelsFor<R, typeof INVOKE_CHANNELS>;
export type EventChannelFor<R extends WindowRole> = ChannelsFor<R, typeof EVENT_CHANNELS>;

export function isInvokeChannel(value: unknown): value is InvokeChannel {
  return typeof value === 'string' && Object.hasOwn(INVOKE_CHANNELS, value);
}

export function isEventChannel(value: unknown): value is EventChannel {
  return typeof value === 'string' && Object.hasOwn(EVENT_CHANNELS, value);
}

export function canInvoke(role: WindowRole, channel: string): channel is InvokeChannel {
  return isInvokeChannel(channel) && (INVOKE_CHANNELS[channel] as Roles).includes(role);
}

export function canReceive(role: WindowRole, channel: string): channel is EventChannel {
  return isEventChannel(channel) && (EVENT_CHANNELS[channel] as Roles).includes(role);
}

const PICTURE_EVENTS: ReadonlySet<string> = new Set<string>(HIVE_PICTURE_EVENTS);

/**
 * Whether what comes on an event before any page listens is kept for the first page that does (the preload does so, so that a hotkey pressed while a page starts is not lost). It is not for an event
 * that tells a whole picture, which the page asks for when it opens: an older picture that was kept may hold what has been made private or cleared since, and would be shown for a moment.
 */
export function keepsBacklog(channel: string): boolean {
  return !PICTURE_EVENTS.has(channel);
}
