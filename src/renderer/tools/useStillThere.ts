import { useCallback, useEffect, useRef } from 'react';

/**
 * Whether the person is still at the "Try again" that they pressed when its answer comes: not once the focus went to another control, or they pressed elsewhere. The focus is moved to what the answer brought back
 * only then, so that what they went on to is not interrupted, and the page does not scroll away from it.
 */
export function useStillThere(): {
  watch: (pressed: Element) => void;
  stillThere: () => boolean;
} {
  const there = useRef(true);
  const stop = useRef<() => void>(() => undefined);

  const watch = useCallback((pressed: Element): void => {
    stop.current();
    there.current = true;
    const moved = (event: Event): void => {
      there.current = event.target instanceof Node && pressed.contains(event.target);
    };
    document.addEventListener('focusin', moved, true);
    document.addEventListener('pointerdown', moved, true);
    stop.current = () => {
      document.removeEventListener('focusin', moved, true);
      document.removeEventListener('pointerdown', moved, true);
    };
  }, []);

  useEffect(() => () => stop.current(), []);

  return { watch, stillThere: useCallback(() => there.current, []) };
}
