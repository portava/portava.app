import { useCallback, useEffect, useRef, type RefObject } from 'react';
import type { FlatList } from 'react-native';

/** A row that is not measured yet has no place to scroll to; it is drawn and measured within a few of these. */
const RETRY_MS = 60;
const RETRIES = 40;
/** How long the rows around it may still take their real heights and push it away. */
const SETTLE_MS = 1200;
/** The list reports the last scroll of a jump a moment after it. */
const REPORT_MS = 200;

type Jump = { id: string; tries: number; failed: boolean; landedAt: number | null; timer?: ReturnType<typeof setTimeout> };
type Viewport = { holdPosition: () => void; release: () => void };

/**
 * Brings one message of a conversation into the middle of the list and keeps it there until the list has settled.
 * The list knows real places only for rows it has drawn. For any other it says so, or works out a place from the
 * average row, which is off by however much the rows differ. So the jump is made again each time the content changes
 * size, until nothing moves any more or the reader takes over.
 */
export function useMessageJump(
  list: RefObject<Pick<FlatList, 'scrollToIndex' | 'scrollToOffset'> | null>,
  find: (id: string) => number, // -1 for a row that is not drawn, or is deleted
  viewport: Viewport,
  missing: (id: string) => void, // also for one that is `elsewhere`
  elsewhere: (id: string) => boolean = () => false, // on this screen, but not in the list
) {
  const jump = useRef<Jump | null>(null);
  const placedAt = useRef(-Infinity);
  const now = useRef({ find, viewport, missing, elsewhere });
  now.current = { find, viewport, missing, elsewhere };

  /** Answers with the message it was still going to, if there was one. */
  const stop = useCallback((): string | null => {
    const going = jump.current;
    if (!going) return null;
    clearTimeout(going.timer);
    jump.current = null;
    now.current.viewport.release();
    return going.id;
  }, []);
  useEffect(() => () => { stop(); }, [stop]);

  const place = useCallback((move: Jump, animated: boolean) => {
    const index = now.current.find(move.id);
    if (index < 0 || !list.current) { move.failed = true; return; }
    now.current.viewport.holdPosition();
    move.failed = false;
    placedAt.current = Date.now();
    list.current.scrollToIndex({ index, animated, viewPosition: 0.5 }); // can call onScrollToIndexFailed at once
    if (!move.failed) move.landedAt ??= Date.now();
  }, [list]);

  const later = useCallback((move: Jump) => {
    move.timer = setTimeout(() => {
      if (jump.current !== move) return;
      const gone = now.current.find(move.id) < 0;
      if (gone && now.current.elsewhere(move.id)) { stop(); now.current.missing(move.id); return; }
      if (move.landedAt !== null && !move.failed) {
        if (Date.now() - move.landedAt < SETTLE_MS) { later(move); return; }
        place(move, false); // the rows have their heights by now
        stop();
        return;
      }
      if (++move.tries > RETRIES) {
        stop();
        if (gone) now.current.missing(move.id); // a row that is there but never measured is left where it was estimated
        return;
      }
      place(move, false);
      later(move);
    }, RETRY_MS);
  }, [place, stop]);

  /** `coming`: the row was just added to the conversation and may not be drawn yet. */
  const open = useCallback((id: string, coming = false) => {
    stop();
    if (!coming && (now.current.find(id) < 0 || !list.current)) { now.current.missing(id); return; }
    const move: Jump = { id, tries: 0, failed: false, landedAt: null };
    jump.current = move;
    place(move, !coming);
    later(move);
  }, [list, place, later, stop]);

  const onScrollToIndexFailed = useCallback(({ index, averageItemLength }: { index: number; averageItemLength: number }) => {
    if (!jump.current) return;
    jump.current.failed = true;
    if (averageItemLength) list.current?.scrollToOffset({ offset: index * averageItemLength, animated: false }); // draws the rows there
  }, [list]);

  const onContentSizeChange = useCallback(() => {
    if (jump.current && (jump.current.landedAt !== null || jump.current.failed)) place(jump.current, false);
  }, [place]);

  /** Whether a scroll the list reports now can be the jump's own. */
  const moving = useCallback(() => !!jump.current || Date.now() - placedAt.current < REPORT_MS, []);

  /** The message it is still bringing into place. */
  const going = useCallback((): string | null => jump.current?.id ?? null, []);

  return { open, stop, moving, going, onScrollToIndexFailed, onContentSizeChange };
}
