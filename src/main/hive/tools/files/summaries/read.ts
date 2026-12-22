/**
 * The bytes of a document that a search found, read as carefully as anything that is handed to a model: only a plain file that is in sight and on this PC, with one name, in one of the
 * user's folders with no link below it, and no file of secrets; opened, held against what was found, and read through what was opened. The folder of the user may itself be reached through
 * a link (a moved folder): where it really is has to be on this PC and no protected place, and is asked before anything through it is.
 */
import { win32 } from 'node:path';
import { isSecretName } from '@shared/hive/developer/paths';
import type { Facts, ProjectDisk } from '../../../developer/disk';
import { inside, isProtected, samePath } from '../changes/guard';

export type ReadRefusal =
  | 'gone'
  | 'not-a-file'
  | 'linked'
  | 'hidden'
  | 'cloud'
  | 'too-large'
  | 'outside'
  | 'secret'
  | 'changed'
  | 'unreadable'
  | 'stopped';

export type ReadDocument =
  | { ok: true; bytes: Buffer; /** The file is longer than what was read. */ cut: boolean }
  | { ok: false; why: ReadRefusal };

export interface ReadDeps {
  disk: ProjectDisk;
  /** The folders of the user that are looked in. */
  roots: () => readonly string[];
  protectedPaths: () => readonly string[];
  isLocal: (path: string) => Promise<boolean>;
  /**
   * Where a path really is; null when it cannot be told, or when a link on the way leads to another PC, which is then not followed (a look through a junction to a share would already sign
   * in to it).
   */
  resolve: (path: string) => Promise<string | null>;
}

export interface ReadLimits {
  maxBytes: number;
  /** Whether the first `maxBytes` of a longer file are enough: they are for text, not for a file whose list of parts is at its end. */
  partial: boolean;
}

const CHUNK = 64 * 1024;

const refused = (why: ReadRefusal): ReadDocument => ({ ok: false, why });

const plainFile = (facts: Facts | null): facts is Facts =>
  facts !== null && facts.kind === 'file' && facts.links === 1 && facts.id !== '';

export async function readDocument(
  deps: ReadDeps,
  path: string,
  limits: ReadLimits,
  signal: AbortSignal,
  /** Whether the reading may still go on: a permission that is taken back ends it. */
  allowed: () => boolean = () => true,
): Promise<ReadDocument> {
  const name = win32.basename(path);
  if (isSecretName(name)) return refused('secret');
  const root = deps
    .roots()
    .find((candidate) => inside(candidate, path) && !samePath(candidate, path));
  if (root === undefined) return refused('outside');
  if (deps.protectedPaths().some((place) => inside(place, path))) return refused('outside');
  try {
    if (!(await deps.isLocal(root))) return refused('outside');
    const rootReal = await deps.resolve(root);
    if (rootReal === null || !(await deps.isLocal(rootReal))) return refused('outside');
    const expected = win32.join(rootReal, win32.relative(root, path));
    if (await isProtected({ realpath: deps.resolve }, deps, expected)) return refused('outside');
    // Nothing on the way from the folder of the user to the file is a link: asked before anything on the way is looked at.
    const folder = await deps.resolve(win32.dirname(path));
    if (folder === null) return refused('gone');
    if (!samePath(folder, win32.dirname(expected))) return refused('linked');
    const found = await deps.disk.facts(path);
    if (found === null) return refused('gone');
    if (found.kind === 'link') return refused('linked');
    if (found.kind !== 'file') return refused('not-a-file');
    if (found.links !== 1) return refused('linked');
    if (found.hidden) return refused('hidden');
    if (found.placeholder) return refused('cloud');
    if (found.id === '') return refused('unreadable');
    if (found.size > limits.maxBytes && !limits.partial) return refused('too-large');
    if (!samePath(await deps.disk.realpath(path), expected)) return refused('linked');
    if (signal.aborted) return refused('stopped');

    const file = await deps.disk.open(path);
    try {
      const opened = await file.facts();
      if (!plainFile(opened) || opened.id !== found.id) return refused('changed');
      const size = Math.min(opened.size, limits.maxBytes);
      if (opened.size > size && !limits.partial) return refused('too-large');
      const bytes = Buffer.alloc(size);
      let read = 0;
      while (read < size) {
        if (signal.aborted || !allowed()) return refused('stopped');
        const got = await file.read(bytes.subarray(read, Math.min(size, read + CHUNK)), read);
        if (got === 0) break;
        read += got;
      }
      // The name still leads to what was read.
      const stillThere = await deps.disk.realpath(path).then(
        (real) => samePath(real, expected),
        () => false,
      );
      if (!stillThere) return refused('changed');
      const there = await deps.disk.facts(path);
      if (!plainFile(there) || there.id !== opened.id) return refused('changed');
      return { ok: true, bytes: bytes.subarray(0, read), cut: opened.size > read };
    } finally {
      await file.close().catch(() => undefined);
    }
  } catch {
    return refused('unreadable');
  }
}
