/**
 * The folder of the reports (DO-15), on a real disk: a new file that never replaces one, nothing through a link, and no half report.
 */
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createReportStore } from '@main/doctor/reportStore';

describe('the folder of the reports', () => {
  let documents = '';

  beforeEach(async () => {
    documents = await mkdtemp(join(tmpdir(), 'beekeeper-reports-'));
  });

  afterEach(async () => {
    await rm(documents, { recursive: true, force: true });
  });

  const store = () => createReportStore({ documents: () => documents });

  it('writes a new report in Documents\\Beekeeper\\Reports, and never replaces one', async () => {
    const reports = store();
    expect(reports.folder()).toBe(join(documents, 'Beekeeper', 'Reports'));
    const first = await reports.save('r.md', 'one');
    const second = await reports.save('r.md', 'two');
    expect(first).toBe(join(documents, 'Beekeeper', 'Reports', 'r.md'));
    expect(second).toBe(join(documents, 'Beekeeper', 'Reports', 'r (2).md'));
    expect(await readFile(first, 'utf8')).toBe('one');
    expect(await readFile(second, 'utf8')).toBe('two');
  });

  it('writes nothing through a folder that is a link', async () => {
    const elsewhere = await mkdtemp(join(tmpdir(), 'beekeeper-elsewhere-'));
    try {
      await mkdir(join(documents, 'Beekeeper'));
      await symlink(elsewhere, join(documents, 'Beekeeper', 'Reports'), 'junction');
      await expect(store().save('r.md', 'x')).rejects.toThrow(/link/);
      expect(await readdir(elsewhere)).toEqual([]);
    } finally {
      await rm(elsewhere, { recursive: true, force: true });
    }
  });

  it('leaves no half report when the write fails', async () => {
    const reports = createReportStore({
      documents: () => documents,
      write: async (path, text) => {
        await writeFile(path, text.slice(0, 1));
        throw Object.assign(new Error('the disk is full'), { code: 'ENOSPC' });
      },
    });
    await expect(reports.save('r.md', 'xyz')).rejects.toThrow('the disk is full');
    expect(await readdir(reports.folder())).toEqual([]);
  });
});
