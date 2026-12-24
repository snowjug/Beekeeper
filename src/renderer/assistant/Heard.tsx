import { useCallback, useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';

/**
 * What is heard, in a box of a limited height that keeps the newest words in view: the older ones go out at the top. It
 * follows again when the room changes (More opening wraps the words anew, a shorter window lowers the box). It takes no
 * clicks, so nobody scrolls it.
 */
export function Heard({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const words = useRef<HTMLDivElement>(null);
  const follow = useCallback(() => {
    const element = box.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, []);
  useLayoutEffect(follow);
  useEffect(() => {
    if (!box.current || !words.current || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(follow);
    observer.observe(box.current);
    observer.observe(words.current);
    return () => observer.disconnect();
  }, [follow]);

  return (
    <div
      ref={box}
      data-testid="heard"
      className="pointer-events-none max-h-[30vh] min-w-0 overflow-hidden py-1 [grid-area:1/1]"
    >
      <div ref={words}>{children}</div>
    </div>
  );
}
