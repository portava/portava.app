import { useEffect, useRef, useState, type RefObject } from 'react';
import { Platform, type ViewProps } from 'react-native';
import { formatDuration } from '../../features/telegraph/voice/voicePolicy.ts';
import type { WatchVideoCellHandle } from './WatchVideoCell.tsx';

/** One step of an arrow key: five seconds, and in a short film a tenth of it. Page Up and Page Down go ten, as a screen reader does on a phone. */
const step = (length: number) => Math.max(1000, Math.min(5000, length / 10)), PAGE = 10_000;
/** The film starts again at its end. So the last place a key goes to is a second before it. */
const lastPlace = (length: number) => Math.max(0, length - 1000);

function placeFor(key: string, from: number, length: number): number | null {
  switch (key) {
    case 'ArrowRight': case 'ArrowUp': return from + step(length);
    case 'ArrowLeft': case 'ArrowDown': return from - step(length);
    case 'PageUp': return from + PAGE;
    case 'PageDown': return from - PAGE;
    case 'Home': return 0;
    case 'End': return length;
    default: return null;
  }
}

/**
 * The bar with the position of a video on Watch, for a keyboard in a browser: a stop of its own, "0:12 of 0:47" read out,
 * and keys that go to another place. The list draws the next videos ahead, and a bar of one that is not open (`open`) is
 * no stop, nor one of a video whose length is not known. On a phone it is null: there the bar has its actions.
 *
 * `ratio` lags a little behind the film, so quick presses count on from where the last one went.
 */
export function useWatchPositionKeys({ open, ratio, duration, video }: { open: boolean; ratio: number; duration: RefObject<number | null>; video: RefObject<WatchVideoCellHandle | null> }): ViewProps | null {
  const [length, setLength] = useState(0), aim = useRef({ at: 0, until: 0 });
  useEffect(() => { setLength(duration.current ?? 0); }, [duration, ratio, open]);
  if (Platform.OS !== 'web') return null;
  if (!open || !(length > 0)) return { tabIndex: -1, 'aria-hidden': true };
  const now = Math.max(0, Math.min(length, Math.round(ratio * length)));
  const onKeyDownCapture = (event: { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; preventDefault: () => void; stopPropagation: () => void }) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    // To the drag on this bar, Enter and the space bar are a finger in its middle: the film would jump there.
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); return; }
    const from = Date.now() < aim.current.until ? aim.current.at : now, to = placeFor(event.key, from, length);
    if (to === null) return;
    event.preventDefault(); event.stopPropagation(); // the arrow keys, Page Up, Home and End would leaf through the videos
    const at = Math.max(0, Math.min(lastPlace(length), to));
    if (to > from && at <= from) return; // it is in its last second already
    aim.current = { at, until: Date.now() + 700 };
    void video.current?.videoRef.current?.setPositionAsync(at).catch(() => {});
  };
  return {
    tabIndex: 0, 'aria-valuemin': 0, 'aria-valuemax': Math.floor(length / 1000), 'aria-valuenow': Math.floor(now / 1000),
    'aria-valuetext': `${formatDuration(now / 1000)} of ${formatDuration(length / 1000)}`, onKeyDownCapture,
  } as ViewProps;
}
