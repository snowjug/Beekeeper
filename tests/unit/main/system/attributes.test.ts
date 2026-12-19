import { describe, expect, it, vi } from 'vitest';
import {
  bindWin32Attributes,
  createAttributesPort,
  createLazyAttributesPort,
  type Win32Attributes,
} from '@main/system/attributes';
import type { KoffiLike } from '@main/system/win32';

const HIDDEN = 0x2;
const SYSTEM = 0x4;
const DIRECTORY = 0x10;
const ARCHIVE = 0x20;
const INVALID = 0xffffffff;

/** The raw call, answering by the path that it is given as Windows would: the path is UTF-16 ended by a zero. */
function windows(attributes: Record<string, number>): Win32Attributes & { paths: string[] } {
  const paths: string[] = [];
  return {
    paths,
    getFileAttributesW(path) {
      const text = path.toString('utf16le').replace(/\0$/, '');
      paths.push(text);
      return attributes[text.toLowerCase()] ?? INVALID;
    },
  };
}

describe('whether Windows keeps a file out of sight', () => {
  it.each([
    ['an ordinary file', ARCHIVE, false],
    ['an ordinary folder', DIRECTORY, false],
    ['a file with the hidden attribute', ARCHIVE | HIDDEN, true],
    ['a folder with the hidden attribute', DIRECTORY | HIDDEN, true],
    ['a file that only belongs to the system, which Explorer shows', ARCHIVE | SYSTEM, false],
    [
      'a protected file of the system, which is both, and which Explorer keeps out of sight',
      ARCHIVE | HIDDEN | SYSTEM,
      true,
    ],
    ['a file that has no attribute at all', 0, false],
  ] as const)('is told for %s', async (_what, attributes, hidden) => {
    const port = createAttributesPort(windows({ '\\\\?\\c:\\docs\\a.docx': attributes }));
    expect(await port.isHidden('C:\\Docs\\a.docx')).toBe(hidden);
  });

  it('gives the path to Windows in its long form, as a string of two-byte characters ended by a zero', async () => {
    const raw = windows({});
    const port = createAttributesPort(raw);
    await port.isHidden('C:\\Users\\me\\Documents\\a.docx');
    await port.isHidden('\\\\server\\share\\Documents\\b.docx');
    expect(raw.paths).toEqual([
      '\\\\?\\C:\\Users\\me\\Documents\\a.docx',
      '\\\\?\\UNC\\server\\share\\Documents\\b.docx',
    ]);
  });

  it('keeps a file out of sight when Windows cannot say, which is what a file that is gone or refused looks like', async () => {
    const port = createAttributesPort(windows({}));
    expect(await port.isHidden('C:\\Docs\\gone.docx')).toBe(true);
  });

  it('keeps a file out of sight when the call fails', async () => {
    const port = createAttributesPort({
      getFileAttributesW: () => {
        throw new Error('the call failed');
      },
    });
    expect(await port.isHidden('C:\\Docs\\a.docx')).toBe(true);
  });

  it('is bound to GetFileAttributesW of kernel32', () => {
    const func = vi.fn((_definition: string) => () => ARCHIVE);
    const load = vi.fn((_library: string) => ({ func }));
    const bound = bindWin32Attributes({ load });
    expect(load).toHaveBeenCalledWith('kernel32.dll');
    expect(func).toHaveBeenCalledWith('uint32 GetFileAttributesW(void *lpFileName)');
    expect(bound.getFileAttributesW(Buffer.alloc(0))).toBe(ARCHIVE);
  });
});

describe('the port of this PC', () => {
  it('loads the native module once, at the first question, and not at all off Windows', async () => {
    const load = vi.fn(() =>
      Promise.resolve<KoffiLike>({ load: () => ({ func: () => () => ARCHIVE | HIDDEN }) }),
    );
    const off = createLazyAttributesPort({ platform: 'linux', load });
    expect(await off.isHidden('C:\\Docs\\a.docx')).toBe(true);
    expect(load).not.toHaveBeenCalled();

    const on = createLazyAttributesPort({ platform: 'win32', load });
    expect(load).not.toHaveBeenCalled();
    expect(await on.isHidden('C:\\Docs\\a.docx')).toBe(true);
    expect(await on.isHidden('C:\\Docs\\b.docx')).toBe(true);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('answers from Windows when the module is loaded: a file that is not hidden is not kept out of sight', async () => {
    const port = createLazyAttributesPort({
      platform: 'win32',
      load: () => Promise.resolve<KoffiLike>({ load: () => ({ func: () => () => ARCHIVE }) }),
    });
    expect(await port.isHidden('C:\\Docs\\a.docx')).toBe(false);
  });

  it('keeps every file out of sight, and keeps the app starting, when the native module cannot be loaded', async () => {
    const port = createLazyAttributesPort({
      platform: 'win32',
      load: () => Promise.reject(new Error('the module is missing')),
    });
    expect(await port.isHidden('C:\\Docs\\a.docx')).toBe(true);
  });
});
