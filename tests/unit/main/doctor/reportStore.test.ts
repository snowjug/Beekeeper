/**
 * The folder of the reports (DO-15), on a real disk: a new file that never replaces one, nothing through a link, and no half report.
 */
import { getEventListeners } from 'node:events';
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createReportStore, DISK_REPORT_FILES, type ReportFiles } from '@main/doctor/reportStore';
import { ReportStays } from '@main/hive/doctor/ports';

const open = (mayWrite: () => boolean = () => true, signal = new AbortController().signal) => ({
  mayWrite: () => Promise.resolve(mayWrite()),
  signal,
});

describe('the folder of the reports', () => {
  let documents = '';

  beforeEach(async () => {
    documents = await mkdtemp(join(tmpdir(), 'beekeeper-reports-'));
  });

  afterEach(async () => {
    await rm(documents, { recursive: true, force: true });
  });

  const store = (files?: Partial<ReportFiles>) =>
    createReportStore({
      documents: () => documents,
      ...(files === undefined ? {} : { files: { ...DISK_REPORT_FILES, ...files } }),
    });

  it('writes a new report in Documents\\Beekeeper\\Reports, and never replaces one', async () => {
    const reports = store();
    expect(reports.folder()).toBe(join(documents, 'Beekeeper', 'Reports'));
    const first = await reports.save('r.md', 'one', open());
    const second = await reports.save('r.md', 'two', open());
    expect(first).toBe(join(documents, 'Beekeeper', 'Reports', 'r.md'));
    expect(second).toBe(join(documents, 'Beekeeper', 'Reports', 'r (2).md'));
    expect(await readFile(first ?? '', 'utf8')).toBe('one');
    expect(await readFile(second ?? '', 'utf8')).toBe('two');
  });

  it('writes nothing through a folder that is a link', async () => {
    const elsewhere = await mkdtemp(join(tmpdir(), 'beekeeper-elsewhere-'));
    try {
      await mkdir(join(documents, 'Beekeeper'));
      await symlink(elsewhere, join(documents, 'Beekeeper', 'Reports'), 'junction');
      await expect(store().save('r.md', 'x', open())).rejects.toThrow(/link/);
      expect(await readdir(elsewhere)).toEqual([]);
    } finally {
      await rm(elsewhere, { recursive: true, force: true });
    }
  });

  it('leaves no half report when the write fails', async () => {
    const reports = store({
      create: async (path) => {
        const file = await DISK_REPORT_FILES.create(path);
        return {
          write: async (text) => {
            await writeFile(path, text.slice(0, 1));
            throw Object.assign(new Error('the disk is full'), { code: 'ENOSPC' });
          },
          close: () => file.close(),
        };
      },
    });
    await expect(reports.save('r.md', 'xyz', open())).rejects.toThrow('the disk is full');
    expect(await readdir(reports.folder())).toEqual([]);
  });

  // c-sec 075047 F1: a stop, or read-only mode, that comes while the folder is looked at.
  it('makes no file when the answer is no by the time the folder was looked at', async () => {
    let allowed = true;
    const made: string[] = [];
    const reports = store({
      lstat: (path) => {
        allowed = false;
        return DISK_REPORT_FILES.lstat(path);
      },
      create: (path) => {
        made.push(path);
        return DISK_REPORT_FILES.create(path);
      },
    });
    await expect(
      reports.save(
        'r.md',
        'x',
        open(() => allowed),
      ),
    ).resolves.toBeNull();
    expect(made).toEqual([]);
    expect(await readdir(reports.folder())).toEqual([]);
  });

  it('removes what it wrote when the answer is no by the time it is written', async () => {
    let allowed = true;
    const reports = store({
      create: async (path) => {
        const file = await DISK_REPORT_FILES.create(path);
        return {
          write: async (text, signal) => {
            await file.write(text, signal);
            allowed = false;
          },
          close: () => file.close(),
        };
      },
    });
    await expect(
      reports.save(
        'r.md',
        'x',
        open(() => allowed),
      ),
    ).resolves.toBeNull();
    expect(await readdir(reports.folder())).toEqual([]);
  });

  it('keeps nothing of a write that a stop ends, and never takes a report that was there before', async () => {
    await mkdir(join(documents, 'Beekeeper', 'Reports'), { recursive: true });
    await writeFile(join(documents, 'Beekeeper', 'Reports', 'r.md'), 'mine');
    const stop = new AbortController();
    const reports = store({
      create: async (path) => {
        const file = await DISK_REPORT_FILES.create(path);
        return {
          write: (text, signal) => {
            stop.abort();
            return file.write(text, signal);
          },
          close: () => file.close(),
        };
      },
    });
    await expect(
      reports.save(
        'r.md',
        'x',
        open(() => true, stop.signal),
      ),
    ).resolves.toBeNull();
    expect(await readdir(reports.folder())).toEqual(['r.md']);
    expect(await readFile(join(reports.folder(), 'r.md'), 'utf8')).toBe('mine');
  });

  // c-sec 094625 F1, c-win 085514 F1: an antivirus or OneDrive holds the new file, and the delete fails.
  it('removes a file that Windows holds for a moment, and says by name when it stays', async () => {
    const held = (refusals: number) => {
      let allowed = true;
      let left = refusals;
      const reports = createReportStore({
        documents: () => documents,
        sleep: () => Promise.resolve(),
        files: {
          ...DISK_REPORT_FILES,
          create: async (path) => {
            const file = await DISK_REPORT_FILES.create(path);
            return {
              write: async (text, signal) => {
                await file.write(text, signal);
                allowed = false;
              },
              close: () => file.close(),
            };
          },
          remove: (path) => {
            left -= 1;
            return left < 0
              ? DISK_REPORT_FILES.remove(path)
              : Promise.reject(Object.assign(new Error('busy'), { code: 'EBUSY' }));
          },
        },
      });
      return reports.save(
        'r.md',
        'x',
        open(() => allowed),
      );
    };
    await expect(held(2)).resolves.toBeNull();
    expect(await readdir(join(documents, 'Beekeeper', 'Reports'))).toEqual([]);
    await expect(held(100)).rejects.toEqual(new ReportStays('r.md'));
  });

  // c-win 085514 F3: a junction one level up got a folder made through it before it was looked at.
  it('makes nothing through a link that is the folder of Beekeeper', async () => {
    const elsewhere = await mkdtemp(join(tmpdir(), 'beekeeper-elsewhere-'));
    try {
      await symlink(elsewhere, join(documents, 'Beekeeper'), 'junction');
      await expect(store().save('r.md', 'x', open())).rejects.toThrow(/link/);
      expect(await readdir(elsewhere)).toEqual([]);
    } finally {
      await rm(elsewhere, { recursive: true, force: true });
    }
  });

  // c-win 204845 F1: Electron asks Windows for Documents once; where it is now is asked at each check.
  it('writes where Documents is now, as found at the last check, and asks nothing at the start', async () => {
    const moved = await mkdtemp(join(tmpdir(), 'beekeeper-moved-'));
    try {
      let asked = 0;
      let answer: string | null = moved;
      const reports = createReportStore({
        documents: () => documents,
        current: () => {
          asked += 1;
          return Promise.resolve(answer);
        },
      });
      expect(asked).toBe(0);
      await reports.look?.();
      expect(await reports.save('r.md', 'x', open())).toBe(
        join(moved, 'Beekeeper', 'Reports', 'r.md'),
      );
      // A look that learns nothing keeps what was found.
      answer = null;
      await reports.look?.();
      expect(reports.folder()).toBe(join(moved, 'Beekeeper', 'Reports'));
    } finally {
      await rm(moved, { recursive: true, force: true });
    }
  });

  // Phase gate security review: a link at Documents or above it that leads to a share makes it a network folder, though its drive is a disk of this PC.
  it.each([
    ['Documents itself', 'C:\\Users\\me\\Documents', '\\\\server\\share\\me', true],
    ['a folder above it', 'C:\\Users', '\\??\\UNC\\server\\share', true],
    ['another disk of this PC', 'C:\\Users\\me\\Documents', 'D:\\Documents', false],
  ])('knows where a link at %s leads', async (_, link, target, network) => {
    const read: string[] = [];
    const reports = createReportStore({
      documents: () => 'C:\\Users\\me\\Documents',
      drives: { kindOf: () => Promise.resolve('local') },
      readLink: (path) => {
        read.push(path);
        return path === link
          ? Promise.resolve(target)
          : Promise.reject(Object.assign(new Error('not a link'), { code: 'EINVAL' }));
      },
    });
    await new Promise(setImmediate);
    expect(reports.remote?.()).toBe(network);
    // Nothing on the share is read: where a link leads is followed from what was read.
    expect(read.filter((path) => path.startsWith('\\\\'))).toEqual([]);
  });

  // c-cor 215416 F2: a stop ends the look for Documents, and a look that was ended moves nothing.
  it('gives up looking for Documents when the step is stopped', async () => {
    const stop = new AbortController();
    const reports = createReportStore({
      documents: () => documents,
      current: (signal) =>
        new Promise((resolve) => signal?.addEventListener('abort', () => resolve(null))),
    });
    const looking = reports.look?.(stop.signal);
    stop.abort();
    await looking;
    expect(reports.folder()).toBe(join(documents, 'Beekeeper', 'Reports'));
  });

  // c-adv 235622 F1: a look that was begun before and answers after a newer one says nothing.
  it.each<[string, string, 'remote' | 'synced']>([
    ['a share', '\\\\server\\share', 'remote'],
    ['OneDrive', 'D:\\OneDrive\\Documents', 'synced'],
  ])(
    'keeps what a newer look found of a link to %s when an older one answers',
    async (_, to, what) => {
      let older: (target: string) => void = () => undefined;
      let looks = 0;
      const reports = createReportStore({
        documents: () => 'C:\\Users\\me\\Documents',
        drives: { kindOf: () => Promise.resolve('local') },
        readLink: (path) => {
          if (path !== 'C:\\Users\\me\\Documents') {
            return Promise.reject(Object.assign(new Error('not a link'), { code: 'EINVAL' }));
          }
          looks += 1;
          return looks === 1 ? new Promise((resolve) => (older = resolve)) : Promise.resolve(to);
        },
      });
      await new Promise(setImmediate);
      await reports.look?.();
      expect(reports[what]?.()).toBe(true);
      older('D:\\Documents');
      await new Promise(setImmediate);
      expect(reports[what]?.()).toBe(true);
    },
  );

  // c-cor 003640 F2: an older look that a stop ended says nothing, and holds back nothing of a newer one.
  it('keeps what a newer look reads when a stop ends an older one meanwhile', async () => {
    let newer: (target: string) => void = () => undefined;
    let asked = 0;
    let reads = 0;
    const reports = createReportStore({
      documents: () => 'C:\\Users\\me\\Documents',
      // The first look waits for Windows until it is stopped; the second is told at once.
      current: (signal) =>
        (asked += 1) === 1
          ? new Promise((resolve) => signal?.addEventListener('abort', () => resolve(null)))
          : Promise.resolve(null),
      drives: { kindOf: () => Promise.resolve('local') },
      readLink: (path) => {
        // The first read of Documents is the one at the start.
        if (path === 'C:\\Users\\me\\Documents' && (reads += 1) === 2) {
          return new Promise((resolve) => (newer = resolve));
        }
        return Promise.reject(Object.assign(new Error('not a link'), { code: 'EINVAL' }));
      },
    });
    await new Promise(setImmediate);
    const stop = new AbortController();
    const older = reports.look?.(stop.signal);
    const looking = reports.look?.();
    await new Promise(setImmediate);
    stop.abort();
    await older;
    await new Promise(setImmediate);
    newer('\\\\server\\share\\me');
    await looking;
    expect(reports.remote?.()).toBe(true);
  });

  it('takes where Documents is from an older look when a stop ends a newer one', async () => {
    let older: (path: string) => void = () => undefined;
    let asked = 0;
    const reports = createReportStore({
      documents: () => 'C:\\Users\\me\\Documents',
      current: (signal) =>
        new Promise((resolve) => {
          if ((asked += 1) === 1) older = resolve;
          else signal?.addEventListener('abort', () => resolve(null));
        }),
    });
    const first = reports.look?.();
    const stop = new AbortController();
    const second = reports.look?.(stop.signal);
    stop.abort();
    await second;
    older('E:\\Documents');
    await first;
    expect(reports.folder()).toBe(join('E:\\Documents', 'Beekeeper', 'Reports'));
  });

  // c-adv 013933 F1: the signal of a task is used for each of its looks, so none may stay listening to it.
  it('leaves no listener on the signal of a look that ended', async () => {
    const reports = createReportStore({
      documents: () => documents,
      current: () => Promise.resolve(documents),
    });
    const stop = new AbortController();
    await reports.look?.(stop.signal);
    await reports.look?.(stop.signal);
    expect(getEventListeners(stop.signal, 'abort')).toHaveLength(0);
  });

  // c-adv 235622 F3: a stop ends a look wherever it is, and what a stopped look finds is not taken.
  it('ends a stopped look while a link is read, and takes nothing that it reads', async () => {
    let local = false;
    let release: () => void = () => undefined;
    const reports = createReportStore({
      documents: () => 'C:\\Users\\me\\Documents',
      drives: { kindOf: () => Promise.resolve(local ? 'local' : 'remote') },
      readLink: () => new Promise((resolve) => (release = () => resolve('D:\\Documents'))),
    });
    await new Promise(setImmediate);
    expect(reports.remote?.()).toBe(true);
    local = true;
    const stop = new AbortController();
    const looking = reports.look?.(stop.signal);
    await new Promise(setImmediate);
    stop.abort();
    await looking;
    release();
    await new Promise(setImmediate);
    expect(reports.remote?.()).toBe(true);
  });

  it('knows a mapped network drive by its kind', async () => {
    const asked: string[] = [];
    const reports = createReportStore({
      documents: () => documents,
      drives: {
        kindOf: (root) => {
          asked.push(root);
          return Promise.resolve('remote');
        },
      },
    });
    await Promise.resolve();
    expect(reports.remote?.()).toBe(true);
    expect(asked[0]).toBe(win32.parse(reports.folder()).root);
    expect(store().remote?.()).toBe(false);
  });

  // c-win 143230 F3: Windows may answer about a drive that Documents has left after it answered about the new one.
  it('does not take a late answer about the old drive for the new one', async () => {
    let folder = 'C:\\Users\\me\\Documents';
    const answers = new Map<string, (kind: 'local' | 'remote') => void>();
    const reports = createReportStore({
      documents: () => folder,
      drives: { kindOf: (root) => new Promise((resolve) => answers.set(root, resolve)) },
    });
    folder = 'Z:\\Documents';
    const looking = reports.look?.();
    answers.get('Z:\\')?.('remote');
    answers.get('C:\\')?.('local');
    await looking;
    await new Promise(setImmediate);
    expect(reports.remote?.()).toBe(true);
  });
});
