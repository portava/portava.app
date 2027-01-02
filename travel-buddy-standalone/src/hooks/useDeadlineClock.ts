import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

/** The current time, re-rendering at the nearest given deadline and on return from the background. */
export function useDeadlineClock(deadlines: ReadonlyArray<string | null | undefined>): number {
  'use no memo'; const [tick, setTick] = useState(Date.now);
  const key = deadlines.join();
  useEffect(() => {
    const now = Date.now();
    const next = Math.min(...key.split(',').map((value) => Date.parse(value)).filter((time) => time > now));
    const timer = Number.isFinite(next) ? setTimeout(() => setTick(Date.now()), Math.min(next - now, 2_000_000_000)) : null;
    const listener = AppState.addEventListener('change', (state) => { if (state === 'active') setTick(Date.now()); });
    return () => { if (timer !== null) clearTimeout(timer); listener.remove(); };
  }, [key, tick]);
  return Date.now();
}

/** Past its own deadline. The server keeps a row open while `expiresAt > now`; a missing deadline never closes one. */
export function deadlinePassed(expiresAt: string | null | undefined, now: number): boolean {
  return !!expiresAt && Date.parse(expiresAt) <= now;
}
