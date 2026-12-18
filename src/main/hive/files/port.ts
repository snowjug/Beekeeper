/**
 * The files and the mail a task may use, as the ports the tools ask for. Files: the folders where the user keeps
 * their documents and nowhere else, never a place Guardian protects, never through a link that leads out. Mail: a
 * draft that opens in the mail app of the user and is never sent. The disk and the shell are handed in, so the
 * rules are tested without either.
 */
import { win32 } from 'node:path';
import { buildMailDraftUrl } from '@shared/webLinks';
import { isOpenablePath } from '../tools/fileTools';
import type { FilePort, FoundFile, MailPort } from '../tools/ports';

export interface DirEntry {
  name: string;
  /** A link, a junction or anything else is `other`: it is never followed. */
  kind: 'file' | 'directory' | 'other';
}

export interface FileSystemPort {
  /** The entries of a folder; throws when it cannot be read. */
  readdir(path: string): Promise<readonly DirEntry[]>;
  /** Null when there is nothing at that path. */
  stat(path: string): Promise<{ isFile: boolean; sizeBytes: number; modifiedAt: number } | null>;
  /** The path with every link resolved, or null when there is nothing there. */
  realpath(path: string): Promise<string | null>;
}

export interface FilePortDeps {
  fs: FileSystemPort;
  /** The folders where the user keeps documents, as full Windows paths. */
  roots: () => readonly string[];
  /** Places Guardian does not let an agent read or change. */
  protectedPaths: () => readonly string[];
  /** Opens a file with the app Windows uses for it. False when it could not. */
  openPath: (path: string) => Promise<boolean>;
}

const MAX_DEPTH = 5;
const MAX_VISITED = 20_000;
const MAX_MATCHES = 300;
const MAX_WORDS = 6;
const SKIPPED_FOLDERS: ReadonlySet<string> = new Set([
  'node_modules',
  '$recycle.bin',
  'appdata',
  'system volume information',
  'windows',
  'program files',
  'program files (x86)',
]);

/** Is `path` the folder `root` or something inside it? Case does not matter on Windows. */
function inside(root: string, path: string): boolean {
  const relative = win32.relative(root, path);
  return !relative.startsWith('..') && !win32.isAbsolute(relative);
}

function wordsOf(query: string): string[] {
  return query
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== '')
    .slice(0, MAX_WORDS);
}

export function createFilePort(deps: FilePortDeps): FilePort {
  const isProtected = (path: string): boolean =>
    deps.protectedPaths().some((place) => inside(place, path));
  const roots = (): string[] =>
    deps
      .roots()
      .filter((root) => win32.isAbsolute(root) && !isProtected(root))
      .map((root) => win32.normalize(root));

  return {
    roots,

    find: async (query, limit, signal) => {
      const words = wordsOf(query);
      if (words.length === 0) return [];
      const matches: FoundFile[] = [];
      const queue = roots().map((root) => ({ root, path: root, depth: 0 }));
      let visited = 0;

      while (queue.length > 0 && visited < MAX_VISITED && matches.length < MAX_MATCHES) {
        if (signal.aborted) break;
        const folder = queue.shift();
        if (folder === undefined) break;
        let entries: readonly DirEntry[];
        try {
          entries = await deps.fs.readdir(folder.path);
        } catch {
          continue;
        }
        for (const entry of entries) {
          visited += 1;
          if (visited > MAX_VISITED) break;
          const { name } = entry;
          if (name.startsWith('.') || name.startsWith('~$')) continue;
          const path = win32.join(folder.path, name);
          if (isProtected(path)) continue;
          if (entry.kind === 'directory') {
            if (folder.depth < MAX_DEPTH && !SKIPPED_FOLDERS.has(name.toLowerCase())) {
              queue.push({ root: folder.root, path, depth: folder.depth + 1 });
            }
            continue;
          }
          if (entry.kind !== 'file') continue;
          const lower = name.toLowerCase();
          if (!words.every((word) => lower.includes(word))) continue;
          const info = await deps.fs.stat(path);
          if (info === null || !info.isFile) continue;
          matches.push({
            path,
            name,
            folder: win32.relative(win32.dirname(folder.root), folder.path),
            modifiedAt: info.modifiedAt,
            sizeBytes: info.sizeBytes,
          });
        }
      }
      return matches.sort((a, b) => b.modifiedAt - a.modifiedAt).slice(0, limit);
    },

    open: async (path, signal) => {
      if (!win32.isAbsolute(path)) return false;
      // What counts is where the path really leads, whatever links it goes through.
      const real = await deps.fs.realpath(path);
      if (signal.aborted) return false;
      if (real === null || !isOpenablePath(real) || isProtected(real)) return false;
      const places = await Promise.all(roots().map((root) => deps.fs.realpath(root)));
      if (signal.aborted) return false;
      if (!places.some((place) => place !== null && inside(place, real))) return false;
      const info = await deps.fs.stat(real);
      // The last look, with nothing awaited between it and the call: a stop that came meanwhile is still in time.
      if (signal.aborted || info === null || !info.isFile) return false;
      return deps.openPath(real);
    },
  };
}

export interface MailPortDeps {
  /** Opens an address with the program Windows uses for it. */
  openExternal: (url: string) => Promise<void>;
}

/** A draft in the mail app of the user: the address, subject and text are written for them, and nothing is sent. */
export function createMailPort(deps: MailPortDeps): MailPort {
  return {
    compose: async (draft) => {
      const url = buildMailDraftUrl(draft);
      if (url === null) return false;
      try {
        await deps.openExternal(url);
        return true;
      } catch {
        return false;
      }
    },
  };
}
