import { describe, expect, it, vi } from 'vitest';
import {
  bindWin32Drives,
  createDrivePort,
  createLazyDrivePort,
  createLazyFixedDrives,
  type Win32Drives,
} from '@main/system/drives';
import type { KoffiLike } from '@main/system/win32';

/** The raw call, answering by the root that it is given as Windows would: the root is UTF-16 ended by a zero. */
function windows(types: Record<string, number>): Win32Drives & { roots: string[] } {
  const roots: string[] = [];
  return {
    roots,
    getDriveTypeW(root) {
      const text = root.toString('utf16le').replace(/\0$/, '');
      roots.push(text);
      return types[text.toLowerCase()] ?? 1;
    },
  };
}

describe('whether a path is on a fixed drive', () => {
  const load = (type: number) => () =>
    Promise.resolve({
      load: () => ({ func: () => () => type }),
    } as unknown as KoffiLike);

  it.each([
    [3, true],
    [2, false],
    [5, false],
    [6, false],
    [4, false],
    [0, false],
  ])('says %s only for type %s', async (type, fixed) => {
    const isFixed = createLazyFixedDrives({ platform: 'win32', load: load(type) });
    expect(await isFixed('C:\\Users\\me\\Downloads')).toBe(fixed);
  });

  it('is not said where nothing can be told: off Windows, without the module, and for a path without a drive', async () => {
    expect(await createLazyFixedDrives({ platform: 'linux' })('C:\\x')).toBe(false);
    const missing = createLazyFixedDrives({
      platform: 'win32',
      load: () => Promise.reject(new Error('no module')),
    });
    expect(await missing('C:\\x')).toBe(false);
    expect(await createLazyFixedDrives({ platform: 'win32', load: load(3) })('Users\\me')).toBe(
      false,
    );
  });
});

describe('the kind of a drive', () => {
  it.each([
    ['a fixed disk', 3, 'local'],
    ['a removable drive', 2, 'local'],
    ['a CD drive', 5, 'local'],
    ['a RAM disk', 6, 'local'],
    ['a drive that is a share, or the mapping of one', 4, 'remote'],
    ['a drive that Windows cannot tell the type of', 0, 'unknown'],
    ['a root that is no drive', 1, 'unknown'],
    ['a type that Windows may add', 99, 'unknown'],
  ] as const)('is %s: %s is %s', async (_what, type, kind) => {
    const port = createDrivePort(windows({ 'x:\\': type }));
    expect(await port.kindOf('X:\\')).toBe(kind);
  });

  it('gives the root to Windows as a string of two-byte characters ended by a zero, and asks nothing else', async () => {
    const raw = windows({ 'c:\\': 3 });
    await createDrivePort(raw).kindOf('C:\\');
    expect(raw.roots).toEqual(['C:\\']);
  });

  it('is unknown when the call fails', async () => {
    const port = createDrivePort({
      getDriveTypeW: () => {
        throw new Error('the call failed');
      },
    });
    expect(await port.kindOf('C:\\')).toBe('unknown');
  });

  it('is bound to GetDriveTypeW of kernel32', () => {
    const func = vi.fn((_definition: string) => () => 3);
    const load = vi.fn((_library: string) => ({ func }));
    const bound = bindWin32Drives({ load });
    expect(load).toHaveBeenCalledWith('kernel32.dll');
    expect(func).toHaveBeenCalledWith('uint32 GetDriveTypeW(void *lpRootPathName)');
    expect(bound.getDriveTypeW(Buffer.alloc(0))).toBe(3);
  });
});

describe('the port of this PC', () => {
  it('loads the native module once, at the first question, and not at all off Windows', async () => {
    const load = vi.fn(() => Promise.resolve<KoffiLike>({ load: () => ({ func: () => () => 4 }) }));
    const off = createLazyDrivePort({ platform: 'linux', load });
    expect(await off.kindOf('C:\\')).toBe('unknown');
    expect(load).not.toHaveBeenCalled();

    const on = createLazyDrivePort({ platform: 'win32', load });
    expect(load).not.toHaveBeenCalled();
    expect(await on.kindOf('X:\\')).toBe('remote');
    expect(await on.kindOf('Y:\\')).toBe('remote');
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('says every drive is unknown, and keeps the app starting, when the native module cannot be loaded', async () => {
    const port = createLazyDrivePort({
      platform: 'win32',
      load: () => Promise.reject(new Error('the module is missing')),
    });
    expect(await port.kindOf('C:\\')).toBe('unknown');
  });
});
