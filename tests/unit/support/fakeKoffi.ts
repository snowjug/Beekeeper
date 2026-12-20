import type { KoffiLike } from '@main/system/win32';

/** What GetAsyncKeyState says for a key that is down (the high bit of a 16-bit value, so a negative number) and for one that is up. */
export const DOWN = -32768;
export const UP = 0;

/** koffi as the two functions of user32 are bound through it: `SendInput` is the one that records what is sent. */
export function fakeKoffi(states: Readonly<Record<number, number>>) {
  const sent: { count: number; inputs: Buffer; size: number }[] = [];
  const libraries: string[] = [];
  const koffi: KoffiLike = {
    load: (library) => {
      libraries.push(library);
      return {
        func: (definition) =>
          definition.includes('SendInput')
            ? (count: number, inputs: Buffer, size: number) => {
                sent.push({ count, inputs, size });
                return count;
              }
            : (vk: number) => states[vk] ?? UP,
      };
    },
  };
  return { koffi, sent, libraries };
}
