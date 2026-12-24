/** Shown while Capture Studio scrolls a window (in the pin page, `?scrolling`): Esc stops it. Clicks pass through it. */
export function ScrollMark() {
  return (
    <div className="grid h-screen place-items-center">
      <div
        role="status"
        aria-label="Scrolling; press Esc to stop"
        className="bk-glass flex items-center gap-2 rounded-full px-4 py-1.5 text-[14px] font-semibold text-fg"
      >
        <span className="h-2.5 w-2.5 animate-pulse rounded-[2px] bg-danger" aria-hidden="true" />
        <kbd className="font-sans">Esc</kbd>
      </div>
    </div>
  );
}
