/**
 * useWatchStamp — single shared stamp controller for a Watch/Roam feed cell.
 *
 * Instantiated ONCE per cell (in WatchFeedList's CellWrapper). Its two entry
 * points share one optimistic `useStamp`, so the rail and the gesture can
 * never disagree about whether the video is stamped:
 *
 *   - `handleStampPress` — the rail's stamp button. It toggles: a press on a
 *     stamped video removes the stamp, quietly.
 *   - `addFromDoubleTap` — the double tap on the content. It only ever ADDS,
 *     and says what it did so the cell shows a cue for an add it started and
 *     for nothing else.
 *
 * What changed on 2027-01-02 (audit A0)
 * ──────────────────────────────────────
 * Both entry points used to funnel into one toggle and launch a stamp that
 * flew to the middle of the window, and the fill and count waited for its
 * "impact". So a double tap on a video that was already stamped REMOVED the
 * stamp while the cell showed "Stamped"; the stamp landed in the middle of the
 * window wherever the finger had been; and a refused request was still drawn
 * as stamped at impact. Now the fill and the count are the controller's
 * optimistic state, drawn at once, and the only mark is the cell's own
 * (StampItBurst), at the touch point.
 */
import { useCallback, useRef } from 'react';
import type { View } from 'react-native';
import { useStamp, type StampAddOutcome } from './useStamp.ts';
import { useStampAnimation } from './useStampAnimation.ts';
import { stampHaptic } from '../lib/stampFeedback.ts';
import type { MediaFeedItem } from '../types/media.ts';

export interface UseWatchStampReturn {
  /** Ref to attach to the rail's stamp-icon wrapper View. */
  stampGroupRef: React.RefObject<View | null>;
  visualIsStamped: boolean;
  visualCount: number | null; // null = unread (census-media §47), drawn as the mark
  stampLoading: boolean;
  buttonStyle: unknown;
  /** Press handler for the rail's stamp button: toggles. */
  handleStampPress: () => void;
  /** The double tap on the content: adds, never removes. */
  addFromDoubleTap: () => StampAddOutcome;
}

export function useWatchStamp(item: MediaFeedItem): UseWatchStampReturn {
  const { count, isStamped, isLoading: stampLoading, toggle, add } = useStamp({
    entityType: 'media',
    entityId: item.id,
    initialCount: item.stampCount ?? item.likeCount, // null stays null: an unread count is not 0
    initialIsStamped: item.isStampedByViewer ?? item.likedByMe ?? false,
  });

  const { buttonStyle, playStamp, playUnstamp } = useStampAnimation();
  const stampGroupRef = useRef<View | null>(null);
  // Two presses in one frame are one intent, for the item they were made on (see StampButton).
  const pressing = useRef<string | null>(null);

  const handleStampPress = useCallback(() => {
    const id = item.id;
    if (stampLoading || pressing.current === id) return;
    pressing.current = id;
    const adding = !isStamped;
    adding ? playStamp() : playUnstamp();
    void toggle().finally(() => { if (pressing.current === id) pressing.current = null; });
    // The rail answers in place: bounce, fill, count and one haptic. A removal is quiet.
    if (adding) stampHaptic();
  }, [stampLoading, item.id, isStamped, toggle, playStamp, playUnstamp]);

  const addFromDoubleTap = useCallback((): StampAddOutcome => {
    const outcome = add();
    if (outcome === 'added') playStamp();
    return outcome;
  }, [add, playStamp]);

  return {
    stampGroupRef,
    visualIsStamped: isStamped,
    visualCount: count,
    stampLoading,
    buttonStyle,
    handleStampPress,
    addFromDoubleTap,
  };
}
