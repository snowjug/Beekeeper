/**
 * What every change of files looks at first: whether the folder is one that may be changed (it is one of the user's, it is not protected, it is where it was when the plan was made and it
 * is on a drive of this PC), and whether a file is still the file that a plan was made for.
 */
import { win32 } from 'node:path';
import type { FileOpsPort } from './ports';
import type { FileFacts, Identity } from './types';

const key = (path: string): string =>
  win32
    .normalize(path)
    .replace(/[\\/]+$/, '')
    .toLowerCase();

/** Whether two paths name the same place: Windows does not tell case, nor a slash from a backslash. */
export const samePath = (a: string, b: string): boolean => key(a) === key(b);

/** Whether two paths are the same but for the case of some letters: a file that is renamed so is found at its new place already, since Windows does not tell case. */
export const onlyCase = (a: string, b: string): boolean =>
  win32.normalize(a) !== win32.normalize(b) && samePath(a, b);

/** Whether the place that a file is moved to (`target`) is free: nothing is there, or only the very file that is moved, under its name in another case. */
export async function placeIsFree(
  ops: FileOpsPort,
  source: string,
  target: string,
  id: string,
): Promise<boolean> {
  const there = await ops.facts(target);
  return there === null || (onlyCase(source, target) && there.id === id);
}

/** Whether `path` is `folder` or something in it. */
export function inside(folder: string, path: string): boolean {
  const base = key(folder);
  const target = key(path);
  return target === base || target.startsWith(`${base}\\`);
}

export interface Places {
  /** The folders that the user keeps their documents in, as they are named. */
  roots: () => readonly string[];
  /** The places that Guardian protects. */
  protectedPaths: () => readonly string[];
}

/** Whether a path is in a place that Guardian protects, by the name that it has and by where the protected places really are (a link can give one a second name). */
async function isProtected(ops: FileOpsPort, places: Places, path: string): Promise<boolean> {
  const named = places.protectedPaths().filter((place) => win32.isAbsolute(place));
  if (named.some((place) => inside(place, path))) return true;
  for (const place of named) {
    const real = await ops.realpath(place);
    if (real !== null && inside(real, path)) return true;
  }
  return false;
}

/**
 * Whether a folder of the folder that is sorted, one that need not be there yet, is in a place that Guardian protects: by the name that it has, and by where it would really be (the
 * sorted folder may itself be reached through a link). Asked before a folder is made, and when a plan is made for a folder that is not there.
 */
export async function protectedFolder(
  ops: FileOpsPort,
  places: Places,
  root: string,
  rootReal: string,
  folder: string,
): Promise<boolean> {
  if (await isProtected(ops, places, folder)) return true;
  return isProtected(ops, places, win32.join(rootReal, win32.relative(root, folder)));
}

/**
 * Whether a folder of a folder that is changed (that folder itself included) is still where it was and a plain folder of it, and not protected: what has to hold before anything in it is read or
 * touched, since a folder that was replaced by a link would lead to another place.
 */
export async function folderStays(
  ops: FileOpsPort,
  places: Places,
  root: string,
  rootReal: string,
  folder: string,
): Promise<boolean> {
  return samePath(folder, root)
    ? (await checkRoot(ops, places, root, rootReal)).ok
    : folderStaysInside(ops, places, root, rootReal, folder);
}

/** `folderStays` of the folder that holds a file. */
export function fileFolderStays(
  ops: FileOpsPort,
  places: Places,
  root: string,
  rootReal: string,
  path: string,
): Promise<boolean> {
  return folderStays(ops, places, root, rootReal, win32.dirname(path));
}

export type RootRefusal = 'protected' | 'not-local' | 'unreadable' | 'moved';

/**
 * Whether a folder that files are sorted into, or one above it in the sorted folder, is hidden or only in the cloud (one that cannot be told of is taken so): a file that went into it would be
 * lost to sight, and listing it would fetch it. A folder that is not there yet is neither.
 */
export async function hiddenOrInCloud(
  ops: FileOpsPort,
  root: string,
  folder: string,
): Promise<boolean> {
  let path = root;
  for (const part of win32.relative(root, folder).split('\\')) {
    path = win32.join(path, part);
    const found = await ops.facts(path);
    if (found === null) return false;
    if (found.hidden || found.placeholder) return true;
  }
  return false;
}

/**
 * Whether a folder of the folder that is changed is still a plain folder of it: each folder from the root inwards to it is a folder and no link (a junction put in the place of a folder
 * that files were sorted into would lead the engine to another place, one that Guardian protects included), and where it really is lies inside where the root really is, deeper than
 * the root itself, and not in a place that Guardian protects. `root` and `folder` are as the record has them, `rootReal` is where the root really is.
 */
export async function folderStaysInside(
  ops: FileOpsPort,
  places: Places,
  root: string,
  rootReal: string,
  folder: string,
): Promise<boolean> {
  if (!inside(root, folder) || samePath(root, folder)) return false;
  let path = root;
  for (const part of win32.relative(root, folder).split('\\')) {
    path = win32.join(path, part);
    const found = await ops.facts(path);
    if (found === null || found.kind !== 'folder') return false;
  }
  const real = await ops.realpath(folder);
  if (real === null || !inside(rootReal, real) || samePath(real, rootReal)) return false;
  return !(await isProtected(ops, places, real));
}

/**
 * Whether the folder may be changed. `expectedReal` is where it was when the plan was made: a folder that is somewhere else now (a link was put in its place) is `moved`. A folder that
 * cannot be found is `unreadable`.
 */
export async function checkRoot(
  ops: FileOpsPort,
  places: Places,
  root: string,
  expectedReal: string | null,
): Promise<{ ok: true; real: string } | { ok: false; refusal: RootRefusal }> {
  if (await isProtected(ops, places, root)) return { ok: false, refusal: 'protected' };
  // A folder on a network drive is not so much as looked for (asking where it really is would already reach the share): the drive of the path is asked first.
  if (!(await ops.isLocal(root))) return { ok: false, refusal: 'not-local' };
  const real = await ops.realpath(root);
  if (real === null) return { ok: false, refusal: 'unreadable' };
  if (expectedReal !== null && !samePath(real, expectedReal))
    return { ok: false, refusal: 'moved' };
  if (await isProtected(ops, places, real)) return { ok: false, refusal: 'protected' };
  if (!(await ops.isLocal(real))) return { ok: false, refusal: 'not-local' };
  return { ok: true, real };
}

/** Whether the file that the disk has is the file that was recorded: the same file, of the same size and date. What is known of the file besides that (a link, a hidden one) is `sameFile`'s to say. */
export function sameIdentity(facts: FileFacts | null, was: Identity): facts is FileFacts {
  return (
    facts !== null &&
    facts.kind === 'file' &&
    facts.id === was.id &&
    facts.sizeBytes === was.sizeBytes &&
    facts.modifiedAt === was.modifiedAt
  );
}

/**
 * Whether what the disk said of a path is that something is there and not what: the disk adapter answers so for a read that failed (no access, a file that is in use) and for a file system that
 * gives no index of files. It has no identity (which is how it is told), and it is neither the file nor no file at all: whoever finds it looks again another time.
 */
export const isUnknown = (facts: FileFacts | null): boolean => facts !== null && facts.id === '';

/** Whether the disk still has the file that the plan was made for: the same file, the same size and date, under one name, in sight, and whole on this PC. */
export function sameFile(facts: FileFacts | null, was: Identity): facts is FileFacts {
  return sameIdentity(facts, was) && facts.links === 1 && !facts.hidden && !facts.placeholder;
}
