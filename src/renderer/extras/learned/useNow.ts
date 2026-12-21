import { useEffect, useState } from 'react';

/** The time, brought up to date every `everyMs` so that "2 hours ago" does not stay what it was when the page opened. */
export function useNow(everyMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), everyMs);
    return () => window.clearInterval(timer);
  }, [everyMs]);
  return now;
}
