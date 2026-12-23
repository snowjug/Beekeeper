import { describe, expect, it, vi } from 'vitest';
import { INPUT_SIZE } from '@main/system/inputInjector';
import { createMediaApi } from '@main/system/media';
import type { PowerShellRunner } from '@main/system/powershell';
import { fakeKoffi } from '../../support/fakeKoffi';

/** The virtual key and the flags of each INPUT of a batch. */
const eventsOf = (inputs: Buffer) =>
  Array.from({ length: inputs.length / INPUT_SIZE }, (_, index) => ({
    vk: inputs.readUInt16LE(index * INPUT_SIZE + 8),
    flags: inputs.readUInt32LE(index * INPUT_SIZE + 12),
  }));

const media = (platform = 'win32', reply: unknown = { done: true }, taken?: number) => {
  const run = vi.fn<PowerShellRunner['run']>(() => Promise.resolve(reply));
  const { koffi, sent } = fakeKoffi({}, taken);
  const api = createMediaApi({ platform, load: () => Promise.resolve(koffi), runner: { run } });
  return { api, run, sent };
};

describe('the media controls', () => {
  it.each([
    ['stop', 0xb2],
    ['next', 0xb0],
    ['previous', 0xb1],
  ] as const)('presses and lets go of the %s key, as an extended key', async (action, vk) => {
    const { api, sent, run } = media();
    expect(await api.controlMedia(action)).toBe('done');
    expect(sent).toHaveLength(1);
    expect(eventsOf(sent[0]!.inputs)).toEqual([
      { vk, flags: 1 },
      { vk, flags: 3 },
    ]);
    expect(run).not.toHaveBeenCalled();
  });

  it.each(['play', 'pause'] as const)(
    'asks the media session to %s, and presses no key, which would only toggle',
    async (action) => {
      const { api, run, sent } = media();
      expect(await api.controlMedia(action)).toBe('done');
      expect(run).toHaveBeenCalledWith('media-session', { Action: action }, {});
      expect(sent).toEqual([]);
      const none = media('win32', { done: false, reason: 'none' });
      expect(await none.api.controlMedia(action)).toBe('nothing');
      expect(await media('win32', { done: false }).api.controlMedia(action)).toBe('refused');
    },
  );

  it('lets go of a key that Windows took only the press of, and does nothing after a stop or on another system', async () => {
    const half = media('win32', null, 1);
    await expect(half.api.controlMedia('next')).rejects.toThrow('did not take');
    expect(half.sent).toHaveLength(2);
    expect(eventsOf(half.sent[1]!.inputs)).toEqual([{ vk: 0xb0, flags: 3 }]);
    await expect(media('win32', null, 0).api.controlMedia('next')).rejects.toThrow('did not take');

    const { api, run, sent } = media();
    await expect(api.controlMedia('next', AbortSignal.abort())).rejects.toThrow();
    await expect(api.controlMedia('pause', AbortSignal.abort())).rejects.toThrow();
    await expect(media('linux').api.controlMedia('next')).rejects.toThrow('Windows');
    expect(sent).toEqual([]);
    expect(run).not.toHaveBeenCalled();
  });
});
