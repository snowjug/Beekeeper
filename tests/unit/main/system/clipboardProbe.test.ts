import { describe, expect, it, vi } from 'vitest';
import {
  bindWin32Clipboard,
  createClipboardProbe,
  createLazyClipboardProbe,
  EXCLUDING_FORMATS,
  type Win32Clipboard,
} from '@main/system/clipboardProbe';
import type { KoffiLike } from '@main/system/win32';

/** user32 and kernel32 as the probe asks them, with a clipboard that a test fills. */
class FakeWin32 implements Win32Clipboard {
  sequence = 7;
  owner = 0;
  pidOfOwner = 0;
  images = new Map<number, string>();
  formats = new Set<string>();
  numberOfName = new Map<string, number>();
  registered: string[] = [];
  available = new Set<number>();
  closed: number[] = [];
  opened: number[] = [];
  throws = false;
  refuseNames = false;

  getClipboardSequenceNumber = (): number => {
    if (this.throws) throw new Error('user32 is not there');
    return this.sequence;
  };
  getClipboardOwner = (): number => this.owner;
  getWindowThreadProcessId = (_handle: number, pid: Buffer): number => {
    pid.writeUInt32LE(this.pidOfOwner, 0);
    return 1;
  };
  registerClipboardFormatW = (name: Buffer): number => {
    const text = name.toString('utf16le').replace(/\0$/, '');
    // A string of Windows ends with a zero: without it the call reads on past the name.
    expect(name.at(-1) === 0 && name.at(-2) === 0).toBe(true);
    this.registered.push(text);
    if (this.refuseNames) return 0;
    if (!this.numberOfName.has(text)) this.numberOfName.set(text, 0xc000 + this.numberOfName.size);
    return this.numberOfName.get(text) ?? 0;
  };
  isClipboardFormatAvailable = (format: number): number => {
    if (this.throws) throw new Error('user32 is not there');
    return this.available.has(format) ? 1 : 0;
  };
  openProcess = (_access: number, _inherit: number, pid: number): number => {
    this.opened.push(pid);
    return this.images.has(pid) ? pid + 1000 : 0;
  };
  queryFullProcessImageNameW = (
    process: number,
    _flags: number,
    name: Buffer,
    size: Buffer,
  ): number => {
    const image = this.images.get(process - 1000);
    if (image === undefined) return 0;
    name.write(image, 0, 'utf16le');
    size.writeUInt32LE(image.length, 0);
    return 1;
  };
  closeHandle = (handle: number): number => {
    this.closed.push(handle);
    return 1;
  };

  /** Puts a format on the clipboard, as a program that copies does. */
  carries(name: string): void {
    const probe = createClipboardProbe(this);
    probe.excluded();
    const number = this.numberOfName.get(name);
    if (number !== undefined) this.available.add(number);
  }
}

describe('the number that Windows counts the changes of the clipboard with', () => {
  it('is what Windows says, and goes up with each copy', () => {
    const win = new FakeWin32();
    const probe = createClipboardProbe(win);
    expect(probe.sequence()).toBe(7);
    win.sequence = 8;
    expect(probe.sequence()).toBe(8);
  });

  it('is not known when Windows says nothing (0), or when it cannot be asked', () => {
    const win = new FakeWin32();
    const probe = createClipboardProbe(win);
    win.sequence = 0;
    expect(probe.sequence()).toBeNull();
    win.sequence = 7;
    win.throws = true;
    expect(probe.sequence()).toBeNull();
  });

  it('is not known when what comes back is not a number that a counter can be', () => {
    const win = new FakeWin32();
    const probe = createClipboardProbe(win);
    win.sequence = -1;
    expect(probe.sequence()).toBeNull();
    win.sequence = Number.NaN;
    expect(probe.sequence()).toBeNull();
  });
});

describe('who owns the clipboard', () => {
  it('is the program of the window that owns it: its process and the name of its file, in lower case', () => {
    const win = new FakeWin32();
    win.owner = 4711;
    win.pidOfOwner = 321;
    win.images.set(321, 'C:\\Program Files\\Mozilla Firefox\\Firefox.EXE');
    expect(createClipboardProbe(win).owner()).toEqual({ pid: 321, app: 'firefox.exe' });
    // The handle is let go of, whatever came of the question.
    expect(win.closed).toEqual([1321]);
  });

  it('is nobody when no window owns it', () => {
    const win = new FakeWin32();
    expect(createClipboardProbe(win).owner()).toBeNull();
  });

  it('is nobody when the window has no process', () => {
    const win = new FakeWin32();
    win.owner = 4711;
    win.pidOfOwner = 0;
    expect(createClipboardProbe(win).owner()).toBeNull();
  });

  it('is a process whose program cannot be told, when Windows will not open it (it runs as another user, or as the system)', () => {
    const win = new FakeWin32();
    win.owner = 4711;
    win.pidOfOwner = 321;
    expect(createClipboardProbe(win).owner()).toEqual({ pid: 321, app: null });
    expect(win.closed).toEqual([]);
  });

  it('is nobody when the call fails', () => {
    const win = new FakeWin32();
    win.owner = 4711;
    win.getWindowThreadProcessId = () => {
      throw new Error('user32 is not there');
    };
    expect(createClipboardProbe(win).owner()).toBeNull();
  });
});

describe('the formats that say "do not record this"', () => {
  it('are the three that password managers and Windows itself go by, named as Windows has them', () => {
    expect([...EXCLUDING_FORMATS]).toEqual([
      'ExcludeClipboardContentFromMonitorProcessing',
      'CanIncludeInClipboardHistory',
      'CanUploadToCloudClipboard',
    ]);
  });

  it('are not on an ordinary copy', () => {
    const win = new FakeWin32();
    expect(createClipboardProbe(win).excluded()).toBe(false);
  });

  it.each(EXCLUDING_FORMATS)(
    'make a copy that has %s an excluded one, whatever the format holds',
    (name) => {
      const win = new FakeWin32();
      win.carries(name);
      expect(createClipboardProbe(win).excluded()).toBe(true);
    },
  );

  it('are asked for by their numbers, which are made once and not at every look', () => {
    const win = new FakeWin32();
    const probe = createClipboardProbe(win);
    probe.excluded();
    probe.excluded();
    expect(win.registered).toEqual([...EXCLUDING_FORMATS]);
  });

  it('cannot be told when Windows will not make a number of a name, or when the question fails', () => {
    const refusing = new FakeWin32();
    refusing.refuseNames = true;
    expect(createClipboardProbe(refusing).excluded()).toBeNull();
    const failing = new FakeWin32();
    const probe = createClipboardProbe(failing);
    failing.throws = true;
    expect(probe.excluded()).toBeNull();
  });
});

describe('the probe of this PC', () => {
  it('tells nothing off Windows, and loads nothing', () => {
    let loaded = false;
    const probe = createLazyClipboardProbe({
      platform: 'linux',
      load: () => {
        loaded = true;
        return Promise.reject(new Error('never'));
      },
    });
    expect(probe.sequence()).toBeNull();
    expect(probe.owner()).toBeNull();
    expect(probe.excluded()).toBeNull();
    expect(loaded).toBe(false);
  });

  it('loads the native module at the first question, which is told nothing, and answers from then on', async () => {
    const win = new FakeWin32();
    const koffi: KoffiLike = {
      load: (library) => ({
        func: (definition) => {
          const name = /\b(\w+)\(/.exec(definition)?.[1] ?? '';
          const calls: Record<string, unknown> = {
            GetClipboardSequenceNumber: win.getClipboardSequenceNumber,
            GetClipboardOwner: win.getClipboardOwner,
            GetWindowThreadProcessId: win.getWindowThreadProcessId,
            RegisterClipboardFormatW: win.registerClipboardFormatW,
            IsClipboardFormatAvailable: win.isClipboardFormatAvailable,
            OpenProcess: win.openProcess,
            QueryFullProcessImageNameW: win.queryFullProcessImageNameW,
            CloseHandle: win.closeHandle,
          };
          expect(['user32.dll', 'kernel32.dll']).toContain(library);
          return calls[name];
        },
      }),
    };
    const probe = createLazyClipboardProbe({
      platform: 'win32',
      load: () => Promise.resolve(koffi),
    });
    expect(probe.sequence()).toBeNull();
    await vi.waitFor(() => expect(probe.sequence()).toBe(7));
  });

  it('tells nothing for good when the native module cannot be loaded, and does not try again', async () => {
    let loads = 0;
    const probe = createLazyClipboardProbe({
      platform: 'win32',
      load: () => {
        loads += 1;
        return Promise.reject(new Error('koffi is not there'));
      },
    });
    expect(probe.sequence()).toBeNull();
    await vi.waitFor(() => expect(loads).toBe(1));
    // The loading failed: what is asked from now on is told as nothing, and no new attempt is made.
    await Promise.resolve();
    expect(probe.sequence()).toBeNull();
    expect(probe.excluded()).toBeNull();
    expect(probe.owner()).toBeNull();
    expect(loads).toBe(1);
  });

  it('binds the functions of user32 and kernel32 that it needs, by the names that Windows has them', () => {
    const asked: string[] = [];
    const koffi: KoffiLike = {
      load: () => ({
        func: (definition) => {
          asked.push(definition);
          return () => 0;
        },
      }),
    };
    bindWin32Clipboard(koffi);
    expect(asked.map((definition) => /\b(\w+)\(/.exec(definition)?.[1])).toEqual([
      'GetClipboardSequenceNumber',
      'GetClipboardOwner',
      'GetWindowThreadProcessId',
      'RegisterClipboardFormatW',
      'IsClipboardFormatAvailable',
      'OpenProcess',
      'QueryFullProcessImageNameW',
      'CloseHandle',
    ]);
  });
});
