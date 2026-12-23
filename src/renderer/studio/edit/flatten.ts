import type { Size } from '@shared/geometry';
import { paintEdit } from './draw';
import type { EditState } from './types';

/** PNG bytes as the IPC schema wants them (a plain ArrayBuffer behind the view). */
export type PngBytes = Uint8Array<ArrayBuffer>;

/** Turns the picture and its edits into the bytes of a PNG at the picture's native resolution. */
export type Flattener = (
  source: CanvasImageSource,
  size: Size,
  state: EditState,
) => Promise<PngBytes>;

/** Size of the result: the crop, or the whole picture. */
export function outputSize(size: Size, state: EditState): Size {
  return state.crop
    ? { width: state.crop.width, height: state.crop.height }
    : { width: size.width, height: size.height };
}

function canvasOf(size: Size): { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('The picture could not be drawn.');
  return { canvas, context };
}

export const flattenToPng: Flattener = async (source, size, state) => {
  const all = { x: 0, y: 0, width: size.width, height: size.height };
  // Edits are made on the whole picture and cut afterwards: on a cut one, a blur could not read past the cut, and what it
  // hides would show through there.
  const cut = state.crop !== null && state.ops.length > 0;
  const view = cut ? all : (state.crop ?? all);
  let picture = canvasOf(view);
  paintEdit(picture.context, source, state, view, 1);
  if (cut) {
    const { x, y, width, height } = state.crop;
    const whole = picture.canvas;
    picture = canvasOf(outputSize(size, state));
    picture.context.drawImage(whole, x, y, width, height, 0, 0, width, height);
  }
  const { canvas } = picture;
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('The picture could not be saved.');
  return new Uint8Array(await blob.arrayBuffer());
};
