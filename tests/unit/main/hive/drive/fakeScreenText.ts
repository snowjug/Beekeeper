/**
 * The words of a picture, as a fake in memory: what `read` says and where each word is, the way the real reading of the
 * screen tells it. Most tests want every place of the picture to be read and to say nothing that matters: one harmless
 * word covers the whole picture.
 */
import type { ScreenReading, ScreenTextPort, ScreenWord } from '@main/hive/drive/ports';

/** The size of the pictures of the fake screens. */
export const PICTURE = { width: 1280, height: 720 } as const;

/** The header of a PNG of this size: all that the size is read from, which is all that a reading of the words needs. */
export function pngOf(width: number, height: number, tag = ''): string {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  bytes[24] = 8;
  bytes[25] = 6;
  bytes[32] = tag.length === 0 ? 0 : tag.charCodeAt(0);
  return Buffer.from(bytes).toString('base64');
}

/** Every place of the picture is on a harmless word. */
export const READ_EVERYWHERE: ScreenReading = {
  ...PICTURE,
  words: [{ text: 'OK', x: 0, y: 0, ...PICTURE }],
};

/** A word of the picture at a place, in the pixels of the picture. */
export function wordAt(text: string, x: number, y: number, width = 60, height = 16): ScreenWord {
  return { text, x, y, width, height };
}

/** A picture with these words on it, and no others. */
export function readingOf(...words: ScreenWord[]): ScreenReading {
  return { ...PICTURE, words };
}

/** A place of the picture, as the fractions a model gives, from the pixels it is at. */
export function placeAt(x: number, y: number): { x: number; y: number } {
  return { x: x / PICTURE.width, y: y / PICTURE.height };
}

export interface FakeScreenTextOptions {
  /** What `read` says of a picture. */
  text?: (png: string) => string;
  /**
   * What `find` says of a picture: absent, every place is read; null, the words could not be read; `'rejects'`, the
   * reading fails.
   */
  reading?: ((png: string) => ScreenReading | null | 'rejects') | ScreenReading | null | 'rejects';
  /** Runs when a picture is read. */
  onRead?: () => void;
}

export function fakeScreenText(options: FakeScreenTextOptions = {}): ScreenTextPort {
  const readingOfPicture = (png: string): ScreenReading | null | 'rejects' => {
    const wanted = options.reading;
    if (wanted === undefined) return READ_EVERYWHERE;
    return typeof wanted === 'function' ? wanted(png) : wanted;
  };
  return {
    read: (png) => {
      options.onRead?.();
      return Promise.resolve(options.text?.(png) ?? '');
    },
    find: (png) => {
      const found = readingOfPicture(png);
      return found === 'rejects'
        ? Promise.reject(new Error('ocr is down'))
        : Promise.resolve(found);
    },
  };
}
