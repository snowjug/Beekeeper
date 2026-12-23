/**
 * The reader of the one project folder that the user chose (AG-07): it lists, reads and searches it, and changes it only as `edit` and `create` say (AG-07b). Its job is to hold to what may be read
 * and written, whatever a model asks and whatever the folder holds (a repository that was cloned can hold any name, any link and any text):
 *  - the folder is on a drive of this PC, holds none of the places that Guardian keeps agents out of, is not the profile or above it, and is reached by no link;
 *  - every name on the way is looked at without following it, and a link stops there; a file has one name, is in sight and is whole on this PC;
 *  - a file is opened and then checked again (the same file, under a name that is still inside the folder), and read through what was opened;
 *  - secrets (by name), what is installed or built and what a version control keeps are never listed, searched, read or written;
 *  - the text is given with its passwords and keys hidden before it is cut into lines or searched, when the user asked for that;
 *  - a change is written to a file of its own beside where it goes and put in place with one call, after the last words of the step;
 *  - everything is bounded, and ends when the task is stopped.
 */
import { randomBytes } from 'node:crypto';
import { win32 } from 'node:path';
import { replaceLines } from '@shared/hive/developer/edit';
import {
  folderProblem,
  isSafeName,
  isScratchName,
  isSecretName,
  isSkippedFolder,
} from '@shared/hive/developer/paths';
import type { DiskDrives } from '../files/disk';
import type { Facts, PlaceResult, ProjectDisk, ProjectFile } from './disk';

export interface ProjectLimits {
  /** The deepest that a list goes. */
  depth: number;
  /** The most entries that a list shows. */
  entries: number;
  /** The most names that are looked at by a list or a search. */
  visited: number;
  /** The most files that a search reads, and the most bytes. */
  files: number;
  bytes: number;
  /** The largest file that is read. */
  fileBytes: number;
  /** The most lines, characters and characters of a line that a read gives. */
  lines: number;
  chars: number;
  line: number;
  /** The most matches of a search, and of one file. */
  matches: number;
  perFile: number;
  /** The most time of each, in milliseconds. */
  listMs: number;
  readMs: number;
  searchMs: number;
}

export const DEFAULT_PROJECT_LIMITS: ProjectLimits = {
  depth: 4,
  entries: 300,
  visited: 5_000,
  files: 1_500,
  bytes: 4 * 1024 * 1024,
  fileBytes: 512 * 1024,
  lines: 400,
  chars: 11_000,
  line: 400,
  matches: 40,
  perFile: 5,
  listMs: 5_000,
  readMs: 5_000,
  searchMs: 5_000,
};

/** The most links that are followed on the way to a protected place or to the profile: more are taken to go round. */
const MAX_LINKS = 8;

export type ProjectReason =
  | 'folder-name'
  | 'not-local'
  | 'protected'
  | 'too-broad'
  | 'link'
  | 'missing'
  | 'not-a-folder'
  | 'not-a-file'
  | 'secret'
  | 'skipped'
  | 'hidden'
  | 'not-here'
  | 'hard-link'
  | 'too-large'
  | 'binary'
  | 'changed'
  | 'unreadable'
  | 'stopped'
  | 'timeout'
  /** For a change (AG-07b): the lines to take out are not in the file, or are in more than one place; a file to make is there; a text that is not UTF-8. */
  | 'no-such-lines'
  | 'many-places'
  | 'exists'
  | 'not-utf8'
  | 'unwritable'
  /** Windows could not put the change in place and left the file that was there under another name, where it could not be moved back from. */
  | 'stranded'
  /** Another program wrote to the file in the instant of the change, so it was undone and what that program wrote was kept. */
  | 'conflict'
  /** A new file could not be read back as what was asked about, and could not be moved out of its name. */
  | 'unchecked'
  /** A file that Beekeeper keeps while it changes another (`.bk-old-…`, `.bk-write-…`). */
  | 'scratch'
  /** Right before it was put in place, a switch, the folder or read-only mode said no. */
  | 'not-allowed';

export type ChangeResult = { ok: true; path: string; left?: string } | Refused;

export type Refused = { ok: false; reason: ProjectReason };

export interface ProjectEntry {
  /** From the project folder, with `\`. */
  path: string;
  folder: boolean;
  size: number;
}

export interface ProjectMatch {
  path: string;
  line: number;
  text: string;
}

export type ListResult =
  { ok: true; entries: ProjectEntry[]; left: number; more: boolean } | Refused;
export type ReadResult =
  { ok: true; path: string; from: number; lines: string[]; total: number; more: boolean } | Refused;
export type SearchResult =
  | {
      ok: true;
      matches: ProjectMatch[];
      more: boolean;
      /** How many files that might have had the words were not looked in: too large, in use or changed. */
      unread: number;
    }
  | Refused;

/** What is done to the text of a file before it is cut or searched (the passwords and keys in it are hidden); it keeps the line breaks. */
export type Hide = (text: string) => string;

export interface ProjectDeps {
  disk: ProjectDisk;
  drives: DiskDrives;
  /** The places that Guardian keeps agents out of (`protectedPaths`). */
  protectedRoots: () => readonly string[];
  /** The profile folder of the user (`%USERPROFILE%`). */
  profile: () => string | undefined;
  /** The rules of the paths. Default: Windows. */
  paths?: typeof win32;
  /** Why the folder cannot be the project, by its name. Default: the rules of Windows (`folderProblem`). */
  folderProblem?: (root: string) => string | null;
  now?: () => number;
  limits?: Partial<ProjectLimits>;
  /** A part of the name of a file that a change is written to before it is put in place. Default: random. */
  nonce?: () => string;
}

export interface ProjectReader {
  /** Whether a folder may be the project: the look that every operation begins with, and nothing of what the folder holds. */
  check(root: string, signal: AbortSignal): Promise<{ ok: true } | Refused>;
  /** Whether the folder is still where it says, asked at once, for the last look before something is run in it: no link and no substituted drive is in its place. */
  inPlace(root: string): boolean;
  list(root: string, at: string[], depth: number, signal: AbortSignal): Promise<ListResult>;
  read(
    root: string,
    at: string[],
    from: number,
    lines: number,
    signal: AbortSignal,
    hide: Hide,
  ): Promise<ReadResult>;
  search(
    root: string,
    at: string[],
    words: string,
    limit: number,
    signal: AbortSignal,
    hide: Hide,
  ): Promise<SearchResult>;
  /** Replaces the lines `removed` of a file by `added`, when they are in it exactly once (AG-07b). */
  edit(
    root: string,
    at: string[],
    removed: readonly string[],
    added: readonly string[],
    signal: AbortSignal,
    look: LastLook,
  ): Promise<ChangeResult>;
  /** Makes a file that is not there, of these lines, in a folder that is. */
  create(
    root: string,
    at: string[],
    lines: readonly string[],
    signal: AbortSignal,
    look: LastLook,
  ): Promise<ChangeResult>;
}

/** What a change is held to right before it is put in place, besides the stop of the task and the bounds. */
export interface LastLook {
  /** The last word of the step (what it was allowed for, read-only mode): awaited right before the change is put in place. */
  lastWord?: () => Promise<boolean>;
  /** Asked at the very moment of the call of Windows: the switches, the folder and the modes are still as they were. */
  allowed: () => boolean;
}

class Refusal extends Error {
  constructor(readonly reason: ProjectReason) {
    super(reason);
  }
}

/** The text of a file that is UTF-8, with its byte order mark apart; null for what is not text of UTF-8. */
function utf8Of(bytes: Uint8Array): { bom: Uint8Array; body: string } | null {
  const marked = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  const bom = bytes.subarray(0, marked ? 3 : 0);
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
    const body = decoder.decode(bytes.subarray(bom.length));
    return body.includes('\0') ? null : { bom, body };
  } catch {
    return null;
  }
}

const refuse = (reason: ProjectReason): never => {
  throw new Refusal(reason);
};

/** The stop of the task and the time that is left, looked at between one thing and the next. */
type Check = () => void;

/** A folder that was found to be the project: as it was given, where it really is, and the volume it is on. */
interface Project {
  root: string;
  real: string;
  volume: string;
  facts: Facts;
}

/** A target in a namespace of the system (`\??\`, `\\?\`, `\\.\`). */
const NAMESPACE = /^(?:\\\?\?|\\\\[?.])\\(.*)$/s;

/**
 * Where a link leads, without the prefixes of the system's own namespaces: null where it names no drive and no share (a volume by its identifier, a device, a drive without its folder), since
 * the place cannot be told then.
 */
function linkPath(target: string): string | null {
  const written = target.replaceAll('/', '\\');
  const rest = NAMESPACE.exec(written)?.[1];
  if (rest === undefined) return /^[a-z]:(?!\\)/i.test(written) ? null : written;
  if (/^unc\\/i.test(rest)) return `\\\\${rest.slice(4)}`;
  return /^[a-z]:\\/i.test(rest) ? rest : null;
}

const byName = (a: string, b: string): number => {
  const [x, y] = [a.toLowerCase(), b.toLowerCase()];
  return x < y ? -1 : x > y ? 1 : 0;
};

const sameBytes = (read: Uint8Array | null, expected: Uint8Array): boolean =>
  read !== null && Buffer.from(read).equals(Buffer.from(expected));

/** The text of a file: by the byte order mark that begins it, or as UTF-8; null for what is not text. */
function decode(data: Uint8Array): string | null {
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  let text: string;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    text = new TextDecoder('utf-16le').decode(bytes);
  } else if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    const even = Buffer.from(bytes.subarray(0, bytes.length - (bytes.length % 2)));
    text = new TextDecoder('utf-16le').decode(even.swap16());
  } else {
    text = new TextDecoder('utf-8').decode(bytes);
  }
  if (text.includes('\u0000')) return null;
  const start = text.slice(0, 8_000);
  const broken = start.split('\ufffd').length - 1;
  return broken * 100 > start.length ? null : text;
}

/** The lines of a text: the last line break ends the last line and begins none. */
function linesOf(text: string): string[] {
  const lines = text.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** A line that is cut to the most that is shown, without cutting a character of two units. */
function cutLine(line: string, most: number): string {
  if (line.length <= most) return line;
  const end = /[\ud800-\udbff]/.test(line[most - 1] ?? '') ? most - 1 : most;
  return `${line.slice(0, end)}\u2026`;
}

/** Where in a line the place `lowered` of its lower case is: a letter may be longer in lower case (the Turkish capital İ). */
function placeInLine(line: string, lowered: number): number {
  let at = 0;
  let low = 0;
  for (const letter of line) {
    if (low >= lowered) break;
    low += letter.toLowerCase().length;
    at += letter.length;
  }
  return at;
}

/** The part of a long line that holds what was found. */
function around(line: string, at: number, most: number): string {
  if (line.length <= most) return line;
  const start = Math.max(0, Math.min(at - Math.floor(most / 3), line.length - most));
  const part = line.slice(start, start + most);
  return `${start > 0 ? '\u2026' : ''}${part}${start + most < line.length ? '\u2026' : ''}`;
}

export function createProjectReader(deps: ProjectDeps): ProjectReader {
  const paths = deps.paths ?? win32;
  const problem = deps.folderProblem ?? folderProblem;
  const now = deps.now ?? Date.now;
  const nonce = deps.nonce ?? ((): string => randomBytes(12).toString('hex'));
  const limits: ProjectLimits = { ...DEFAULT_PROJECT_LIMITS, ...deps.limits };
  const disk = deps.disk;

  const inside = (parent: string, child: string): boolean => {
    const relative = paths.relative(parent, child);
    return (
      relative === '' ||
      (relative !== '..' && !relative.startsWith(`..${paths.sep}`) && !paths.isAbsolute(relative))
    );
  };
  const facts = async (path: string): Promise<Facts | null> => {
    try {
      return await disk.facts(path);
    } catch {
      return refuse('unreadable');
    }
  };

  const touches = (places: readonly string[], folder: string): boolean =>
    places.some((place) => inside(place, folder) || inside(folder, place));

  /** Whether a path is on a drive of this PC: one on a share, or on a drive that is not, is not looked into. */
  const onThisPc = async (path: string): Promise<boolean> => {
    const { root } = paths.parse(path);
    return !root.startsWith('\\\\') && (await deps.drives.kindOf(root)) === 'local';
  };

  const partsOf = (path: string): string[] => path.split(paths.sep).filter((part) => part !== '');

  /**
   * The places that a place stands for: itself, where the links on the way to it lead (a folder that was moved, or redirected to a share), and where Windows says that it is once no link is on
   * the way (a substituted drive is no link). The links are read and never opened, as opening one that leads to a share makes Windows contact that server and sign in to it. A target with a
   * `..` is followed both ways: applied to what is written, and after the part before it was followed. `there`: whether the place must be found (the profile).
   */
  const standsFor = async (place: string, check: Check, there = false): Promise<string[]> => {
    const places = [place];
    const todo = [place];
    const taken = new Set([place.toLowerCase()]);
    let links = 0;
    paths: for (let path = todo.pop(); path !== undefined; path = todo.pop()) {
      if (!(await onThisPc(path))) continue;
      let current = paths.parse(path).root;
      const parts = partsOf(path.slice(current.length));
      for (let part = parts.shift(); part !== undefined; part = parts.shift()) {
        if (part === '.') continue;
        if (part === '..') {
          current = paths.dirname(current);
          continue;
        }
        check();
        const next = paths.join(current, part);
        let target: string | null | undefined;
        try {
          target = await disk.linkTarget(next);
        } catch {
          return refuse('unreadable');
        }
        if (target === undefined) {
          if (there) refuse('unreadable');
          continue paths;
        }
        if (target === null) {
          current = next;
          continue;
        }
        links += 1;
        const where = linkPath(target);
        if (links > MAX_LINKS || where === null) return refuse('unreadable');
        const leads = paths.resolve(current, where, ...parts);
        places.push(leads);
        const { root } = paths.parse(where);
        if (root !== '') {
          current = paths.resolve(current, root);
          if (!(await onThisPc(current))) continue paths;
        }
        const rest = partsOf(where.slice(root.length));
        if (rest.includes('..') && !taken.has(leads.toLowerCase())) {
          taken.add(leads.toLowerCase());
          todo.push(leads);
        }
        parts.unshift(...rest);
      }
      check();
      let real: string;
      try {
        real = await disk.realpath(current);
      } catch {
        return refuse('unreadable');
      }
      if (real.toLowerCase() !== current.toLowerCase()) places.push(real);
    }
    return places;
  };

  /** Where the places that agents are kept out of are: one that is a link leads to a place that is kept out too. */
  const reallyProtected = async (check: Check): Promise<string[]> =>
    (await Promise.all(deps.protectedRoots().map((place) => standsFor(place, check)))).flat();

  /** Where the profile is: a profile that was moved is a link to another place. Where that cannot be told, no folder is taken. */
  const reallyProfile = async (check: Check): Promise<string[]> => {
    const profile = deps.profile();
    return profile === undefined || profile === '' ? [] : standsFor(profile, check, true);
  };

  /**
   * Why a folder may not be the project, by what is written of it: a drive that is not of this PC, a place that is protected or that holds one (so that no protected place is anywhere inside a
   * project that is taken), the profile or above it.
   */
  const allowed = async (folder: string): Promise<void> => {
    if ((await deps.drives.kindOf(paths.parse(folder).root)) !== 'local') refuse('not-local');
    if (touches(deps.protectedRoots(), folder)) refuse('protected');
    const profile = deps.profile();
    if (profile !== undefined && profile !== '' && inside(folder, profile)) refuse('too-broad');
  };

  async function open(root: string, check: Check): Promise<Project> {
    if (problem(root) !== null) refuse('folder-name');
    await allowed(root);
    // Every folder on the way is looked at without following it: a link is refused where it stands, and is never resolved.
    const drive = paths.parse(root).root;
    const names = root
      .slice(drive.length)
      .split(paths.sep)
      .filter((name) => name !== '');
    let at = drive;
    let last: Facts | null = null;
    for (const name of names) {
      check();
      at = paths.join(at, name);
      last = await facts(at);
      if (last === null) refuse('missing');
      else if (last.kind === 'link') refuse('link');
      else if (last.kind !== 'folder') refuse('not-a-folder');
      else if (last.hidden) refuse('hidden');
      else if (last.placeholder) refuse('not-here');
    }
    let real: string;
    try {
      real = await disk.realpath(root);
    } catch {
      return refuse('unreadable');
    }
    // It leads where it says, or not at all: a junction that was put on the way since it was looked at, or a drive that stands for another folder, would lead elsewhere.
    if (real.toLowerCase() !== root.toLowerCase()) refuse('link');
    if (touches(await reallyProtected(check), root)) refuse('protected');
    if ((await reallyProfile(check)).some((profile) => inside(root, profile))) refuse('too-broad');
    let volume: string;
    try {
      volume = await disk.volumeOf(root);
    } catch {
      return refuse('unreadable');
    }
    return { root, real, volume, facts: last ?? refuse('not-a-folder') };
  }

  /** What is at the names below the project, each looked at without following it: what a link, a folder that is not read, or one that is kept out of sight stops. */
  async function walk(
    project: Project,
    names: string[],
    check: Check,
  ): Promise<{ path: string; facts: Facts }> {
    let path = project.root;
    let found = project.facts;
    for (const [index, name] of names.entries()) {
      check();
      path = paths.join(path, name);
      const next = await facts(path);
      if (next === null) return refuse('missing');
      if (next.kind === 'link') return refuse('link');
      if (next.kind === 'folder') {
        if (isSkippedFolder(name)) refuse('skipped');
        if (next.hidden) refuse('hidden');
        if (next.placeholder) refuse('not-here');
      } else if (index < names.length - 1) {
        return refuse('not-a-folder');
      }
      found = next;
    }
    return { path, facts: found };
  }

  /** Why a file, as its facts say, is not read. */
  const fileRefusal = (file: Facts): ProjectReason | null => {
    if (file.kind !== 'file') return 'not-a-file';
    if (file.id === '') return 'unreadable';
    if (file.links !== 1) return 'hard-link';
    if (file.hidden) return 'hidden';
    if (file.placeholder) return 'not-here';
    return file.size > limits.fileBytes ? 'too-large' : null;
  };

  /** Reads all of a file that was opened, no further than the bound and than `left` of what the whole of the reading may take; `took` is told of every piece that was read. */
  async function readAll(
    file: ProjectFile,
    check: Check,
    left = limits.fileBytes,
    took: (count: number) => void = () => undefined,
  ): Promise<Uint8Array> {
    const most = Math.min(limits.fileBytes, left);
    const pieces: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      check();
      // One byte more than may be kept, so that a file that is longer is known to be.
      const buffer = new Uint8Array(Math.min(64 * 1024, most - total + 1));
      const count = await file.read(buffer, total);
      if (count === 0) break;
      total += count;
      took(count);
      if (total > most) refuse('too-large');
      pieces.push(buffer.subarray(0, count));
    }
    return Buffer.concat(pieces);
  }

  /**
   * The bytes of a file that was found at `names`: it is opened, and then what was opened is held against the file that was found and against where its name leads now (the same file, under a name that is
   * still inside the folder, with no link on the way). A name that was changed to lead elsewhere in between is found by one of the two, and the bytes are read through what was opened, not by the name.
   */
  async function bytesOf(
    project: Project,
    names: string[],
    found: { path: string; facts: Facts },
    check: Check,
    left?: number,
    took?: (count: number) => void,
  ): Promise<Uint8Array> {
    // Every way to the bytes of a file comes through here: a file of secrets is not read, however it was asked for, nor one of Beekeeper's own.
    if (isSecretName(names[names.length - 1] ?? '')) refuse('secret');
    if (isScratchName(names[names.length - 1] ?? '')) refuse('scratch');
    const no = fileRefusal(found.facts);
    if (no !== null) refuse(no);
    let file: ProjectFile;
    try {
      file = await disk.open(found.path);
    } catch {
      return refuse('unreadable');
    }
    try {
      await held(project, names, found, file, check);
      return await readAll(file, check, left, took);
    } finally {
      await file.close().catch(() => undefined);
    }
  }

  /** Holds what was opened against the file that was found and against where its name leads now: the same file, with one name, still inside the folder, with no link on the way. */
  async function held(
    project: Project,
    names: string[],
    found: { path: string; facts: Facts },
    file: ProjectFile,
    check: Check,
  ): Promise<void> {
    const opened = await file.facts();
    // An index is unique on one volume only: what was opened on another volume than the project is another file.
    if (
      opened.kind !== 'file' ||
      opened.id !== found.facts.id ||
      (opened.volume ?? '') !== project.volume ||
      opened.links !== 1
    ) {
      refuse('changed');
    }
    try {
      await walk(project, names, check);
      const real = await disk.realpath(found.path);
      const there = await facts(real);
      if (
        !inside(project.real, real) ||
        there === null ||
        there.kind !== 'file' ||
        there.id !== opened.id
      ) {
        refuse('changed');
      }
    } catch (error) {
      if (error instanceof Refusal && (error.reason === 'stopped' || error.reason === 'timeout')) {
        throw error;
      }
      refuse('changed');
    }
  }

  /**
   * A change of a file (AG-07b). It is not given up in the middle of a step, and what was done is told as it was done: a stop ends it before the next step, and never calls a change that was made
   * undone.
   */
  async function change(
    signal: AbortSignal,
    work: (check: Check) => Promise<ChangeResult>,
  ): Promise<ChangeResult> {
    const deadline = now() + limits.readMs;
    const check: Check = () => {
      if (signal.aborted) refuse('stopped');
      if (now() > deadline) refuse('timeout');
    };
    try {
      check();
      return await work(check);
    } catch (error) {
      return { ok: false, reason: error instanceof Refusal ? error.reason : 'unwritable' };
    }
  }

  /**
   * The content of a change in a file of its own beside where it goes: made where nothing is, checked to be inside the folder before anything is written to it, and handed to `place`, which
   * puts it in place with one call of Windows. It is taken away again unless it was put in place, and no other name is ever removed. Nothing is made or written once the step is not allowed.
   */
  async function staged(
    project: Project,
    above: string[],
    folder: string,
    data: Uint8Array,
    check: Check,
    look: LastLook,
    place: (temp: string) => Promise<void>,
  ): Promise<void> {
    const name = `.bk-write-${nonce()}.tmp`;
    const temp = paths.join(folder, name);
    await allow(look, check);
    let file: ProjectFile;
    try {
      file = await disk.create(temp);
    } catch {
      return refuse('unwritable');
    }
    let placed = false;
    try {
      try {
        // Made where its name leads: inside the folder, with no link on the way, and with one name.
        const found = { path: temp, facts: await file.facts() };
        await held(project, [...above, name], found, file, check);
        await allow(look, check);
        await file.write(data);
      } finally {
        await file.close().catch(() => undefined);
      }
      await place(temp);
      placed = true;
    } finally {
      if (!placed) await disk.unlink(temp).catch(() => undefined);
    }
  }

  /** Before each change of the disk: the step still has its last word, the task is not stopped, and the switches and modes allow it. */
  async function allow(look: LastLook, check: Check): Promise<void> {
    if (look.lastWord !== undefined && !(await look.lastWord())) refuse('not-allowed');
    check();
    if (!look.allowed()) refuse('not-allowed');
  }

  /** The last words, and then the one call that puts the change in place: nothing is awaited between the last check and the call of Windows. */
  async function put(
    look: LastLook,
    check: Check,
    call: (proceed: () => boolean) => Promise<PlaceResult>,
  ): Promise<void> {
    await allow(look, check);
    const stopped = (): boolean => {
      try {
        check();
        return false;
      } catch {
        return true;
      }
    };
    const result = await call(() => !stopped() && look.allowed());
    if (result === 'held') {
      check();
      refuse('not-allowed');
    }
    if (result === 'exists') refuse('exists');
    if (result === 'stranded') refuse('stranded');
    if (result !== 'moved') refuse('unwritable');
  }

  /**
   * The bytes of the file at `path` as it is now, or null when they cannot be read. What a change is held against once it is in place, so it is not cut short by the time or a stop.
   */
  async function contentsOf(path: string): Promise<Uint8Array | null> {
    let file: ProjectFile;
    try {
      file = await disk.open(path);
    } catch {
      return null;
    }
    try {
      return (await file.facts()).kind === 'file' ? await readAll(file, () => undefined) : null;
    } catch {
      return null;
    } finally {
      await file.close().catch(() => undefined);
    }
  }

  /**
   * A change that was put in place is what the user was asked about only when the file that it took the place of (`backup`) holds the text that they were shown, and the file the new one. Another
   * program may have saved the file, or changed the new one, in the instant before the call: then what was there is put back, and what was written by another is kept beside, never removed (c-adv
   * 181305 F1). A program that had the file open may write into the file of before at any time: it is removed only through a handle that none can write through, and kept while one can (c-win
   * 195749 F1). Gives the name of the file of before when it could not be removed.
   */
  async function settle(
    path: string,
    backup: string,
    before: Uint8Array,
    after: Uint8Array,
  ): Promise<string | undefined> {
    const old = await contentsOf(backup);
    const now = await contentsOf(path);
    if (sameBytes(old, before) && sameBytes(now, after)) {
      const removed = await disk.removeSame(backup, before);
      if (removed === 'removed') return undefined;
      if (removed === 'busy') return paths.basename(backup);
    }
    const aside = paths.join(paths.dirname(path), `.bk-old-${nonce()}.tmp`);
    const back =
      now === null
        ? await disk.createOnly(backup, path, () => true)
        : await disk.replace(backup, path, aside, () => true);
    if (back !== 'moved') refuse('stranded');
    // The new text of this change needs no copy; any other text, and a file that another program may still write to, stays.
    if (now !== null && (await disk.removeSame(aside, after)) !== 'removed') refuse('conflict');
    return refuse('changed');
  }

  async function editFile(
    root: string,
    at: string[],
    removed: readonly string[],
    added: readonly string[],
    check: Check,
    look: LastLook,
  ): Promise<ChangeResult> {
    const name = at[at.length - 1];
    if (name === undefined) return refuse('not-a-file');
    if (isSecretName(name)) refuse('secret');
    if (isScratchName(name)) refuse('scratch');
    const project = await open(root, check);
    const found = await walk(project, at, check);
    const no = fileRefusal(found.facts);
    if (no !== null) refuse(no);
    // The attribute is the user's word that it is not to be written: the call that would put a file over it is not left to say.
    if (found.facts.readonly) refuse('unwritable');
    const file = await disk.open(found.path);
    try {
      await held(project, at, found, file, check);
      const bytes = await readAll(file, check);
      const text = utf8Of(bytes) ?? refuse('not-utf8');
      const edited = replaceLines(text.body, removed, added);
      if (!edited.ok) return refuse(edited.found === 0 ? 'no-such-lines' : 'many-places');
      const next = Buffer.concat([text.bom, Buffer.from(edited.text, 'utf8')]);
      if (next.length > limits.fileBytes) refuse('too-large');
      const backup = paths.join(paths.dirname(found.path), `.bk-old-${nonce()}.tmp`);
      await staged(
        project,
        at.slice(0, -1),
        paths.dirname(found.path),
        next,
        check,
        look,
        async (temp) => {
          // Saved by another program while the change was worked out: nothing is put over that.
          if (!Buffer.from(await readAll(file, check)).equals(Buffer.from(bytes)))
            refuse('changed');
          const there = await facts(found.path);
          if (there === null || there.id !== found.facts.id) refuse('changed');
          // Nothing of ours has it open when Windows puts the new text over it (closing it again below does nothing).
          await file.close();
          await put(look, check, (proceed) => disk.replace(temp, found.path, backup, proceed));
        },
      );
      const left = await settle(found.path, backup, bytes, next);
      return { ok: true, path: relative(at), ...(left === undefined ? {} : { left }) };
    } finally {
      await file.close().catch(() => undefined);
    }
  }

  async function createFile(
    root: string,
    at: string[],
    lines: readonly string[],
    check: Check,
    look: LastLook,
  ): Promise<ChangeResult> {
    const name = at[at.length - 1];
    if (name === undefined || !isSafeName(name)) return refuse('not-a-file');
    if (isSecretName(name)) refuse('secret');
    if (isScratchName(name)) refuse('scratch');
    const project = await open(root, check);
    const above = at.slice(0, -1);
    const folder = await walk(project, above, check);
    if (folder.facts.kind !== 'folder') refuse('not-a-folder');
    const path = paths.join(folder.path, name);
    if ((await facts(path)) !== null) refuse('exists');
    const data = Buffer.from(lines.map((line) => `${line}\n`).join(''), 'utf8');
    await staged(project, above, folder.path, data, check, look, (temp) =>
      put(look, check, (proceed) => disk.createOnly(temp, path, proceed)),
    );
    // Not the text that the user was asked about (another program changed it as it was made, or it cannot be read): it is moved under a name that no task reads, where it can be.
    const made = await contentsOf(path);
    if (!sameBytes(made, data)) {
      if (made === null && (await disk.facts(path).catch(() => undefined)) === null) {
        refuse('changed');
      }
      const aside = paths.join(folder.path, `.bk-write-${nonce()}.tmp`);
      if ((await disk.createOnly(path, aside, () => true)) !== 'moved') refuse('unchecked');
      refuse('conflict');
    }
    return { ok: true, path: relative(at) };
  }

  /**
   * The names in a folder, sorted, as many as may still be looked at, and whether there were more. The folder is checked again after they were read: one that was changed for a link while it
   * was read is refused.
   */
  async function namesOf(
    project: Project,
    names: string[],
    folder: { path: string; facts: Facts },
    budget: { visited: number },
    check: Check,
  ): Promise<{ names: string[]; more: boolean }> {
    const found: string[] = [];
    let more = false;
    try {
      for await (const name of disk.entries(folder.path)) {
        check();
        if (budget.visited >= limits.visited) {
          more = true;
          break;
        }
        budget.visited += 1;
        found.push(name);
      }
    } catch (error) {
      if (error instanceof Refusal) throw error;
      refuse('unreadable');
    }
    try {
      const after =
        names.length === 0 ? await facts(folder.path) : (await walk(project, names, check)).facts;
      if (after === null || after.kind !== 'folder' || after.id !== folder.facts.id)
        refuse('changed');
    } catch (error) {
      if (error instanceof Refusal && (error.reason === 'stopped' || error.reason === 'timeout')) {
        throw error;
      }
      refuse('changed');
    }
    return { names: found.sort(byName), more };
  }

  /** The things in a folder that may be read: what may not is counted and not entered. */
  async function childrenOf(
    project: Project,
    names: string[],
    folder: { path: string; facts: Facts },
    budget: { visited: number; left: number },
    check: Check,
  ): Promise<{ folders: Array<[string, Facts]>; files: Array<[string, Facts]>; more: boolean }> {
    const listed = await namesOf(project, names, folder, budget, check);
    const folders: Array<[string, Facts]> = [];
    const files: Array<[string, Facts]> = [];
    for (const name of listed.names) {
      check();
      const path = paths.join(folder.path, name);
      let child: Facts | null = null;
      if (isSafeName(name)) {
        try {
          child = await disk.facts(path);
          if (child === null) continue;
        } catch {
          child = null;
        }
      }
      if (child === null || child.hidden || child.placeholder) budget.left += 1;
      else if (child.kind === 'folder' && !isSkippedFolder(name)) folders.push([name, child]);
      else if (
        child.kind === 'file' &&
        child.links === 1 &&
        !isSecretName(name) &&
        !isScratchName(name)
      ) {
        files.push([name, child]);
      } else budget.left += 1;
    }
    return { folders, files, more: listed.more };
  }

  /**
   * Runs one operation: its time, its stop, and a refusal for what it may not do. The disk is not waited for past the time or a stop (a drive that does not answer): what is under way ends at its
   * next look, and closes what it opened.
   */
  async function run<T>(
    ms: number,
    signal: AbortSignal,
    work: (check: Check) => Promise<T>,
  ): Promise<T | Refused> {
    const deadline = now() + ms;
    const check: Check = () => {
      if (signal.aborted) refuse('stopped');
      if (now() > deadline) refuse('timeout');
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abandon: () => void = () => undefined;
    try {
      check();
      const given = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Refusal('timeout')), ms);
        abandon = () => reject(new Refusal('stopped'));
        signal.addEventListener('abort', abandon, { once: true });
      });
      const result = await Promise.race([work(check), given]);
      // What came after a stop is not given.
      check();
      return result;
    } catch (error) {
      if (signal.aborted) return { ok: false, reason: 'stopped' };
      if (error instanceof Refusal) return { ok: false, reason: error.reason };
      return { ok: false, reason: 'unreadable' };
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', abandon);
    }
  }

  const relative = (names: string[]): string => names.join('\\');

  return {
    check: (root, signal) =>
      run(limits.listMs, signal, async (stop): Promise<{ ok: true }> => {
        await open(root, stop);
        return { ok: true };
      }),

    inPlace: (root) => {
      try {
        return disk.realpathNow(root).toLowerCase() === root.toLowerCase();
      } catch {
        return false;
      }
    },

    list: (root, at, depth, signal) =>
      run(limits.listMs, signal, async (check): Promise<ListResult> => {
        const project = await open(root, check);
        const start =
          at.length === 0
            ? { path: project.root, facts: project.facts }
            : await walk(project, at, check);
        if (start.facts.kind !== 'folder') refuse('not-a-folder');
        const entries: ProjectEntry[] = [];
        const budget = { visited: 0, left: 0 };
        let more = false;
        let shownChars = 0;
        // Whether another entry can be shown: there are not too many, and the model can be told of it (a path, with its size or a `\`).
        const room = (path: string): boolean => {
          shownChars += path.length + 12;
          if (entries.length < limits.entries && shownChars <= limits.chars) return true;
          more = true;
          return false;
        };
        const add = async (
          names: string[],
          folder: { path: string; facts: Facts },
          level: number,
        ): Promise<void> => {
          const children = await childrenOf(project, names, folder, budget, check);
          more ||= children.more;
          for (const [name, facts_] of children.folders) {
            const inner = [...names, name];
            if (!room(relative(inner))) return;
            entries.push({ path: relative(inner), folder: true, size: 0 });
            if (level < Math.min(depth, limits.depth)) {
              await add(inner, { path: paths.join(folder.path, name), facts: facts_ }, level + 1);
            }
          }
          for (const [name, file] of children.files) {
            const path = relative([...names, name]);
            if (!room(path)) return;
            entries.push({ path, folder: false, size: file.size });
          }
        };
        await add(at, start, 1);
        return { ok: true, entries, left: budget.left, more };
      }),

    read: (root, at, from, lines, signal, hide) =>
      run(limits.readMs, signal, async (check): Promise<ReadResult> => {
        const name = at[at.length - 1];
        if (name === undefined) return refuse('not-a-file');
        if (isSecretName(name)) refuse('secret');
        if (isScratchName(name)) refuse('scratch');
        const project = await open(root, check);
        const found = await walk(project, at, check);
        const text = decode(await bytesOf(project, at, found, check));
        if (text === null) return refuse('binary');
        const all = linesOf(hide(text));
        const first = Math.max(1, from);
        const wanted = Math.min(limits.lines, Math.max(0, lines));
        const shown: string[] = [];
        let size = 0;
        for (const line of all.slice(first - 1, first - 1 + wanted)) {
          const cut = cutLine(line, limits.line);
          // As much as the model can be shown: each line is told as "number| text".
          const told = String(first + shown.length).length + 2 + cut.length + 1;
          if (shown.length > 0 && size + told > limits.chars) break;
          size += told;
          shown.push(cut);
        }
        return {
          ok: true,
          path: relative(at),
          from: first,
          lines: shown,
          total: all.length,
          more: first - 1 + shown.length < all.length,
        };
      }),

    search: (root, at, words, limit, signal, hide) =>
      run(limits.searchMs, signal, async (check): Promise<SearchResult> => {
        const project = await open(root, check);
        const start =
          at.length === 0
            ? { path: project.root, facts: project.facts }
            : await walk(project, at, check);
        const most = Math.min(limit, limits.matches);
        const needle = words.toLowerCase();
        const matches: ProjectMatch[] = [];
        const budget = { visited: 0, left: 0, files: 0, bytes: 0 };
        let more = false;
        let full = false;
        let shownChars = 0;
        let unread = 0;

        // `aimed` is the one file that the search is aimed at: why it is not looked in is what the search says.
        const look = async (
          names: string[],
          path: string,
          file: Facts,
          aimed = false,
        ): Promise<void> => {
          if (file.size > limits.fileBytes) {
            unread += 1;
            return;
          }
          if (budget.files >= limits.files || budget.bytes + file.size > limits.bytes) {
            full = true;
            more = true;
            return;
          }
          budget.files += 1;
          let text: string | null;
          try {
            text = decode(
              await bytesOf(
                project,
                names,
                { path, facts: file },
                check,
                limits.bytes - budget.bytes,
                (count) => (budget.bytes += count),
              ),
            );
          } catch (error) {
            if (
              aimed ||
              (error instanceof Refusal &&
                (error.reason === 'stopped' || error.reason === 'timeout'))
            ) {
              throw error;
            }
            // One that grew past what may still be read ends the search.
            if (budget.bytes > limits.bytes) {
              full = true;
              more = true;
              return;
            }
            unread += 1;
            return;
          }
          if (text === null) {
            if (aimed) refuse('binary');
            return;
          }
          let here = 0;
          for (const [index, line] of linesOf(hide(text)).entries()) {
            const where = line.toLowerCase().indexOf(needle);
            if (where < 0) continue;
            if (matches.length >= most) {
              full = true;
              more = true;
              return;
            }
            if (here >= limits.perFile) {
              more = true;
              return;
            }
            here += 1;
            const found = around(line, placeInLine(line, where), limits.line);
            // As much as the model can be shown: each match is told as "path:line: text".
            shownChars += relative(names).length + String(index + 1).length + found.length + 4;
            if (shownChars > limits.chars) {
              full = true;
              more = true;
              return;
            }
            matches.push({ path: relative(names), line: index + 1, text: found });
          }
        };

        const visit = async (
          names: string[],
          folder: { path: string; facts: Facts },
          level: number,
        ): Promise<void> => {
          const children = await childrenOf(project, names, folder, budget, check);
          more ||= children.more;
          for (const [name, facts_] of children.folders) {
            if (full) return;
            if (level >= 32) {
              more = true;
              continue;
            }
            await visit(
              [...names, name],
              { path: paths.join(folder.path, name), facts: facts_ },
              level + 1,
            );
          }
          for (const [name, file] of children.files) {
            if (full) return;
            check();
            await look([...names, name], paths.join(folder.path, name), file);
          }
        };

        if (start.facts.kind === 'folder') await visit(at, start, 1);
        else {
          // A search that is aimed at one file says why that file is not read, as a read of it would.
          if (isSecretName(at[at.length - 1] ?? '')) refuse('secret');
          if (isScratchName(at[at.length - 1] ?? '')) refuse('scratch');
          const no = fileRefusal(start.facts);
          if (no !== null) refuse(no);
          await look(at, start.path, start.facts, true);
        }
        return { ok: true, matches, more, unread };
      }),

    edit: (root, at, removed, added, signal, look) =>
      change(signal, (check) => editFile(root, at, removed, added, check, look)),

    create: (root, at, lines, signal, look) =>
      change(signal, (check) => createFile(root, at, lines, check, look)),
  };
}
