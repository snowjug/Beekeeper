import { useController, useStudio, useViewport } from './context';
import { EditorStage } from './EditorStage';
import { FrameShell } from './FrameShell';
import { fitImage, fitTall, isTall } from './layout';
import { Preview } from './Preview';
import { RedactionBar, RedactionLayer } from './Redaction';
import { Toolbar } from './Toolbar';
import { TopBar } from './TopBar';

/** Room for the pills above the picture and the toolbar below it (CSS pixels). */
const RESERVE_TOP = 76;
const RESERVE_BOTTOM = 104;
/** The scroll bar of a long picture (see styles/index.css): the picture keeps its width beside it. */
const SCROLLBAR = 10;

/** The picture in its glowing frame with the pills above and the toolbar below; the editor takes over while editing. */
export function Stage() {
  const controller = useController();
  const session = useStudio((state) => state.session);
  const imageUrl = useStudio((state) => state.imageUrl);
  const imageSize = useStudio((state) => state.imageSize);
  const originalSize = useStudio((state) => state.originalSize);
  const mode = useStudio((state) => state.mode);
  const redaction = useStudio((state) => state.redaction.status);
  const sheetOpen = useStudio((state) => state.sheet.open);
  const viewport = useViewport();
  if (!session || !imageUrl || !imageSize || !originalSize) return null;

  const original = controller.originalImage;
  if (mode === 'edit' && original) {
    return <EditorStage image={original} size={originalSize} initial={controller.appliedEdit} />;
  }

  const layout = {
    reserveTop: RESERVE_TOP,
    reserveBottom: RESERVE_BOTTOM,
    scaleFactor: session.scaleFactor,
  };
  // A long scroll capture is scrolled in; anything else is shown whole, with what was cut off around it.
  const tall = isTall(imageSize, viewport, layout);
  const resizable = !tall && !isTall(originalSize, viewport, layout);
  const fit = tall
    ? fitTall(imageSize, viewport, layout)
    : fitImage(resizable ? originalSize : imageSize, viewport, layout);
  const width = tall ? fit.width + SCROLLBAR : fit.width;
  const reviewing = redaction !== 'idle';

  // The empty area stays click-through to the dimmed backdrop, which closes the preview.
  return (
    <div
      className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-5 px-6"
      data-testid="studio-stage"
    >
      <div className="pointer-events-auto" style={{ width }}>
        {reviewing ? <RedactionBar /> : <TopBar />}
      </div>
      <div className="pointer-events-auto">
        {resizable ? (
          <Preview fit={fit} size={originalSize} glow={session.glowFrame} resizable={!reviewing} />
        ) : (
          <FrameShell width={width} height={fit.height} glow={session.glowFrame}>
            <div
              className={
                tall ? 'h-full w-full overflow-x-hidden overflow-y-scroll' : 'h-full w-full'
              }
              data-testid={tall ? 'studio-tall' : undefined}
            >
              <div className="relative" style={tall ? { width: fit.width } : { height: '100%' }}>
                <img
                  src={imageUrl}
                  alt="Your screenshot"
                  draggable={false}
                  data-testid="studio-image"
                  className="h-full w-full object-fill select-none"
                />
                <RedactionLayer scale={fit.scale} />
              </div>
            </div>
          </FrameShell>
        )}
      </div>
      {/* The text sheet slides over this spot: the toolbar steps out of its way instead of showing through the glass. */}
      <div
        {...(sheetOpen ? ({ inert: '' } as Record<string, string>) : {})}
        className={`transition-opacity duration-[var(--bk-dur-fast)] ${
          sheetOpen ? 'pointer-events-none opacity-0' : 'pointer-events-auto'
        }`}
      >
        <Toolbar disabled={reviewing} />
      </div>
    </div>
  );
}
