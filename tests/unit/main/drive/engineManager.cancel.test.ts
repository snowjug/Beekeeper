import { createHash } from 'node:crypto';
import type * as Fs from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import type * as FsPromises from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DESKDIVE_WINDOWS_X64, type EngineSpec } from '@shared/hive/engine';
import { EngineManager, type ArchiveExtractor } from '@main/drive/engineManager';
import { createFakeLogger } from '../commands/helpers';

/**
 * A cancel that comes after the archive was unpacked. The files that the install uses from then on are watched: each
 * call that ends is a step, in the order that they come, and a test says after which step the cancel comes. They are
 * only watched from the end of the unpacking, so that the download and the rest of the tests use the disk as it is.
 */
const watch = vi.hoisted(() => {
  const state = {
    armed: false,
    steps: [] as string[],
    after: null as ((step: string) => void) | null,
  };
  const mark = (step: string): void => {
    if (!state.armed) return;
    state.steps.push(step);
    state.after?.(step);
  };
  const ended = async <T>(step: string, work: Promise<T>): Promise<T> => {
    const result = await work;
    mark(step);
    return result;
  };
  return { state, mark, ended };
});

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>();
  const where = (path: unknown): string => basename(String(path));
  return {
    ...actual,
    readdir: ((...args: Parameters<typeof actual.readdir>) =>
      watch.ended('readdir', actual.readdir(...args))) as unknown as typeof actual.readdir,
    stat: ((...args: Parameters<typeof actual.stat>) =>
      watch.ended('stat', actual.stat(...args))) as unknown as typeof actual.stat,
    rm: (...args: Parameters<typeof actual.rm>) =>
      watch.ended(`rm ${where(args[0])}`, actual.rm(...args)),
    mkdir: ((...args: Parameters<typeof actual.mkdir>) =>
      watch.ended(
        `mkdir ${where(args[0])}`,
        actual.mkdir(...args),
      )) as unknown as typeof actual.mkdir,
    rename: (...args: Parameters<typeof actual.rename>) =>
      watch.ended('rename', actual.rename(...args)),
    writeFile: ((...args: Parameters<typeof actual.writeFile>) =>
      watch.ended(
        `writeFile ${where(args[0])}`,
        actual.writeFile(...args),
      )) as unknown as typeof actual.writeFile,
  };
});

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof Fs>();
  return {
    ...actual,
    // The program is hashed through one of these streams: the end of it is a step of the install.
    createReadStream: (...args: Parameters<typeof actual.createReadStream>) => {
      const stream = actual.createReadStream(...args);
      stream.on('end', () => watch.mark('hash'));
      return stream;
    },
  };
});

const sha = (data: Buffer): string => createHash('sha256').update(data).digest('hex');
const PROGRAM = Buffer.from('MZ-this-is-the-program'.repeat(40));
const ARCHIVE = Buffer.from('PK-fake-archive-bytes'.repeat(100));

const SPEC: EngineSpec = {
  ...DESKDIVE_WINDOWS_X64,
  artifact: {
    url: 'https://example.test/releases/deskdive.zip',
    archiveBytes: ARCHIVE.length,
    archiveSha256: sha(ARCHIVE),
    file: 'deskdive.exe',
    fileBytes: PROGRAM.length,
    fileSha256: sha(PROGRAM),
  },
};

const fakeFetch = (() =>
  Promise.resolve(
    new Response(new Uint8Array(ARCHIVE), { status: 200 }),
  )) as unknown as typeof fetch;

let root = '';

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'beekeeper-engine-cancel-'));
  watch.state.armed = false;
  watch.state.steps = [];
  watch.state.after = null;
});

afterEach(async () => {
  watch.state.armed = false;
  await rm(root, { recursive: true, force: true });
});

function manager(extract: ArchiveExtractor) {
  return new EngineManager({
    rootDir: root,
    fetch: fakeFetch,
    logger: createFakeLogger(),
    spec: SPEC,
    backoffMs: () => 1,
    extract,
  });
}

const version = (): string => join(root, SPEC.version);
const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false,
  );

/** Every step of an install, in order, from the end of the unpacking to the last one. */
const STEPS = [
  'unpacked',
  'readdir',
  'stat',
  'hash',
  'rm 0.3.0',
  'mkdir 0.3.0',
  'rename',
  'writeFile engine.json',
  'rm .downloads',
] as const;
type Step = (typeof STEPS)[number];

/** Installs, with the cancel coming right after `cancelAfter` (never when null), and says what was done after it. */
async function install(cancelAfter: Step | null, leftOver = false) {
  const engines = manager(async (_archive, destination) => {
    await writeFile(join(destination, SPEC.artifact.file), PROGRAM);
    watch.state.armed = true;
    watch.mark('unpacked');
  });
  watch.state.after = (step) => {
    if (step === cancelAfter) engines.cancel();
  };
  if (leftOver) {
    await mkdir(version(), { recursive: true });
    await writeFile(join(version(), 'left-over.txt'), 'x');
  }
  await engines.install();
  watch.state.armed = false;
  const done = [...watch.state.steps];
  return { engines, done, after: done.slice(done.indexOf(cancelAfter ?? STEPS[0]) + 1) };
}

describe('the steps of an install after the archive was unpacked', () => {
  it('are the ones that the tests below cancel between, in this order', async () => {
    const { engines, done } = await install(null);
    expect(done).toEqual([...STEPS]);
    expect(engines.status().state).toBe('ready');
  });
});

describe('a cancel that comes after the archive was unpacked', () => {
  it('does not install: the program is not checked, put in place or taken for ready (between the unpacking and the check of the file)', async () => {
    let unpacked: () => void = () => undefined;
    const reached = new Promise<void>((resolve) => {
      unpacked = resolve;
    });
    const engines = manager(async (_archive, destination) => {
      await writeFile(join(destination, SPEC.artifact.file), PROGRAM);
      unpacked();
    });
    const installing = engines.install();
    await reached;
    engines.cancel();
    await installing;
    expect(engines.status().state).toBe('missing');
    expect(engines.binaryPath()).toBeNull();
    expect(await exists(version())).toBe(false);
  });

  it.each(['unpacked', 'readdir', 'stat', 'hash'] as const)(
    'right after the step %s asks nothing more of the disk, leaves what was there as it was and installs nothing',
    async (step) => {
      const { engines, after } = await install(step, true);
      expect(after).toEqual([]);
      expect(engines.status()).toMatchObject({ state: 'missing' });
      expect(engines.status().message).toBeUndefined();
      expect(engines.binaryPath()).toBeNull();
      expect(await readdir(version())).toEqual(['left-over.txt']);
    },
  );

  it.each(['rm 0.3.0', 'mkdir 0.3.0', 'rename'] as const)(
    'right after the step %s puts nothing more in place and takes away what it had put there, so that no half of an install is left',
    async (step) => {
      const { engines, after } = await install(step, true);
      // Only the removal of the folder may come after it.
      expect(after.filter((done) => done !== 'rm 0.3.0')).toEqual([]);
      expect(engines.status()).toMatchObject({ state: 'missing' });
      expect(engines.status().message).toBeUndefined();
      expect(engines.binaryPath()).toBeNull();
      expect(await exists(version())).toBe(false);
    },
  );

  it.each(['writeFile engine.json', 'rm .downloads'] as const)(
    'right after the step %s comes to a program that is in place, and the install says that it finished',
    async (step) => {
      const { engines } = await install(step);
      expect(engines.status().state).toBe('ready');
      expect(engines.binaryPath()).toBe(join(version(), SPEC.artifact.file));
      expect((await readdir(version())).sort()).toEqual([SPEC.artifact.file, 'engine.json']);
      expect(await readdir(root)).toEqual([SPEC.version]);
    },
  );
});
