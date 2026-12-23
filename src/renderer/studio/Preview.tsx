/**
 * The picture in view mode, with handles on the edges of what is shown. Dragging them cuts the screen as it was taken anew:
 * narrower, or wider and taller again, as far as the frozen screen goes. What is cut off stays visible, dimmed.
 */
import { useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { Point, Rect, Size } from '@shared/geometry';
import { useController, useStudio } from './context';
import { CROP_CURSORS, CropHandles, CropOverlay } from './CropOverlay';
import { dragCrop, fullCrop, hitCropHandle, type CropHandle } from './edit/crop';
import { paintEdit } from './edit/draw';
import { FrameShell } from './FrameShell';
import type { FittedSize } from './layout';
import { RedactionLayer } from './Redaction';

/** How near an edge (CSS pixels) a press takes hold of it. */
const HANDLE_TOLERANCE_CSS = 14;
/** How near the edge of the screen (CSS pixels) an edge of the box is taken to be on it. */
const SNAP_CSS = 6;

/** The box with each edge that was let go close to the screen's edge on it: the whole screen can be had again. */
function snap(box: Rect, size: Size, near: number): Rect {
  const left = box.x <= near ? 0 : box.x;
  const top = box.y <= near ? 0 : box.y;
  const right = size.width - (box.x + box.width) <= near ? size.width : box.x + box.width;
  const bottom = size.height - (box.y + box.height) <= near ? size.height : box.y + box.height;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

interface Drag {
  handle: CropHandle;
  start: Point;
  origin: Rect;
  /** Where the box is now; kept here too, as a release can come before the page was drawn again. */
  box: Rect | null;
}

/** The whole screen that was taken, with what was drawn on it: what a wider crop would show. */
function Backdrop({ fit, size }: { fit: FittedSize; size: Size }) {
  const controller = useController();
  const imageUrl = useStudio((state) => state.imageUrl);
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const element = canvas.current;
    const image = controller.originalImage;
    const context = element?.getContext('2d');
    if (!element || !context || !image) return;
    const ratio = window.devicePixelRatio || 1;
    element.width = Math.max(1, Math.round(fit.width * ratio));
    element.height = Math.max(1, Math.round(fit.height * ratio));
    paintEdit(
      context,
      image,
      { ops: controller.appliedEdit.ops, crop: null },
      fullCrop(size),
      (fit.width * ratio) / size.width,
    );
  }, [controller, imageUrl, size, fit.width, fit.height]);
  return (
    <canvas
      ref={canvas}
      aria-hidden
      data-testid="studio-backdrop-screen"
      className="absolute inset-0 h-full w-full"
    />
  );
}

export interface PreviewProps {
  /** How the picture as it was taken fits the window. */
  fit: FittedSize;
  /** Its native size. */
  size: Size;
  glow: boolean;
  /** The edges can be dragged (not while sensitive areas are reviewed). */
  resizable: boolean;
}

export function Preview({ fit, size, glow, resizable }: PreviewProps) {
  const controller = useController();
  const imageUrl = useStudio((state) => state.imageUrl);
  const crop = useStudio((state) => state.crop);
  const applying = useStudio((state) => state.actions.edit === 'busy');
  const [draft, setDraft] = useState<Rect | null>(null);
  const [hover, setHover] = useState<CropHandle | null>(null);
  const surface = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);

  const full = fullCrop(size);
  const shown = crop ?? full;
  const box = draft ?? shown;
  const scale = fit.scale;
  const cut = crop !== null || draft !== null;

  const toImage = (event: { clientX: number; clientY: number }): Point => {
    const bounds = surface.current?.getBoundingClientRect();
    return {
      x: (event.clientX - (bounds?.left ?? 0)) / scale,
      y: (event.clientY - (bounds?.top ?? 0)) / scale,
    };
  };

  /** The handle under the pointer; the whole box moves only once a part is cut off. */
  const handleAt = (point: Point): CropHandle | null => {
    const handle = hitCropHandle(shown, point, HANDLE_TOLERANCE_CSS / scale);
    return handle === 'move' && crop === null ? null : handle;
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 || applying) return;
    const point = toImage(event);
    const handle = handleAt(point);
    if (!handle) return;
    drag.current = { handle, start: point, origin: shown, box: null };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const current = drag.current;
    const point = toImage(event);
    if (!current) {
      setHover(handleAt(point));
      return;
    }
    const delta = { x: point.x - current.start.x, y: point.y - current.start.y };
    const dragged = dragCrop(current.origin, current.handle, delta, size, null);
    current.box = current.handle === 'move' ? dragged : snap(dragged, size, SNAP_CSS / scale);
    setDraft(current.box);
  };

  const finish = (commit: boolean): void => {
    const box = drag.current?.box;
    drag.current = null;
    if (!box) return;
    if (!commit) {
      setDraft(null);
      return;
    }
    // The box stays where it was let go while the picture is made.
    void controller.resize(box).finally(() => setDraft(null));
  };

  if (!imageUrl) return null;
  return (
    <FrameShell
      width={fit.width}
      height={fit.height}
      glow={glow}
      overlay={
        resizable ? (
          <CropHandles
            crop={box}
            view={full}
            cssScale={scale}
            width={fit.width}
            height={fit.height}
          />
        ) : null
      }
    >
      {cut ? <Backdrop fit={fit} size={size} /> : null}
      <div
        className="absolute"
        style={{
          left: shown.x * scale,
          top: shown.y * scale,
          width: shown.width * scale,
          height: shown.height * scale,
        }}
      >
        <img
          src={imageUrl}
          alt="Your screenshot"
          draggable={false}
          data-testid="studio-image"
          className="h-full w-full object-fill select-none"
        />
        <RedactionLayer scale={scale} />
      </div>
      {cut ? (
        <CropOverlay
          crop={box}
          view={full}
          cssScale={scale}
          width={fit.width}
          height={fit.height}
          plain={draft === null}
        />
      ) : null}
      {resizable ? (
        <div
          ref={surface}
          data-testid="resize-surface"
          className="absolute inset-0 touch-none"
          style={{ cursor: hover ? CROP_CURSORS[hover] : 'default' }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={() => finish(true)}
          onPointerCancel={() => finish(false)}
        />
      ) : null}
    </FrameShell>
  );
}
