import { motion } from 'framer-motion';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useReduceMotion } from '@renderer/motion/useMotionPrefs';
import { spring } from '@renderer/motion/tokens';

export interface AutoHeightProps {
  children: ReactNode;
  /** CSS max-height; content scrolls beyond it. */
  maxHeight: string;
  className?: string;
  /**
   * What the newest item is: when it changes to another, the newest `followSelector` element is brought into view. A count would
   * stop at the cap of the list, where a new item takes the place of the oldest and the count stays the same.
   */
  followKey?: string;
  followSelector?: string;
}

const FOLLOW_PADDING = 12;
const FOLLOW_WINDOW_MS = 900;

/**
 * A field in which the user types or chooses, wherever it is in the list: what the bar must not scroll away from. A field that is read-only
 * (the one of a question that was answered, which keeps the focus) is not: the user is not in it any more.
 */
const FIELD =
  'input:not([readonly]), textarea:not([readonly]), select, [contenteditable]:not([contenteditable="false"])';

/**
 * The control in `container` that following must not take out of view: whatever has the focus in the newest item (the answer field
 * of a question, the Cancel of a permission, which took the focus when the item came), and a field that is being typed in, wherever
 * it is. A button of an older item that kept the focus after it was pressed does not hold the bar back from the new one.
 */
function focusToKeep(container: HTMLElement, newest: HTMLElement): HTMLElement | null {
  const focused = container.ownerDocument.activeElement;
  if (!(focused instanceof HTMLElement) || focused === container || !container.contains(focused)) {
    return null;
  }
  return newest.contains(focused) || focused.matches(FIELD) ? focused : null;
}

/**
 * How far down the content of `container` the top of `element` is, by the layout of the items: a card that is still on its way in
 * (it is drawn a little lower and smaller until its spring ends) does not move it.
 */
function topWithin(container: HTMLElement, element: HTMLElement): number {
  let top = 0;
  let node: HTMLElement | null = element;
  while (node && node !== container) {
    top += node.offsetTop;
    node = node.offsetParent instanceof HTMLElement ? node.offsetParent : null;
  }
  if (node === container) return top;
  // Not measured from the container (something else positions it): where it is drawn.
  return (
    element.getBoundingClientRect().top -
    container.getBoundingClientRect().top +
    container.scrollTop
  );
}

/** The scroll position nearest to `target` at which `element` is in view (its top, when it is taller than the view). */
function keepingInView(container: HTMLElement, element: HTMLElement, target: number): number {
  const top = topWithin(container, element);
  const view = container.clientHeight;
  if (element.offsetHeight + FOLLOW_PADDING * 2 > view) return top - FOLLOW_PADDING;
  if (top - FOLLOW_PADDING < target) return top - FOLLOW_PADDING;
  const bottom = top + element.offsetHeight + FOLLOW_PADDING;
  return bottom > target + view ? bottom - view : target;
}

/**
 * Animates its own height with a spring when the content grows or shrinks, so the bar glides
 * instead of jumping when cards arrive. Content scrolls once it reaches `maxHeight`, and the newest
 * card is scrolled into view (its top edge when it is taller than the viewport), unless a control
 * that the user is working in has the focus: that control stays in view (see `focusToKeep`).
 */
export function AutoHeight({
  children,
  maxHeight,
  className = '',
  followKey,
  followSelector,
}: AutoHeightProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const previousKey = useRef(followKey);
  const pendingFollow = useRef(false);
  const [height, setHeight] = useState<number | 'auto'>('auto');
  const reduceMotion = useReduceMotion();

  useEffect(() => {
    const element = inner.current;
    if (!element) return undefined;
    const measure = (): void => setHeight(element.offsetHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const followLatest = useCallback(() => {
    const container = scroller.current;
    if (!container || !followSelector) return;
    const items = container.querySelectorAll<HTMLElement>(followSelector);
    const latest = items[items.length - 1];
    if (!latest) return;
    const top = latest.offsetTop;
    const fits = latest.offsetHeight + FOLLOW_PADDING * 2 <= container.clientHeight;
    const target = fits
      ? top + latest.offsetHeight + FOLLOW_PADDING - container.clientHeight
      : top - FOLLOW_PADDING;
    const kept = focusToKeep(container, latest);
    container.scrollTo({
      top: Math.max(0, kept ? keepingInView(container, kept, target) : target),
      behavior: reduceMotion ? 'auto' : 'smooth',
    });
  }, [followSelector, reduceMotion]);

  useEffect(() => {
    const before = previousKey.current;
    previousKey.current = followKey;
    if (followKey === undefined || followKey === before) return undefined;
    // The spring may still be resizing the container: follow again once it settles.
    pendingFollow.current = true;
    const frame = requestAnimationFrame(followLatest);
    const expire = window.setTimeout(() => {
      pendingFollow.current = false;
    }, FOLLOW_WINDOW_MS);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(expire);
    };
  }, [followKey, followLatest]);

  return (
    <motion.div
      ref={scroller}
      initial={false}
      animate={{ height }}
      transition={spring.soft}
      // The container is the offset parent of the cards, which `followLatest` relies on.
      className={`relative overflow-x-hidden overflow-y-auto ${className}`}
      style={{ maxHeight }}
      onAnimationComplete={() => {
        if (!pendingFollow.current) return;
        pendingFollow.current = false;
        followLatest();
      }}
    >
      <div ref={inner}>{children}</div>
    </motion.div>
  );
}
