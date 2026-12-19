import { describe, expect, it, vi } from 'vitest';
import {
  bindWin32Assoc,
  createHandlerPort,
  createLazyHandlerPort,
  type HandlerFiles,
  type Win32Assoc,
} from '@main/system/handlers';
import type { KoffiLike } from '@main/system/win32';

const ASSOCF_NOTRUNCATE = 0x20;
const ASSOCF_INIT_IGNOREUNKNOWN = 0x400;
const ASSOCF_IS_PROTOCOL = 0x1000;
const ASSOCSTR_EXECUTABLE = 2;
/** HRESULT_FROM_WIN32(ERROR_NO_ASSOCIATION), as a signed 32-bit number the way the native call gives it. */
const NO_ASSOCIATION = 0x80070483 | 0;
/** E_POINTER: the buffer is too small. */
const TOO_SMALL = 0x80004003 | 0;

interface Asked {
  flags: number;
  what: number;
  assoc: string;
  extra: string;
}

const text = (buffer: Buffer): string => buffer.toString('utf16le').replace(/\0.*$/s, '');

/** Windows as a table: what it writes for the kind it is asked about (a string), or the failure it gives (a number). */
function windows(
  answer: string | number | Error,
  realpath: HandlerFiles['realpath'] = (path) => Promise.resolve(path),
) {
  const asked: Asked[] = [];
  const native: Win32Assoc = {
    assocQueryStringW(flags, what, assoc, extra, out, size) {
      asked.push({ flags, what, assoc: text(assoc), extra: text(extra) });
      if (answer instanceof Error) throw answer;
      if (typeof answer === 'number') return answer;
      const written = Buffer.from(`${answer}\0`, 'utf16le');
      if (written.length > out.length) return TOO_SMALL;
      written.copy(out);
      size.writeUInt32LE(answer.length + 1, 0);
      return 0;
    },
  };
  return { port: createHandlerPort(native, { realpath }), asked };
}

describe('the program that Windows starts for an address', () => {
  it('is asked of Windows as a protocol, and is told as the name of the program: no folder, no .exe, lower case', async () => {
    const { port, asked } = windows('C:\\Program Files\\Google\\Chrome\\Application\\Chrome.EXE');
    expect(await port.programFor({ kind: 'address', scheme: 'https' })).toBe('chrome');
    expect(asked).toEqual([
      {
        flags: ASSOCF_NOTRUNCATE | ASSOCF_INIT_IGNOREUNKNOWN | ASSOCF_IS_PROTOCOL,
        what: ASSOCSTR_EXECUTABLE,
        assoc: 'https',
        extra: 'open',
      },
    ]);
  });

  it.each(['http', 'mailto'] as const)(
    'asks for the scheme %s as it is, and for nothing else',
    async (scheme) => {
      const { port, asked } = windows('C:\\Apps\\Mail\\outlook.exe');
      expect(await port.programFor({ kind: 'address', scheme })).toBe('outlook');
      expect(asked.map((one) => one.assoc)).toEqual([scheme]);
    },
  );
});

describe('the program that Windows starts for a file', () => {
  it('is asked of Windows by the kind of file, from the end of its name in lower case, and not as a protocol', async () => {
    const { port, asked } = windows(
      'C:\\Program Files\\Microsoft Office\\root\\Office16\\WINWORD.EXE',
    );
    expect(
      await port.programFor({ kind: 'file', path: 'C:\\Users\\me\\Documents\\Q3 Report.DOCX' }),
    ).toBe('winword');
    expect(asked).toEqual([
      {
        flags: ASSOCF_NOTRUNCATE | ASSOCF_INIT_IGNOREUNKNOWN,
        what: ASSOCSTR_EXECUTABLE,
        assoc: '.docx',
        extra: 'open',
      },
    ]);
  });

  it.each([
    'C:\\Users\\me\\Documents\\notes',
    'C:\\Users\\me\\Documents\\.hidden',
    'C:\\Users\\me\\Documents\\a.',
    'C:\\Users\\me\\Documents\\a.b c',
    'C:\\Users\\me\\Documents\\a.\u202egpj',
    `C:\\Users\\me\\Documents\\a.${'x'.repeat(30)}`,
  ])('is not asked about a name with no kind of file to go by: %s', async (path) => {
    const { port, asked } = windows('C:\\Apps\\viewer.exe');
    expect(await port.programFor({ kind: 'file', path })).toBeNull();
    expect(asked).toEqual([]);
  });

  it('is asked of Windows for the place where the path really leads: a link called .txt that leads to a .pdf is a PDF', async () => {
    const looked: string[] = [];
    const { port, asked } = windows('C:\\Apps\\acrord32.exe', (path) => {
      looked.push(path);
      return Promise.resolve(path.replace(/alias\.txt$/i, 'report.pdf'));
    });
    const link = 'C:\\Users\\me\\Documents\\alias.txt';
    expect(await port.programFor({ kind: 'file', path: link })).toBe('acrord32');
    expect(looked).toEqual([link]);
    expect(asked.map((one) => one.assoc)).toEqual(['.pdf']);
  });

  it('is nothing when the path leads nowhere, or where it leads cannot be told: Windows is not asked', async () => {
    const nowhere = windows('C:\\Apps\\viewer.exe', () => Promise.resolve(null));
    expect(await nowhere.port.programFor({ kind: 'file', path: 'C:\\gone.pdf' })).toBeNull();
    expect(nowhere.asked).toEqual([]);
    const failing = windows('C:\\Apps\\viewer.exe', () => Promise.reject(new Error('the disk')));
    expect(await failing.port.programFor({ kind: 'file', path: 'C:\\a.pdf' })).toBeNull();
    expect(failing.asked).toEqual([]);
  });

  it('does not ask the disk anything for an address', async () => {
    const realpath = vi.fn((path: string) => Promise.resolve(path));
    const { port } = windows('C:\\Apps\\chrome.exe', realpath);
    expect(await port.programFor({ kind: 'address', scheme: 'https' })).toBe('chrome');
    expect(realpath).not.toHaveBeenCalled();
  });
});

describe('what is not an answer', () => {
  const ADDRESS = { kind: 'address', scheme: 'https' } as const;

  it.each([
    ['no program is set for it', NO_ASSOCIATION],
    ['the buffer was too small', TOO_SMALL],
    ['Windows says it did not work', 1],
    ['nothing is written', ''],
    ['it is a script, not a program', 'C:\\Users\\me\\Desktop\\open.bat'],
    ['it is a folder', 'C:\\Users\\me\\Desktop\\'],
    ['it has a control character in it', 'C:\\Apps\\ch\u0007rome.exe'],
    ['it is not a name that a rule could hold', 'C:\\Apps\\chr\u202eome.exe'],
    ['the name has no letters', 'C:\\Apps\\.exe'],
  ])('is nothing when %s: the program is not known, never guessed', async (_why, answer) => {
    expect(await windows(answer).port.programFor(ADDRESS)).toBeNull();
  });

  it.each([
    'rundll32.exe',
    'explorer.exe',
    'ApplicationFrameHost.exe',
    'wwahost.exe',
    'dllhost.exe',
    'OpenWith.exe',
    'msiexec.exe',
    'mshta.exe',
  ])('is nothing when the program only hands it on to another one: %s', async (name) => {
    expect(await windows(`C:\\Windows\\System32\\${name}`).port.programFor(ADDRESS)).toBeNull();
    expect(
      await windows(`C:\\Windows\\System32\\${name}`).port.programFor({
        kind: 'file',
        path: 'C:\\a\\b.pdf',
      }),
    ).toBeNull();
  });

  it('is nothing, and no failure, when the native call throws', async () => {
    const { port, asked } = windows(new Error('the library is gone'));
    expect(await port.programFor(ADDRESS)).toBeNull();
    expect(asked).toHaveLength(1);
  });
});

describe('the port of this PC', () => {
  const files: HandlerFiles = { realpath: (path) => Promise.resolve(path) };

  it('tells nothing off Windows, and loads nothing', async () => {
    const load = vi.fn();
    const port = createLazyHandlerPort({ platform: 'linux', load, files });
    expect(await port.programFor({ kind: 'address', scheme: 'https' })).toBeNull();
    expect(load).not.toHaveBeenCalled();
  });

  it('tells nothing when the native module cannot be loaded, and does not try again for each question', async () => {
    const load = vi.fn(() => Promise.reject(new Error('no binary')));
    const port = createLazyHandlerPort({ platform: 'win32', load, files });
    expect(await port.programFor({ kind: 'address', scheme: 'https' })).toBeNull();
    expect(await port.programFor({ kind: 'address', scheme: 'mailto' })).toBeNull();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('loads the native module once, and asks through it', async () => {
    const calls: string[] = [];
    const koffi: KoffiLike = {
      load: () => ({
        func: () => (_flags: number, _what: number, assoc: Buffer, _extra: Buffer, out: Buffer) => {
          calls.push(text(assoc));
          Buffer.from('C:\\Apps\\firefox.exe\0', 'utf16le').copy(out);
          return 0;
        },
      }),
    };
    const load = vi.fn(() => Promise.resolve(koffi));
    const port = createLazyHandlerPort({ platform: 'win32', load, files });
    expect(await port.programFor({ kind: 'address', scheme: 'https' })).toBe('firefox');
    expect(await port.programFor({ kind: 'file', path: 'C:\\a\\b.pdf' })).toBe('firefox');
    expect(calls).toEqual(['https', '.pdf']);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('binds the one function it uses, by name, from shlwapi, as the native call is declared', () => {
    const libraries: string[] = [];
    const definitions: string[] = [];
    const koffi: KoffiLike = {
      load(library) {
        libraries.push(library);
        return {
          func(definition) {
            definitions.push(definition);
            return () => 0;
          },
        };
      },
    };
    bindWin32Assoc(koffi);
    expect(libraries).toEqual(['shlwapi.dll']);
    expect(definitions).toEqual([
      'int32 AssocQueryStringW(uint32 flags, uint32 str, void *pszAssoc, void *pszExtra, void *pszOut, void *pcchOut)',
    ]);
  });
});
