/**
 * What plays: stop, next and previous are pressed as the media keys, with SendInput, which Windows hands to the player that
 * has the media session. Play and pause ask that session itself (media-session.ps1), as their key only toggles.
 */
import { isRecord } from './guards';
import { encodeEvents, INPUT_SIZE, bindWin32Input, type Win32Input } from './inputInjector';
import type { PowerShellRunner } from './powershell';
import { SystemError, type MediaAction, type SystemApi } from './types';
import { loadKoffi, type KoffiLoader } from './win32';

const VIRTUAL_KEY: Readonly<Record<Exclude<MediaAction, 'play' | 'pause'>, number>> = {
  stop: 0xb2,
  next: 0xb0,
  previous: 0xb1,
};

/** Media keys are extended keys. */
const KEYEVENTF_EXTENDEDKEY = 0x0001;
const KEYEVENTF_KEYUP = 0x0002;

export interface MediaOptions {
  runner: PowerShellRunner;
  /** Default: this machine's. */
  platform?: string;
  /** Default: the real koffi. */
  load?: KoffiLoader;
}

export function createMediaApi(options: MediaOptions): Pick<SystemApi, 'controlMedia'> {
  let input: Promise<Win32Input> | null = null;
  return {
    async controlMedia(action, signal) {
      if ((options.platform ?? process.platform) !== 'win32') {
        throw new SystemError('unsupported', 'Media controls need Windows.');
      }
      signal?.throwIfAborted();
      if (action === 'play' || action === 'pause') {
        const reply = await options.runner.run(
          'media-session',
          { Action: action },
          signal === undefined ? {} : { signal },
        );
        if (isRecord(reply) && reply['done'] === true) return 'done';
        return isRecord(reply) && reply['reason'] === 'none' ? 'nothing' : 'refused';
      }
      input ??= (options.load ?? loadKoffi)().then(bindWin32Input);
      const win32 = await input;
      signal?.throwIfAborted();
      const vk = VIRTUAL_KEY[action];
      const events = [
        { vk, scan: 0, flags: KEYEVENTF_EXTENDEDKEY },
        { vk, scan: 0, flags: KEYEVENTF_EXTENDEDKEY | KEYEVENTF_KEYUP },
      ];
      const sent = win32.sendInput(events.length, encodeEvents(events), INPUT_SIZE);
      if (sent < events.length) {
        // A key that went down is let go of, so that no key is left pressed.
        if (sent === 1) win32.sendInput(1, encodeEvents(events.slice(1)), INPUT_SIZE);
        throw new SystemError('failed', 'Windows did not take the key.');
      }
      return 'done';
    },
  };
}
