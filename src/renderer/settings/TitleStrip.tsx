import { BrandMark } from '@renderer/components/BrandMark';
import { Button } from '@renderer/components/Button';

/**
 * Space on the right taken by the native caption buttons (Windows draws them over the page): the
 * page width minus the title-bar-overlay area, with a sensible fallback (3 x 46px) when the
 * environment variables are not available.
 */
const CAPTION_INSET =
  'calc(100vw - env(titlebar-area-x, 0px) - env(titlebar-area-width, calc(100vw - 138px)))';

/**
 * 40px draggable strip that replaces the hidden title bar. The one thing to press on it is full screen (UX-10), which is there on every page: in full screen Windows draws no
 * caption buttons, and this is the way out besides Esc and F11.
 */
export function TitleStrip({
  fullScreen,
  onFullScreen,
}: {
  fullScreen: boolean;
  onFullScreen: (on: boolean) => void;
}) {
  return (
    <header
      className="flex h-10 shrink-0 items-center gap-2.5 pl-4 [-webkit-app-region:drag]"
      style={{ paddingRight: CAPTION_INSET }}
    >
      <BrandMark size={18} />
      <span className="text-[12px] font-medium text-fg-muted">Beekeeper Settings</span>
      <Button
        size="sm"
        variant="ghost"
        className="ml-2 [-webkit-app-region:no-drag]"
        onClick={() => onFullScreen(!fullScreen)}
      >
        {fullScreen ? 'Exit full screen' : 'Full screen'}
      </Button>
    </header>
  );
}
