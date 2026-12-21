import { describe, expect, it, vi } from 'vitest';
import type { AuditRecord } from '@shared/guardian/audit';
import { fileChangesAudit, wordsOf } from '@main/hive/tools/files/changes/auditNotes';
import type { AuditNote } from '@main/hive/tools/files/changes/engine';
import { forTheName } from '@main/guardian/record';

const logger = () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() });

const begin: AuditNote = {
  what: 'organize',
  phase: 'begin',
  files: 37,
  folder: 'Downloads',
  by: 'user',
};
const end: AuditNote = { ...begin, phase: 'end', files: 35 };

function setup(over: { isPrivate?: boolean; fails?: boolean } = {}) {
  const records: AuditRecord[] = [];
  const log = logger();
  const audit = fileChangesAudit({
    append: (record) => {
      if (over.fails === true) throw new Error('the log is full');
      records.push(record);
    },
    isPrivate: () => over.isPrivate === true,
    logger: log,
  });
  return { audit, records, log };
}

describe('what the audit log is told of a change of files', () => {
  it('says what is about to be done before it is, as a step of the system, by the user', () => {
    const { audit, records } = setup();
    expect(audit(begin)).toBe(true);
    expect(records).toEqual([
      {
        type: 'system',
        actor: 'user',
        kind: 'file.move',
        note: 'Sorting up to 37 files in Downloads',
      },
    ]);
  });

  it('says how it ended, with the number of files that were moved, as a result', () => {
    const { audit, records } = setup();
    expect(audit(end)).toBe(true);
    expect(records).toEqual([
      {
        type: 'result',
        actor: 'user',
        kind: 'file.move',
        outcome: 'ok',
        note: 'Moved 35 files in Downloads',
      },
    ]);
  });

  it('has words for putting files back, and says "file" for one', () => {
    expect(wordsOf({ ...begin, what: 'undo', files: 1 })).toBe(
      'Putting back up to 1 file in Downloads',
    );
    expect(wordsOf({ ...end, what: 'undo', files: 1 })).toBe('Put back 1 file in Downloads');
    expect(wordsOf({ ...end, files: 0 })).toBe('Moved 0 files in Downloads');
  });

  it('has words for renaming files, in numbers and the name of the folder, and no name of a file', () => {
    expect(wordsOf({ ...begin, what: 'rename' })).toBe('Renaming up to 37 files in Downloads');
    expect(wordsOf({ ...end, what: 'rename', files: 1 })).toBe('Renamed 1 file in Downloads');
    const { audit, records } = setup();
    audit({ ...begin, what: 'rename' });
    audit({ ...end, what: 'rename' });
    expect(records.map((record) => record.kind)).toEqual(['file.move', 'file.move']);
    expect(records.map((record) => record.note)).toEqual([
      'Renaming up to 37 files in Downloads',
      'Renamed 35 files in Downloads',
    ]);
  });

  it('says that a task asked, for the one that is not the user', () => {
    const { audit, records } = setup();
    audit({ ...begin, by: 'task:t1' });
    expect(records[0]).toMatchObject({ actor: 'queen' });
  });

  it.each([
    ['pin: 4937', '4937'],
    ['api_key: abcdefgh', 'abcdefgh'],
    ['password: orchid', 'orchid'],
    ['token=Zx81QqLm', 'Zx81QqLm'],
  ])('leaves no word of a folder that is called %j in the log, in any note', (folder, secret) => {
    const { audit, records } = setup();
    expect(audit({ ...begin, folder })).toBe(true);
    expect(audit({ ...end, folder })).toBe(true);
    expect(audit({ ...begin, what: 'undo', folder })).toBe(true);
    expect(JSON.stringify(records)).not.toContain(secret);
    // A label stands for the name, in the words that Guardian uses for one.
    expect(forTheName(folder)).not.toBe(folder);
    expect(records[0]).toMatchObject({ note: `Sorting up to 37 files in ${forTheName(folder)}` });
    expect(records[1]).toMatchObject({ note: `Moved 35 files in ${forTheName(folder)}` });
    expect(records[2]).toMatchObject({
      note: `Putting back up to 37 files in ${forTheName(folder)}`,
    });
  });

  it.each(['Downloads', 'Mes téléchargements', 'Password Safe', 'Taxes 2026', '日本語'])(
    'keeps the name of a folder that is called %j as it is',
    (folder) => {
      expect(wordsOf({ ...begin, folder })).toBe(`Sorting up to 37 files in ${folder}`);
      expect(wordsOf({ ...end, folder })).toBe(`Moved 35 files in ${folder}`);
    },
  );

  it('leaves out every word in a private session, and still says that a change was made and how it ended', () => {
    const { audit, records } = setup({ isPrivate: true });
    audit(begin);
    audit(end);
    expect(records).toEqual([
      { type: 'system', actor: 'user', kind: 'file.move' },
      { type: 'result', actor: 'user', kind: 'file.move', outcome: 'ok' },
    ]);
  });

  it('says that it could not be written, and why in the log of the program, when it cannot', () => {
    const { audit, log } = setup({ fails: true });
    expect(audit(begin)).toBe(false);
    expect(log.error).toHaveBeenCalledWith('The audit log could not be written', expect.anything());
  });
});
