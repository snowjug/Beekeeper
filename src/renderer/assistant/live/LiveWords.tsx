import { useEffect, useRef } from 'react';

/** How close to its end the box is for the newest words to be followed. */
const NEAR_END = 24;

/**
 * What a live conversation says (LV-02). It is bounded and scrolls on its own, so that the controls below it stay on the
 * screen however long an answer is, and it follows the newest words unless the user has scrolled up to read.
 */
export function LiveWords({ text }: { text: string }) {
  const box = useRef<HTMLDivElement>(null);
  const follows = useRef(true);
  useEffect(() => {
    const element = box.current;
    if (element && follows.current) element.scrollTop = element.scrollHeight;
  }, [text]);
  return (
    <div
      ref={box}
      role="group"
      aria-label="Live conversation"
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a box that scrolls must be reachable with the keyboard, or it cannot be read without a mouse
      tabIndex={0}
      onScroll={(event) => {
        const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
        follows.current = scrollHeight - scrollTop - clientHeight < NEAR_END;
      }}
      className="max-h-36 overflow-y-auto text-[14px] break-words whitespace-pre-wrap text-fg-muted"
    >
      {text}
    </div>
  );
}
