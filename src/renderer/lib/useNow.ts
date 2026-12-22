import { useEffect, useState } from 'react';

/** The time, as the clock of the PC reads it, looked at again every `everyMs` while `active`: what shows "12 minutes left" stays right without anything being told of each minute. */
export function useNow(everyMs: number, active = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs, active]);
  return now;
}
