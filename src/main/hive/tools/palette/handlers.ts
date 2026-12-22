/**
 * What the bar may ask of the palette. The router has checked by now that the window is the bar and that the input is what the schema says; the service checks the switches itself.
 */
import type { PaletteAnswer, PaletteOpenResult } from '@shared/hive/tools/palette';
import type { IpcRouter } from '../../../ipc/router';
import type { Palette } from './service';

export interface PaletteHandlerDeps {
  router: Pick<IpcRouter, 'handle'>;
  palette: Pick<Palette, 'query' | 'open'>;
}

export function registerPaletteHandlers({ router, palette }: PaletteHandlerDeps): void {
  router.handle('palette:query', ({ text, part }): Promise<PaletteAnswer> =>
    palette.query(text, part),
  );
  router.handle('palette:open', ({ ref }): Promise<PaletteOpenResult> => palette.open(ref));
}
