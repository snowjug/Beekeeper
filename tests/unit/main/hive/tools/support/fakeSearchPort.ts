import { vi } from 'vitest';
import type { FileSearchPort, FileSearchResult, FoundFile } from '@main/hive/tools/ports';

export const DOCUMENTS = 'C:\\Users\\me\\Documents';
export const DOWNLOADS = 'C:\\Users\\me\\Downloads';

export const TAX_RETURN: FoundFile = {
  path: `${DOCUMENTS}\\Taxes\\tax return 2025.pdf`,
  name: 'tax return 2025.pdf',
  folder: 'Documents\\Taxes',
  modifiedAt: new Date(2026, 2, 15).getTime(),
  sizeBytes: 3_000_000,
  kind: 'file',
};

export const TAXES_FOLDER: FoundFile = {
  path: `${DOCUMENTS}\\Taxes`,
  name: 'Taxes',
  folder: 'Documents',
  modifiedAt: new Date(2026, 2, 15).getTime(),
  sizeBytes: 0,
  kind: 'folder',
};

/** The file port that the search tools use, with spies and a result that a test sets. */
export function fakeSearchPort(
  options: { found?: FoundFile[]; roots?: readonly string[]; searched?: string[] } = {},
) {
  const found = options.found ?? [TAX_RETURN, TAXES_FOLDER];
  const search = vi.fn(
    (_query: unknown, limit: number, _signal: AbortSignal): Promise<FileSearchResult> =>
      Promise.resolve({
        found: found.slice(0, limit),
        truncated: false,
        searched: options.searched ?? ['Documents', 'Downloads'],
      }),
  );
  const open = vi.fn((_path: string, _signal: AbortSignal) => Promise.resolve(true));
  const reveal = vi.fn((_path: string, _signal: AbortSignal) => Promise.resolve(true));
  const port: FileSearchPort = {
    roots: () => options.roots ?? [DOCUMENTS, DOWNLOADS],
    find: () => Promise.resolve([]),
    open,
    search,
    reveal,
  };
  return { port, search, open, reveal };
}
