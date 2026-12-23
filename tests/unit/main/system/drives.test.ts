import { describe, expect, it, vi } from 'vitest';
import {
  bindWin32Drives,
  createDrivePort,
  createLazyDrivePort,
  createLazyFixedDrives,
  type Win32Drives,
} from '@main/system/drives';
import type { KoffiLike } from '@main/system/win32';

/**
 * The raw calls, answering by the name that they are given as Windows would: names are UTF-16 ended by a zero. A letter that is not listed in `devices` stands for a volume of a disk; `null` is a call
 * that fails.
 */
function windows(
  types: Record<string, number>,
  devices: Record<string, string | null> = {},
): Win32Drives & { roots: string[] } {
  const roots: string[] = [];
  const text = (name: Buffer): string => name.toString('utf16le').replace(/\0$/, '');
  return {
    roots,
    getDriveTypeW(root) {
      roots.push(text(root));
      return types[text(root).toLowerCase()] ?? 1;
    },
    queryDosDeviceW(name, target) {
      const device = devices[text(name).toLowerCase()];
      if (device === null) return 0;
      return target.write(`${device ?? '\\Device\\HarddiskVolume3'}\0\0`, 'utf16le') / 2;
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
      queryDosDeviceW: () => 0,
    });
    expect(await port.kindOf('C:\\')).toBe('unknown');
  });

  it('is bound to GetDriveTypeW and QueryDosDeviceW of kernel32', () => {
    const func = vi.fn((_definition: string) => () => 3);
    const load = vi.fn((_library: string) => ({ func }));
    const bound = bindWin32Drives({ load });
    expect(load).toHaveBeenCalledWith('kernel32.dll');
    expect(func).toHaveBeenCalledWith('uint32 GetDriveTypeW(void *lpRootPathName)');
    expect(func).toHaveBeenCalledWith(
      'uint32 QueryDosDeviceW(void *lpDeviceName, void *lpTargetPath, uint32 ucchMax)',
    );
    expect(bound.getDriveTypeW(Buffer.alloc(0))).toBe(3);
  });
});

// c-win 055945 F2: a SUBST looks like a fixed disk whatever it stands for.
describe('the kind of a letter that SUBST made', () => {
  it.each([
    ['a share', '\\??\\UNC\\server\\share', 'remote'],
    ['a folder of a mapped letter', '\\??\\Z:\\folder', 'remote'],
    ['a folder of a disk of this PC', '\\??\\C:\\work', 'local'],
    ['a volume of this PC', '\\??\\Volume{0f1e2d3c-0000-0000-0000-100000000000}\\', 'local'],
    ['a redirector of the network', '\\Device\\Mup\\server\\share', 'remote'],
    ['something else of the system', '\\??\\GLOBALROOT\\Device\\Mup\\server', 'unknown'],
    ['a chain that comes round', '\\??\\X:\\', 'unknown'],
  ] as const)('that stands for %s is judged by it', async (_what, device, kind) => {
    const port = createDrivePort(windows({ 'x:\\': 3, 'c:\\': 3, 'z:\\': 4 }, { 'x:': device }));
    expect(await port.kindOf('X:\\')).toBe(kind);
  });

  it('is unknown when Windows cannot say what the letter stands for', async () => {
    const port = createDrivePort(windows({ 'x:\\': 3 }, { 'x:': null }));
    expect(await port.kindOf('X:\\')).toBe('unknown');
  });

  it('is not a fixed drive when it stands for a share or a memory stick', async () => {
    const native = windows(
      { 'x:\\': 3, 'y:\\': 3, 'e:\\': 2 },
      { 'x:': '\\??\\UNC\\server\\share', 'y:': '\\??\\E:\\' },
    );
    const isFixed = createLazyFixedDrives({
      platform: 'win32',
      load: () =>
        Promise.resolve({
          load: () => ({
            func: (definition: string) =>
              definition.includes('GetDriveTypeW') ? native.getDriveTypeW : native.queryDosDeviceW,
          }),
        } as unknown as KoffiLike),
    });
    expect(await isFixed('X:\\file.txt')).toBe(false);
    expect(await isFixed('Y:\\file.txt')).toBe(false);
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
