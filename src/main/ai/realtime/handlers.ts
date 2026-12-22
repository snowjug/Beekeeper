/** Registers the IPC channels of a live conversation (LV-02): the bar is their only caller. */
import type { IpcRouter } from '../../ipc/router';
import type { LiveService } from './live';

export function registerLiveHandlers(router: IpcRouter, live: LiveService): void {
  router.handle('live:status', () => live.status());
  router.handle('live:start', () => live.start());
  router.handle('live:audio', ({ session, samples }) => live.audio(session, samples));
  router.handle('live:played', ({ session, responseId, playedMs }) =>
    live.played(session, responseId, playedMs),
  );
  router.handle('live:speech', ({ session }) => live.speech(session));
  router.handle('live:stop', ({ session }) => live.stop(session));
}
