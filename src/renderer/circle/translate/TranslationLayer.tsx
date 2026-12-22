import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { Button, IconButton } from '@renderer/components/Button';
import { TRANSLATE_LANGUAGES } from '@shared/circle/translate';
import { rectIntersection, type Rect, type Size } from '@shared/geometry';
import { useController } from '../context';
import { useCircleStore, type TranslateState } from '../store';
import {
  fontSizes,
  MAX_FONT,
  MIN_FONT,
  minimumBoxes,
  onlyInResults,
  PAD,
  placeBar,
  placeBoxes,
  rowRoom,
  type Measured,
  type Placed,
} from './layout';
import type { Segment } from './segments';
import { translatorWords } from './words';

type Done = Extract<TranslateState, { status: 'done' }>;

const BOX = 'absolute overflow-hidden rounded-[4px] px-[3px] leading-tight';

/** The left edge of what stands to the right of a piece on the same row, so that a box does not grow over it. */
function roomRight(segment: Segment, segments: readonly Segment[], viewportWidth: number): number {
  const { x, y, width, height } = segment.bbox;
  return Math.min(
    viewportWidth - 4,
    ...segments
      .filter(
        (other) =>
          other.bbox.x >= x + width &&
          other.bbox.y < y + height &&
          other.bbox.y + other.bbox.height > y,
      )
      .map((other) => other.bbox.x - PAD - 1),
  );
}

/**
 * The shape that a translation is tried in first: over its original, at about the size of its letters. A single line may
 * grow sideways into free room, a paragraph keeps its width. `placeBoxes` decides where it goes.
 */
export function boxStyle(
  segment: Segment,
  viewportWidth: number,
  segments: readonly Segment[],
): CSSProperties {
  const left = segment.bbox.x - PAD;
  const width = segment.bbox.width + 2 * PAD;
  const single = segment.bbox.height < 1.8 * segment.textHeight;
  const room = roomRight(segment, segments, viewportWidth) - left;
  const wider = Math.min(width * 1.6, width + 160, room);
  return {
    left,
    top: segment.bbox.y - PAD,
    ...(single
      ? { width: 'max-content', minWidth: width, maxWidth: Math.max(width, wider) }
      : { width }),
    minHeight: segment.bbox.height + 2 * PAD,
    fontSize: Math.min(MAX_FONT, Math.max(MIN_FONT, segment.textHeight * 0.95)),
  };
}

/** A piece in one of the shapes it can be drawn in, or with `probe` the width of its longest word. */
interface Shape {
  style: CSSProperties;
  size: number;
  probe: boolean;
}

/**
 * At each letter size, as wide as `boxStyle` has it, then into the free room to the right of the piece and on both sides
 * of it: a line by no more than 160 px or 60 %, a paragraph by no more than 60 %.
 */
function shapesOf(
  segment: Segment,
  segments: readonly Segment[],
  least: Rect,
  room: { left: number; right: number },
  viewport: Size,
): Shape[] {
  const styled = boxStyle(segment, viewport.width, segments);
  const single = styled.maxWidth !== undefined;
  const limit = Math.max(1.6 * least.width, single ? least.width + 160 : 0);
  const toTheRight = room.right - least.x;
  const widths = [
    single ? Math.min(Number(styled.maxWidth), toTheRight) : least.width,
    Math.min(toTheRight, limit),
    Math.min(room.right - room.left, limit),
  ].map((width) => Math.max(least.width, width));
  return fontSizes(segment.textHeight).flatMap((size) => [
    { style: { width: 'min-content', fontSize: size }, size, probe: true },
    ...[...new Set(widths)].map((width) => ({
      style: single
        ? { width: 'max-content', minWidth: least.width, maxWidth: width, fontSize: size }
        : { width, fontSize: size },
      size,
      probe: false,
    })),
  ]);
}

/**
 * Draws each translation out of sight in the shapes that it can take, for the browser to say how large each is, and places
 * them by that. It is done before the screen is painted.
 */
function Measure({
  translate,
  onPlaced,
}: {
  translate: Done;
  onPlaced: (boxes: Array<Placed | null>) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  const originals = [...translate.segments.map((segment) => segment.bbox), ...translate.others];
  const least = minimumBoxes(originals, viewport);

  useLayoutEffect(() => {
    const nodes = [...(root.current?.querySelectorAll<HTMLElement>('[data-piece]') ?? [])];
    const key = (node: HTMLElement) => `${node.dataset['piece']}/${node.dataset['size']}`;
    const longest = new Map(
      nodes
        .filter((node) => node.dataset['probe'] !== undefined)
        .map((node) => [key(node), node.getBoundingClientRect().width]),
    );
    const options = translate.segments.map((): Measured[] => []);
    for (const node of nodes) {
      if (node.dataset['probe'] !== undefined) continue;
      const { width, height } = node.getBoundingClientRect();
      options[Number(node.dataset['piece'])]?.push({
        fontSize: Number(node.dataset['size']),
        width: Math.ceil(width),
        height: Math.ceil(height),
        broken: (longest.get(key(node)) ?? 0) > width + 0.5,
      });
    }
    onPlaced(placeBoxes(originals, options, viewport));
  });

  return (
    <div ref={root} aria-hidden className="pointer-events-none invisible absolute inset-0">
      {translate.segments.map((segment, index) => {
        const text = translate.translations[index];
        if (typeof text !== 'string') return null;
        const room = rowRoom(least, index, viewport.width);
        return shapesOf(segment, translate.segments, least[index]!, room, viewport).map(
          ({ style, size, probe }, shape) => (
            <div
              key={`${index}-${shape}`}
              data-piece={index}
              data-size={size}
              data-probe={probe ? '' : undefined}
              lang={translate.language}
              dir="auto"
              className={`${BOX} top-0 left-0 ${probe ? 'break-normal' : 'break-words'}`}
              style={style}
            >
              {text}
            </div>
          ),
        );
      })}
    </div>
  );
}

/** The translations drawn over the frozen screen. It moves with the screen, and takes no pointer from the selection. */
export function TranslationLayer() {
  const controller = useController();
  const translate = useCircleStore((state) => state.translate);
  const result = useCircleStore((state) => state.ocr.result);
  const [layout, setLayout] = useState<{
    of: ReadonlyArray<string | null>;
    boxes: Array<Placed | null>;
  } | null>(null);
  if (translate.status !== 'done' || translate.hidden || translate.of !== result) return null;
  const { translations } = translate;
  if (layout?.of !== translations) {
    return (
      <Measure
        translate={translate}
        onPlaced={(boxes) => {
          setLayout({ of: translations, boxes });
          controller.translationDrawn(translations, boxes);
        }}
      />
    );
  }
  const band = translate.drawn?.bar?.band ?? null;
  return (
    // What the boxes say is read out from the results, where it is one list.
    <div
      aria-hidden
      className="pointer-events-none absolute inset-0"
      data-testid="circle-translation"
    >
      {layout.boxes.map((box, index) =>
        box && !(band && rectIntersection(box, band)) ? (
          <div
            key={index}
            lang={translate.language}
            dir="auto"
            className={`${BOX} bg-surface-solid break-words text-fg shadow-soft`}
            style={{
              left: box.x,
              top: box.y,
              width: box.width,
              minHeight: box.height,
              fontSize: box.fontSize,
            }}
          >
            {translations[index]}
          </div>
        ) : null,
      )}
    </div>
  );
}

/** What is said, and done, while a translation is on the screen and the results are put away. */
export function TranslationBar() {
  const controller = useController();
  const translate = useCircleStore((state) => state.translate);
  const result = useCircleStore((state) => state.ocr.result);
  const sheetOpen = useCircleStore((state) => state.sheetOpen);
  const shown = translate.status === 'done' && translate.of === result && !sheetOpen;
  const toggle = useRef<HTMLButtonElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const drawn = translate.status === 'done' ? translate.drawn : undefined;
  const boxes = drawn?.boxes;
  const place = drawn?.bar;
  const hidden = translate.status === 'done' && translate.hidden;
  const crowded = hidden ? 0 : onlyInResults(drawn);
  // The results that had the focus are gone: the bar that takes their place takes it.
  useEffect(() => {
    if (shown) toggle.current?.focus();
  }, [shown]);
  // Measured again when what it says changes: the notice of pieces left out can make it larger, or wrap it.
  useLayoutEffect(() => {
    if (!bar.current || !boxes) return;
    const { width, height } = bar.current.getBoundingClientRect();
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    controller.translationBarPlaced(boxes, placeBar({ width, height }, boxes, viewport));
  }, [controller, shown, boxes, crowded, hidden]);
  if (!shown || translate.status !== 'done') return null;
  return (
    <div
      ref={bar}
      role="group"
      aria-label="Translation"
      className={`bk-glass fixed left-1/2 z-30 flex w-max max-w-[calc(100%-2rem)] -translate-x-1/2 flex-wrap items-center justify-center gap-2 rounded-[24px] px-4 py-2 text-[13px] ${place ? '' : 'bottom-6'}`}
      style={place ? { top: place.top } : undefined}
    >
      <span className="font-semibold">
        AI translation into {TRANSLATE_LANGUAGES[translate.language].name}
      </span>
      <span className="text-fg-muted">{translatorWords(translate.translator)}</span>
      {crowded > 0 ? (
        <span className="text-fg-muted">
          {crowded} {crowded === 1 ? 'piece' : 'pieces'} only in Results.
        </span>
      ) : null}
      <Button ref={toggle} size="sm" onClick={() => controller.toggleOriginal()}>
        {translate.hidden ? 'Show translation' : 'Show original'}
      </Button>
      <Button size="sm" onClick={() => controller.showResults()}>
        Results
      </Button>
      <IconButton
        size="sm"
        icon="close"
        label="Dismiss the selection"
        onClick={() => controller.dismiss()}
      />
    </div>
  );
}
