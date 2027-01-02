/**
 * useStamp — optimistic stamp/unstamp hook with rollback.
 *
 * Wraps the entity-stamp API. On tap the count and isStamped flip
 * immediately; if the API call fails they roll back silently.
 *
 * Shared between StampButton and any custom stamp surface.
 */
import { useState, useCallback, useRef, useEffect } from 'react';
import { notDone } from '../lib/notDone.ts';
import { stampEntity, unstampEntity } from '../services/stamps.ts'; import { stepCount } from '../lib/unreadCount.ts';

export interface UseStampOptions {
  entityType: string;
  entityId: string;
  initialCount: number | null; // null = the server could not read it (census-media §47)
  initialIsStamped: boolean;
}

export interface UseStampReturn {
  count: number | null; // null = unread; an optimistic step keeps it unread
  isStamped: boolean;
  /** True while the API call is in-flight (prevents double-taps). */
  isLoading: boolean;
  /**
   * Toggle stamp state. Resolves after the API call completes (or fails)
   * with the FINAL confirmed { isStamped, count } — callers that need the
   * authoritative post-toggle state (e.g. an animation's onComplete) should
   * use this return value rather than re-reading component state via a ref,
   * which can race ahead of a still-in-flight request.
   */
  toggle: () => Promise<{ isStamped: boolean; count: number | null }>;
}

/**
 * What an add-only gesture (a double tap on the content) did.
 *   'added'   — this call started the stamp: the one positive cue belongs to it.
 *   'already' — the item is stamped, or its stamp is on the way: nothing is written.
 *   'busy'    — a removal is still on the way: nothing is written, and no cue may be shown.
 */
export type StampAddOutcome = 'added' | 'already' | 'busy';

export interface UseStampController extends UseStampReturn {
  /** Stamps if the item is not stamped. Never removes a stamp. */
  add: () => StampAddOutcome;
}

export function useStamp({
  entityType,
  entityId,
  initialCount,
  initialIsStamped,
}: UseStampOptions): UseStampController {
  const [count, setCount]       = useState<number | null>(initialCount);
  const [isStamped, setIsStamped] = useState(initialIsStamped);
  const [isLoading, setIsLoading] = useState(false);

  const key = `${entityType}:${entityId}`;
  const active = useRef({ key, generation: 0 });
  const inFlight = useRef<Promise<{ isStamped: boolean; count: number | null }> | null>(null);
  /** Direction of the request in flight: true = adding. Read only while `inFlight` is set. */
  const adding = useRef(false);
  if (active.current.key !== key) {
    active.current = { key, generation: active.current.generation + 1 };
    inFlight.current = null;
  }
  useEffect(() => {
    setCount(initialCount); setIsStamped(initialIsStamped); setIsLoading(false);
    // Reset only when the entity changes; an optimistic count owns this entity until settled.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(() => () => { active.current.generation += 1; inFlight.current = null; }, []);

  const toggle = useCallback(() => {
    // The ref closes the same-render double-tap gap before React commits loading.
    if (inFlight.current) return inFlight.current;
    const generation = active.current.generation;
    const current = () => active.current.key === key && active.current.generation === generation;
    const wasStamped = isStamped;
    const prevCount = count;
    adding.current = !wasStamped;
    setIsLoading(true);
    setIsStamped(!wasStamped);
    setCount(stepCount(prevCount, !wasStamped));
    const work = (async () => {
      try {
        const result = wasStamped
          ? await unstampEntity(entityType, entityId)
          : await stampEntity(entityType, entityId);
        if (result.ok) {
          if (current()) { setIsStamped(result.data.isStamped); setCount(result.data.count); }
          return result.data;
        }
        if (current()) { setIsStamped(wasStamped); setCount(prevCount); notDone(wasStamped ? 'remove your stamp' : 'stamp this'); }
        return { isStamped: wasStamped, count: prevCount };
      } catch {
        if (current()) { setIsStamped(wasStamped); setCount(prevCount); notDone(wasStamped ? 'remove your stamp' : 'stamp this'); }
        return { isStamped: wasStamped, count: prevCount };
      } finally {
        if (current()) { setIsLoading(false); inFlight.current = null; }
      }
    })();
    inFlight.current = work;
    return work;
  }, [isStamped, count, entityType, entityId, key]);

  // A double tap may only add, and says what it did so the caller shows a cue
  // for an add it started and for nothing else.
  const add = useCallback((): StampAddOutcome => {
    // The ref, not `isStamped`: two gestures in one frame both see the render before the first of them.
    if (inFlight.current) return adding.current ? 'already' : 'busy';
    if (isStamped) return 'already';
    void toggle();
    return 'added';
  }, [isStamped, toggle]);

  return { count, isStamped, isLoading, toggle, add };
}
