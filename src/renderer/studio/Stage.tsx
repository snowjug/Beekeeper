import { Icon } from '@renderer/components/Icon';
import { useController, useStudio, useViewport } from './context';
import { EditorStage } from './EditorStage';
import { FrameShell } from './FrameShell';
import { fitImage, fitTall, isTall, SCROLLBAR } from './layout';
import { Preview } from './Preview';
import { RedactionBar, RedactionLayer } from './Redaction';
import { Toolbar } from './Toolbar';
import { TopBar } from './TopBar';

/** Room for the pills above the picture and the toolbar below it (CSS pixels). */
const RESERVE_TOP = 76;
const RESERVE_BOTTOM = 104;
/** The note of a scroll capture above the pills, with the gap below it. */
const NOTE_ROOM = 52;

/**
 * The picture in its glowing frame with the pills above and the toolbar below; the editor takes over while editing. It
 * draws the screenshot `sessionId` only: the preview that fades out as another replaces it would otherwise draw that one.
 */
export function Stage({ sessionId }: { sessionId: string }) {
  const controller = useController();
  const session = useStudio((state) => state.session);
  const imageUrl = useStudio((state) => state.imageUrl);
  const imageSize = useStudio((state) => state.imageSize);
  const originalSize = useStudio((state) => state.originalSize);
  const mode = useStudio((state) => state.mode);
  const redaction = useStudio((state) => state.redaction.status);
  const sheetOpen = useStudio((state) => state.sheet.open);
  const note = useStudio((state) => state.note);
  const viewport = useViewport();
  if (session?.id !== sessionId || !imageUrl || !imageSize || !originalSize) return null;

  const original = controller.originalImage;
  if (mode === 'edit' && original) {
    return <EditorStage image={original} size={originalSize} initial={controller.appliedEdit} />;
  }

  const layout = {
    reserveTop: RESERVE_TOP + (note ? NOTE_ROOM : 0),
    reserveBottom: RESERVE_BOTTOM,
    scaleFactor: session.scaleFactor,
  };
  // A long scroll capture is scrolled in; anything else is shown whole, with what was cut off around it. A narrow cut of
  // an ordinary screenshot is no long picture: it keeps its handles.
  const long = isTall(originalSize, viewport, layout);
  const tall = long && isTall(imageSize, viewport, layout);
  const resizable = !long;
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
      {note ? (
        <p
          className="bk-glass pointer-events-auto flex items-center gap-2 rounded-full px-3 py-1.5 text-[13px] font-semibold text-fg"
          data-testid="studio-note"
        >
          <Icon name="info" size={16} />
          {note}
        </p>
      ) : null}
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
