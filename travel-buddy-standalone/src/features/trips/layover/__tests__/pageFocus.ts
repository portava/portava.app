/**
 * expo-router's focus, driven by a test: the page is in front until `leave()`, and `comeBack()` brings it to the front
 * again. Like the real hook it also runs an effect again when the effect itself changed.
 */
import { useEffect } from 'react';

type Effect = () => (() => void) | void;
const mounted = new Set<{ start: () => void; stop: () => void }>();
let front = true;

export function useFocusEffect(effect: Effect): void {
  useEffect(() => {
    let cleanup: (() => void) | void;
    const one = {
      start: () => { cleanup = effect(); },
      stop: () => { cleanup?.(); cleanup = undefined; },
    };
    mounted.add(one);
    if (front) one.start();
    return () => { mounted.delete(one); one.stop(); };
  }, [effect]);
}

export function leave(): void {
  front = false;
  for (const one of [...mounted]) one.stop();
}

export function comeBack(): void {
  front = true;
  for (const one of [...mounted]) one.start();
}
