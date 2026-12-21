/**
 * The smart clipboard history (TO-04) put together for the everyday tools: what it needs from the PC (`ClipboardDeps`, handed in by `app.ts`) and the settings that its switches and rules are read
 * from. The history looks at the settings again at every look, so that a switch takes effect at once.
 */
import type { AppRef } from '@shared/hive/tools/clipboard/capture';
import type { Logger } from '@shared/logger';
import type { Settings } from '@shared/settings';
import { createClipboardHistory, type ClipboardHistory, type ClipboardPolicy } from './history';
import type { ClipboardProbe, ClipboardStorage, ClipboardText, Every } from './ports';

/** What the history needs of the PC. Without it nothing is recorded and the commands say that the history is off. */
export interface ClipboardDeps {
  probe: ClipboardProbe;
  text: ClipboardText;
  /** The window in front. It never rejects. */
  foreground: () => Promise<AppRef | null>;
  /** The process of Beekeeper itself. */
  selfPid: number;
  /** A private session is on: nothing is recorded and nothing is shown. */
  isPrivate: () => boolean;
  every: Every;
  /** Where the history is kept when the user asks for that (sealed). Without it nothing is written. */
  storage?: ClipboardStorage;
  now?: () => number;
  newId: () => string;
  logger?: Logger;
}

/** What the history reads of the settings: its two switches, read-only mode and the rules of the user for apps. */
export function clipboardPolicy(settings: Settings): ClipboardPolicy {
  return {
    enabled: settings.tools.clipboardHistory,
    keepOnDisk: settings.tools.clipboardKeepOnDisk,
    readOnly: settings.guardian.readOnly,
    rules: settings.guardian.appRules,
  };
}

export function createClipboard(settings: () => Settings, deps: ClipboardDeps): ClipboardHistory {
  return createClipboardHistory({
    probe: deps.probe,
    text: deps.text,
    foreground: deps.foreground,
    selfPid: deps.selfPid,
    policy: () => clipboardPolicy(settings()),
    isPrivate: deps.isPrivate,
    every: deps.every,
    now: deps.now ?? Date.now,
    newId: deps.newId,
    ...(deps.storage === undefined ? {} : { storage: deps.storage }),
    ...(deps.logger === undefined ? {} : { logger: deps.logger }),
  });
}
