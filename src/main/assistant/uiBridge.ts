import { clipboard, shell } from 'electron';
import { failureForLog } from '@shared/failure';
import type { Logger } from '@shared/logger';
import { parseSafeExternalUrl } from '@shared/url';
import type { UiBridge } from '../commands/types';
import type { EmergencyStop } from '../guardian/stop';
import { pendingCounts } from '../guardian/stopReport';
import type { WindowManager } from '../windows/manager';
import type { WindowOpeners } from '../windows/openers';
import type { AssistantService } from './assistantService';

export interface UiBridgeDeps {
  windows: WindowManager;
  openers: WindowOpeners;
  /** The emergency stop: "stop" cancels pending confirmations and streamed answers through it. */
  stop: Pick<EmergencyStop, 'trigger'>;
  /** Late-bound: the assistant service is created after the services that contain this bridge. */
  getAssistant: () => AssistantService;
  startCircle: () => void;
  startCapture: (source: 'hotkey' | 'voice' | 'tray' | 'ui') => void;
  openCaptureStudio: (shot: {
    path: string;
    width: number;
    height: number;
    display?: number;
  }) => void;
  startDictation: () => void;
  logger: Logger;
}

/** What commands may ask the application shell to do. */
export function createUiBridge(deps: UiBridgeDeps): UiBridge {
  return {
    openSettings(section) {
      deps.openers.openSettings(section);
    },
    openDashboard() {
      deps.openers.openDashboard();
    },
    closeSettings() {
      if (deps.windows.get('settings')?.isVisible() !== true) return false;
      deps.openers.close('settings');
      return true;
    },
    openCircleToSearch() {
      deps.startCircle();
    },
    startCapture(source = 'voice') {
      deps.startCapture(source);
    },
    openCaptureStudio(shot) {
      deps.openCaptureStudio(shot);
    },
    startDictation() {
      deps.startDictation();
    },
    stopSpeaking() {
      deps.windows.send('assistant', 'assistant:stopSpeaking', {});
    },
    cancelPending(options) {
      const result = deps.stop.trigger(
        'voice',
        options?.dismissal === true ? { dismissal: true } : undefined,
      );
      // The command closes the bar with the stop: what the stop could not end is told in a notice.
      deps.getAssistant().tellOfIncompleteStop(result);
      return pendingCounts(result);
    },
    copyToClipboard(text) {
      void clipboard
        .writeText(text)
        .catch((error: unknown) =>
          deps.logger.warn('Clipboard write failed:', failureForLog(error)),
        );
    },
    getLastAnswerText() {
      return deps.getAssistant().getLastAnswerText();
    },
    async openExternal(url) {
      const safe = parseSafeExternalUrl(url);
      if (!safe) {
        deps.logger.warn('Refused to open a non-http(s) URL');
        return false;
      }
      try {
        await shell.openExternal(safe.href);
        return true;
      } catch (error) {
        // The address may be a search, which carries what was asked for: the error that Electron gives repeats it.
        deps.logger.warn('shell.openExternal failed:', failureForLog(error));
        return false;
      }
    },
  };
}
