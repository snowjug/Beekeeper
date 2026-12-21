import { describe, expect, it, vi } from 'vitest';
import { createFileFlagsPort, createLazyFileFlagsPort } from '@main/system/fileFlags';
import type { Win32Attributes } from '@main/system/attributes';
import type { KoffiLike } from '@main/system/win32';

const ARCHIVE = 0x20;
const HIDDEN = 0x2;
const SYSTEM = 0x4;
const DIRECTORY = 0x10;
const OFFLINE = 0x1000;
const RECALL_ON_OPEN = 0x40000;
const RECALL_ON_DATA_ACCESS = 0x400000;
const REPARSE_POINT = 0x400;
const PINNED = 0x80000;
const INVALID = 0xffffffff;

/** The raw call, answering by the path that it is given as Windows would: the path is UTF-16 ended by a zero. */
function windows(
  attributes: Record<string, number>,
): Win32Attributes & { paths: string[]; ended: boolean[] } {
  const paths: string[] = [];
  const ended: boolean[] = [];
  return {
    paths,
    ended,
    getFileAttributesW(path) {
      // Whether the last character is the zero that ends a string of Windows: without it the call reads on past the path.
      ended.push(path.length >= 2 && path.at(-1) === 0 && path.at(-2) === 0);
      const text = path.toString('utf16le').replace(/\0$/, '');
      paths.push(text);
      return attributes[text.toLowerCase()] ?? INVALID;
    },
  };
}

const flagsOf = async (attributes: number) =>
  createFileFlagsPort(windows({ '\\\\?\\c:\\docs\\a.docx': attributes })).flags('C:\\Docs\\a.docx');

describe('what Windows says of a file that the engine is about to move', () => {
  it.each([
    ['an ordinary file', ARCHIVE, { hidden: false, placeholder: false }],
    ['a file with no attribute at all', 0, { hidden: false, placeholder: false }],
    ['a hidden file', ARCHIVE | HIDDEN, { hidden: true, placeholder: false }],
    [
      'a file of the system, which Explorer shows and the engine does not touch',
      ARCHIVE | SYSTEM,
      { hidden: true, placeholder: false },
    ],
    [
      'a file of OneDrive that is on the cloud only',
      ARCHIVE | REPARSE_POINT | RECALL_ON_DATA_ACCESS,
      { hidden: false, placeholder: true },
    ],
    [
      'a file that is brought here when it is opened',
      ARCHIVE | RECALL_ON_OPEN,
      { hidden: false, placeholder: true },
    ],
    ['a file that is offline', ARCHIVE | OFFLINE, { hidden: false, placeholder: true }],
    [
      'a file of OneDrive that is here too, which is a file like any other',
      ARCHIVE | REPARSE_POINT | PINNED,
      { hidden: false, placeholder: false },
    ],
    ['a hidden placeholder', ARCHIVE | HIDDEN | OFFLINE, { hidden: true, placeholder: true }],
    ['a folder', DIRECTORY, { hidden: false, placeholder: false }],
  ] as const)('is told for %s', async (_what, attributes, flags) => {
    expect(await flagsOf(attributes)).toEqual(flags);
  });

  it('gives the path to Windows in its long form, as a string of two-byte characters ended by a zero', async () => {
    const raw = windows({});
    const port = createFileFlagsPort(raw);
    await port.flags('C:\\Users\\me\\Documents\\a.docx');
    await port.flags('\\\\server\\share\\b.docx');
    expect(raw.paths).toEqual([
      '\\\\?\\C:\\Users\\me\\Documents\\a.docx',
      '\\\\?\\UNC\\server\\share\\b.docx',
    ]);
    expect(raw.ended).toEqual([true, true]);
  });

  it('says nothing when Windows cannot say, and when the call fails', async () => {
    expect(await createFileFlagsPort(windows({})).flags('C:\\Docs\\gone.docx')).toBeNull();
    const failing = createFileFlagsPort({
      getFileAttributesW: () => {
        throw new Error('the call failed');
      },
    });
    expect(await failing.flags('C:\\Docs\\a.docx')).toBeNull();
  });
});

describe('the port of this PC', () => {
  it('loads the native module once, at the first question, and not at all off Windows', async () => {
    const load = vi.fn(() =>
      Promise.resolve<KoffiLike>({ load: () => ({ func: () => () => ARCHIVE | HIDDEN }) }),
    );
    const off = createLazyFileFlagsPort({ platform: 'linux', load });
    expect(await off.flags('C:\\Docs\\a.docx')).toBeNull();
    expect(load).not.toHaveBeenCalled();

    const on = createLazyFileFlagsPort({ platform: 'win32', load });
    expect(load).not.toHaveBeenCalled();
    expect(await on.flags('C:\\Docs\\a.docx')).toEqual({ hidden: true, placeholder: false });
    expect(await on.flags('C:\\Docs\\b.docx')).toEqual({ hidden: true, placeholder: false });
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('knows nothing of any file, and keeps the app starting, when the native module cannot be loaded', async () => {
    const port = createLazyFileFlagsPort({
      platform: 'win32',
      load: () => Promise.reject(new Error('the module is missing')),
    });
    expect(await port.flags('C:\\Docs\\a.docx')).toBeNull();
  });
});
