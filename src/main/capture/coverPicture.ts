/**
 * Paints boxes over a picture of the screen before it goes to a model (GU-07, see `hive/drive/secretPixels.ts`): the PNG is decoded by Electron, the pixels of each box are made opaque black, and it is
 * made a PNG again. A picture that cannot be decoded, or is not of the size that its words were read at, is given up (null).
 */
import { nativeImage } from 'electron';
import type { Box, PictureCover } from '../hive/drive/ports';

/** Four bytes a pixel, black and opaque in the order of either of the ways that Electron gives them (the colours first, alpha last). */
const BLACK = Buffer.from([0, 0, 0, 0xff]);

/** The bitmap with every pixel of the boxes black; the rest, and the bitmap that was given, as they were. */
export function paintBoxes(
  bitmap: Buffer,
  width: number,
  height: number,
  boxes: readonly Box[],
): Buffer {
  const painted = Buffer.from(bitmap);
  for (const box of boxes) {
    const left = Math.max(0, box.x);
    const right = Math.min(width, box.x + box.width);
    const bottom = Math.min(height, box.y + box.height);
    if (right <= left) continue;
    // A row at a time: a box can be the whole screen, and this runs on the main thread.
    for (let y = Math.max(0, box.y); y < bottom; y += 1) {
      painted.fill(BLACK, (y * width + left) * 4, (y * width + right) * 4);
    }
  }
  return painted;
}

export function createPictureCover(): PictureCover {
  return (png, size, boxes) => {
    const image = nativeImage.createFromBuffer(Buffer.from(png, 'base64'));
    const { width, height } = image.getSize();
    if (image.isEmpty() || width !== size.width || height !== size.height) {
      return Promise.resolve(null);
    }
    const bitmap = image.toBitmap();
    if (bitmap.length !== width * height * 4) return Promise.resolve(null);
    const painted = nativeImage.createFromBitmap(paintBoxes(bitmap, width, height, boxes), {
      width,
      height,
    });
    return Promise.resolve(painted.toPNG().toString('base64'));
  };
}
