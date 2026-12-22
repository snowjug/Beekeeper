/**
 * The folder of the reports (DO-15), on a real disk: a new file that never replaces one, nothing through a link, and no half report.
 */
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createReportStore, DISK_REPORT_FILES, type ReportFiles } from '@main/doctor/reportStore';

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
});
