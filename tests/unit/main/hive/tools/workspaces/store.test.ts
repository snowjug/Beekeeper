/**
 * The document that keeps the workspaces, over the real store of documents of the app (`JsonStore`) and a real folder: a file that is there is read as it is, a file that is not a document of workspaces is put
 * aside and not written over, and what was written is in the file after `flush`.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { JsonStore } from '@main/services/jsonStore';
import type { WorkspacesFile } from '@shared/hive/tools/workspaces/model';
import {
  emptyWorkspaces,
  parseWorkspacesFile,
  workspaceStoreOver,
} from '@main/hive/tools/workspaces/store';
import { createWorkspaces } from '@main/hive/tools/workspaces/service';
import { idOf, workspace } from './support';

let folder = '';
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'beekeeper-workspaces-'));
});
afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

const open = (): JsonStore<WorkspacesFile> =>
  new JsonStore<WorkspacesFile>({
    filePath: join(folder, 'workspaces.json'),
    defaults: emptyWorkspaces,
    parse: parseWorkspacesFile,
    debounceMs: 5,
  });

const service = (store: JsonStore<WorkspacesFile>) =>
  createWorkspaces({
    store: workspaceStoreOver(store),
    policy: () => ({ enabled: true, readOnly: false }),
    isPrivate: () => false,
    newId: () => idOf(7),
  });

describe('the document that keeps the workspaces', () => {
  it('starts empty, keeps what is saved after a flush, and is read again from the file', async () => {
    const first = open();
    expect(workspaceStoreOver(first).read()).toEqual({ version: 1, workspaces: [] });
    const kept = service(first);
    expect(
      kept.save({ name: 'Writing', items: [{ kind: 'app', app: 'word', slot: 'left' }] }),
    ).toMatchObject({
      ok: true,
    });
    expect(await kept.flush()).toBe(true);
    const text = readFileSync(join(folder, 'workspaces.json'), 'utf8');
    expect(JSON.parse(text)).toEqual({
      version: 1,
      workspaces: [
        { id: idOf(7), name: 'Writing', items: [{ kind: 'app', app: 'word', slot: 'left' }] },
      ],
    });
    const again = service(open());
    expect(again.list().map((one) => one.name)).toEqual(['Writing']);
  });

  it('says that a deletion is on the disk only when it is', async () => {
    const store = open();
    const kept = service(store);
    kept.save({ name: 'Writing', items: [{ kind: 'app', app: 'word' }] });
    await kept.flush();
    expect(kept.remove(idOf(7))).toMatchObject({ ok: true });
    expect(await kept.flush()).toBe(true);
    expect(JSON.parse(readFileSync(join(folder, 'workspaces.json'), 'utf8'))).toEqual({
      version: 1,
      workspaces: [],
    });
  });

  it('puts a file aside that is not a document of workspaces, starts empty and keeps what the file said', () => {
    const wrong = JSON.stringify({
      version: 1,
      workspaces: [workspace('Bad', [{ kind: 'app', app: 'C:\\evil.exe' }])],
    });
    writeFileSync(join(folder, 'workspaces.json'), wrong);
    const store = open();
    expect(workspaceStoreOver(store).read()).toEqual({ version: 1, workspaces: [] });
    expect(service(store).list()).toEqual([]);
    const names = readdirSync(folder);
    expect(names.some((name) => name.startsWith('workspaces.json.corrupt'))).toBe(true);
    const aside = names.find((name) => name.startsWith('workspaces.json.corrupt'));
    expect(readFileSync(join(folder, aside ?? ''), 'utf8')).toBe(wrong);
  });

  it('does not take a file of another version for its own', () => {
    writeFileSync(join(folder, 'workspaces.json'), JSON.stringify({ version: 2, workspaces: [] }));
    expect(service(open()).list()).toEqual([]);
    expect(readdirSync(folder).some((name) => name.startsWith('workspaces.json.corrupt'))).toBe(
      true,
    );
  });
});
