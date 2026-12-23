/**
 * The document that keeps the workspaces, over the real store of documents of the app (`JsonStore`) and a real folder: a file that is there is read as it is, a file that is not a document of workspaces is put
 * aside and not written over, and what was written is in the file after `flush`.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { snapRect } from '@shared/hive/tools/windows/layout';
import type { WorkspacesFile } from '@shared/hive/tools/workspaces/model';
import { JsonStore } from '@main/services/jsonStore';
import type { IpcRouter } from '@main/ipc/router';
import { registerWorkspacesHandlers } from '@main/hive/tools/workspaces/handlers';
import {
  emptyWorkspaces,
  parseWorkspacesFile,
  workspaceStoreOver,
} from '@main/hive/tools/workspaces/store';
import { createWorkspaces, type Workspaces } from '@main/hive/tools/workspaces/service';
import { FULL, listed, windowsWorld } from '../windows/support';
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

/** A document whose file cannot be written: the folder that it is to be in is a file. Taking that file away makes it writable. */
const blocked = (): JsonStore<WorkspacesFile> => {
  writeFileSync(join(folder, 'blocked'), 'a file where the folder of the document should be');
  return new JsonStore<WorkspacesFile>({
    filePath: join(folder, 'blocked', 'workspaces.json'),
    defaults: emptyWorkspaces,
    parse: parseWorkspacesFile,
    debounceMs: 5,
    retryMs: 60_000,
  });
};

const service = (store: JsonStore<WorkspacesFile>) =>
  createWorkspaces({
    store: workspaceStoreOver(store),
    policy: () => ({ enabled: true, readOnly: false }),
    isPrivate: () => false,
    newId: () => idOf(7),
  });

/** The channels of the settings window, asked as the router asks them. */
function asked(workspaces: Workspaces) {
  const handlers = new Map<string, (input?: unknown) => unknown>();
  const router = {
    handle: (channel: string, handler: (input?: unknown) => unknown) => {
      handlers.set(channel, handler);
    },
  } as unknown as Pick<IpcRouter, 'handle'>;
  registerWorkspacesHandlers({ router, workspaces });
  return async (channel: string, input?: unknown): Promise<unknown> =>
    await handlers.get(channel)?.(input);
}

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

describe('what the page of Settings is told of the disk when a workspace is kept', () => {
  const reading = { name: 'Reading', items: [{ kind: 'app', app: 'kindle' }] };

  it('says that a workspace is on the disk when it was written, and that it is not when the file cannot be written, until it can', async () => {
    const ask = asked(service(open()));
    expect(await ask('workspaces:save', reading)).toMatchObject({ ok: true, onDisk: true });
    expect(await ask('workspaces:list')).toMatchObject({ ready: true, onDisk: true });
    expect(JSON.parse(readFileSync(join(folder, 'workspaces.json'), 'utf8'))).toMatchObject({
      workspaces: [{ name: 'Reading' }],
    });

    const unwritable = asked(service(blocked()));
    // It is kept in memory and listed, and not said to be saved.
    expect(await unwritable('workspaces:save', reading)).toMatchObject({
      ok: true,
      onDisk: false,
      workspace: { name: 'Reading' },
    });
    expect(await unwritable('workspaces:list')).toMatchObject({
      ready: true,
      onDisk: false,
      workspaces: [{ name: 'Reading' }],
    });
    // The folder is free again: asking for the list writes what is waiting.
    rmSync(join(folder, 'blocked'));
    expect(await unwritable('workspaces:list')).toMatchObject({ ready: true, onDisk: true });
    expect(
      JSON.parse(readFileSync(join(folder, 'blocked', 'workspaces.json'), 'utf8')),
    ).toMatchObject({ workspaces: [{ name: 'Reading' }] });
  });

  it('says the same of a workspace that the bar makes of the windows that are open', async () => {
    const screen = windowsWorld([listed('1', 'winword.exe', snapRect(FULL.work, 'left'))]);
    const none = {
      findApps: () => Promise.resolve([]),
      findAppsByProgram: () => Promise.resolve([]),
    };
    const capturing = (store: JsonStore<WorkspacesFile>) =>
      createWorkspaces({
        store: workspaceStoreOver(store),
        windows: screen.arranger,
        policy: () => ({ enabled: true, readOnly: false }),
        isPrivate: () => false,
        newId: () => idOf(7),
      });
    const signal = new AbortController().signal;
    expect(await capturing(open()).capture('Writing', none, signal)).toMatchObject({
      ok: true,
      onDisk: true,
    });
    expect(await capturing(blocked()).capture('Writing', none, signal)).toMatchObject({
      ok: true,
      onDisk: false,
      workspace: { name: 'Writing' },
    });
  });
});
