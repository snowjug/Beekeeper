import { describe, expect, it } from 'vitest';
import { readLimitedText } from '@main/ai/responseBody';
import { lazyBody } from './support';

const bodyOf = (...pieces: string[]): ReadableStream<Uint8Array> =>
  lazyBody(pieces.length, (index) => pieces[index] ?? '').body;

describe('the text of a body, up to a limit', () => {
  it('is all of a body that is shorter than the limit, however it is cut into pieces', async () => {
    expect(await readLimitedText(bodyOf('{"er', 'ror":', ' "x"}'), 100)).toBe('{"error": "x"}');
    expect(await readLimitedText(bodyOf('é', 'à'), 100)).toBe('éà');
  });

  it('is nothing for a response that has no body', async () => {
    expect(await readLimitedText(null, 100)).toBe('');
  });

  it('is the first bytes of a longer body, though they come in one piece', async () => {
    expect(await readLimitedText(bodyOf('abcdefghij'), 4)).toBe('abcd');
  });

  it('is exactly the limit when the pieces add up to it, and does not ask for another', async () => {
    const { body, state } = lazyBody(10, () => 'abcd');
    expect(await readLimitedText(body, 8)).toBe('abcdabcd');
    expect(state.made).toBeLessThanOrEqual(3);
    expect(state.cancelled).toBe(true);
  });

  it('fails when the body breaks off before the limit, for the caller to say what that means', async () => {
    const broken = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new TypeError('terminated'));
      },
    });
    await expect(readLimitedText(broken, 100)).rejects.toThrow('terminated');
  });
});
