/**
 * What the adapter of TO-18 says of a window of a program that runs as administrator: keys that are sent to it from a program that does not are dropped by Windows, so nothing is pasted into it then.
 */
import { describe, expect, it } from 'vitest';
import { createPasteTarget, type Win32PasteTarget } from '@main/system/pasteTarget';

const SELF = -1;

/** A PC where Beekeeper is, or is not, run as administrator, with programs by their pid: whether each is elevated, null when its token cannot be read. A pid that is not listed cannot be opened. */
function target(selfElevated: boolean, programs: Record<number, boolean | null>) {
  const windows = {
    openProcess: (_access: number, _inherit: number, pid: number) => (pid in programs ? pid : 0),
    openProcessToken: (process: number, _access: number, token: number[]) => {
      const elevated = process === SELF ? selfElevated : programs[process];
      if (elevated === null || elevated === undefined) return 0;
      token[0] = elevated ? 2 : 1;
      return 1;
    },
    getTokenInformation: (token: number, _class: number, info: Buffer) => {
      info.writeUInt32LE(token === 2 ? 1 : 0, 0);
      return 1;
    },
    closeHandle: () => 1,
    getCurrentProcess: () => SELF,
  };
  return createPasteTarget({ windows } as unknown as Win32PasteTarget);
}

const PROGRAMS = { 10: true, 11: false, 12: null };

describe('a window of a program that runs as administrator (TO-18)', () => {
  it('is not pasted into while Beekeeper does not, nor is one that will not say', () => {
    const pasting = target(false, PROGRAMS);
    expect([10, 11, 12, 13].map((pid) => pasting.blocksInput({ pid }))).toEqual([
      true,
      false,
      true,
      true,
    ]);
  });

  it('can be pasted into by a Beekeeper that is itself run as administrator', () => {
    const pasting = target(true, PROGRAMS);
    expect([10, 11, 12].map((pid) => pasting.blocksInput({ pid }))).toEqual([false, false, false]);
  });
});
