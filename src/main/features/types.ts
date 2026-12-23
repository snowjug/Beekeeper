import type { OcrService } from '../capture/ocr';
import type { CaptureStore } from '../capture/store';
import type { AppContext } from '../context';
import type { IpcRouter } from '../ipc/router';
import type { Notifier } from '../notifier';
import type { SpeechService } from '../speech/types';
import type { ScrollHost } from '../studio/scroll/electron';

/** What every feature module (speech, Capture Studio, dictation) needs from the application. */
export interface BaseFeatureDeps {
  ctx: AppContext;
  router: IpcRouter;
  /** In-memory blobs served as beekeeper://app/capture/<id>.png. */
  captures: CaptureStore;
  ocr: OcrService;
  /** fetch through Electron's network stack (proxy, certificates). */
  netFetch: typeof fetch;
  /** A picture of the screen of a display (by default the one under the pointer), without Beekeeper's own overlays. */
  captureScreen: (
    displayId?: number,
  ) => Promise<{ png: Buffer; width: number; height: number; display?: number }>;
  /** The one way to tell the user of something with a notice of the PC (`src/main/notifier.ts`). */
  notifier: Pick<Notifier, 'notify'>;
  /** What Capture Studio's scroll capture needs of the application; without it there is none. */
  scrollHost?: ScrollHost;
}

/** Dependencies of the features that are created after the speech service. */
export interface FeatureDeps extends BaseFeatureDeps {
  speech: SpeechService;
}
