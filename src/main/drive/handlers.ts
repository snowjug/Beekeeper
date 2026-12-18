import type { IpcRouter } from '../ipc/router';
import type { EngineManager } from './engineManager';

export interface DriveHandlerDeps {
  router: Pick<IpcRouter, 'handle'>;
  engines: Pick<EngineManager, 'status' | 'install' | 'cancel' | 'remove'>;
  /** Ends the program, which holds its own file open, and resolves when it is gone: only then may the file be deleted. */
  release: () => Promise<void>;
}

/**
 * What Settings may do about the screen engine: see it, download it, stop the download, delete it. Every request
 * answers with the state the engine is in right after it. Nothing here starts the program or lets a task use it:
 * that is the Queen's, through Guardian.
 */
export function registerDriveHandlers(deps: DriveHandlerDeps): void {
  const { router, engines, release } = deps;
  router.handle('drive:status', () => engines.status());
  router.handle('drive:install', () => {
    // The download goes on in the background; the answer is that it has begun, and the rest comes as events.
    void engines.install();
    return engines.status();
  });
  router.handle('drive:cancel', () => {
    engines.cancel();
    return engines.status();
  });
  router.handle('drive:remove', async () => {
    await release();
    await engines.remove();
    return engines.status();
  });
}
