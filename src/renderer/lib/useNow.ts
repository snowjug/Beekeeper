import { useEffect, useState } from 'react';

/**
 * The time, as the clock of the PC reads it, looked at again every `everyMs` while `active`: what shows "12 minutes left" stays right without anything being told of each minute. A change of `again` makes it
 * look at once: an end that main tells anew (a clock that was set back moves it) is not counted against an old reading.
 */
export function useNow(everyMs: number, active = true, again = 0): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs, active, again]);
  return now;
}
