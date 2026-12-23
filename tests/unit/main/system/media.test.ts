import { describe, expect, it } from 'vitest';
import { INPUT_SIZE } from '@main/system/inputInjector';
import { createMediaApi } from '@main/system/media';
import { fakeKoffi } from '../../support/fakeKoffi';

/** The virtual key and the flags of each INPUT of a batch. */
const eventsOf = (inputs: Buffer) =>
  Array.from({ length: inputs.length / INPUT_SIZE }, (_, index) => ({
    vk: inputs.readUInt16LE(index * INPUT_SIZE + 8),
    flags: inputs.readUInt32LE(index * INPUT_SIZE + 12),
  }));

describe('the media keys', () => {
  it.each([
    ['play-pause', 0xb3],
    ['stop', 0xb2],
    ['next', 0xb0],
    ['previous', 0xb1],
  ] as const)('presses and lets go of the %s key, as an extended key', async (key, vk) => {
    const { koffi, sent } = fakeKoffi({});
    await createMediaApi({ platform: 'win32', load: () => Promise.resolve(koffi) }).pressMediaKey(
      key,
    );
    expect(sent).toHaveLength(1);
    expect(eventsOf(sent[0]!.inputs)).toEqual([
      { vk, flags: 1 },
      { vk, flags: 3 },
    ]);
  });

  it('says so when Windows takes no key, and presses none after a stop or on another system', async () => {
    const refused = fakeKoffi({}, 0);
    const api = (koffi: typeof refused.koffi, platform = 'win32') =>
      createMediaApi({ platform, load: () => Promise.resolve(koffi) });
    await expect(api(refused.koffi).pressMediaKey('next')).rejects.toThrow('did not take');

    const { koffi, sent } = fakeKoffi({});
    await expect(api(koffi).pressMediaKey('next', AbortSignal.abort())).rejects.toThrow();
    await expect(api(koffi, 'linux').pressMediaKey('next')).rejects.toThrow('Windows');
    expect(sent).toEqual([]);
  });
});
