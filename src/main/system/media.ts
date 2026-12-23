/**
 * The media keys (play or pause, stop, next, previous), pressed with SendInput as a keyboard presses them: Windows hands
 * them to the player that has the media session. Loaded at the first press.
 */
import { encodeEvents, INPUT_SIZE, bindWin32Input, type Win32Input } from './inputInjector';
import { SystemError, type MediaKey, type SystemApi } from './types';
import { loadKoffi, type KoffiLoader } from './win32';

const VIRTUAL_KEY: Readonly<Record<MediaKey, number>> = {
  'play-pause': 0xb3,
  stop: 0xb2,
  next: 0xb0,
  previous: 0xb1,
};

/** Media keys are extended keys. */
const KEYEVENTF_EXTENDEDKEY = 0x0001;
const KEYEVENTF_KEYUP = 0x0002;

export interface MediaKeysOptions {
  /** Default: this machine's. */
  platform?: string;
  /** Default: the real koffi. */
  load?: KoffiLoader;
}

export function createMediaApi(options: MediaKeysOptions = {}): Pick<SystemApi, 'pressMediaKey'> {
  let input: Promise<Win32Input> | null = null;
  return {
    async pressMediaKey(key, signal) {
      if ((options.platform ?? process.platform) !== 'win32') {
        throw new SystemError('unsupported', 'Media keys need Windows.');
      }
      input ??= (options.load ?? loadKoffi)().then(bindWin32Input);
      const win32 = await input;
      signal?.throwIfAborted();
      const vk = VIRTUAL_KEY[key];
      const events = [
        { vk, scan: 0, flags: KEYEVENTF_EXTENDEDKEY },
        { vk, scan: 0, flags: KEYEVENTF_EXTENDEDKEY | KEYEVENTF_KEYUP },
      ];
      if (win32.sendInput(events.length, encodeEvents(events), INPUT_SIZE) < events.length) {
        throw new SystemError('failed', 'Windows did not take the key.');
      }
    },
  };
}
