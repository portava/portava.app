import { useEffect, useState } from 'react';
import { MINUTE } from './cityBeat.ts';

/**
 * The time, once a minute and right on the minute: activities start on full minutes, so "In 1 min" turns into "On now"
 * when it does, and not up to a minute later. It stands still while the page is not in front, and is right again the
 * moment it returns.
 */
export function useMinuteClock(active: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const at = Date.now();
      setNow(at);
      timer = setTimeout(tick, MINUTE - (at % MINUTE));
    };
    tick();
    return () => clearTimeout(timer);
  }, [active]);
  return now;
}
