/**
 * A change of the workspaces that the bar makes is told to the page of Settings that is open: the store of the workspaces tells each change that its document took, `app.ts` (which no test runs, so it is read as it
 * is) says it to the windows, and only the settings window may hear it, with nothing of a workspace in it: the page asks for the list again.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { canReceive, EVENT_CHANNELS } from '@shared/ipc/channels';
import { eventSchemas } from '@shared/ipc/schemas';
import { StoreLockedError } from '@shared/storeLocked';
import { WINDOW_ROLES } from '@shared/windows';
import type { WorkspacesFile } from '@shared/hive/tools/workspaces/model';
import { createWorkspaces } from '@main/hive/tools/workspaces/service';
import { emptyWorkspaces, workspaceStoreOver } from '@main/hive/tools/workspaces/store';
import { idOf } from './support';

/** A document in memory, as the store of documents of the app is to the workspaces. */
function document(refuses = false) {
  let kept: WorkspacesFile = emptyWorkspaces();
  return {
    get: () => kept,
    isReady: () => true,
    set: (next: WorkspacesFile) => {
      if (refuses) throw new StoreLockedError();
      kept = next;
    },
    flush: () => Promise.resolve(true),
  };
}

describe('a change of the workspaces', () => {
  it('is told after each save and deletion, once the document has it, and not for what is refused', () => {
    const seen: number[] = [];
    const changed = vi.fn(() => seen.push(service.list().length));
    const service = createWorkspaces({
      store: workspaceStoreOver(document(), changed),
      policy: () => ({ enabled: true, readOnly: false }),
      isPrivate: () => false,
      newId: () => idOf(1),
    });
    service.save({ name: 'Writing', items: [{ kind: 'app', app: 'word' }] });
    service.save({ name: 'Writing', items: [] });
    service.remove(idOf(1));
    service.remove(idOf(1));
    expect(seen).toEqual([1, 0]);

    const refused = workspaceStoreOver(document(true), changed);
    expect(() => refused.write(emptyWorkspaces())).toThrow(StoreLockedError);
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it('is told to the settings window alone, with nothing of a workspace in it', () => {
    expect(WINDOW_ROLES.filter((role) => canReceive(role, 'workspaces:changed'))).toEqual([
      'settings',
    ]);
    expect(EVENT_CHANNELS['workspaces:changed']).toEqual(['settings']);
    expect(eventSchemas['workspaces:changed'].safeParse(null).success).toBe(true);
    expect(eventSchemas['workspaces:changed'].safeParse({ name: 'Writing' }).success).toBe(false);
  });

  it('is said to the windows by the app, from the store of the workspaces', () => {
    const app = readFileSync(
      join(resolve(__dirname, '..', '..', '..', '..', '..', '..'), 'src/main/app.ts'),
      'utf8',
    ).replace(/\s+/g, ' ');
    expect(app).toContain(
      "workspaceStoreOver(workspacesFile, () => windows.broadcast('workspaces:changed', null)",
    );
  });
});
