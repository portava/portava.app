import { useEffect, useState } from 'react';

// Use Watch's minimum view time for clips scrolled into Grid. Keep the
// first screen immediate, preserve the 50% threshold and never delay exit.
export function useInViewAutoplay(inView: boolean): boolean {
  const [ready, setReady] = useState(inView);
  useEffect(() => {
    if (!inView) {
      if (ready) setReady(false);
      return;
    }
    if (ready) return;
    const timer = setTimeout(() => setReady(true), 150);
    return () => clearTimeout(timer);
  }, [inView, ready]);
  return inView && ready;
}
