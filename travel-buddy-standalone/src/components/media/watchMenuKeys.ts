import { useCallback, useEffect, useRef, type RefObject } from 'react';
import { Platform, type View } from 'react-native';

const STEP: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
const presses = (key: string) => key === 'Enter' || key === ' ';
/** The layer over a video that takes its taps and holds (WatchFeedList), by the names it goes by. */
const isVideo = (at: EventTarget | null) => at instanceof HTMLElement && /^((Play|Pause) video|Video unavailable)$/.test(at.getAttribute('aria-label') ?? '');

/**
 * The menu over a video, with a keyboard in a browser. Holding Enter on the video opens it, and the focus goes to its
 * first entry when that key comes up: any earlier, and the held key would press the entry. Tab and the arrow keys go
 * around its entries and "Close menu", and not into the page behind it. Escape closes it. A menu opened with the mouse
 * takes no focus, and these keys work there too.
 *
 * A key that is held goes on reporting itself, and to the gestures on the video each report is a finger that lies down
 * anew: the hold began again and again and never opened the menu, or the film was stopped when the key came up. The same
 * happened after a long press on an entry, because the video has the focus then. So only the first report counts.
 *
 * Returns what gives the focus back to the video. Call it before the chosen entry does its work: a sheet that opens then
 * remembers the video, and not an entry that is gone when the sheet closes.
 */
export function useWatchMenuKeys(visible: boolean, menu: RefObject<View | null>, close: () => void): () => void {
  const opener = useRef<HTMLElement | null>(null), chosen = useRef(false);
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    let ours = false;
    const onlyOnce = (event: KeyboardEvent) => {
      if (!presses(event.key)) return;
      if (!event.repeat) ours = isVideo(event.target) || !!(menu.current as unknown as HTMLElement | null)?.contains(event.target as Node);
      else if (ours) { event.preventDefault(); event.stopPropagation(); }
    };
    document.addEventListener('keydown', onlyOnce, true);
    return () => document.removeEventListener('keydown', onlyOnce, true);
  }, [menu]);
  useEffect(() => {
    if (!visible || Platform.OS !== 'web') return;
    chosen.current = false;
    const before = document.activeElement;
    opener.current = before instanceof HTMLElement && before !== document.body ? before : null;
    /** "Close menu" lies behind the entries and is the first of the page. Here it is the last. */
    const ring = () => {
      const [last, ...entries] = Array.from((menu.current as unknown as HTMLElement | null)?.querySelectorAll<HTMLElement>('[role="button"]') ?? []);
      return last ? [...entries, last] : [];
    };
    const onDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === 'Escape') { close(); return; }
      const all = ring(), at = all.indexOf(document.activeElement as HTMLElement);
      const step = event.key === 'Tab' ? (event.shiftKey ? -1 : 1) : STEP[event.key] ?? 0;
      const to = event.key === 'Home' ? 0 : event.key === 'End' ? all.length - 2 : at < 0 ? (step > 0 ? 0 : all.length - 1) : (at + step + all.length) % all.length;
      const moves = step !== 0 || event.key === 'Home' || event.key === 'End';
      // A new press on what lies behind the menu would play or stop the video there. The held one that opened it repeats.
      if (!moves && !(at < 0 && presses(event.key) && !event.repeat)) return;
      event.preventDefault(); event.stopPropagation();
      if (moves) all[to]?.focus({ preventScroll: true });
    };
    const onUp = (event: KeyboardEvent) => {
      if (chosen.current) return; // the menu fades out: this key has chosen, and the video has the focus
      const all = ring();
      if (presses(event.key) && !all.includes(document.activeElement as HTMLElement)) all[0]?.focus({ preventScroll: true });
    };
    document.addEventListener('keydown', onDown, true); document.addEventListener('keyup', onUp, true);
    return () => { document.removeEventListener('keydown', onDown, true); document.removeEventListener('keyup', onUp, true); };
  }, [visible, menu, close]);
  return useCallback(() => { chosen.current = true; opener.current?.focus({ preventScroll: true }); }, []);
}
