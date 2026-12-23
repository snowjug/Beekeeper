/**
 * The picture in view mode, with handles on the edges of what is shown. Dragging them (or the arrow keys on an edge) cuts
 * the screen as it was taken anew: narrower, or wider and taller again, as far as the frozen screen goes. What is cut off
 * stays visible, dimmed.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type { Point, Rect, Size } from '@shared/geometry';
import { useController, useStudio } from './context';
import { CROP_CURSORS, CropHandles, CropOverlay } from './CropOverlay';
import { dragCrop, fullCrop, hitCropHandle, sameRect, type CropHandle } from './edit/crop';
import { paintEdit } from './edit/draw';
import { FrameShell } from './FrameShell';
import type { FittedSize } from './layout';
import { RedactionLayer } from './Redaction';

/** How near an edge (CSS pixels) a press takes hold of it, from inside or outside. */
const HANDLE_TOLERANCE_CSS = 14;
/** How near the edge of the screen (CSS pixels) an edge of the box is taken to be on it. */
const SNAP_CSS = 6;
/** How far (pixels of the screen) an arrow key moves an edge, and with Shift. */
const KEY_STEP = 10;
const KEY_STEP_FAR = 100;

/** The box with each edge that was let go close to the screen's edge on it: the whole screen can be had again. */
function snap(box: Rect, size: Size, near: number): Rect {
  const left = box.x <= near ? 0 : box.x;
  const top = box.y <= near ? 0 : box.y;
  const right = size.width - (box.x + box.width) <= near ? size.width : box.x + box.width;
  const bottom = size.height - (box.y + box.height) <= near ? size.height : box.y + box.height;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

interface Drag {
  /** The pointer that took hold of the edge: another one (a second finger) is left alone. */
  pointerId: number;
  handle: CropHandle;
  start: Point;
  origin: Rect;
  /** Where the box is now; kept here too, as a release can come before the page was drawn again. */
  box: Rect | null;
  /** Lets the exports that wait for this drag go on; with true, they are dropped. */
  release: (dropped?: boolean) => void;
}

/** A drag given up now would leave a part that was being cut off in the picture. */
const uncut = (drag: Drag): boolean => drag.box !== null && !sameRect(drag.box, drag.origin);

const EDGES = [
  { handle: 'w', label: 'Left edge', horizontal: true },
  { handle: 'e', label: 'Right edge', horizontal: true },
  { handle: 'n', label: 'Top edge', horizontal: false },
  { handle: 's', label: 'Bottom edge', horizontal: false },
] as const;

/** The arrow keys on an edge: by how much it moves, or null for another key. */
function keyStep(event: ReactKeyboardEvent, horizontal: boolean): Point | null {
  const [back, forth] = horizontal ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
  const step = (event.shiftKey ? KEY_STEP_FAR : KEY_STEP) * (event.key === back ? -1 : 1);
  if (event.key !== back && event.key !== forth) return null;
  return horizontal ? { x: step, y: 0 } : { x: 0, y: step };
}

/** The four edges as sliders, for the keyboard and screen readers; the mouse drags the surface under them. */
function EdgeSliders({
  box,
  size,
  scale,
  onMove,
}: {
  box: Rect;
  size: Size;
  scale: number;
  onMove: (handle: CropHandle, delta: Point) => void;
}) {
  const at = {
    w: { x: box.x, y: box.y + box.height / 2, value: box.x, max: size.width },
    e: {
      x: box.x + box.width,
      y: box.y + box.height / 2,
      value: box.x + box.width,
      max: size.width,
    },
    n: { x: box.x + box.width / 2, y: box.y, value: box.y, max: size.height },
    s: {
      x: box.x + box.width / 2,
      y: box.y + box.height,
      value: box.y + box.height,
      max: size.height,
    },
  };
  return EDGES.map(({ handle, label, horizontal }) => (
    <div
      key={handle}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-orientation={horizontal ? 'horizontal' : 'vertical'}
      aria-valuemin={0}
      aria-valuemax={at[handle].max}
      aria-valuenow={Math.round(at[handle].value)}
      aria-valuetext={`${Math.round(box.width)} × ${Math.round(box.height)}`}
      className="pointer-events-none absolute h-5 w-5 -translate-x-1/2 -translate-y-1/2 rounded outline-offset-2 focus-visible:outline-2 focus-visible:outline-white"
      style={{ left: at[handle].x * scale, top: at[handle].y * scale }}
      onKeyDown={(event) => {
        const delta = keyStep(event, horizontal);
        if (!delta) return;
        event.preventDefault();
        onMove(handle, delta);
      }}
    />
  ));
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
  const area = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  /** The box that the keys ask for, until it is made. */
  const keyed = useRef<{ next: Rect | null; making: boolean }>({ next: null, making: false });

  /** Gives up a drag that is going on: what was not cut yet is not, so what waits for it is dropped. */
  const abandon = useCallback((): void => {
    const current = drag.current;
    drag.current = null;
    if (!current) return;
    current.release(uncut(current));
    setDraft(null);
  }, []);
  // The edges may go while one is held (Edit, or sensitive areas looked over, by the keyboard).
  useEffect(() => {
    if (!resizable) abandon();
  }, [resizable, abandon]);
  useEffect(() => abandon, [abandon]);

  const full = fullCrop(size);
  const shown = crop ?? full;
  const box = draft ?? shown;
  const scale = fit.scale;
  const cut = crop !== null || draft !== null;

  const toImage = (event: { clientX: number; clientY: number }): Point => {
    const bounds = area.current?.getBoundingClientRect();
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
    if (event.button !== 0 || applying || drag.current) return;
    const point = toImage(event);
    const handle = handleAt(point);
    if (!handle) return;
    // Nothing leaves while an edge is held: what is being cut off would go with it.
    const release = controller.holdExports();
    const { pointerId } = event;
    drag.current = { pointerId, handle, start: point, origin: shown, box: null, release };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const current = drag.current;
    if (current && event.pointerId !== current.pointerId) return;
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

  const finish = (event: ReactPointerEvent, commit: boolean): void => {
    const current = drag.current;
    if (!current || event.pointerId !== current.pointerId) return;
    drag.current = null;
    const { box, release } = current;
    // The box stays where it was let go while the picture is made.
    if (box && commit) void controller.resize(box).finally(() => setDraft(null));
    else setDraft(null);
    // After the change has begun, so that an export that waited gives its picture.
    release(!commit && uncut(current));
  };

  /** Keys pressed faster than pictures are made: only the last box is made next. */
  const moveEdge = (handle: CropHandle, delta: Point): void => {
    const queue = keyed.current;
    queue.next = dragCrop(queue.next ?? box, handle, delta, size, null);
    setDraft(queue.next);
    if (queue.making) return;
    queue.making = true;
    // Exports wait for the last box asked for, not only for the one being made.
    const release = controller.holdExports();
    const picture = controller.originalImage;
    void (async () => {
      // A new screenshot meanwhile: what the keys asked of this one is not for it.
      while (queue.next && controller.originalImage === picture) {
        const next = queue.next;
        await controller.resize(next);
        if (queue.next === next) queue.next = null;
      }
      queue.making = false;
      release();
      setDraft(null);
    })();
  };

  if (!imageUrl) return null;
  return (
    <FrameShell
      width={fit.width}
      height={fit.height}
      glow={glow}
      overlay={
        resizable ? (
          <>
            <CropHandles
              crop={box}
              view={full}
              cssScale={scale}
              width={fit.width}
              height={fit.height}
            />
            {/* Outside the picture's rounded clip, so that the corners can be taken hold of. */}
            <div ref={area} className="absolute inset-0">
              <div
                data-testid="resize-surface"
                className="absolute touch-none"
                style={{
                  inset: -HANDLE_TOLERANCE_CSS,
                  cursor: hover ? CROP_CURSORS[hover] : 'default',
                }}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={(event) => finish(event, true)}
                onPointerCancel={(event) => finish(event, false)}
                onLostPointerCapture={(event) => finish(event, false)}
              />
              <EdgeSliders box={box} size={size} scale={scale} onMove={moveEdge} />
            </div>
          </>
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
    </FrameShell>
  );
}
