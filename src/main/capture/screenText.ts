/**
 * The words of a picture of the screen, for the tools that work it: the text, which goes to the model (and is scanned
 * for instructions first), and where each word is, which a step is judged by. Both come from one pass of OCR over the
 * picture, on this PC: the text is never saved, and nothing leaves.
 */
import type { ScreenReading, ScreenTextPort } from '../hive/drive/ports';
import { readImageSize, type OcrResult, type OcrService } from './ocr';

/** The most words of one picture that are kept with their places: a screen has far fewer. */
export const MAX_READ_WORDS = 5000;

interface Pass {
  result: OcrResult;
  /** The picture's size in pixels, which the places of the words are in; null when it cannot be told. */
  size: { width: number; height: number } | null;
}

export function createScreenText(ocr: Pick<OcrService, 'recognize'>): ScreenTextPort {
  // The text and the places are asked for one after the other for the same picture: one pass serves both.
  let last: { png: string; pass: Promise<Pass> } | null = null;

  function passOver(png: string, signal: AbortSignal): Promise<Pass> {
    if (last?.png === png) return last.pass;
    const bytes = Buffer.from(png, 'base64');
    const pass = ocr
      .recognize(bytes, { signal })
      .then((result): Pass => ({ result, size: readImageSize(bytes) }));
    const entry = { png, pass };
    last = entry;
    // A reading that failed (or was cancelled) is not kept: the next one is made afresh.
    pass.catch(() => {
      if (last === entry) last = null;
    });
    return pass;
  }

  return {
    release: () => {
      // A reading that is under way is not put back: it ends for whoever asked for it, and is kept for no one.
      last = null;
    },
    read: async (png, signal) => (await passOver(png, signal)).result.text,
    find: async (png, signal): Promise<ScreenReading | null> => {
      const { result, size } = await passOver(png, signal);
      if (size === null) return null;
      return {
        width: size.width,
        height: size.height,
        words: result.words.slice(0, MAX_READ_WORDS).map(({ text, bbox }) => ({
          text,
          x: bbox.x,
          y: bbox.y,
          width: bbox.width,
          height: bbox.height,
        })),
      };
    },
  };
}
