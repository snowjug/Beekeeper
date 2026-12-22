/**
 * A picture that the user takes is not taken where Beekeeper cannot tell which windows are on the screen while it is to black out some of them (GU-06, see `exclude.ts`). Its message is shown to the
 * user. It imports nothing, so that whoever catches it does not load Electron for it.
 */
export const NOT_CHECKED_MESSAGE =
  'Beekeeper could not tell which windows are open, so it took no picture. Try again, or switch off "Black out sensitive programs" in Settings > Guardian.';

export class CaptureNotChecked extends Error {
  constructor(options?: ErrorOptions) {
    super(NOT_CHECKED_MESSAGE, options);
    this.name = 'CaptureNotChecked';
  }
}
