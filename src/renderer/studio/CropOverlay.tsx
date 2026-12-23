/** The drawing of a crop: what is cut off dimmed, the box's border and its handles. The editor and the preview use it. */
import type { Rect } from '@shared/geometry';
import { thirdsGuides, type CropHandle } from './edit/crop';

export const CROP_CURSORS: Record<CropHandle, string> = {
  n: 'ns-resize',
  s: 'ns-resize',
  e: 'ew-resize',
  w: 'ew-resize',
  ne: 'nesw-resize',
  sw: 'nesw-resize',
  nw: 'nwse-resize',
  se: 'nwse-resize',
  move: 'move',
};

export interface CropOverlayProps {
  crop: Rect;
  /** The part of the picture that the box is drawn over. */
  view: Rect;
  cssScale: number;
  width: number;
  height: number;
  /** Only the dimming and the border, without the thirds guides and the size. */
  plain?: boolean;
}

/** Dims everything outside the crop and draws its border, thirds guides and size. */
export function CropOverlay({
  crop,
  view,
  cssScale,
  width,
  height,
  plain = false,
}: CropOverlayProps) {
  const x = (crop.x - view.x) * cssScale;
  const y = (crop.y - view.y) * cssScale;
  const w = crop.width * cssScale;
  const h = crop.height * cssScale;
  const guides = thirdsGuides({ x, y, width: w, height: h });
  return (
    <svg
      aria-hidden
      data-testid="crop-overlay"
      className="pointer-events-none absolute inset-0 h-full w-full"
      viewBox={`0 0 ${width} ${height}`}
    >
      <path
        d={`M0 0H${width}V${height}H0Z M${x} ${y}h${w}v${h}h${-w}Z`}
        fill="rgba(0,0,0,0.55)"
        fillRule="evenodd"
      />
      <rect x={x} y={y} width={w} height={h} fill="none" stroke="#fff" strokeWidth={1.5} />
      {plain ? null : (
        <>
          {guides.vertical.map((position) => (
            <line
              key={`v${position}`}
              x1={position}
              y1={y}
              x2={position}
              y2={y + h}
              stroke="rgba(255,255,255,0.55)"
              strokeWidth={1}
            />
          ))}
          {guides.horizontal.map((position) => (
            <line
              key={`h${position}`}
              x1={x}
              y1={position}
              x2={x + w}
              y2={position}
              stroke="rgba(255,255,255,0.55)"
              strokeWidth={1}
            />
          ))}
          <text
            x={x + 8}
            y={y + h - 8}
            fill="#fff"
            fontSize={12}
            fontWeight={600}
            style={{ paintOrder: 'stroke' }}
            stroke="rgba(0,0,0,0.6)"
            strokeWidth={3}
          >
            {Math.round(crop.width)} × {Math.round(crop.height)}
          </text>
        </>
      )}
    </svg>
  );
}

/** The eight handles, drawn outside the picture's rounded clip so the corner ones show too. */
export function CropHandles({ crop, view, cssScale, width, height }: CropOverlayProps) {
  const x = (crop.x - view.x) * cssScale;
  const y = (crop.y - view.y) * cssScale;
  const w = crop.width * cssScale;
  const h = crop.height * cssScale;
  const handles: Array<[number, number]> = [
    [x, y],
    [x + w / 2, y],
    [x + w, y],
    [x, y + h / 2],
    [x + w, y + h / 2],
    [x, y + h],
    [x + w / 2, y + h],
    [x + w, y + h],
  ];
  return (
    <svg
      aria-hidden
      data-testid="crop-handles"
      className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
      viewBox={`0 0 ${width} ${height}`}
    >
      {handles.map(([cx, cy]) => (
        <rect
          key={`${cx}-${cy}`}
          x={cx - 5}
          y={cy - 5}
          width={10}
          height={10}
          rx={2}
          fill="#fff"
          stroke="rgba(0,0,0,0.45)"
        />
      ))}
    </svg>
  );
}
