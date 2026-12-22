import { useEffect, useRef, type CSSProperties } from 'react';
import { Button, IconButton } from '@renderer/components/Button';
import { TRANSLATE_LANGUAGES } from '@shared/circle/translate';
import { useController } from '../context';
import { useCircleStore } from '../store';
import type { Segment } from './segments';
import { translatorWords } from './words';

const PAD = 3;
const MIN_FONT = 11;
const MAX_FONT = 40;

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
 * Where a translation is drawn: over its original, at about the size of its letters. A single line may grow sideways into
 * free room, a paragraph keeps its width; both grow downwards when the translation is longer.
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

/** The translations drawn over the frozen screen. It moves with the screen, and takes no pointer from the selection. */
export function TranslationLayer() {
  const translate = useCircleStore((state) => state.translate);
  const result = useCircleStore((state) => state.ocr.result);
  if (translate.status !== 'done' || translate.hidden || translate.of !== result) return null;
  return (
    // What the boxes say is read out from the results, where it is one list.
    <div
      aria-hidden
      className="pointer-events-none absolute inset-0"
      data-testid="circle-translation"
    >
      {translate.segments.map((segment, index) => {
        const text = translate.translations[index];
        if (typeof text !== 'string') return null;
        return (
          <div
            key={index}
            lang={translate.language}
            dir="auto"
            className="absolute overflow-hidden rounded-[4px] bg-surface-solid px-[3px] leading-tight break-words text-fg shadow-soft"
            style={boxStyle(segment, window.innerWidth, translate.segments)}
          >
            {text}
          </div>
        );
      })}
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
  // The results that had the focus are gone: the bar that takes their place takes it.
  useEffect(() => {
    if (shown) toggle.current?.focus();
  }, [shown]);
  if (!shown || translate.status !== 'done') return null;
  return (
    <div
      role="group"
      aria-label="Translation"
      className="bk-glass fixed bottom-6 left-1/2 z-30 flex max-w-[calc(100%-2rem)] -translate-x-1/2 flex-wrap items-center justify-center gap-2 rounded-[24px] px-4 py-2 text-[13px]"
    >
      <span className="font-semibold">
        AI translation into {TRANSLATE_LANGUAGES[translate.language].name}
      </span>
      <span className="text-fg-muted">{translatorWords(translate.translator)}</span>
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
